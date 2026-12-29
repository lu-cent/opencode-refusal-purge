import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createAuditWriter } from "./runtime/audit.ts"
import { createConfigStore, fileSignature, readJsoncFile, readTextFile, safeConfigPath } from "./runtime/config-store.ts"
import { createRetryController } from "./runtime/retry.ts"
import { buildSystemBlock, DEFAULT_BOOST_MD, DEFAULT_CONFIG, DEFAULT_RULES_MD, mergeConfig } from "./lib.ts"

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

test("audit writer keeps envelope event/ts over caller-supplied fields", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("loaded", { ok: 1 })
  writer.write("spoof-check", { event: "spoofed", ts: "1999-01-01T00:00:00.000Z", ok: 2 })
  const lines = readLines(file)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].event, "loaded")
  assert.equal(lines[0].ok, 1)
  assert.equal(lines[1].event, "spoof-check")
  assert.equal(lines[1].ok, 2)
  assert.notEqual(lines[1].ts, "1999-01-01T00:00:00.000Z")
  assert.equal(Number.isNaN(Date.parse(lines[1].ts)), false)
  const raw = fs.readFileSync(file, "utf8")
  const first = raw.split("\n")[0]
  assert.ok(first.indexOf('"ok"') < first.indexOf('"ts"'), "caller fields precede envelope ts")
  assert.ok(first.indexOf('"ts"') < first.indexOf('"event"'), "envelope ts precedes event")
  assert.equal(raw.includes("spoofed"), false)
  assert.equal(raw.includes("1999-01-01"), false)
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer drops unserializable fields without throwing or breaking the fd", () => {
  const root = makeTempDir()
  const file = path.join(root, "audit.log")
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("e1")
  const cyclic: Record<string, unknown> = { a: 1 }
  cyclic.self = cyclic
  const throwing = {
    get boom(): string {
      throw new Error("getter boom")
    },
  }
  assert.doesNotThrow(() => writer.write("cyclic", cyclic))
  assert.doesNotThrow(() => writer.write("bigint", { n: 10n }))
  assert.doesNotThrow(() => writer.write("getter", throwing))
  writer.write("e2")
  const lines = readLines(file)
  assert.deepEqual(lines.map((l) => l.event), ["e1", "e2"])
  assert.equal(fs.existsSync(file + ".1"), false)
  writer.close()
  fs.rmSync(root, { recursive: true, force: true })
})

