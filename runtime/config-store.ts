import { readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import { DEFAULT_BOOST_MD, DEFAULT_CONFIG, DEFAULT_RULES_MD, mergeConfigLayers, parseJsonc } from "../lib.ts"
import type { Config, PresetRule } from "../lib.ts"

export type AuditFn = (event: string, fields?: Record<string, unknown>) => void

export interface ConfigStoreOptions {
  workspaceCfgDir: string
  globalCfgDir: string
  audit: AuditFn
  onConfigApplied?: (cfg: Config) => void
}

export interface ConfigStore {
  readConfig(): Config
  readRules(): string
  readRulesFor(preset: PresetRule | null): string
  readBoostFor(preset: PresetRule | null): string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

export interface FileRead<T> {
  ok: boolean
  missing?: boolean
  value?: T
  error?: string
}

// Reads a UTF-8 file with any leading BOM stripped. Blank (whitespace/BOM-only)
// files count as missing, matching scripts/status.mjs layer semantics.
function readNonBlankTextFile(file: string): FileRead<string> {
  try {
    const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "")
    if (text.trim().length === 0) return { ok: true, missing: true, value: undefined }
    return { ok: true, value: text }
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return { ok: true, missing: true, value: undefined }
    return { ok: false, error: errorMessage(error) }
  }
}

export function readTextFile(file: string): FileRead<string> {
  return readNonBlankTextFile(file)
}

export function readJsoncFile(file: string): FileRead<unknown> {
  const read = readNonBlankTextFile(file)
  if (!read.ok || read.missing) return read
  try {
    return { ok: true, value: parseJsonc(read.value ?? "") }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

export function fileSignature(file: string): string {
  try {
    // throwIfNoEntry avoids paying exception overhead on every missing layer probe.
    const st = statSync(file, { throwIfNoEntry: false })
    return st ? `${st.mtimeMs}:${st.size}` : "missing"
  } catch {
    return "missing"
  }
}

export function safeConfigPath(dir: string, relFile: string): string | null {
  const file = String(relFile ?? "").trim()
  if (!file || path.isAbsolute(file)) return null
  const normalized = file.replace(/\\/g, "/")
  if (normalized.split("/").includes("..")) return null
  return path.join(dir, normalized)
}

// True when `file` (resolved through symlinks) stays inside `dir` (resolved the
// same way). Missing paths count as contained so callers report them as missing;
// symlinks pointing outside the config directory are rejected before reading.
function isContainedRealPath(dir: string, file: string): boolean {
  try {
    const dirReal = realpathSync(dir)
    const fileReal = realpathSync(file)
    const relative = path.relative(dirReal, fileReal)
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
  } catch (error) {
    return errnoCode(error) === "ENOENT"
  }
}

function containedReader<T>(read: (file: string) => FileRead<T>): (file: string) => FileRead<T> {
  return (file) => {
    if (!isContainedRealPath(path.dirname(file), file)) {
      return { ok: false, error: "refusing to read a symlink that escapes the config directory" }
    }
    return read(file)
  }
}

type LayerName = "global" | "workspace"

interface SignatureCacheOptions<T> {
  globalFile: string
  workspaceFile: string
  read: (file: string) => FileRead<T>
  initial: T
  /** Builds the effective value from the two ok layers (missing layers are undefined). */
  combine: (globalValue: T | undefined, workspaceValue: T | undefined) => T
  audit: AuditFn
  auditEvent: string
  /** Extra fields identifying the failing layer; message/kept are added by the cache. */
  auditFields: (which: LayerName, file: string) => Record<string, unknown>
  onApplied?: (value: T) => void
}

// Generic mtime+size signature cache shared by config and rules:
// - re-reads only when either layer's stat signature changes (no TTL/watch)
// - keeps last-known-good on read/parse errors
// - audits each distinct error state once (signature + message dedupe)
function createSignatureCache<T>(opts: SignatureCacheOptions<T>): () => T {
  let signature = ""
  let value = opts.initial
  let lastErrorKey = ""
  return () => {
    const sig = `${fileSignature(opts.globalFile)}|${fileSignature(opts.workspaceFile)}`
    if (sig === signature) return value
    const globalRead = opts.read(opts.globalFile)
    const workspaceRead = opts.read(opts.workspaceFile)
    if (!globalRead.ok || !workspaceRead.ok) {
      const which: LayerName = !globalRead.ok ? "global" : "workspace"
      const file = which === "global" ? opts.globalFile : opts.workspaceFile
      const error = (which === "global" ? globalRead.error : workspaceRead.error) ?? "unknown error"
      const message = `${which}: ${error}`
      const errorKey = `${sig}\u0000${message}`
      if (errorKey !== lastErrorKey) {
        lastErrorKey = errorKey
        opts.audit(opts.auditEvent, { ...opts.auditFields(which, file), message, kept: "last-known-good" })
      }
      signature = sig
      return value
    }
    value = opts.combine(
      globalRead.missing ? undefined : globalRead.value,
      workspaceRead.missing ? undefined : workspaceRead.value,
    )
    lastErrorKey = ""
    signature = sig
    opts.onApplied?.(value)
    return value
  }
}

// Config/rules/override store with mtime+size signature caching (no TTL or
// watch: every read performs the same statSync probes as the original engine).
export function createConfigStore(opts: ConfigStoreOptions): ConfigStore {
  const { workspaceCfgDir, globalCfgDir, audit, onConfigApplied } = opts

  // ---- config: defaults <- global <- workspace (mtime+size signature) -------
  const readConfig = createSignatureCache<Config>({
    globalFile: path.join(globalCfgDir, "config.jsonc"),
    workspaceFile: path.join(workspaceCfgDir, "config.jsonc"),
    read: containedReader<Config>((file) => readJsoncFile(file) as FileRead<Config>),
    initial: structuredClone(DEFAULT_CONFIG),
    // Layered merge with monotonic protection: explicit global permission.guard/except/guardIgnore
    // cannot be weakened by the workspace layer (see mergeConfigLayers in core/config.ts).
    combine: (globalValue, workspaceValue) => mergeConfigLayers(globalValue, workspaceValue),
    audit,
    auditEvent: "config-error",
    auditFields: (which, file) => ({ [which]: file }),
    onApplied: onConfigApplied,
  })

  // ---- rules: workspace rules.md <- global rules.md <- built-in defaults -----
  const readRules = createSignatureCache<string>({
    globalFile: path.join(globalCfgDir, "rules.md"),
    workspaceFile: path.join(workspaceCfgDir, "rules.md"),
    read: containedReader(readTextFile),
    initial: DEFAULT_RULES_MD,
    combine: (globalValue, workspaceValue) => {
      const wsText = (workspaceValue ?? "").trim()
      if (wsText.length > 0) return wsText
      const glText = (globalValue ?? "").trim()
      return glText.length > 0 ? glText : DEFAULT_RULES_MD
    },
    audit,
    auditEvent: "rules-error",
    auditFields: () => ({}),
  })

  // ---- model presets / boost overrides (read fresh so edits hot-reload) -----
  // Bounded mtime+size cache: cached entries short-circuit before any realpath containment
  // check because their content was already verified contained when the sig was recorded
  // (returning a cached in-directory text never reads the new target). A symlinked target
  // or any change has a different signature ("unsafe" never matches a real "mtime:size").
  const OVERRIDE_CACHE_MAX = 64
  const overrideCache = new Map<string, { sig: string; text: string | null }>()
  const setOverrideCache = (file: string, entry: { sig: string; text: string | null }): void => {
    if (overrideCache.has(file)) {
      overrideCache.delete(file)
    } else if (overrideCache.size >= OVERRIDE_CACHE_MAX) {
      const oldest = overrideCache.keys().next().value
      if (oldest !== undefined) overrideCache.delete(oldest)
    }
    overrideCache.set(file, entry)
  }
  const readOverrideText = (relFile?: string): string | null => {
    if (!relFile || typeof relFile !== "string") return null
    for (const dir of [workspaceCfgDir, globalCfgDir]) {
      const file = safeConfigPath(dir, relFile)
      if (!file) continue
      const sig = fileSignature(file)
      const cached = overrideCache.get(file)
      if (cached && cached.sig === sig) {
        if (cached.text !== null) return cached.text
        continue
      }
      if (!isContainedRealPath(dir, file)) {
        setOverrideCache(file, { sig: "unsafe", text: null })
        continue
      }
      const read = readTextFile(file)
      const text = read.ok && !read.missing && read.value ? read.value.trim() || null : null
      setOverrideCache(file, { sig, text })
      if (text !== null) return text
    }
    return null
  }

  const readRulesFor = (preset: PresetRule | null): string => readOverrideText(preset?.rulesFile) ?? readRules()
  const readBoostFor = (preset: PresetRule | null): string =>
    readOverrideText(preset?.boostFile) ?? readOverrideText("boost.md") ?? DEFAULT_BOOST_MD

  return { readConfig, readRules, readRulesFor, readBoostFor }
}
