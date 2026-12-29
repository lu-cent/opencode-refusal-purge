import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from "node:fs"
import type { Stats } from "node:fs"
import path from "node:path"
import { redactSecrets } from "../core/redact.ts"

export interface AuditWriterOptions {
  file: string
  isEnabled: () => boolean
  maxBytes: () => number
  /**
   * Cooldown (ms) before retrying a failed rotation rename. While the cooldown
   * is active, rotation degrades to truncating/reopening the log in place
   * instead of retrying the failing rename on every write. 0 disables the
   * cooldown (retry every write). Defaults to 60000.
   */
  rotateRetryMs?: number
}

export interface AuditWriter {
  write(event: string, fields?: Record<string, unknown>): void
  close(): void
}

const DEFAULT_ROTATE_RETRY_MS = 60_000
// Bounds recursion for pathological/deeply nested fields; deeper values are
// replaced with a marker so secrets there can never reach the log unredacted.
const MAX_REDACT_DEPTH = 16
const AUDIT_SCHEMA = "refusal-purge-audit/2"
const EVENT_NAME_RE = /^[A-Za-z0-9._:-]{1,64}$/
const INVALID_EVENT = "invalid-event"
const MAX_FIELD_STRING_LENGTH = 4096
const TRUNCATION_SUFFIX = "…[truncated]"
const AUDIT_FILE_MODE = 0o600

function sanitizeEventName(event: unknown): string {
  return typeof event === "string" && EVENT_NAME_RE.test(event) ? event : INVALID_EVENT
}

/** Redact first, then cap length: no secret can survive as a partial slice. */
function sanitizeFieldString(value: string): string {
  const redacted = redactSecrets(value)
  if (redacted.length <= MAX_FIELD_STRING_LENGTH) return redacted
  return redacted.slice(0, MAX_FIELD_STRING_LENGTH) + TRUNCATION_SUFFIX
}

function closeQuietly(fd: number): void {
  try {
    closeSync(fd)
  } catch {
    /* ignore close failures */
  }
}

function tryStat(file: string): Stats | null {
  try {
    return statSync(file)
  } catch {
    return null
  }
}

// Recursively redacts string values in caller-supplied fields before the line is
// serialized. Copies plain objects/arrays (preserving key order) and resolves
// toJSON() up front so the redacted copy is what JSON.stringify writes.
// Unserializable values (cycles, BigInt, throwing getters/toJSON) still throw
// here exactly like JSON.stringify would; the caller drops the line and never
// writes unredacted data.
function redactFieldsValue(value: unknown, seen: Set<object>, depth: number): unknown {
  if (typeof value === "string") return sanitizeFieldString(value)
  if (value === null || typeof value !== "object") return value
  const obj = value as object
  if (seen.has(obj)) return value // keep the cycle so JSON.stringify rejects the line
  if (depth > MAX_REDACT_DEPTH) return "[depth-limit]"
  const toJSON = (obj as { toJSON?: unknown }).toJSON
  if (typeof toJSON === "function") {
    return redactFieldsValue((toJSON as () => unknown).call(obj), seen, depth + 1)
  }
  seen.add(obj)
  try {
    if (Array.isArray(obj)) return obj.map((item) => redactFieldsValue(item, seen, depth + 1))
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(obj)) {
      out[key] = redactFieldsValue((obj as Record<string, unknown>)[key], seen, depth + 1)
    }
    return out
  } finally {
    seen.delete(obj)
  }
}