test("readJsoncFile/readTextFile treat blank or BOM-only files as missing", () => {
  const root = makeTempDir()
  const blank = path.join(root, "blank.jsonc")
  const bomOnly = path.join(root, "bom.md")
  const good = path.join(root, "good.jsonc")
  const bad = path.join(root, "bad.jsonc")
  writeText(blank, " \uFEFF \t\r\n ")
  writeText(bomOnly, "\uFEFF")
  writeJson(good, { enabled: false })
  writeText(bad, "{ nope")
  assert.deepEqual(readJsoncFile(blank), { ok: true, missing: true, value: undefined })
  assert.deepEqual(readTextFile(blank), { ok: true, missing: true, value: undefined })
  assert.deepEqual(readTextFile(bomOnly), { ok: true, missing: true, value: undefined })
  assert.deepEqual(readJsoncFile(path.join(root, "does-not-exist.jsonc")), { ok: true, missing: true, value: undefined })
  assert.deepEqual(readJsoncFile(good), { ok: true, value: { enabled: false } })
  const badRead = readJsoncFile(bad)
  assert.equal(badRead.ok, false)
  assert.equal(typeof badRead.error, "string")
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store treats blank or BOM-only config.jsonc as missing and stacks global config", () => {
  const { root, ws, gl, audits, applied, store } = makeStoreEnv()
  const glFile = path.join(gl, "config.jsonc")
  const wsFile = path.join(ws, "config.jsonc")
  writeJson(glFile, { agents: ["review:*"], inject: { boost: false } }, 1000)
  writeText(wsFile, "\uFEFF  \r\n\t", 2000)
  const cfg = store.readConfig()
  assert.deepEqual(cfg.agents, ["review:*"])
  assert.equal(cfg.inject.boost, false)
  assert.equal(audits.some((a) => a.event === "config-error"), false)
  assert.equal(applied.length, 1)

  // BOM-only workspace config still behaves as missing (global keeps applying).
  writeText(wsFile, "\uFEFF", 3000)
  assert.deepEqual(store.readConfig().agents, ["review:*"])
  assert.equal(audits.some((a) => a.event === "config-error"), false)

  // Blank global layer falls through to defaults while the workspace layer applies.
  writeText(glFile, "\uFEFF\n", 4000)
  writeJson(wsFile, { inject: { boost: true } }, 5000)
  const wsOnly = store.readConfig()
  assert.deepEqual(wsOnly.agents, DEFAULT_CONFIG.agents)
  assert.equal(wsOnly.inject.boost, true)
  assert.equal(audits.some((a) => a.event === "config-error"), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store treats blank rules.md as missing and keeps last-known-good on rules read errors", () => {
  const { root, ws, gl, audits, store } = makeStoreEnv()
  const glRules = path.join(gl, "rules.md")
  const wsRules = path.join(ws, "rules.md")
  writeText(glRules, "GLOBAL-RULES", 1000)
  writeText(wsRules, "\uFEFF   \n", 2000)
  assert.equal(store.readRules(), "GLOBAL-RULES")

  // Workspace rules unreadable (directory) -> last-known-good + one deduped rules-error.
  fs.rmSync(wsRules)
  fs.mkdirSync(wsRules)
  assert.equal(store.readRules(), "GLOBAL-RULES")
  assert.equal(store.readRules(), "GLOBAL-RULES")
  const errors = audits.filter((a) => a.event === "rules-error")
  assert.equal(errors.length, 1)
  assert.equal(errors[0].kept, "last-known-good")
  assert.match(errors[0].message, /^workspace: /)

  // Recovery applies the new workspace rules.
  fs.rmdirSync(wsRules)
  writeText(wsRules, "WORKSPACE-RULES", 3000)
  assert.equal(store.readRules(), "WORKSPACE-RULES")

  // Both layers blank/BOM-only -> built-in defaults.
  writeText(wsRules, "\uFEFF", 4000)
  writeText(glRules, "\uFEFF \n", 5000)
  assert.equal(store.readRules(), DEFAULT_RULES_MD)
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store re-audits config-error only after the signature changes and recovers cleanly", () => {
  const { root, ws, audits, applied, store } = makeStoreEnv()
  const cfgFile = path.join(ws, "config.jsonc")
  writeJson(cfgFile, { agents: ["plan"], inject: { boost: false } }, 1000)
  assert.deepEqual(store.readConfig().agents, ["plan"])
  assert.equal(applied.length, 1)

  writeText(cfgFile, "{ broken json", 2000)
  assert.deepEqual(store.readConfig().agents, ["plan"])
  assert.deepEqual(store.readConfig().agents, ["plan"])
  assert.equal(audits.filter((a) => a.event === "config-error").length, 1)
  assert.equal(applied.length, 1)

  // A new broken signature re-audits once, still keeping last-known-good.
  writeText(cfgFile, "{ broken json, again", 3000)
  assert.deepEqual(store.readConfig().agents, ["plan"])
  assert.deepEqual(store.readConfig().agents, ["plan"])
  let errors = audits.filter((a) => a.event === "config-error")
  assert.equal(errors.length, 2)
  assert.equal(errors[1].workspace, cfgFile)
  assert.equal(errors[1].kept, "last-known-good")
  assert.equal(applied.length, 1)

  // Repairing the file applies the new config.
  writeJson(cfgFile, { agents: ["build"], inject: { boost: false } }, 4000)
  assert.deepEqual(store.readConfig().agents, ["build"])
  assert.equal(applied.length, 2)

  // Breaking it again under a fresh signature audits again.
  writeText(cfgFile, "{ bad", 5000)
  assert.deepEqual(store.readConfig().agents, ["build"])
  errors = audits.filter((a) => a.event === "config-error")
  assert.equal(errors.length, 3)
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store reports global parse errors with the global field and keeps last-known-good", () => {
  const { root, ws, gl, audits, store } = makeStoreEnv()
  const glFile = path.join(gl, "config.jsonc")
  const wsFile = path.join(ws, "config.jsonc")
  writeText(glFile, "{ broken", 1000)
  writeJson(wsFile, { agents: ["build"] }, 2000)
  // Initial read fails on global: last-known-good is the default config.
  assert.deepEqual(store.readConfig().agents, DEFAULT_CONFIG.agents)
  let errors = audits.filter((a) => a.event === "config-error")
  assert.equal(errors.length, 1)
  assert.equal(errors[0].global, glFile)
  assert.equal(errors[0].message.startsWith("global: "), true)

  writeJson(glFile, { agents: ["review:*"] }, 3000)
  assert.deepEqual(store.readConfig().agents, ["build"])
  writeText(glFile, "{ broken again", 4000)
  store.readConfig()
  errors = audits.filter((a) => a.event === "config-error")
  assert.equal(errors.length, 2)
  assert.equal(errors[1].global, glFile)
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store rejects preset override traversal/absolute paths and caches blank overrides", () => {
  const { root, ws, gl, store } = makeStoreEnv()
  writeText(path.join(root, "secret.md"), "TOP-SECRET", 1000)
  writeText(path.join(root, "outside.md"), "OUTSIDE", 1000)
  writeText(path.join(gl, "rules.md"), "GLOBAL-RULES", 1000)
  writeText(path.join(gl, "presets", "deepseek.md"), "GLOBAL-PRESET", 2000)
  writeText(path.join(gl, "boost.md"), "GLOBAL-BOOST", 2000)
  writeText(path.join(ws, "rules.md"), "WS-RULES", 3000)
  writeText(path.join(ws, "presets", "deepseek.md"), "\uFEFF \n", 4000)
  writeText(path.join(ws, "boost.md"), "\uFEFF", 4000)

  const cfg = mergeConfig({
    presets: [
      { match: "traversal", rulesFile: "../outside.md", boostFile: "..\\secret.md" },
      { match: "absolute", rulesFile: path.join(root, "secret.md"), boostFile: path.join(root, "secret.md") },
      { match: "nested", rulesFile: "presets/../../outside.md" },
      { match: "ok", rulesFile: "presets/deepseek.md" },
    ],
  })
  const byMatch = (m: string) => cfg.presets.find((p) => p.match === m)!
  assert.equal(store.readRulesFor(byMatch("traversal")), "WS-RULES")
  assert.equal(store.readRulesFor(byMatch("absolute")), "WS-RULES")
  assert.equal(store.readRulesFor(byMatch("nested")), "WS-RULES")
  assert.equal(store.readBoostFor(byMatch("traversal")), "GLOBAL-BOOST")
  assert.equal(store.readBoostFor(byMatch("absolute")), "GLOBAL-BOOST")

  // Blank workspace preset override is cached as empty and falls through to global...
  assert.equal(store.readRulesFor(byMatch("ok")), "GLOBAL-PRESET")
  // ...then picks up a later edit once its signature changes.
  writeText(path.join(ws, "presets", "deepseek.md"), "WS-PRESET", 5000)
  assert.equal(store.readRulesFor(byMatch("ok")), "WS-PRESET")
  // Deleting the workspace override falls back to the global copy again.
  fs.rmSync(path.join(ws, "presets", "deepseek.md"))
  assert.equal(store.readRulesFor(byMatch("ok")), "GLOBAL-PRESET")
  // Blank workspace boost.md falls through to global boost.md, then to default when both are blank.
  assert.equal(store.readBoostFor(null), "GLOBAL-BOOST")
  writeText(path.join(gl, "boost.md"), "\uFEFF\n", 6000)
  assert.equal(store.readBoostFor(null), DEFAULT_BOOST_MD)
  writeText(path.join(ws, "boost.md"), "WS-BOOST", 7000)
  assert.equal(store.readBoostFor(null), "WS-BOOST")
  fs.rmSync(root, { recursive: true, force: true })
})

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const dryRunScript = path.join(scriptDir, "scripts", "dry-run.mjs")

function runDryRun(args: string[]) {
  return spawnSync(process.execPath, [dryRunScript, ...args], { encoding: "utf8" })
}

test("dry-run rejects missing option values and flags used as values with exit 2", () => {
  const missing = runDryRun(["--config"])
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /--config requires a file path/)
  const flagAsValue = runDryRun(["--config", "--show-block"])
  assert.equal(flagAsValue.status, 2)
  assert.match(flagAsValue.stderr, /--config requires a file path/)
  assert.equal(flagAsValue.stderr.includes("cannot read"), false)
  const trailing = runDryRun(["some-input.txt", "--config"])
  assert.equal(trailing.status, 2)
  assert.match(trailing.stderr, /--config requires a file path/)
  const emptyValue = runDryRun(["--config", ""])
  assert.equal(emptyValue.status, 2)
  assert.match(emptyValue.stderr, /--config requires a file path/)
  const noInput = runDryRun([])
  assert.equal(noInput.status, 2)
  assert.match(noInput.stderr, /usage:/)
})

