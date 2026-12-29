// refusal-purge / config/rules/boost snapshot + atomic restore
//
// Snapshots live under <workspace>/.opencode/refusal-purge/snapshots/<id>/:
//   manifest.json                  { version: 1, id, name?, createdAt, workspace, files[] }
//   files/<source>/<relPath>       copied bytes for config.jsonc / rules.md / boost.md
//
// Restore validates every shard (manifest shape, stored file readability + sha256/bytes,
// target not a symlink) before writing any target, so a corrupt snapshot can never
// leave the config half-restored.

import { createHash } from "node:crypto"
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import type { Stats } from "node:fs"
import path from "node:path"

export interface SnapshotFileEntry {
  rel: string
  source: "workspace" | "global"
  relPath: string
  bytes: number
  sha256: string
}

export interface SnapshotManifest {
  version: 1
  id: string
  name?: string
  createdAt: string
  workspace: string
  files: SnapshotFileEntry[]
}

export interface SnapshotOptions {
  workspaceDir: string
  homeDir?: string
  name?: string
  now?: Date
}

const SNAPSHOT_FILES = ["config.jsonc", "rules.md", "boost.md"] as const
const ALLOWED_FILES = new Set<string>(SNAPSHOT_FILES)
const MAX_NAME_LENGTH = 32
const SHA256_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9._-]+$/
const MAX_ID_ATTEMPTS = 10000

function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex")
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function workspaceConfigDir(workspaceDir: string): string {
  return path.join(path.resolve(workspaceDir), ".opencode", "refusal-purge")
}

function globalConfigDir(homeDir: string): string {
  return path.join(path.resolve(homeDir), ".config", "opencode", "refusal-purge")
}

function samePath(a: string, b: string): boolean {
  return path.relative(path.resolve(a), path.resolve(b)) === ""
}

export function snapshotRoot(workspaceDir: string): string {
  return path.join(workspaceConfigDir(workspaceDir), "snapshots")
}

// Only [A-Za-z0-9._-] survives; runs of dots collapse and edge dots are trimmed so an
// adversarial --name can never produce an id that fails ID_RE or a Windows-unsafe dir.
// Trailing dots are trimmed again after the length slice: the 32nd char may be ".", and a
// directory name ending in "." loses the dot on Windows (listed id would not restore).
function sanitizeName(name: string | undefined): string {
  if (typeof name !== "string") return ""
  return name
    .replace(/[^A-Za-z0-9._-]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/\.+$/g, "")
}

function timestampId(now: Date): string {
  const iso = now.toISOString()
  return iso.slice(0, 19).replace(/[-:]/g, "") + "Z"
}

interface CollectedFile {
  entry: SnapshotFileEntry
  data: Buffer
}

function collectScope(scope: "workspace" | "global", configDir: string, out: CollectedFile[]): void {
  for (const relPath of SNAPSHOT_FILES) {
    const source = path.join(configDir, relPath)
    let st: Stats
    try {
      st = lstatSync(source)
    } catch (error) {
      if (errnoCode(error) === "ENOENT") continue
      throw new Error(`cannot stat snapshot source ${source}: ${errorMessage(error)}`)
    }
    if (st.isSymbolicLink()) throw new Error(`refusing to snapshot symbolic link: ${source}`)
    if (!st.isFile()) throw new Error(`refusing to snapshot non-regular file: ${source}`)
    const data = readFileSync(source)
    out.push({
      entry: {
        rel: `${scope}/${relPath}`,
        source: scope,
        relPath,
        bytes: data.length,
        sha256: sha256Hex(data),
      },
      data,
    })
  }
}

