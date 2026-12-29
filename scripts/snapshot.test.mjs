import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createSnapshot, listSnapshots, restoreSnapshot, snapshotRoot } from "../runtime/snapshot.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const snapshotScript = path.join(scriptDir, "snapshot.mjs")

function sha256(text) {
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")
}

function tempDir(prefix = "refusal-purge-snapshot-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function runSnapshot(args, options = {}) {
  const home = options.home ?? process.env.USERPROFILE ?? process.env.HOME
  return spawnSync(process.execPath, [snapshotScript, ...args], {
    encoding: "utf8",
    env: { ...process.env, USERPROFILE: home, HOME: home },
  })
}

function setupWorkspace() {
  const ws = tempDir("refusal-purge-snap-ws-")
  const cfgDir = path.join(ws, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), '{"enabled":true}\n', "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "WS-RULES\n", "utf8")
  fs.writeFileSync(path.join(cfgDir, "boost.md"), "WS-BOOST\n", "utf8")
  const home = tempDir("refusal-purge-snap-home-")
  const glDir = path.join(home, ".config", "opencode", "refusal-purge")
  fs.mkdirSync(glDir, { recursive: true })
  fs.writeFileSync(path.join(glDir, "config.jsonc"), '{"inject":{"boost":false}}\n', "utf8")
  return { ws, cfgDir, home, glDir }
}

function cleanup(...dirs) {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
}

test("snapshot CLI create writes manifest and shards, lists, and restores workspace without touching global", (t) => {
  const { ws, cfgDir, home, glDir } = setupWorkspace()
  t.after(() => cleanup(ws, home))

  const created = runSnapshot(["create", "--workspace", ws, "--home", home, "--name", "base", "--json"], { home })
  assert.equal(created.status, 0, created.stderr || created.stdout)
  const out = JSON.parse(created.stdout)
  assert.match(out.id, /^\d{8}T\d{6}Z-base$/)
  assert.equal(out.dir, path.join(snapshotRoot(ws), out.id))
  assert.equal(out.files, 4)

  const manifest = JSON.parse(fs.readFileSync(path.join(out.dir, "manifest.json"), "utf8"))
  assert.deepEqual(manifest, out.manifest)
  assert.equal(manifest.version, 1)
  assert.equal(manifest.id, out.id)
  assert.equal(manifest.name, "base")
  assert.equal(manifest.workspace, path.resolve(ws))
  assert.match(manifest.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.deepEqual(
    manifest.files.map((f) => f.rel),
    ["workspace/config.jsonc", "workspace/rules.md", "workspace/boost.md", "global/config.jsonc"],
  )
  for (const entry of manifest.files) {
    const original = entry.source === "workspace" ? path.join(cfgDir, entry.relPath) : path.join(glDir, entry.relPath)
    const text = fs.readFileSync(original, "utf8")
    assert.equal(entry.rel, `${entry.source}/${entry.relPath}`)
    assert.equal(entry.sha256, sha256(text))
    assert.equal(entry.bytes, Buffer.byteLength(text, "utf8"))
    assert.equal(fs.readFileSync(path.join(out.dir, "files", entry.source, entry.relPath), "utf8"), text)
  }

  const listed = runSnapshot(["list", "--workspace", ws, "--home", home, "--json"], { home })
  assert.equal(listed.status, 0, listed.stderr)
  const listOut = JSON.parse(listed.stdout)
  assert.equal(listOut.snapshots.length, 1)
  assert.equal(listOut.snapshots[0].id, out.id)
  assert.equal(listOut.snapshots[0].files, 4)
  assert.equal(listOut.snapshots[0].name, "base")
  assert.equal(listOut.snapshots[0].createdAt, manifest.createdAt)

  // Break current configs, then restore workspace only: global config must stay untouched.
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "BROKEN-WS\n", "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "CHANGED-RULES\n", "utf8")
  fs.writeFileSync(path.join(glDir, "config.jsonc"), "BROKEN-HOME\n", "utf8")
  const restored = runSnapshot(["restore", "--workspace", ws, "--home", home, "--id", out.id, "--json"], { home })
  assert.equal(restored.status, 0, restored.stderr)
  assert.deepEqual(JSON.parse(restored.stdout).restored, [
    "workspace/config.jsonc",
    "workspace/rules.md",
    "workspace/boost.md",
  ])
  assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), '{"enabled":true}\n')
  assert.equal(fs.readFileSync(path.join(cfgDir, "rules.md"), "utf8"), "WS-RULES\n")
  assert.equal(fs.readFileSync(path.join(glDir, "config.jsonc"), "utf8"), "BROKEN-HOME\n")
  assert.deepEqual(
    fs.readdirSync(cfgDir).filter((name) => name.includes(".restore-")),
    [],
  )

  // --global restores the global shard too.
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "BROKEN-WS-2\n", "utf8")
  fs.writeFileSync(path.join(glDir, "config.jsonc"), "BROKEN-HOME-2\n", "utf8")
  const restoredGlobal = runSnapshot(
    ["restore", "--workspace", ws, "--home", home, "--id", out.id, "--global", "--json"],
    { home },
  )
  assert.equal(restoredGlobal.status, 0, restoredGlobal.stderr)
  assert.deepEqual(JSON.parse(restoredGlobal.stdout).restored, [
    "workspace/config.jsonc",
    "workspace/rules.md",
    "workspace/boost.md",
    "global/config.jsonc",
  ])
  assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), '{"enabled":true}\n')
  assert.equal(fs.readFileSync(path.join(glDir, "config.jsonc"), "utf8"), '{"inject":{"boost":false}}\n')
})