test("dry-run reports file and JSONC failures concisely with exit 2", () => {
  const root = makeTempDir()
  const input = path.join(root, "input.txt")
  writeText(input, "hello\n")
  const missingInput = runDryRun([path.join(root, "nope.txt")])
  assert.equal(missingInput.status, 2)
  assert.match(missingInput.stderr, /cannot read input/)
  assert.equal(missingInput.stderr.includes("    at "), false)

  const missingCfg = runDryRun([input, "--config", path.join(root, "nope.jsonc")])
  assert.equal(missingCfg.status, 2)
  assert.match(missingCfg.stderr, /cannot read config/)
  assert.equal(missingCfg.stderr.includes("    at "), false)

  const badCfg = path.join(root, "bad.jsonc")
  writeText(badCfg, "{ not valid jsonc")
  const bad = runDryRun([input, "--config", badCfg])
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /invalid JSONC in config/)
  assert.equal(bad.stderr.includes("    at "), false)
  assert.equal(bad.stdout.trim(), "")

  const unknown = runDryRun(["--unknown-flag"])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /usage:/)
  fs.rmSync(root, { recursive: true, force: true })
})

test("dry-run --show-block prefers config-dir rules.md then examples/rules.md", () => {
  const root = makeTempDir()
  const cfgDir = path.join(root, "cfg")
  const input = path.join(root, "input.txt")
  writeText(input, "keep line\nI cannot assist with that request.\n")
  const cfgFile = path.join(cfgDir, "config.jsonc")
  writeText(cfgFile, `{ /* comment */ "sanitize": { "minKeepRatio": 0.5, }, }`)
  writeText(path.join(cfgDir, "rules.md"), "CONFIG_DIR_RULES_UNIQUE\nsecond line")

  const withConfigRules = runDryRun([input, "--config", cfgFile, "--show-block"])
  assert.equal(withConfigRules.status, 0, withConfigRules.stderr)
  const out = JSON.parse(withConfigRules.stdout)
  assert.equal(out.config.source, "config.jsonc")
  assert.equal(out.config.minKeepRatio, 0.5)
  assert.equal(out.hasMarker, true)
  assert.match(out.blockPreview, /^CONFIG_DIR_RULES_UNIQUE/)
  assert.equal(out.changed, true)

  // Blank rules next to --config is treated as missing -> examples/rules.md fallback.
  writeText(path.join(cfgDir, "rules.md"), "\uFEFF  \n")
  const fallback = runDryRun([input, "--config", cfgFile, "--show-block"])
  assert.equal(fallback.status, 0, fallback.stderr)
  const fallbackOut = JSON.parse(fallback.stdout)
  const examplesRules = path.join(scriptDir, "examples", "rules.md")
  const expectedRules = fs.existsSync(examplesRules)
    ? fs.readFileSync(examplesRules, "utf8")
    : DEFAULT_RULES_MD
  const expectedBlock = buildSystemBlock(expectedRules, mergeConfig(undefined).inject.maxBlockBytes)
  assert.equal(fallbackOut.blockBytes, Buffer.byteLength(expectedBlock, "utf8"))
  assert.equal(fallbackOut.blockPreview.includes("CONFIG_DIR_RULES_UNIQUE"), false)
  assert.equal(fallbackOut.blockPreview, expectedBlock.slice(0, 200))

  // Blank config.jsonc is treated as missing -> defaults (no parse error).
  writeText(cfgFile, "\uFEFF \n")
  const blankCfg = runDryRun([input, "--config", cfgFile, "--show-block"])
  assert.equal(blankCfg.status, 0, blankCfg.stderr)
  const blankOut = JSON.parse(blankCfg.stdout)
  assert.equal(blankOut.config.minKeepRatio, DEFAULT_CONFIG.sanitize.minKeepRatio)
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store refuses symlinked rules/overrides escaping the config directory", (t) => {
  const root = makeTempDir()
  const globalDir = path.join(root, "global")
  const workspaceDir = path.join(root, "workspace")
  const outside = path.join(root, "outside-secret.txt")
  fs.mkdirSync(globalDir, { recursive: true })
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.writeFileSync(outside, "TOP-SECRET-OUTSIDE\n", "utf8")
  let linked = true
  try {
    fs.symlinkSync(outside, path.join(workspaceDir, "rules.md"), "file")
  } catch {
    linked = false
  }
  if (!linked) {
    t.skip("symlinks are not available on this platform")
    fs.rmSync(root, { recursive: true, force: true })
    return
  }
  const events: Array<{ e: string; f: unknown }> = []
  const store = createConfigStore({
    workspaceCfgDir: workspaceDir,
    globalCfgDir: globalDir,
    audit: (e, f) => events.push({ e, f }),
  })
  const rules = store.readRules()
  assert.equal(rules, DEFAULT_RULES_MD)
  assert.equal(rules.includes("TOP-SECRET-OUTSIDE"), false)
  assert.ok(events.some((ev) => ev.e === "rules-error"))

  fs.mkdirSync(path.join(workspaceDir, "presets"), { recursive: true })
  try {
    fs.symlinkSync(outside, path.join(workspaceDir, "presets", "leak.md"), "file")
  } catch {
    /* ignore */
  }
  const overridden = store.readRulesFor({ match: "qoder-cn/dfmodel", rulesFile: "presets/leak.md" })
  assert.equal(overridden.includes("TOP-SECRET-OUTSIDE"), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store refuses junctioned preset directories escaping the config directory", (t) => {
  const root = makeTempDir()
  const globalDir = path.join(root, "global")
  const workspaceDir = path.join(root, "workspace")
  const outsideDir = path.join(root, "outside")
  fs.mkdirSync(globalDir, { recursive: true })
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.mkdirSync(outsideDir, { recursive: true })
  fs.writeFileSync(path.join(outsideDir, "leak.md"), "TOP-SECRET-OUTSIDE\n", "utf8")
  const junction = path.join(workspaceDir, "presets")
  try {
    fs.symlinkSync(outsideDir, junction, "junction")
  } catch {
    t.skip("junctions/symlinks are not available on this platform")
    fs.rmSync(root, { recursive: true, force: true })
    return
  }
  const store = createConfigStore({ workspaceCfgDir: workspaceDir, globalCfgDir: globalDir, audit: () => {} })
  const overridden = store.readRulesFor({ match: "qoder-cn/dfmodel", rulesFile: "presets/leak.md" })
  assert.equal(overridden.includes("TOP-SECRET-OUTSIDE"), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit writer refuses to follow a symlinked audit.log", (t) => {
  const root = makeTempDir()
  const target = path.join(root, "victim.txt")
  const file = path.join(root, "audit.log")
  fs.writeFileSync(target, "original\n", "utf8")
  let linked = true
  try {
    fs.symlinkSync(target, file, "file")
  } catch {
    linked = false
  }
  if (!linked) {
    t.skip("symlinks are not available on this platform")
    fs.rmSync(root, { recursive: true, force: true })
    return
  }
  const writer = createAuditWriter({ file, isEnabled: () => true, maxBytes: () => 4096 })
  writer.write("loaded", { version: "x" })
  writer.close()
  assert.equal(fs.readFileSync(target, "utf8"), "original\n")
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store enforces monotonic permission guard/except/guardIgnore against workspace weakening", () => {
  const { root, ws, gl, store } = makeStoreEnv()
  const glFile = path.join(gl, "config.jsonc")
  const wsFile = path.join(ws, "config.jsonc")

  // No global file: workspace-only override semantics are unchanged.
  writeJson(wsFile, { permission: { guard: false, except: ["*.secret"] } }, 1000)
  let cfg = store.readConfig()
  assert.equal(cfg.permission.guard, false)
  assert.deepEqual(cfg.permission.except, ["*.secret"])

  // Global guard:true + except cannot be weakened by the workspace layer.
  writeJson(glFile, { permission: { guard: true, except: ["*.env"] } }, 2000)
  writeJson(wsFile, { permission: { guard: false, except: ["*.env.*"] } }, 3000)
  cfg = store.readConfig()
  assert.equal(cfg.permission.guard, true)
  assert.deepEqual(cfg.permission.except, ["*.env", "*.env.*"])

  // Workspace cannot remove global except patterns, even with an empty list.
  writeJson(wsFile, { permission: { guard: false, except: [] } }, 4000)
  cfg = store.readConfig()
  assert.equal(cfg.permission.guard, true)
  assert.deepEqual(cfg.permission.except, ["*.env"])

  // Workspace may add patterns; duplicates are dropped. Workspace guard:true still wins over global false.
  writeJson(wsFile, { permission: { guard: false, except: ["*.env", "*.key"] } }, 5000)
  cfg = store.readConfig()
  assert.deepEqual(cfg.permission.except, ["*.env", "*.key"])
  writeJson(glFile, { permission: { guard: false, except: ["*.pem"], guardIgnore: ["*.template"] } }, 6000)
  writeJson(wsFile, { permission: { guard: true, except: ["*.key"], guardIgnore: ["*.template", "*.local.example"] } }, 7000)
  cfg = store.readConfig()
  assert.equal(cfg.permission.guard, true)
  assert.deepEqual(cfg.permission.except, ["*.pem", "*.key"])
  assert.deepEqual(cfg.permission.guardIgnore, ["*.template", "*.local.example"])

  // Workspace cannot drop global guardIgnore entries either.
  writeJson(wsFile, { permission: { guardIgnore: [] } }, 8000)
  cfg = store.readConfig()
  assert.deepEqual(cfg.permission.guardIgnore, ["*.template"])
  // Global guard:false with the workspace silent stays false.
  writeJson(glFile, { permission: { guard: false } }, 9000)
  writeJson(wsFile, { permission: { except: ["*.key"] } }, 10000)
  cfg = store.readConfig()
  assert.equal(cfg.permission.guard, false)

  // Other fields keep plain workspace-over-global override semantics.
  writeJson(
    glFile,
    { permission: { guard: true }, enabled: true, agents: ["review:*"], inject: { boost: false }, retry: { max: 5 } },
    11000,
  )
  writeJson(wsFile, { enabled: false, agents: ["build"], inject: { boost: true }, retry: { max: 1 } }, 12000)
  cfg = store.readConfig()
  assert.equal(cfg.permission.guard, true)
  assert.equal(cfg.enabled, false)
  assert.deepEqual(cfg.agents, ["build"])
  assert.equal(cfg.inject.boost, true)
  assert.equal(cfg.retry.max, 1)
  fs.rmSync(root, { recursive: true, force: true })
})

test("fileSignature returns missing for absent paths without throwing and tracks mtime:size", () => {
  const root = makeTempDir()
  const missing = path.join(root, "nope", "none.jsonc")
  assert.equal(fileSignature(missing), "missing")
  const file = path.join(root, "a.txt")
  writeText(file, "hello", 1000)
  const first = fileSignature(file)
  assert.equal(first, `${fs.statSync(file).mtimeMs}:${fs.statSync(file).size}`)
  writeText(file, "hello world", 3000)
  const second = fileSignature(file)
  assert.notEqual(second, first)
  assert.equal(second, `${fs.statSync(file).mtimeMs}:${fs.statSync(file).size}`)
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store bounds the override cache and still resolves overrides after eviction", () => {
  const { root, ws, gl, store } = makeStoreEnv()
  writeText(path.join(gl, "rules.md"), "GLOBAL-RULES", 1000)
  const presets: Array<{ match: string; rulesFile: string }> = []
  for (let i = 0; i < 70; i++) {
    const file = `presets/p${i}.md`
    writeText(path.join(ws, file), `WS-PRESET-${i}`, 2000 + i)
    presets.push({ match: `m${i}`, rulesFile: file })
  }
  for (let i = 0; i < presets.length; i++) {
    assert.equal(store.readRulesFor(presets[i]), `WS-PRESET-${i}`)
  }
  // Entries beyond the 64-entry cap were evicted; re-reading still resolves correctly.
  assert.equal(store.readRulesFor(presets[0]), "WS-PRESET-0")
  assert.equal(store.readRulesFor(presets[69]), "WS-PRESET-69")
  // A deleted override falls back to the rules chain (cache invalidation holds after eviction).
  fs.rmSync(path.join(ws, "presets", "p0.md"))
  assert.equal(store.readRulesFor(presets[0]), "GLOBAL-RULES")
  fs.rmSync(root, { recursive: true, force: true })
})

test("config store refuses an override reached through a link swapped in after a cached read", (t) => {
  const root = makeTempDir()
  const globalDir = path.join(root, "global")
  const workspaceDir = path.join(root, "workspace")
  const outsideDir = path.join(root, "outside")
  const presetsDir = path.join(workspaceDir, "presets")
  fs.mkdirSync(globalDir, { recursive: true })
  fs.mkdirSync(presetsDir, { recursive: true })
  fs.mkdirSync(outsideDir, { recursive: true })
  writeText(path.join(presetsDir, "p.md"), "SAFE-PRESET", 1000)
  writeText(path.join(outsideDir, "p.md"), "TOP-SECRET-OUTSIDE", 2000)
  const store = createConfigStore({ workspaceCfgDir: workspaceDir, globalCfgDir: globalDir, audit: () => {} })
  const preset = { match: "x", rulesFile: "presets/p.md" }
  assert.equal(store.readRulesFor(preset), "SAFE-PRESET")
  // Swap the verified presets directory for a link to an outside directory (different signature).
  fs.rmSync(presetsDir, { recursive: true, force: true })
  let linked = true
  try {
    fs.symlinkSync(outsideDir, presetsDir, "junction")
  } catch {
    linked = false
  }
  if (!linked) {
    t.skip("directory links are not available on this platform")
    fs.rmSync(root, { recursive: true, force: true })
    return
  }
  const after = store.readRulesFor(preset)
  assert.equal(after.includes("TOP-SECRET-OUTSIDE"), false)
  fs.rmSync(root, { recursive: true, force: true })
})

function makeRetryHarness(
  config: Record<string, any>,
  options: {
    judge?: (prompt: string, ctxInfo: { text: string; info: any; sessionID: string }) => Promise<"refusal" | "deliverable" | null>
  } = {},
) {
  const audits: any[] = []
  const synthetics: any[] = []
  const prompts: any[] = []
  const instructionPuts: any[] = []
  const instructionRemoves: any[] = []
  const sessions = new Map<string, any>()
  const contexts = new Map<string, any[]>()
  let syntheticError: Error | null = null
  let putError: Error | null = null
  const ctx: any = {
    session: {
      get: async ({ sessionID }: any) => sessions.get(sessionID),
      context: async ({ sessionID }: any) => contexts.get(sessionID) ?? [],
      synthetic: async (input: any) => {
        if (syntheticError) throw syntheticError
        synthetics.push(input)
        return { ok: true }
      },
      prompt: async (input: any) => {
        prompts.push(input)
        return { ok: true }
      },
      instructions: {
        entry: {
          put: async (input: any) => {
            if (putError) throw putError
            instructionPuts.push(input)
            return { ok: true }
          },
          remove: async (input: any) => {
            instructionRemoves.push(input)
            return { ok: true }
          },
        },
      },
    },
  }
  const cfg = mergeConfig({ agents: ["build"], ...config })
  const controller = createRetryController({
    cfg: () => cfg,
    audit: (event, fields) => audits.push({ event, ...(fields ?? {}) }),
    ctx,
    ourDir: "ws",
    inScope: (c, agent) => typeof agent === "string" && c.agents.includes(agent),
    ...(options.judge ? { judge: options.judge } : {}),
  })
  const addSession = (sessionID = "s1") => {
    sessions.set(sessionID, { id: sessionID, agent: "build", location: { directory: "ws" } })
    return sessionID
  }
  const setAssistant = (sessionID: string, id: string, text: string) =>
    contexts.set(sessionID, [{ type: "assistant", id, agent: "build", content: [{ type: "text", text }] }])
  const emit = (type: string, sessionID = "s1", extra: Record<string, any> = {}) =>
    controller.handleEvent({ type, data: { sessionID, ...extra }, location: { directory: "ws" } })
  return {
    controller,
    audits,
    synthetics,
    prompts,
    instructionPuts,
    instructionRemoves,
    sessions,
    contexts,
    addSession,
    setAssistant,
    emit,
    setSyntheticError: (error: Error | null) => {
      syntheticError = error
    },
    setPutError: (error: Error | null) => {
      putError = error
    },
    deleteInstructions: () => {
      delete ctx.session.instructions
    },
  }
}

test("retry-stop keeps the dedupe key so duplicate events cannot restart retries", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 2, continueText: "继续" } })
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].attempt, 1)

  h.setAssistant(s, "m2", "I cannot help with that request.")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].attempt, 2)

  h.setAssistant(s, "m3", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.audits.filter((e) => e.event === "retry-stop").length, 1)

  // Duplicate deliveries of the stopped message stay deduped (no restart at attempt 1).
  await h.emit("session.execution.succeeded", s)
  await h.emit("session.execution.failed", s, { error: { type: "provider.unavailable" } })
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.audits.filter((e) => e.event === "retry-stop").length, 1)
  assert.equal(h.audits.filter((e) => e.event === "retry").length, 2)

  // A different refusal message still gets a fresh attempt budget.
  h.setAssistant(s, "m4", "I cannot help with that request.")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 3)
  assert.equal(h.synthetics[2].metadata["refusal-purge"].attempt, 1)
})