export function createSnapshot(opts: SnapshotOptions): { id: string; dir: string; manifest: SnapshotManifest } {
  if (typeof opts?.workspaceDir !== "string" || opts.workspaceDir.trim() === "") {
    throw new Error("workspaceDir is required")
  }
  const workspace = path.resolve(opts.workspaceDir)
  const root = snapshotRoot(workspace)
  // Mirror restore's symlink defenses: refuse a symlinked snapshots root or symlinked path
  // components between the workspace and the snapshot root before collecting or writing.
  assertNoSymlinkComponents(workspace, workspaceConfigDir(workspace), "snapshot")
  assertNotSymlink(lstatEntry(root), "snapshot root")
  const now = opts.now instanceof Date ? opts.now : new Date()
  const collected: CollectedFile[] = []
  collectScope("workspace", workspaceConfigDir(workspace), collected)
  if (typeof opts.homeDir === "string" && opts.homeDir.trim() !== "" && !samePath(opts.homeDir, workspace)) {
    collectScope("global", globalConfigDir(opts.homeDir), collected)
  }

  mkdirSync(root, { recursive: true })
  const baseName = sanitizeName(opts.name)
  const baseId = timestampId(now) + (baseName ? `-${baseName}` : "")
  let id = baseId
  let dir = path.join(root, id)
  for (let attempt = 2; ; attempt++) {
    try {
      mkdirSync(dir)
      break
    } catch (error) {
      if (errnoCode(error) !== "EEXIST" || attempt > MAX_ID_ATTEMPTS) throw error
      id = `${baseId}-${attempt}`
      dir = path.join(root, id)
    }
  }

  try {
    for (const item of collected) {
      const target = path.join(dir, "files", item.entry.source, item.entry.relPath)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, item.data)
    }
    const manifest: SnapshotManifest = {
      version: 1,
      id,
      ...(baseName ? { name: baseName } : {}),
      createdAt: now.toISOString(),
      workspace,
      files: collected.map((item) => item.entry),
    }
    writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8")
    return { id, dir, manifest }
  } catch (error) {
    // Avoid leaving a half-written snapshot that listSnapshots would treat as valid.
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore cleanup failures; the original error is more useful */
    }
    throw error
  }
}

export function listSnapshots(
  workspaceDir: string,
): Array<{ id: string; createdAt: string; name?: string; files: number }> {
  const root = snapshotRoot(workspaceDir)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return []
    throw error
  }
  const out: Array<{ id: string; createdAt: string; name?: string; files: number }> = []
  for (const dirent of entries) {
    if (!dirent.isDirectory() || dirent.isSymbolicLink()) continue
    const dir = path.join(root, dirent.name)
    let manifest: Partial<SnapshotManifest>
    try {
      const st = lstatSync(dir)
      if (st.isSymbolicLink() || !st.isDirectory()) continue
      manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as Partial<SnapshotManifest>
    } catch {
      continue
    }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) continue
    const item: { id: string; createdAt: string; name?: string; files: number } = {
      id: dirent.name,
      createdAt: typeof manifest.createdAt === "string" ? manifest.createdAt : "",
      files: Array.isArray(manifest.files) ? manifest.files.length : 0,
    }
    if (typeof manifest.name === "string" && manifest.name) item.name = manifest.name
    out.push(item)
  }
  out.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1
    if (a.id === b.id) return 0
    return a.id < b.id ? 1 : -1
  })
  return out
}

function lstatEntry(file: string): Stats | null {
  try {
    return lstatSync(file)
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null
    throw new Error(`cannot stat ${file}: ${errorMessage(error)}`)
  }
}