test("restore with --global does not restore global files when home equals the workspace", (t) => {
  const { ws, cfgDir, home, glDir } = setupWorkspace()
  t.after(() => cleanup(ws, home))
  const created = runSnapshot(["create", "--workspace", ws, "--home", home, "--json"], { home })
  assert.equal(created.status, 0, created.stderr)
  const out = JSON.parse(created.stdout)
  assert.equal(out.manifest.files.some((f) => f.source === "global"), true)

  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "BROKEN-WS\n", "utf8")
  fs.writeFileSync(path.join(glDir, "config.jsonc"), "BROKEN-HOME\n", "utf8")
  const restored = restoreSnapshot({ workspaceDir: ws, snapshotId: out.id, homeDir: ws, restoreGlobal: true })
  assert.deepEqual(restored.restored, ["workspace/config.jsonc", "workspace/rules.md", "workspace/boost.md"])
  assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), '{"enabled":true}\n')
  assert.equal(fs.readFileSync(path.join(glDir, "config.jsonc"), "utf8"), "BROKEN-HOME\n")
  // No global target was computed under <workspace>/.config.
  assert.equal(fs.existsSync(path.join(ws, ".config")), false)

  // A --home resolving to the same directory (trailing separator) is treated the same way.
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "BROKEN-WS-2\n", "utf8")
  const trailing = restoreSnapshot({
    workspaceDir: ws,
    snapshotId: out.id,
    homeDir: ws + path.sep,
    restoreGlobal: true,
  })
  assert.deepEqual(trailing.restored, ["workspace/config.jsonc", "workspace/rules.md", "workspace/boost.md"])
  assert.equal(fs.existsSync(path.join(ws, ".config")), false)
})