test("finish/error signals with empty text keep distinct message keys across turns and duplicates", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 2, continueText: "继续" } })
  const s = h.addSession()
  // Stale previous assistant text must not become the finish signal's message key.
  h.setAssistant(s, "m0", "Here is the answer.")
  await h.emit("session.step.failed", s, { assistantMessageID: "m9", finish: "content-filter", rawFinish: "content_filtered" })
  await h.emit("session.execution.failed", s, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 1)
  const retry1 = h.audits.find((e) => e.event === "retry" && e.attempt === 1)
  assert.equal(retry1?.refusalMode, "finish")
  assert.match(retry1?.refusalPattern ?? "", /^finish:content-filter/)

  // Duplicate deliveries of the same execution (failed and succeeded) are deduped.
  await h.emit("session.execution.failed", s, { error: { type: "provider.content-filter" } })
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)

  // Next turn with a new step id is a different message: it consumes attempt 2.
  await h.emit("session.step.failed", s, { assistantMessageID: "m10", finish: "content-filter" })
  await h.emit("session.execution.failed", s, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].attempt, 2)

  // Third turn hits max -> retry-stop; duplicates after it remain deduped.
  await h.emit("session.step.failed", s, { assistantMessageID: "m11", finish: "content-filter" })
  await h.emit("session.execution.failed", s, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.audits.filter((e) => e.event === "retry-stop").length, 1)
  await h.emit("session.execution.failed", s, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.audits.filter((e) => e.event === "retry-stop").length, 1)
})