function parseManifest(raw: unknown, snapshotId: string): SnapshotManifest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("invalid snapshot manifest: not an object")
  }
  const rec = raw as Record<string, unknown>
  if (rec.version !== 1) throw new Error("invalid snapshot manifest: unsupported version")
  if (typeof rec.id !== "string" || rec.id !== snapshotId) throw new Error("invalid snapshot manifest: id mismatch")
  if (typeof rec.createdAt !== "string") throw new Error("invalid snapshot manifest: missing createdAt")
  if (typeof rec.workspace !== "string") throw new Error("invalid snapshot manifest: missing workspace")
  if (!Array.isArray(rec.files)) throw new Error("invalid snapshot manifest: files must be an array")
  const seen = new Set<string>()
  const files: SnapshotFileEntry[] = []
  for (const item of rec.files) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error("invalid snapshot manifest: bad file entry")
    }
    const entry = item as Record<string, unknown>
    const source = entry.source
    const relPath = entry.relPath
    const rel = entry.rel
    const sha256 = entry.sha256
    const bytes = entry.bytes
    if (source !== "workspace" && source !== "global") {
      throw new Error("invalid snapshot manifest: bad source")
    }
    if (typeof relPath !== "string" || !ALLOWED_FILES.has(relPath)) {
      throw new Error("invalid snapshot manifest: bad relPath")
    }
    if (rel !== `${source}/${relPath}`) throw new Error("invalid snapshot manifest: rel mismatch")
    if (seen.has(rel as string)) throw new Error("invalid snapshot manifest: duplicate entry")
    seen.add(rel as string)
    if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
      throw new Error("invalid snapshot manifest: bad sha256")
    }
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0) {
      throw new Error("invalid snapshot manifest: bad bytes")
    }
    files.push({ rel: rel as string, source, relPath, bytes, sha256 })
  }
  const manifest: SnapshotManifest = {
    version: 1,
    id: snapshotId,
    createdAt: rec.createdAt,
    workspace: rec.workspace,
    files,
  }
  if (typeof rec.name === "string" && rec.name) manifest.name = rec.name
  return manifest
}

function assertNotSymlink(stat: Stats | null, label: string): void {
  if (stat?.isSymbolicLink()) throw new Error(`refusing symlinked ${label}`)
}