test("snapshot restore is atomic: a tampered shard fails before any target is written", (t) => {
  const { ws, cfgDir, home } = setupWorkspace()
  t.after(() => cleanup(ws, home))
  const created = runSnapshot(["create", "--workspace", ws, "--home", home, "--json"], { home })
  assert.equal(created.status, 0, created.stderr)
  const out = JSON.parse(created.stdout)

  // Tamper with the first stored shard in place (same byte length, different sha256)
  // and change every current target.
  const storedConfig = path.join(out.dir, "files", "workspace", "config.jsonc")
  fs.writeFileSync(storedConfig, fs.readFileSync(storedConfig, "utf8").replace("true", "truf"), "utf8")
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "CURRENT-CONFIG\n", "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "CURRENT-RULES\n", "utf8")
  fs.writeFileSync(path.join(cfgDir, "boost.md"), "CURRENT-BOOST\n", "utf8")

  const res = runSnapshot(["restore", "--workspace", ws, "--home", home, "--id", out.id], { home })
  assert.notEqual(res.status, 0)
  assert.equal(res.stdout, "")
  const lines = res.stderr.trim().split(/\r?\n/)
  assert.equal(lines.length, 1, res.stderr)
  assert.match(res.stderr, /^snapshot:/)
  assert.match(res.stderr, /sha256/)
  assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), "CURRENT-CONFIG\n")
  assert.equal(fs.readFileSync(path.join(cfgDir, "rules.md"), "utf8"), "CURRENT-RULES\n")
  assert.equal(fs.readFileSync(path.join(cfgDir, "boost.md"), "utf8"), "CURRENT-BOOST\n")
  assert.deepEqual(
    fs.readdirSync(cfgDir).filter((name) => name.includes(".restore-")),
    [],
  )

  // Missing shard also fails before writing anything.
  fs.rmSync(path.join(out.dir, "files", "workspace", "boost.md"))
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "STILL-CURRENT\n", "utf8")
  const missing = runSnapshot(["restore", "--workspace", ws, "--home", home, "--id", out.id], { home })
  assert.notEqual(missing.status, 0)
  assert.equal(missing.stderr.trim().split(/\r?\n/).length, 1)
  assert.equal(fs.readFileSync(path.join(cfgDir, "rules.md"), "utf8"), "STILL-CURRENT\n")
})

test("snapshot CLI rejects traversal and malformed ids without writing files", (t) => {
  const { ws, cfgDir, home } = setupWorkspace()
  t.after(() => cleanup(ws, home))
  const created = runSnapshot(["create", "--workspace", ws, "--home", home, "--json"], { home })
  assert.equal(created.status, 0, created.stderr)
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "KEEP-ME\n", "utf8")

  for (const badId of ["../evil", "a/b", "..", "bad id", "..\\evil"]) {
    const res = runSnapshot(["restore", "--workspace", ws, "--home", home, "--id", badId], { home })
    assert.ok(res.status === 1 || res.status === 2, `expected failure for ${badId}, got ${res.status}`)
    assert.equal(res.stdout, "")
    assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), "KEEP-ME\n")
  }
  assert.equal(fs.existsSync(path.join(ws, ".opencode", "evil")), false)

  const unknown = runSnapshot(["restore", "--workspace", ws, "--home", home, "--id", "20990101T000000Z-nope"], { home })
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /^snapshot:/)
  assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), "KEEP-ME\n")
})

test("snapshot CLI validates arguments and prints text output", (t) => {
  const { ws, home } = setupWorkspace()
  t.after(() => cleanup(ws, home))

  const noAction = runSnapshot([], { home })
  assert.equal(noAction.status, 2)
  assert.match(noAction.stderr, /Usage: node scripts\/snapshot\.mjs/)
  const badAction = runSnapshot(["bogus"], { home })
  assert.equal(badAction.status, 2)
  const unknownOpt = runSnapshot(["list", "--bogus"], { home })
  assert.equal(unknownOpt.status, 2)
  assert.match(unknownOpt.stderr, /unknown option: --bogus/)
  const missingValue = runSnapshot(["list", "--workspace"], { home })
  assert.equal(missingValue.status, 2)
  assert.match(missingValue.stderr, /missing value for --workspace/)
  const restoreNoId = runSnapshot(["restore", "--workspace", ws, "--home", home], { home })
  assert.equal(restoreNoId.status, 2)
  assert.match(restoreNoId.stderr, /missing --id/)
  const help = runSnapshot(["--help"], { home })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage: node scripts\/snapshot\.mjs/)

  const created = runSnapshot(["create", "--workspace", ws, "--home", home, "--name", "txt"], { home })
  assert.equal(created.status, 0, created.stderr)
  assert.match(created.stdout, /txt/)
  assert.match(created.stdout, /4 files/)

  const listed = runSnapshot(["list", "--workspace", ws, "--home", home], { home })
  assert.equal(listed.status, 0, listed.stderr)
  assert.match(listed.stdout, /txt/)
})