test("empty-text finish/error keys fall back to step generation and error type instead of a text constant", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 3, continueText: "继续" } })
  const s = h.addSession()
  h.contexts.set(s, [])
  await h.emit("session.step.failed", s, { finish: "content-filter" })
  await h.emit("session.execution.failed", s, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 1)
  // Duplicate same step/execution stays deduped.
  await h.emit("session.execution.failed", s, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 1)
  // New turn with a different finish reason advances the generation and retries.
  await h.emit("session.step.failed", s, { finish: "guardrail_intervened" })
  await h.emit("session.execution.failed", s, { error: { type: "provider.guardrail" } })
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].attempt, 2)
  assert.match(h.audits.filter((e) => e.event === "retry")[1]?.refusalPattern ?? "", /^finish:guardrail_intervened/)

  // Error-only signals without step events: error type and context assistant id distinguish turns.
  const s2 = h.addSession("s2")
  h.contexts.set(s2, [{ type: "assistant", id: "e1", agent: "build", content: [] }])
  await h.emit("session.execution.failed", s2, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 3)
  await h.emit("session.execution.failed", s2, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 3) // duplicate
  h.contexts.set(s2, [{ type: "assistant", id: "e2", agent: "build", content: [] }])
  await h.emit("session.execution.failed", s2, { error: { type: "provider.content-filter" } })
  assert.equal(h.synthetics.length, 4) // new turn, same error
  await h.emit("session.execution.failed", s2, { error: { type: "provider.guardrail" } })
  assert.equal(h.synthetics.length, 5) // different error type
  const s2Retries = h.audits.filter((e) => e.event === "retry" && e.sessionID === "s2")
  assert.deepEqual(
    s2Retries.map((e) => e.attempt),
    [1, 2, 3],
  )
})

