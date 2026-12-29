import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const doctorScript = path.join(scriptDir, "doctor.mjs")

const ALL_IDS = [
  "plugin-entry",
  "config-global",
  "config-workspace",
  "config-effective",
  "preset",
  "rules",
  "boost",
  "block-budget",
  "hooks",
  "audit",
  "snapshots",
  "host-version",
]

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function runDoctorRaw(args, options = {}) {
  const home = options.home ?? process.env.USERPROFILE ?? process.env.HOME
  return spawnSync(process.execPath, [doctorScript, ...args], {
    encoding: "utf8",
    env: { ...process.env, USERPROFILE: home, HOME: home },
  })
}

function runDoctor(args, options = {}) {
  const res = runDoctorRaw([...args, "--json"], options)
  let report
  try {
    report = JSON.parse(res.stdout)
  } catch {
    assert.fail(`doctor did not print JSON (status=${res.status}): ${res.stdout}\n${res.stderr}`)
  }
  return { res, report }
}

function byId(report) {
  return Object.fromEntries(report.checks.map((c) => [c.id, c]))
}

function cleanup(...dirs) {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
}

function makeWorkspace(options = {}) {
  const ws = tempDir("refusal-purge-doctor-ws-")
  const cfgDir = path.join(ws, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  if (options.plugin !== false) {
    const pluginDir = path.join(ws, ".opencode", "plugins", "refusal-purge")
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.writeFileSync(path.join(pluginDir, "index.ts"), "", "utf8")
  }
  const home = tempDir("refusal-purge-doctor-home-")
  return { ws, cfgDir, home }
}

function writeConfig(cfgDir, value) {
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), JSON.stringify(value), "utf8")
}

test("doctor reports all fixed checks and passes on a valid workspace", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  fs.writeFileSync(
    path.join(cfgDir, "config.jsonc"),
    '{\n  // jsonc comment\n  "enabled": true,\n  "agents": ["build"],\n  "permission": { "actions": ["*"] }\n}\n',
    "utf8",
  )
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "CUSTOM-DOCTOR-RULES\n", "utf8")

  const { res, report } = runDoctor(["--workspace", ws, "--home", home], { home })
  assert.equal(res.status, 0, res.stderr || res.stdout)
  assert.equal(report.workspace, ws)
  assert.equal(report.ok, true)
  assert.deepEqual(report.checks.map((c) => c.id), ALL_IDS)
  const checks = byId(report)
  for (const status of report.checks.map((c) => c.status)) {
    assert.ok(status === "pass" || status === "warn" || status === "fail", status)
  }
  assert.equal(report.summary.pass + report.summary.warn + report.summary.fail, report.checks.length)
  assert.equal(report.summary.fail, 0)
  assert.equal(report.summary.warn, 2)

  assert.equal(checks["plugin-entry"].status, "pass")
  assert.equal(checks["config-global"].status, "pass")
  assert.equal(checks["config-global"].detail, "missing")
  assert.equal(checks["config-workspace"].status, "pass")
  assert.equal(checks["config-effective"].status, "pass")
  assert.match(checks["config-effective"].detail, /enabled=true/)
  assert.match(checks["config-effective"].detail, /agents=build/)
  assert.match(checks["config-effective"].detail, /permission\.actions=\*/)
  assert.equal(checks.preset.status, "pass")
  assert.equal(checks.preset.detail, "not specified")
  assert.equal(checks.rules.status, "pass")
  assert.match(checks.rules.detail, /source=workspace/)
  assert.match(checks.rules.detail, /content=custom/)
  assert.equal(checks.boost.status, "pass")
  assert.match(checks.boost.detail, /source=builtin/)
  assert.equal(checks["block-budget"].status, "pass")
  assert.equal(checks.hooks.status, "warn")
  assert.equal(checks.hooks.detail, "no hooks telemetry (older plugin or not loaded)")
  assert.equal(checks.audit.status, "pass")
  assert.equal(checks.audit.detail, "no audit.log yet")
  assert.equal(checks.snapshots.status, "pass")
  assert.match(checks.snapshots.detail, /none/)
  assert.equal(checks["host-version"].status, "warn")
  assert.equal(checks["host-version"].detail, "unknown host version")
})