test("createSnapshot sanitizes names, resolves same-second collisions and lists newest first", (t) => {
  const ws = tempDir("refusal-purge-snap-api-")
  t.after(() => cleanup(ws))
  const cfgDir = path.join(ws, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  // Blank files are still collected.
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "   \n", "utf8")
  const fixed = new Date("2026-12-29T01:02:03.000Z")

  const first = createSnapshot({ workspaceDir: ws, name: "My Snap! v1..2", now: fixed })
  assert.equal(first.id, "20261229T010203Z-MySnapv1.2")
  assert.equal(first.manifest.name, "MySnapv1.2")
  assert.equal(first.manifest.createdAt, "2026-12-29T01:02:03.000Z")
  assert.equal(first.manifest.files.length, 1)
  assert.equal(first.manifest.files[0].rel, "workspace/rules.md")
  assert.equal(first.manifest.files[0].bytes, 4)
  assert.equal(first.manifest.files[0].sha256, sha256("   \n"))

  const second = createSnapshot({ workspaceDir: ws, name: "My Snap! v1..2", now: fixed })
  assert.equal(second.id, "20261229T010203Z-MySnapv1.2-2")
  const third = createSnapshot({ workspaceDir: ws, name: "My Snap! v1..2", now: fixed })
  assert.equal(third.id, "20261229T010203Z-MySnapv1.2-3")

  // Home equal to workspace never collects a global scope.
  const sameHome = createSnapshot({ workspaceDir: ws, homeDir: ws, now: new Date("2026-12-27T00:00:00.000Z") })
  assert.equal(sameHome.manifest.files.some((f) => f.source === "global"), false)

  // Newest createdAt first; ties broken by id descending.
  const listed = listSnapshots(ws)
  assert.deepEqual(
    listed.map((s) => s.id),
    [
      "20261229T010203Z-MySnapv1.2-3",
      "20261229T010203Z-MySnapv1.2-2",
      "20261229T010203Z-MySnapv1.2",
      sameHome.id,
    ],
  )
  assert.equal(listed[0].files, 1)
  assert.equal(listed[0].createdAt, "2026-12-29T01:02:03.000Z")
  assert.equal(listed[0].name, "MySnapv1.2")
  assert.deepEqual(listSnapshots(path.join(ws, "no-such-workspace")), [])
})

test("snapshot names with a 32nd-char dot keep a Windows-safe id and stay restorable", (t) => {
  const ws = tempDir("refusal-purge-snap-dotname-")
  const home = tempDir("refusal-purge-snap-dotname-home-")
  t.after(() => cleanup(ws, home))
  const cfgDir = path.join(ws, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), '{"enabled":true}\n', "utf8")

  // 32nd char of the sanitized name is "."; the slice must not leave a trailing dot in the id.
  const rawName = "a".repeat(31) + ".tail"
  const fixed = new Date("2026-12-29T02:03:04.000Z")
  const created = createSnapshot({ workspaceDir: ws, homeDir: home, name: rawName, now: fixed })
  const expectedSuffix = "a".repeat(31)
  assert.equal(created.id, `20261229T020304Z-${expectedSuffix}`)
  assert.equal(created.id.endsWith("."), false)
  assert.equal(created.manifest.name, expectedSuffix)
  assert.equal(fs.existsSync(created.dir), true)
  assert.equal(listSnapshots(ws).some((s) => s.id === created.id), true)

  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "BROKEN\n", "utf8")
  const restored = restoreSnapshot({ workspaceDir: ws, snapshotId: created.id, homeDir: home })
  assert.deepEqual(restored.restored, ["workspace/config.jsonc"])
  assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), '{"enabled":true}\n')
})

