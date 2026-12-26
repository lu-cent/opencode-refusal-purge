import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createAuditWriter } from "./runtime/audit.ts"
import { createConfigStore, safeConfigPath } from "./runtime/config-store.ts"
import { DEFAULT_BOOST_MD, DEFAULT_CONFIG, DEFAULT_RULES_MD, mergeConfig } from "./lib.ts"

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-runtime-"))
}

function writeJson(file: string, value: unknown, bumpMs = 2000) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8")
  const t = new Date(Date.now() + bumpMs)
  fs.utimesSync(file, t, t)
}

function writeText(file: string, text: string, bumpMs = 2000) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, "utf8")
  const t = new Date(Date.now() + bumpMs)
  fs.utimesSync(file, t, t)
}

function readLines(file: string): any[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
}

test("audit writer appends JSON lines immediately and creates parent directories", () => {
  const root = makeTempDir()
  const file = path.join(root, "nested", "dir", "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("loaded", { version: "x" })
  writer.write("context", { sessionID: "s1" })
  const lines = readLines(file)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].event, "loaded")
  assert.equal(lines[0].version, "x")
  assert.equal(typeof lines[0].ts, "string")
  assert.equal(lines[1].event, "context")
  assert.equal(lines[1].sessionID, "s1")
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer does nothing when disabled", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => false, maxBytes: () => 4096 })
  writer.write("loaded", { version: "x" })
  assert.equal(fs.existsSync(file), false)
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer rotates to .1 when the next line would exceed maxBytes", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 160 })
  const pad = "x".repeat(60)
  for (let i = 1; i <= 5; i++) writer.write(`e${i}`, { pad })
  const rotated = file + ".1"
  assert.equal(fs.existsSync(rotated), true)
  const current = readLines(file)
  assert.deepEqual(current.map((l) => l.event), ["e5"])
  const lastLineBytes = Buffer.byteLength(fs.readFileSync(file, "utf8"))
  assert.ok(fs.statSync(file).size < 160 + lastLineBytes)
  const old = readLines(rotated)
  assert.deepEqual(old.map((l) => l.event), ["e4"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer adopts lines appended externally by another instance", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  let maxBytes = 1000
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => maxBytes })
  writer.write("e1")
  fs.appendFileSync(file, JSON.stringify({ ext: 1, pad: "y".repeat(100) }) + "\n", "utf8")
  writer.write("e2")
  assert.equal(fs.existsSync(file + ".1"), false)
  const events = readLines(file).map((l) => l.event ?? "ext")
  assert.deepEqual(events, ["e1", "ext", "e2"])

  // If internal size did not include the externally appended bytes, the next
  // write would fail to rotate at this threshold.
  maxBytes = fs.statSync(file).size + 10
  writer.write("e3", { pad: "z".repeat(20) })
  assert.equal(fs.existsSync(file + ".1"), true)
  assert.deepEqual(readLines(file).map((l) => l.event), ["e3"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer reopens when the file is rotated externally", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("e1")
  fs.renameSync(file, file + ".1")
  writer.write("e2")
  assert.deepEqual(readLines(file).map((l) => l.event), ["e2"])
  assert.deepEqual(readLines(file + ".1").map((l) => l.event), ["e1"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer recreates the file after external deletion", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("e1")
  fs.unlinkSync(file)
  writer.write("e3")
  assert.deepEqual(readLines(file).map((l) => l.event), ["e3"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer restarts from zero after external truncation", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("e1", { pad: "q".repeat(40) })
  fs.writeFileSync(file, "", "utf8")
  writer.write("e4")
  assert.deepEqual(readLines(file).map((l) => l.event), ["e4"])
  assert.ok(fs.statSync(file).size < 200)
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer swallows errors when the target path is a directory", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  fs.mkdirSync(file)
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  assert.doesNotThrow(() => writer.write("e1"))
  assert.doesNotThrow(() => writer.write("e2"))
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer close is idempotent and writes still work afterwards", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("e1")
  writer.close()
  assert.doesNotThrow(() => writer.close())
  writer.write("e2")
  assert.deepEqual(readLines(file).map((l) => l.event), ["e1", "e2"])
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

function makeStoreEnv() {
  const root = makeTempDir()
  const ws = path.join(root, "ws")
  const gl = path.join(root, "gl")
  const audits: any[] = []
  const applied: any[] = []
  const store = createConfigStore({
    workspaceCfgDir: ws,
    globalCfgDir: gl,
    audit: (event, fields) => audits.push({ event, ...(fields ?? {}) }),
    onConfigApplied: (cfg) => applied.push(cfg),
  })
  return { root, ws, gl, audits, applied, store }
}

test("config store layers global then workspace and resolves rules + overrides", () => {
  const { root, ws, gl, audits, applied, store } = makeStoreEnv()

  assert.deepEqual(store.readConfig(), mergeConfig(undefined))
  assert.equal(store.readRules(), DEFAULT_RULES_MD)
  assert.equal(store.readBoostFor(null), DEFAULT_BOOST_MD)
  assert.equal(applied.length, 1)
  store.readConfig()
  assert.equal(applied.length, 1)

  writeJson(path.join(gl, "config.jsonc"), { agents: ["review:*"], enabled: true, inject: { boost: false } }, 1000)
  writeJson(path.join(ws, "config.jsonc"), { agents: ["build"] }, 2000)
  const cfg = store.readConfig()
  assert.deepEqual(cfg.agents, ["build"])
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.inject.boost, false)
  assert.equal(applied.length, 2)
  assert.equal(audits.some((a) => a.event === "config-error"), false)

  writeText(path.join(gl, "rules.md"), "GLOBAL-RULES", 3000)
  assert.equal(store.readRules(), "GLOBAL-RULES")
  writeText(path.join(ws, "rules.md"), "WORKSPACE-RULES", 4000)
  assert.equal(store.readRules(), "WORKSPACE-RULES")

  writeText(path.join(gl, "presets", "deepseek.md"), "GLOBAL-OVERRIDE", 5000)
  writeText(path.join(ws, "presets", "deepseek.md"), "WORKSPACE-OVERRIDE", 6000)
  const preset = { match: "x", rulesFile: "presets/deepseek.md" }
  assert.equal(store.readRulesFor(preset), "WORKSPACE-OVERRIDE")
  fs.unlinkSync(path.join(ws, "presets", "deepseek.md"))
  assert.equal(store.readRulesFor(preset), "GLOBAL-OVERRIDE")
  assert.equal(store.readRulesFor(null), "WORKSPACE-RULES")

  writeText(path.join(ws, "boost.md"), "OVERRIDE-BOOST", 7000)
  assert.equal(store.readBoostFor(null), "OVERRIDE-BOOST")
  assert.equal(store.readBoostFor({ match: "x", boostFile: "presets/missing-boost.md" }), "OVERRIDE-BOOST")

  fs.rmSync(root, { recursive: true, force: true })
})

test("safeConfigPath rejects absolute and parent-relative paths", () => {
  const dir = path.join(os.tmpdir(), "refusal-purge-safe")
  assert.equal(safeConfigPath(dir, "../../etc/passwd"), null)
  assert.equal(safeConfigPath(dir, "presets/../../secret.md"), null)
  assert.equal(safeConfigPath(dir, "..\\secret.md"), null)
  assert.equal(safeConfigPath(dir, "/abs.ts"), null)
  assert.equal(safeConfigPath(dir, ""), null)
  assert.equal(safeConfigPath(dir, "presets/a.md"), path.join(dir, "presets", "a.md"))
})

test("config store hot-reloads on signature change and keeps last-known-good on parse errors", () => {
  const { root, ws, audits, applied, store } = makeStoreEnv()
  const cfgFile = path.join(ws, "config.jsonc")

  writeJson(cfgFile, { agents: ["build"], inject: { boost: false } }, 1000)
  assert.deepEqual(store.readConfig().agents, ["build"])
  assert.equal(store.readConfig().inject.boost, false)
  assert.equal(applied.length, 1)

  writeJson(cfgFile, { agents: ["plan"], inject: { boost: false } }, 5000)
  assert.deepEqual(store.readConfig().agents, ["plan"])
  assert.equal(applied.length, 2)

  writeText(cfgFile, "{ broken json", 9000)
  assert.deepEqual(store.readConfig().agents, ["plan"])
  assert.deepEqual(store.readConfig().agents, ["plan"])
  const errors = audits.filter((a) => a.event === "config-error")
  assert.equal(errors.length, 1)
  assert.equal(errors[0].kept, "last-known-good")
  assert.equal(errors[0].workspace, cfgFile)
  assert.equal(applied.length, 2)

  fs.rmSync(root, { recursive: true, force: true })
})