test("doctor fails on a broken workspace config and warns effective defaults", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "{bad", "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "RULES\n", "utf8")

  const { res, report } = runDoctor(["--workspace", ws, "--home", home], { home })
  assert.equal(res.status, 1)
  assert.equal(report.ok, false)
  const checks = byId(report)
  assert.equal(checks["config-global"].status, "pass")
  assert.equal(checks["config-workspace"].status, "fail")
  assert.match(checks["config-workspace"].detail, /error/)
  assert.equal(checks["config-effective"].status, "warn")
  assert.equal(
    checks["config-effective"].detail,
    "effective uses built-in defaults; running plugin keeps last-known-good",
  )
  assert.equal(report.summary.fail, report.checks.filter((c) => c.status === "fail").length)
  assert.ok(report.summary.fail >= 1)
})

test("doctor warns (exit 0) when the plugin entry is missing", (t) => {
  const { ws, cfgDir, home } = makeWorkspace({ plugin: false })
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "RULES\n", "utf8")

  const { res, report } = runDoctor(["--workspace", ws, "--home", home], { home })
  assert.equal(res.status, 0, res.stderr)
  assert.equal(report.ok, true)
  const entry = byId(report)["plugin-entry"]
  assert.equal(entry.status, "warn")
  assert.match(entry.detail, /missing/)
})

test("doctor warns when rules exceed inject.maxBlockBytes", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, { enabled: true, agents: ["build"], inject: { maxBlockBytes: 256 } })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "X".repeat(2000) + "\n", "utf8")

  const { res, report } = runDoctor(["--workspace", ws, "--home", home], { home })
  assert.equal(res.status, 0, res.stderr)
  const checks = byId(report)
  assert.equal(checks.rules.status, "pass")
  assert.equal(checks["block-budget"].status, "warn")
  assert.equal(checks["block-budget"].detail, "rules will be truncated")
})

test("doctor resolves --model presets and warns when no preset matches", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  fs.mkdirSync(path.join(cfgDir, "presets"), { recursive: true })
  fs.writeFileSync(path.join(cfgDir, "presets", "rules.md"), "PRESET-RULES\n", "utf8")
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    presets: [{ match: "m/x", rulesFile: "presets/rules.md" }],
  })

  const matched = runDoctor(["--workspace", ws, "--home", home, "--model", "m/x"], { home })
  assert.equal(matched.res.status, 0, matched.res.stderr)
  const matchedChecks = byId(matched.report)
  assert.equal(matchedChecks.preset.status, "pass")
  assert.match(matchedChecks.preset.detail, /m\/x/)
  assert.equal(matchedChecks.rules.status, "pass")
  assert.match(matchedChecks.rules.detail, /source=preset/)
  assert.match(matchedChecks.rules.detail, /content=custom/)

  const unmatched = runDoctor(["--workspace", ws, "--home", home, "--model", "no/match"], { home })
  assert.equal(unmatched.res.status, 0, unmatched.res.stderr)
  const unmatchedChecks = byId(unmatched.report)
  assert.equal(unmatchedChecks.preset.status, "warn")
  assert.equal(unmatchedChecks.preset.detail, "no preset matched")
})

test("doctor warns (exit 0) when the matched preset rulesFile/boostFile is missing or unsafe", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    presets: [{ match: "m/x", rulesFile: "presets/missing.md", boostFile: "../escape.md" }],
  })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "WS-RULES\n", "utf8")
  // File the unsafe preset path would reach if traversal were allowed.
  fs.writeFileSync(path.join(ws, ".opencode", "escape.md"), "ESCAPED", "utf8")

  const { res, report } = runDoctor(["--workspace", ws, "--home", home, "--model", "m/x"], { home })
  assert.equal(res.status, 0, res.stderr)
  assert.equal(report.ok, true)
  const checks = byId(report)
  assert.equal(checks.preset.status, "pass")
  assert.equal(checks.rules.status, "warn")
  assert.match(checks.rules.detail, /preset rulesFile not found/)
  assert.match(checks.rules.detail, /presets\/missing\.md/)
  assert.match(checks.rules.detail, /fallback source=workspace/)
  assert.equal(checks.boost.status, "warn")
  assert.match(checks.boost.detail, /preset boostFile rejected \(unsafe path\)/)
  assert.match(checks.boost.detail, /\.\.\/escape\.md/)
  assert.match(checks.boost.detail, /fallback source=builtin/)
  assert.equal(JSON.stringify(report).includes("ESCAPED"), false)
  assert.equal(report.summary.fail, 0)
})