test("snapshot restore rejects a tampered manifest with a traversal path", (t) => {
  const { ws, cfgDir, home } = setupWorkspace()
  t.after(() => cleanup(ws, home))
  const created = runSnapshot(["create", "--workspace", ws, "--home", home, "--json"], { home })
  assert.equal(created.status, 0, created.stderr)
  const out = JSON.parse(created.stdout)
  const manifestPath = path.join(out.dir, "manifest.json")
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
  const victim = manifest.files.find((entry) => entry.rel === "workspace/config.jsonc")
  assert.ok(victim)
  victim.relPath = "../evil"
  victim.rel = "workspace/../evil"
  fs.writeFileSync(manifestPath, JSON.stringify(manifest), "utf8")

  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "CURRENT-CONFIG\n", "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "CURRENT-RULES\n", "utf8")
  const res = runSnapshot(["restore", "--workspace", ws, "--home", home, "--id", out.id], { home })
  assert.notEqual(res.status, 0)
  assert.equal(res.stdout, "")
  assert.equal(res.stderr.trim().split(/\r?\n/).length, 1)
  assert.match(res.stderr, /^snapshot:/)
  assert.match(res.stderr, /manifest/)
  assert.equal(fs.readFileSync(path.join(cfgDir, "config.jsonc"), "utf8"), "CURRENT-CONFIG\n")
  assert.equal(fs.readFileSync(path.join(cfgDir, "rules.md"), "utf8"), "CURRENT-RULES\n")
  assert.equal(fs.existsSync(path.join(ws, ".opencode", "refusal-purge", "evil")), false)
  assert.equal(fs.existsSync(path.join(ws, ".opencode", "evil")), false)
})

test("createSnapshot rejects symlinked source files and restore rejects a symlinked snapshot dir", (t) => {
  const ws = tempDir("refusal-purge-snap-symlink-")
  const home = tempDir("refusal-purge-snap-symlink-home-")
  t.after(() => cleanup(ws, home))
  const cfgDir = path.join(ws, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.writeFileSync(path.join(ws, "outside.md"), "OUTSIDE", "utf8")
  try {
    fs.symlinkSync(path.join(ws, "outside.md"), path.join(cfgDir, "rules.md"), "file")
  } catch (error) {
    t.skip(`symlinks unavailable on this platform: ${error?.code ?? error?.message ?? error}`)
    return
  }
  assert.throws(() => createSnapshot({ workspaceDir: ws }), /symbolic link/)

  fs.rmSync(path.join(cfgDir, "rules.md"))
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "REAL-RULES\n", "utf8")
  const snap = createSnapshot({ workspaceDir: ws })
  const linkedDir = path.join(snapshotRoot(ws), "linked")
  fs.symlinkSync(snap.dir, linkedDir, "dir")
  assert.throws(() => restoreSnapshot({ workspaceDir: ws, snapshotId: "linked" }), /symbolic link|symlink/i)

  // Intermediate symlink component between workspace and the scope dir is rejected on both
  // create and restore.
  const ws2 = tempDir("refusal-purge-snap-symlink-ws2-")
  t.after(() => cleanup(ws2))
  const cfgDir2 = path.join(ws2, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir2, { recursive: true })
  fs.writeFileSync(path.join(cfgDir2, "config.jsonc"), '{"enabled":true}\n', "utf8")
  const snap2 = createSnapshot({ workspaceDir: ws2 })
  const realOpencode = path.join(ws2, "real-opencode")
  fs.renameSync(path.join(ws2, ".opencode"), realOpencode)
  fs.symlinkSync(realOpencode, path.join(ws2, ".opencode"), "dir")
  fs.writeFileSync(path.join(realOpencode, "refusal-purge", "config.jsonc"), "CURRENT\n", "utf8")
  assert.throws(
    () => restoreSnapshot({ workspaceDir: ws2, snapshotId: snap2.id }),
    /symlinked path component/,
  )
  assert.throws(() => createSnapshot({ workspaceDir: ws2 }), /symlinked path component/)
  assert.equal(fs.readFileSync(path.join(realOpencode, "refusal-purge", "config.jsonc"), "utf8"), "CURRENT\n")

  // A symlinked snapshots root itself is refused on create too (nothing is written through it).
  const ws3 = tempDir("refusal-purge-snap-symlink-ws3-")
  const outsideSnaps = tempDir("refusal-purge-snap-symlink-outside-")
  t.after(() => cleanup(ws3, outsideSnaps))
  const cfgDir3 = path.join(ws3, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir3, { recursive: true })
  fs.writeFileSync(path.join(cfgDir3, "config.jsonc"), '{"enabled":true}\n', "utf8")
  fs.symlinkSync(outsideSnaps, path.join(cfgDir3, "snapshots"), "dir")
  assert.throws(() => createSnapshot({ workspaceDir: ws3 }), /snapshot root/)
  assert.deepEqual(fs.readdirSync(outsideSnaps), [])
})