// Hybrid audit writer: keeps a persistent append fd for fast writes but
// re-validates the path (stat + inode/size) on every write so external
// writers, hot-reload overlap, external rotation/deletion/truncation are
// noticed and reopened. Best-effort: a small stat→write race window remains
// (a concurrent external writer/rotator can still interleave between the
// statSync check and writeSync). Failures never throw.
export function createAuditWriter(opts: AuditWriterOptions): AuditWriter {
  const { file, isEnabled, maxBytes } = opts
  const rotateRetryMs =
    typeof opts.rotateRetryMs === "number" && Number.isFinite(opts.rotateRetryMs) && opts.rotateRetryMs >= 0
      ? opts.rotateRetryMs
      : DEFAULT_ROTATE_RETRY_MS
  let fd: number | null = null
  let fdIno = 0
  let size = 0
  let rotateRetryAt = 0

  const closeFd = (): void => {
    if (fd !== null) {
      closeQuietly(fd)
      fd = null
    }
  }

  const openFresh = (flags: "a" | "w" = "a"): void => {
    // Never follow a symlinked audit.log: appending JSON lines through a symlink
    // would let a workspace redirect audit output into any writable file.
    try {
      if (lstatSync(file).isSymbolicLink()) throw new Error("audit log path is a symbolic link")
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") throw error
    }
    const opened = openSync(file, flags, AUDIT_FILE_MODE)
    try {
      const st = fstatSync(opened)
      // Tighten pre-existing permissive logs (e.g. 0644) to owner-only.
      if (process.platform !== "win32" && (st.mode & 0o777) !== AUDIT_FILE_MODE) {
        try {
          chmodSync(file, AUDIT_FILE_MODE)
        } catch {
          /* best effort: keep writing even when chmod fails */
        }
      }
      fd = opened
      fdIno = st.ino || 0
      size = st.size
    } catch (error) {
      closeQuietly(opened)
      throw error
    }
  }

  // Detects external appends (adopt size), truncation, deletion and inode
  // replacement (close + reopen); falls back to mkdir + open when missing.
  // Still runs on every write: runtime tests rely on external appends/rotation/
  // deletion/truncation taking effect immediately.
  const syncFd = (): void => {
    const st = tryStat(file)
    if (!st) {
      closeFd()
      mkdirSync(path.dirname(file), { recursive: true })
      openFresh()
      return
    }
    if (fd === null) {
      openFresh()
      return
    }
    const inoChanged = Boolean(st.ino && fdIno && st.ino !== fdIno)
    if (inoChanged || st.size < size) {
      closeFd()
      openFresh()
      return
    }
    size = st.size
  }

  // Rotation: close + rename audit.log -> audit.log.1, then reopen. If the
  // rename fails (e.g. audit.log.1 is a locked file or a directory on Windows),
  // retrying it on every subsequent write would fail forever while audit.log
  // grows without bound. A failed rename therefore starts a cooldown
  // (rotateRetryMs, default 60s): during the cooldown rotation degrades to
  // truncating/reopening audit.log in place (old bytes are discarded, the log
  // restarts from the new line, size stays bounded by maxBytes). Once the
  // cooldown expires the rename is attempted again.
  const rotate = (): void => {
    closeFd()
    const now = Date.now()
    if (now >= rotateRetryAt) {
      try {
        renameSync(file, file + ".1")
        rotateRetryAt = 0
        openFresh("a")
        return
      } catch {
        rotateRetryAt = now + rotateRetryMs
      }
    }
    openFresh("w")
  }

  const write = (event: string, fields: Record<string, unknown> = {}): void => {
    let enabled = false
    try {
      enabled = isEnabled()
    } catch {
      return
    }
    if (!enabled) return
    // Redact + serialize before touching the fd: fields are redacted centrally so
    // callers cannot leak secrets in audit output, and an unserializable or
    // redaction-failing fields object (circular references, BigInt, throwing
    // getters/toJSON, throwing toJSON) drops the line (fail-closed) and leaves
    // the healthy fd open. Envelope fields are written last so caller fields
    // cannot spoof them; event/ts themselves are not passed through redaction.
    let line: string
    try {
      const safeFields = redactFieldsValue(fields, new Set<object>(), 0)
      // Envelope fields go last (schema, ts, event) so caller fields cannot spoof them.
      line =
        JSON.stringify({
          ...(safeFields as Record<string, unknown>),
          schema: AUDIT_SCHEMA,
          ts: new Date().toISOString(),
          event: sanitizeEventName(event),
        }) + "\n"
    } catch {
      return
    }
    try {
      const bytes = Buffer.byteLength(line, "utf8")
      syncFd()
      if (size + bytes > maxBytes()) rotate()
      writeSync(fd!, line)
      size += bytes
    } catch {
      closeFd()
    }
  }

  return { write, close: closeFd }
}