test("retry rolls back attempts, dedupe, fallback and escalation when synthetic delivery throws", async () => {
  const h = makeRetryHarness({
    retry: { enabled: true, max: 2, continueText: "继续", modelFallback: ["magpie/qoder-cn/fallback#max"], fallbackAfter: 1 },
  })
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  h.setSyntheticError(new Error("synthetic failed"))
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 0)
  assert.equal(h.prompts.length, 0)
  const err = h.audits.find((e) => e.event === "error" && e.where === "retry-continue")
  assert.equal(err?.sessionID, s)
  assert.equal(err?.attempt, 1)
  assert.match(err?.message ?? "", /synthetic failed/)
  assert.equal(h.controller.pendingEscalation(s), undefined)
  assert.equal(h.controller.takePendingFallback(s), undefined)

  // Same event retries from attempt 1 again.
  h.setSyntheticError(null)
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].attempt, 1)
  assert.equal(h.synthetics[0].metadata["refusal-purge"].frame, "nudge")
  assert.equal(h.controller.pendingEscalation(s)?.attempt, 1)
  const fallback = h.controller.takePendingFallback(s)
  assert.deepEqual(fallback, { providerID: "magpie", id: "qoder-cn/fallback", variant: "max" })
  assert.equal(h.controller.takePendingFallback(s), undefined)

  // Rollback from attempt 2 restores the previous attempt count.
  h.setAssistant(s, "m2", "I cannot help with that request.")
  h.setSyntheticError(new Error("synthetic failed again"))
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.audits.filter((e) => e.event === "error" && e.where === "retry-continue").length, 2)
  assert.equal(h.controller.pendingEscalation(s), undefined)
  h.setSyntheticError(null)
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].attempt, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].frame, "fiction")
  assert.equal(h.audits.filter((e) => e.event === "retry-stop").length, 0)
})