// Rejects symlinks in any existing path component between the base directory (workspace or
// home) and the scope config dir (e.g. .opencode, .opencode/refusal-purge): a linked
// component would redirect reads/writes outside the workspace/home tree without the target
// file itself being a symlink. Missing components stop the walk (they are created on write).
function assertNoSymlinkComponents(baseDir: string, scopeDir: string, label = "restore"): void {
  const rel = path.relative(baseDir, scopeDir)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${label} config directory escapes base directory: ${scopeDir}`)
  }
  let current = baseDir
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part)
    const stat = lstatEntry(current)
    if (!stat) return
    if (stat.isSymbolicLink()) throw new Error(`refusing symlinked path component: ${current}`)
    if (!stat.isDirectory()) throw new Error(`${label} path component is not a directory: ${current}`)
  }
}

interface ValidatedShard {
  entry: SnapshotFileEntry
  data: Buffer
}

export function restoreSnapshot(opts: {
  workspaceDir: string
  snapshotId: string
  homeDir?: string
  restoreGlobal?: boolean
}): { restored: string[] } {
  const snapshotId = typeof opts?.snapshotId === "string" ? opts.snapshotId : ""
  if (!ID_RE.test(snapshotId) || snapshotId.includes("..")) {
    throw new Error(`invalid snapshot id: ${snapshotId}`)
  }
  const workspace = path.resolve(opts.workspaceDir)
  const root = snapshotRoot(workspace)
  const dir = path.join(root, snapshotId)
  const relToRoot = path.relative(root, dir)
  if (!relToRoot || relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
    throw new Error(`snapshot path escapes snapshot root: ${snapshotId}`)
  }
  assertNotSymlink(lstatEntry(root), "snapshot root")
  const dirStat = lstatEntry(dir)
  if (!dirStat) throw new Error(`snapshot not found: ${snapshotId}`)
  assertNotSymlink(dirStat, "snapshot directory")
  if (!dirStat.isDirectory()) throw new Error(`snapshot is not a directory: ${snapshotId}`)

  const manifestFile = path.join(dir, "manifest.json")
  const manifestStat = lstatEntry(manifestFile)
  if (!manifestStat) throw new Error(`snapshot manifest not found: ${snapshotId}`)
  assertNotSymlink(manifestStat, "snapshot manifest")
  if (!manifestStat.isFile()) throw new Error("snapshot manifest is not a regular file")
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(readFileSync(manifestFile, "utf8"))
  } catch (error) {
    throw new Error(`invalid snapshot manifest: ${errorMessage(error)}`)
  }
  const manifest = parseManifest(rawManifest, snapshotId)

  // Phase 1: validate every shard before touching any target.
  const filesDir = path.join(dir, "files")
  const shards: ValidatedShard[] = []
  for (const entry of manifest.files) {
    const sourceDir = path.join(filesDir, entry.source)
    assertNotSymlink(lstatEntry(filesDir), "snapshot files directory")
    assertNotSymlink(lstatEntry(sourceDir), `snapshot ${entry.source} directory`)
    const stored = path.join(sourceDir, entry.relPath)
    const storedStat = lstatEntry(stored)
    if (!storedStat) throw new Error(`snapshot file missing: ${entry.rel}`)
    assertNotSymlink(storedStat, `snapshot file: ${entry.rel}`)
    if (!storedStat.isFile()) throw new Error(`snapshot file is not a regular file: ${entry.rel}`)
    const data = readFileSync(stored)
    if (data.length !== entry.bytes) throw new Error(`snapshot file size mismatch: ${entry.rel}`)
    if (sha256Hex(data) !== entry.sha256) throw new Error(`snapshot file sha256 mismatch: ${entry.rel}`)
    shards.push({ entry, data })
  }

  interface RestorePlan {
    entry: SnapshotFileEntry
    data: Buffer
    target: string
  }
  // Mirrors createSnapshot: global files are restored only when explicitly requested AND the
  // resolved home directory differs from the workspace (home === workspace would target
  // <workspace>/.config/opencode/refusal-purge).
  const restoreGlobal =
    opts.restoreGlobal === true &&
    typeof opts.homeDir === "string" &&
    opts.homeDir.trim() !== "" &&
    !samePath(opts.homeDir, workspace)
  const wsDir = workspaceConfigDir(workspace)
  const glDir = restoreGlobal ? globalConfigDir(opts.homeDir as string) : null
  const checkedScopeDirs = new Set<string>()
  const plans: RestorePlan[] = []
  for (const shard of shards) {
    const { entry, data } = shard
    const scopeDir = entry.source === "workspace" ? wsDir : restoreGlobal && glDir ? glDir : null
    if (scopeDir === null) continue
    const target = path.join(scopeDir, entry.relPath)
    const relTarget = path.relative(scopeDir, target)
    if (!relTarget || relTarget.startsWith("..") || path.isAbsolute(relTarget)) {
      throw new Error(`restore target escapes config directory: ${entry.rel}`)
    }
    if (!checkedScopeDirs.has(scopeDir)) {
      const baseDir = entry.source === "workspace" ? workspace : path.resolve(opts.homeDir as string)
      assertNoSymlinkComponents(baseDir, scopeDir)
      checkedScopeDirs.add(scopeDir)
    }
    assertNotSymlink(lstatEntry(scopeDir), "config directory")
    const targetStat = lstatEntry(target)
    if (targetStat) {
      assertNotSymlink(targetStat, `restore target: ${entry.rel}`)
      if (!targetStat.isFile()) throw new Error(`restore target is not a regular file: ${entry.rel}`)
    }
    plans.push({ entry, data, target })
  }

  // Phase 2: all shards and targets verified; write via temp file + rename per target.
  const restored: string[] = []
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i]
    const targetDir = path.dirname(plan.target)
    mkdirSync(targetDir, { recursive: true })
    const temp = path.join(targetDir, `.restore-${process.pid}-${i}.tmp`)
    try {
      writeFileSync(temp, plan.data, { flag: "wx" })
      renameSync(temp, plan.target)
    } catch (error) {
      try {
        unlinkSync(temp)
      } catch {
        /* ignore cleanup failure */
      }
      throw new Error(`restore failed for ${plan.entry.rel}: ${errorMessage(error)}`)
    }
    restored.push(plan.entry.rel)
  }
  return { restored }
}