test("doctor reads loaded telemetry, hook failures, audit errors and host version", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "RULES\n", "utf8")
  const auditFile = path.join(cfgDir, "audit.log")

  fs.writeFileSync(
    auditFile,
    [
      JSON.stringify({
        ts: "2026-12-29T00:00:00.000Z",
        event: "loaded",
        version: "2.6.1",
        hooks: { registered: ["context", "permission", "tool-guard"], failed: [] },
      }),
      JSON.stringify({ ts: "2026-12-29T00:00:01.000Z", event: "context", injected: true }),
    ].join("\n") + "\n",
    "utf8",
  )
  let { res, report } = runDoctor(["--workspace", ws, "--home", home], { home })
  assert.equal(res.status, 0, res.stderr)
  let checks = byId(report)
  assert.equal(checks.hooks.status, "pass")
  assert.match(checks.hooks.detail, /registered=3/)
  assert.equal(checks["host-version"].status, "pass")
  assert.match(checks["host-version"].detail, /2\.6\.1/)
  assert.equal(checks.audit.status, "pass")
  assert.match(checks.audit.detail, /lines=2/)
  assert.match(checks.audit.detail, /errors=0/)
  assert.match(checks.audit.detail, /lastTs=2026-12-29T00:00:01\.000Z/)

  // Older host, failed hook, error event.
  fs.writeFileSync(
    auditFile,
    [
      JSON.stringify({
        ts: "2026-12-29T00:00:00.000Z",
        event: "loaded",
        version: "2.5.0",
        hooks: { registered: ["context"], failed: [{ where: "http-response", message: "boom" }] },
      }),
      JSON.stringify({ ts: "2026-12-29T00:00:02.000Z", event: "error", where: "tool-guard", message: "kaput" }),
    ].join("\n") + "\n",
    "utf8",
  )
  ;({ res, report } = runDoctor(["--workspace", ws, "--home", home], { home }))
  assert.equal(res.status, 0, res.stderr)
  checks = byId(report)
  assert.equal(checks.hooks.status, "warn")
  assert.match(checks.hooks.detail, /http-response/)
  assert.match(checks.hooks.detail, /boom/)
  assert.equal(checks["host-version"].status, "warn")
  assert.match(checks["host-version"].detail, /2\.5\.0/)
  assert.equal(checks.audit.status, "warn")
  assert.match(checks.audit.detail, /kaput/)

  // Exact 2.6.0 boundary passes.
  fs.writeFileSync(
    auditFile,
    JSON.stringify({ ts: "2026-12-29T00:00:00.000Z", event: "loaded", version: "2.6.0", hooks: { registered: [], failed: [] } }) + "\n",
    "utf8",
  )
  ;({ res, report } = runDoctor(["--workspace", ws, "--home", home], { home }))
  assert.equal(res.status, 0, res.stderr)
  checks = byId(report)
  assert.equal(checks["host-version"].status, "pass")
  assert.match(checks["host-version"].detail, /2\.6\.0/)
})

test("doctor CLI validates options and supports text output", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "RULES\n", "utf8")

  const missingValue = runDoctorRaw(["--workspace", "--json"], { home })
  assert.equal(missingValue.status, 2)
  assert.match(missingValue.stderr, /missing value for --workspace/)
  const unknown = runDoctorRaw(["--bogus"], { home })
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /unknown option: --bogus/)
  const positional = runDoctorRaw(["extra"], { home })
  assert.equal(positional.status, 2)
  assert.match(positional.stderr, /unexpected argument: extra/)
  const help = runDoctorRaw(["--help"], { home })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage: node scripts\/doctor\.mjs/)

  const text = runDoctorRaw(["--workspace", ws, "--home", home], { home })
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /plugin-entry/)
  assert.match(text.stdout, /pass=|pass:/)
})