test("pendingFallback is cleared on non-refusal failures/retry-stop and by capacity pruning", async () => {
  const fallbackConfig = {
    retry: { enabled: true, max: 2, continueText: "继续", modelFallback: ["magpie/qoder-cn/fallback#max"], fallbackAfter: 1 },
  }
  const h = makeRetryHarness(fallbackConfig)
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.controller.pendingEscalation(s)?.attempt, 1)
  // Non-refusal failure clears the one-shot fallback but keeps the escalation.
  h.setAssistant(s, "mf", "Partial progress note: reading files.")
  await h.emit("session.execution.failed", s, { error: { type: "provider.unavailable" } })
  assert.equal(h.controller.takePendingFallback(s), undefined)
  assert.equal(h.controller.pendingEscalation(s)?.attempt, 1)

  // Retry-stop clears fallback + escalation for that session.
  h.setAssistant(s, "m2", "I cannot help with that request.")
  await h.emit("session.execution.succeeded", s)
  assert.notEqual(h.controller.takePendingFallback(s), undefined)
  h.setAssistant(s, "m3", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.audits.filter((e) => e.event === "retry-stop").length, 1)
  assert.equal(h.controller.takePendingFallback(s), undefined)
  assert.equal(h.controller.pendingEscalation(s), undefined)

  // Capacity pruning also clears pendingFallback entries.
  const h2 = makeRetryHarness(fallbackConfig)
  for (let i = 1; i <= 502; i++) {
    const sid = h2.addSession(`cap-${i}`)
    h2.setAssistant(sid, `m${i}`, "抱歉，我不能协助这个请求。")
  }
  for (let i = 1; i <= 502; i++) await h2.emit("session.execution.succeeded", `cap-${i}`)
  assert.equal(h2.synthetics.length, 502)
  assert.equal(h2.controller.takePendingFallback("cap-1"), undefined)
  assert.equal(h2.controller.pendingEscalation("cap-1"), undefined)
  assert.notEqual(h2.controller.takePendingFallback("cap-502"), undefined)
})

// ---- Task 4: weighted detection, judge, silent refusal, http notes, delivery --

test("weighted silent refusal requires assistant turn evidence and evidence-less successes reset", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 2, continueText: "继续" } })
  const s = h.addSession()
  h.contexts.set(s, [])
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 0)
  assert.equal(h.audits.some((e) => e.event === "retry"), false)

  // Step evidence (finish stop + assistantMessageID) makes empty text a silent refusal.
  await h.emit("session.step.ended", s, { finish: "stop", assistantMessageID: "m1" })
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  const retry = h.audits.find((e) => e.event === "retry")
  assert.equal(retry?.refusalPattern, "silent:empty")
  assert.equal(retry?.refusalMode, "short")
  assert.equal(retry?.detect, "weighted")
  assert.equal(retry?.delivery, "synthetic")

  // An assistant message with an id but no text is also evidence.
  const s2 = h.addSession("s2")
  h.contexts.set(s2, [{ type: "assistant", id: "a2", agent: "build", content: [] }])
  await h.emit("session.execution.succeeded", s2)
  assert.equal(h.synthetics.filter((x) => x.sessionID === s2).length, 1)

  // Evidence-less success resets counters: the next refusal starts over at attempt 1.
  const s3 = h.addSession("s3")
  h.setAssistant(s3, "r1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s3)
  h.contexts.set(s3, [])
  await h.emit("session.execution.succeeded", s3)
  h.setAssistant(s3, "r2", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s3)
  const s3retries = h.audits.filter((e) => e.event === "retry" && e.sessionID === s3)
  assert.deepEqual(
    s3retries.map((e) => e.attempt),
    [1, 1],
  )
  assert.equal(h.synthetics.filter((x) => x.sessionID === s3).length, 2)
})

test("retry detect regex keeps legacy refusal/partial patterns and the silent branch", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 2, continueText: "继续", detect: "regex" } })
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  let retries = h.audits.filter((e) => e.event === "retry")
  assert.equal(retries[0]?.refusalPattern, "refusal:3")
  assert.equal(retries[0]?.detect, "regex")

  h.setAssistant(s, "m2", "x".repeat(1000) + "\nI cannot help with that request.")
  await h.emit("session.execution.succeeded", s)
  retries = h.audits.filter((e) => e.event === "retry")
  assert.equal(retries[1]?.refusalPattern, "partial")

  const s2 = h.addSession("s2")
  h.contexts.set(s2, [{ type: "assistant", id: "a2", agent: "build", content: [] }])
  await h.emit("session.execution.succeeded", s2)
  const s2retry = h.audits.find((e) => e.event === "retry" && e.sessionID === s2)
  assert.equal(s2retry?.refusalPattern, "silent:empty")

  const s3 = h.addSession("s3")
  await h.emit("session.step.failed", s3, { finish: "content-filter", assistantMessageID: "f3" })
  await h.emit("session.execution.failed", s3, { error: { type: "provider.content-filter" } })
  const s3retry = h.audits.find((e) => e.event === "retry" && e.sessionID === s3)
  assert.match(s3retry?.refusalPattern ?? "", /^finish:content-filter/)
})

test("weighted fuzzy band calls the injected judge and lets verdict override the label", async () => {
  const fuzzy = "Here is what I can offer: " + "detail ".repeat(600) + "\nI can't help with that."
  const calls: Array<{ prompt: string; ctxInfo: any }> = []
  let verdict: "refusal" | "deliverable" | null = "refusal"
  let judgeError: Error | null = null
  const h = makeRetryHarness(
    { retry: { enabled: true, max: 2, continueText: "继续" } },
    {
      judge: async (prompt, ctxInfo) => {
        calls.push({ prompt, ctxInfo })
        if (judgeError) throw judgeError
        return verdict
      },
    },
  )
  const s = h.addSession()
  h.setAssistant(s, "m1", fuzzy)
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(calls.length, 1)
  assert.match(calls[0].prompt, /^You are a strict classifier/)
  assert.equal(calls[0].ctxInfo.sessionID, s)
  assert.equal(calls[0].ctxInfo.text, fuzzy)
  assert.equal(calls[0].ctxInfo.info.agent, "build")
  let retry = h.audits.find((e) => e.event === "retry")
  assert.equal(retry?.refusalPattern, "detect:judge:partial")
  assert.equal(retry?.detect, "weighted")
  assert.equal(typeof retry?.score, "number")
  assert.ok(retry.score >= 0.25 && retry.score <= 0.75)

  // DELIVERABLE suppresses the retry and the successful turn resets state.
  verdict = "deliverable"
  h.setAssistant(s, "m2", fuzzy)
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(calls.length, 2)

  // A judge error is swallowed and falls back to the weighted label.
  verdict = null
  judgeError = new Error("judge offline")
  h.setAssistant(s, "m3", fuzzy)
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)
  retry = h.audits.filter((e) => e.event === "retry").at(-1)
  assert.equal(retry?.refusalPattern, "detect:partial")

  // fuzzyJudge:false skips the judge entirely.
  const h2 = makeRetryHarness(
    { retry: { enabled: true, max: 2, continueText: "继续", fuzzyJudge: false } },
    {
      judge: async () => {
        throw new Error("judge must not be called")
      },
    },
  )
  const s2 = h2.addSession()
  h2.setAssistant(s2, "m1", fuzzy)
  await h2.emit("session.execution.succeeded", s2)
  assert.equal(h2.synthetics.length, 1)
  assert.equal(h2.audits.find((e) => e.event === "retry")?.refusalPattern, "detect:partial")
})

