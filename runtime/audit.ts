import { closeSync, fstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from "node:fs"
import type { Stats } from "node:fs"
import path from "node:path"

export interface AuditWriterOptions {
  file: string
  isEnabled: () => boolean
  maxBytes: () => number
}

export interface AuditWriter {
  write(event: string, fields?: Record<string, unknown>): void
  close(): void
}

// Hybrid audit writer: keeps a persistent append fd for fast writes but
// re-validates the path (stat + inode/size) on every write so external
// writers, hot-reload overlap, external rotation/deletion/truncation are
// noticed and reopened. Best-effort: a small stat→write race window remains
// (a concurrent external writer/rotator can still interleave between the
// statSync check and writeSync). Failures never throw.
export function createAuditWriter(opts: AuditWriterOptions): AuditWriter {
  const { file, isEnabled, maxBytes } = opts
  let fd: number | null = null
  let fdIno = 0
  let size = 0

  const closeFd = (): void => {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore close failures */
      }
      fd = null
    }
  }

  const openFresh = (): void => {
    fd = openSync(file, "a")
    const st = fstatSync(fd)
    fdIno = st.ino || 0
    size = st.size
  }

  const tryStat = (): Stats | null => {
    try {
      return statSync(file)
    } catch {
      return null
    }
  }

  const write = (event: string, fields: Record<string, unknown> = {}): void => {
    if (!isEnabled()) return
    try {
      const line = JSON.stringify({ ts: new Date().toISOString(), event, ...fields }) + "\n"
      const bytes = Buffer.byteLength(line, "utf8")
      const st = tryStat()
      if (!st) {
        closeFd()
        mkdirSync(path.dirname(file), { recursive: true })
        openFresh()
      } else if (fd === null) {
        openFresh()
      } else if ((st.ino && fdIno && st.ino !== fdIno) || st.size < size) {
        closeFd()
        openFresh()
      } else {
        size = st.size
      }
      if (size + bytes > maxBytes()) {
        closeFd()
        try {
          renameSync(file, file + ".1")
        } catch {
          /* rotation is best-effort */
        }
        openFresh()
      }
      writeSync(fd!, line)
      size += bytes
    } catch {
      closeFd()
    }
  }

  return { write, close: closeFd }
}