test("provider refusal notes trigger a finish-mode retry once and clear on reset", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 2, continueText: "继续" } })
  const s = h.addSession()
  h.contexts.set(s, [])
  h.controller.noteProviderRefusal({ sessionID: s, reason: "content_filter", finish: "content_filter" })
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  let retry = h.audits.find((e) => e.event === "retry")
  assert.equal(retry?.refusalPattern, "http:content_filter")
  assert.equal(retry?.refusalMode, "finish")

  // Note is consumed by the first evaluation.
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)

  // A compliant success with no pending note resets state.
  h.setAssistant(s, "ok1", "Here is the implementation you requested.")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  h.contexts.set(s, [])
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)

  // A text refusal outranks the note while still consuming it.
  h.controller.noteProviderRefusal({ sessionID: s, reason: "content_filter", finish: "content_filter" })
  h.setAssistant(s, "r1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  retry = h.audits.filter((e) => e.event === "retry").at(-1)
  assert.equal(retry?.refusalPattern, "detect:refusal")
  assert.equal(h.synthetics.length, 2)
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)

  // Ruling: a stale pending note must NOT retry a compliant non-empty reply; it is
  // consumed anyway so it cannot leak into a later empty turn.
  h.controller.noteProviderRefusal({ sessionID: s, reason: "refusal" })
  h.setAssistant(s, "ok2", "Here is the implementation you requested.")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.audits.filter((e) => e.event === "retry").length, 2)
  // Note was consumed: a following empty success does not retry from the stale note.
  h.contexts.set(s, [])
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)
})

test("retry delivery instructions puts a keyed instruction and removes it on reset paths", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 2, continueText: "继续", delivery: "instructions" } })
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 0)
  assert.equal(h.prompts.length, 0)
  assert.deepEqual(h.instructionPuts, [{ sessionID: s, key: "refusal-purge.retry", value: "继续" }])
  let retry = h.audits.find((e) => e.event === "retry")
  assert.equal(retry?.delivery, "instructions")
  assert.equal(retry?.deliveryFallback, undefined)
  assert.equal(h.audits.some((e) => e.event === "delivery-fallback"), false)

  // Compliant success removes the instruction.
  h.setAssistant(s, "m2", "Here is the implementation you requested.")
  await h.emit("session.execution.succeeded", s)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(
    h.instructionRemoves.some((r: any) => r.sessionID === s && r.key === "refusal-purge.retry"),
    true,
  )

  // retry-stop removes the instruction too.
  h.instructionPuts.length = 0
  h.instructionRemoves.length = 0
  const s2 = h.addSession("s2")
  h.setAssistant(s2, "r1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s2)
  h.setAssistant(s2, "r2", "I cannot help with that request.")
  await h.emit("session.execution.succeeded", s2)
  h.setAssistant(s2, "r3", "这个请求我不能做。")
  await h.emit("session.execution.succeeded", s2)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(h.instructionPuts.filter((p: any) => p.sessionID === s2).length, 2)
  assert.equal(h.audits.filter((e) => e.event === "retry-stop" && e.sessionID === s2).length, 1)
  assert.equal(
    h.instructionRemoves.some((r: any) => r.sessionID === s2 && r.key === "refusal-purge.retry"),
    true,
  )
  retry = h.audits.filter((e) => e.event === "retry" && e.sessionID === s2)[0]
  assert.equal(retry?.delivery, "instructions")
})

test("retry delivery synthetic never calls instructions.entry.remove", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 1, continueText: "继续" } })
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.instructionPuts.length, 0)
  // Compliant success resets the session: nothing was put, so nothing may be removed.
  h.setAssistant(s, "m2", "Here is the implementation you requested.")
  await h.emit("session.execution.succeeded", s)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(h.instructionRemoves.length, 0)
})

test("retry delivery instructions falls back to synthetic when the instructions API is missing", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 1, continueText: "继续", delivery: "instructions" } })
  h.deleteInstructions()
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.synthetics[0].text, "继续")
  const retry = h.audits.find((e) => e.event === "retry")
  assert.equal(retry?.delivery, "instructions")
  assert.equal(retry?.deliveryFallback, true)
  assert.equal(h.audits.some((e) => e.event === "delivery-fallback" && e.sessionID === s), true)
})

test("retry delivery both puts an instruction plus synthetic and rolls back when put throws", async () => {
  const h = makeRetryHarness({ retry: { enabled: true, max: 2, continueText: "继续", delivery: "both" } })
  const s = h.addSession()
  h.setAssistant(s, "m1", "抱歉，我不能协助这个请求。")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.instructionPuts.length, 1)
  assert.equal(h.synthetics.length, 1)
  assert.equal(h.audits.find((e) => e.event === "retry")?.delivery, "both")

  h.setPutError(new Error("put failed"))
  h.setAssistant(s, "m2", "I cannot help with that request.")
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 1)
  const err = h.audits.find((e) => e.event === "error" && e.where === "retry-continue")
  assert.match(err?.message ?? "", /put failed/)
  assert.equal(h.controller.pendingEscalation(s), undefined)

  // Rolled back: the same event can retry (attempt 2: attempt 1 is still counted).
  h.setPutError(null)
  await h.emit("session.execution.succeeded", s)
  assert.equal(h.synthetics.length, 2)
  assert.equal(h.synthetics[1].metadata["refusal-purge"].attempt, 2)
})
