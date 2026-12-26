import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { DEFAULT_BOOST_MD, DEFAULT_RULES_MD } from "../lib.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const statusScript = path.join(scriptDir, "status.mjs")

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-status-home-"))
}

function runStatusRaw(args, options = {}) {
  // Hermetic home: a real ~/.config/opencode/refusal-purge (global install) must not leak into these tests.
  const home = options.home ?? tempHome()
  const res = spawnSync(process.execPath, [statusScript, ...args], {
    encoding: "utf8",
    env: { ...process.env, USERPROFILE: home, HOME: home },
    cwd: options.cwd,
  })
  return { ...res, home }
}

function runStatus(args, options = {}) {
  const res = runStatusRaw([...args, "--json"], options)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  return JSON.parse(res.stdout)
}

function makeWorkspace(prefix = "refusal-purge-status-") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const cfgDir = path.join(root, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  return { root, cfgDir }
}

function writeConfig(cfgDir, value) {
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), JSON.stringify(value), "utf8")
}

test("status resolves model preset, effective variant, rule/boost bytes and audit summary", () => {
  const { root, cfgDir } = makeWorkspace()
  fs.mkdirSync(path.join(cfgDir, "presets"), { recursive: true })
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    inject: { enabled: true, boost: true },
    presets: [
      { match: "qoder-cn/dfmodel", rulesFile: "presets/deepseek.md", boostFile: "boost.md", variant: "max" },
    ],
  })
  const fullRules = "FULL-PRESET-RULES\n".repeat(20)
  fs.writeFileSync(path.join(cfgDir, "presets", "deepseek.md"), fullRules, "utf8")
  fs.writeFileSync(path.join(cfgDir, "boost.md"), "BOOST-BODY", "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "CUSTOM-SHORT-RULES", "utf8")
  fs.writeFileSync(
    path.join(cfgDir, "audit.log"),
    [
      JSON.stringify({ ts: "2026-12-24T00:00:00.000Z", event: "context", sessionID: "s1", agent: "build", preset: "qoder-cn/dfmodel", injected: true, boosted: true }),
      JSON.stringify({ ts: "2026-12-24T00:00:01.000Z", event: "model-variant", sessionID: "s1", variant: "max" }),
      JSON.stringify({ ts: "2026-12-24T00:00:02.000Z", event: "retry", sessionID: "s1", frame: "nudge" }),
      JSON.stringify({ ts: "2026-12-24T00:00:03.000Z", event: "model-fallback", sessionID: "s1", modelID: "qoder-cn/qmodel_latest" }),
    ].join("\n") + "\n",
    "utf8",
  )
  const report = runStatus(["--workspace", root, "--model", "magpie/qoder-cn/dfmodel"])
  assert.equal(report.preset?.match, "qoder-cn/dfmodel")
  assert.equal(report.effectiveVariant, "max")
  assert.equal(report.rules.source, "preset")
  assert.equal(report.rules.content, "custom")
  assert.equal(report.rules.contentIsBuiltin, false)
  assert.equal(report.rules.bytes, Buffer.byteLength(fullRules.trim(), "utf8"))
  assert.equal(report.boost.file, path.join(cfgDir, "boost.md"))
  assert.equal(report.boost.source, "preset")
  assert.equal(report.boost.content, "custom")
  assert.equal(report.boost.contentIsBuiltin, false)
  assert.equal(report.boost.bytes, Buffer.byteLength("BOOST-BODY", "utf8"))
  assert.equal(report.injectedBlock.rulesBytes > report.rules.bytes, true)
  assert.equal(report.injectedBlock.boostBytes > report.boost.bytes, true)
  assert.equal(report.injectedBlock.presets, 1)
  assert.equal(report.audit.status, "ok")
  assert.equal(report.audit.summary.contextInjected, 1)
  assert.equal(report.audit.summary.contextBoosted, 1)
  assert.equal(report.audit.summary.contextPresets["qoder-cn/dfmodel"], 1)
  assert.equal(report.audit.summary.modelVariants.max, 1)
  assert.equal(report.audit.summary.retriesByFrame.nudge, 1)
  assert.equal(report.audit.summary.modelFallbacks, 1)
  fs.rmSync(root, { recursive: true, force: true })
})

test("status distinguishes file source from builtin-equivalent content", () => {
  const { root, cfgDir } = makeWorkspace()
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), DEFAULT_RULES_MD + "\n", "utf8")
  const report = runStatus(["--workspace", root])
  assert.equal(report.preset, null)
  assert.equal(report.effectiveVariant, null)
  assert.equal(report.rules.source, "workspace")
  assert.equal(report.rules.content, "builtin-equivalent")
  assert.equal(report.rules.contentIsBuiltin, true)
  assert.equal(report.boost.source, "builtin")
  assert.equal(report.boost.content, "builtin")
  assert.equal(report.boost.contentIsBuiltin, true)
  assert.equal(report.injectedBlock.maxBlockBytes, 65536)
  assert.equal(report.config.effective.permission.guard, true)
  assert.equal(report.config.effective.permission.guardIgnore.includes("*.env.example"), true)
  fs.rmSync(root, { recursive: true, force: true })
})

test("boost builtin-equivalent compares against DEFAULT_BOOST_MD, not rules", () => {
  const { root, cfgDir } = makeWorkspace()
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), DEFAULT_RULES_MD, "utf8")
  fs.writeFileSync(path.join(cfgDir, "boost.md"), DEFAULT_BOOST_MD + "\n\n", "utf8")
  let report = runStatus(["--workspace", root])
  assert.equal(report.rules.content, "builtin-equivalent")
  assert.equal(report.rules.contentIsBuiltin, true)
  assert.equal(report.boost.source, "workspace")
  assert.equal(report.boost.content, "builtin-equivalent")
  assert.equal(report.boost.contentIsBuiltin, true)

  // Swapped content: each asset is compared against its own built-in text.
  fs.writeFileSync(path.join(cfgDir, "rules.md"), DEFAULT_BOOST_MD, "utf8")
  fs.writeFileSync(path.join(cfgDir, "boost.md"), DEFAULT_RULES_MD, "utf8")
  report = runStatus(["--workspace", root])
  assert.equal(report.rules.source, "workspace")
  assert.equal(report.rules.content, "custom")
  assert.equal(report.rules.contentIsBuiltin, false)
  assert.equal(report.boost.source, "workspace")
  assert.equal(report.boost.content, "custom")
  assert.equal(report.boost.contentIsBuiltin, false)

  // Preset-provided assets use the same per-asset builtin comparison.
  fs.mkdirSync(path.join(cfgDir, "presets"), { recursive: true })
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    presets: [{ match: "m/x", rulesFile: "presets/rules.md", boostFile: "presets/boost.md", variant: "max" }],
  })
  fs.writeFileSync(path.join(cfgDir, "presets", "rules.md"), DEFAULT_RULES_MD, "utf8")
  fs.writeFileSync(path.join(cfgDir, "presets", "boost.md"), DEFAULT_BOOST_MD, "utf8")
  report = runStatus(["--workspace", root, "--model", "m/x"])
  assert.equal(report.rules.source, "preset")
  assert.equal(report.rules.content, "builtin-equivalent")
  assert.equal(report.rules.contentIsBuiltin, true)
  assert.equal(report.boost.source, "preset")
  assert.equal(report.boost.content, "builtin-equivalent")
  assert.equal(report.boost.contentIsBuiltin, true)

  fs.writeFileSync(path.join(cfgDir, "presets", "boost.md"), DEFAULT_RULES_MD, "utf8")
  report = runStatus(["--workspace", root, "--model", "m/x"])
  assert.equal(report.rules.content, "builtin-equivalent")
  assert.equal(report.rules.contentIsBuiltin, true)
  assert.equal(report.boost.content, "custom")
  assert.equal(report.boost.contentIsBuiltin, false)
  fs.rmSync(root, { recursive: true, force: true })
})

test("missing preset files and unsafe preset paths fall back like config-store", () => {
  const { root, cfgDir } = makeWorkspace()
  fs.mkdirSync(path.join(cfgDir, "presets"), { recursive: true })
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    presets: [{ match: "m/x", rulesFile: "presets/missing.md", boostFile: "../escape.md", variant: "max" }],
  })
  // Files outside the config dir that a traversal path must never read.
  fs.writeFileSync(path.join(root, ".opencode", "escape.md"), "ESCAPED-BOOST", "utf8")
  fs.writeFileSync(path.join(root, "abs.md"), "ABS-RULES", "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "WS-RULES", "utf8")
  fs.writeFileSync(path.join(cfgDir, "boost.md"), "WS-BOOST", "utf8")

  let report = runStatus(["--workspace", root, "--model", "m/x"])
  assert.equal(report.preset?.rulesFile, "presets/missing.md")
  assert.equal(report.preset?.boostFile, "../escape.md")
  assert.equal(report.effectiveVariant, "max")
  assert.equal(report.rules.source, "workspace")
  assert.equal(report.rules.text, "WS-RULES")
  assert.equal(report.rules.file, path.join(cfgDir, "rules.md"))
  assert.equal(report.boost.source, "workspace")
  assert.equal(report.boost.text, "WS-BOOST")
  assert.equal(report.boost.file, path.join(cfgDir, "boost.md"))
  assert.equal(JSON.stringify(report).includes("ESCAPED-BOOST"), false)
  assert.ok(report.warnings.some((w) => /preset rulesFile not found/.test(w)), report.warnings.join("\n"))
  assert.ok(report.warnings.some((w) => /preset boostFile rejected \(unsafe path\)/.test(w)), report.warnings.join("\n"))

  // Without rules.md/boost.md the fallback reaches builtin defaults (engine readRules/readBoostFor).
  fs.rmSync(path.join(cfgDir, "rules.md"))
  fs.rmSync(path.join(cfgDir, "boost.md"))
  report = runStatus(["--workspace", root, "--model", "m/x"])
  assert.equal(report.rules.source, "builtin")
  assert.equal(report.rules.content, "builtin")
  assert.equal(report.rules.contentIsBuiltin, true)
  assert.equal(report.boost.source, "builtin")
  assert.equal(report.boost.content, "builtin")
  assert.equal(report.boost.contentIsBuiltin, true)

  // Absolute preset path is rejected too, and never read.
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    presets: [{ match: "m/x", rulesFile: path.join(root, "abs.md") }],
  })
  report = runStatus(["--workspace", root, "--model", "m/x"])
  assert.equal(report.rules.source, "builtin")
  assert.equal(JSON.stringify(report).includes("ABS-RULES"), false)
  assert.ok(report.warnings.some((w) => /preset rulesFile rejected \(unsafe path\)/.test(w)), report.warnings.join("\n"))

  // Text mode surfaces the same warnings.
  const text = runStatusRaw(["--workspace", root, "--model", "m/x"])
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /WARN: preset rulesFile rejected \(unsafe path\)/)
  fs.rmSync(root, { recursive: true, force: true })
})

test("preset override lookup and standard rules/boost fall back workspace -> global -> builtin", () => {
  const { root, cfgDir } = makeWorkspace()
  const home = tempHome()
  const glCfgDir = path.join(home, ".config", "opencode", "refusal-purge")
  fs.mkdirSync(path.join(glCfgDir, "presets"), { recursive: true })
  fs.writeFileSync(path.join(glCfgDir, "config.jsonc"), JSON.stringify({ inject: { boost: false } }), "utf8")
  fs.writeFileSync(path.join(glCfgDir, "rules.md"), "GLOBAL-RULES\n", "utf8")
  fs.writeFileSync(path.join(glCfgDir, "boost.md"), "GLOBAL-BOOST\n", "utf8")
  fs.writeFileSync(path.join(glCfgDir, "presets", "deepseek.md"), "GLOBAL-PRESET", "utf8")
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    inject: { position: "back" },
    presets: [{ match: "m/x", rulesFile: "presets/deepseek.md", boostFile: "presets/missing.md" }],
  })

  // config layering: global boost=false survives workspace merge; workspace position=back wins.
  let report = runStatus(["--workspace", root, "--model", "m/x"], { home })
  assert.equal(report.config.effective.inject.boost, false)
  assert.equal(report.config.effective.inject.position, "back")
  assert.equal(report.config.effective.enabled, true)
  // preset rulesFile comes from the global dir when absent in workspace (readOverrideText order).
  assert.equal(report.rules.source, "preset")
  assert.equal(report.rules.text, "GLOBAL-PRESET")
  assert.equal(report.rules.file, path.join(glCfgDir, "presets", "deepseek.md"))
  // missing preset boostFile falls back to boost.md in global.
  assert.equal(report.boost.source, "global")
  assert.equal(report.boost.text, "GLOBAL-BOOST")
  assert.equal(report.boost.file, path.join(glCfgDir, "boost.md"))

  // Workspace preset shadows global preset.
  fs.mkdirSync(path.join(cfgDir, "presets"), { recursive: true })
  fs.writeFileSync(path.join(cfgDir, "presets", "deepseek.md"), "WS-PRESET", "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "WS-RULES\n", "utf8")
  fs.writeFileSync(path.join(cfgDir, "boost.md"), "WS-BOOST\n", "utf8")
  report = runStatus(["--workspace", root, "--model", "m/x"], { home })
  assert.equal(report.rules.source, "preset")
  assert.equal(report.rules.text, "WS-PRESET")
  assert.equal(report.rules.file, path.join(cfgDir, "presets", "deepseek.md"))
  assert.equal(report.boost.source, "workspace")
  assert.equal(report.boost.text, "WS-BOOST")

  // No preset: rules/boost fall back to global then builtin.
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.rmSync(path.join(cfgDir, "rules.md"))
  fs.rmSync(path.join(cfgDir, "boost.md"))
  report = runStatus(["--workspace", root], { home })
  assert.equal(report.rules.source, "global")
  assert.equal(report.rules.text, "GLOBAL-RULES")
  assert.equal(report.boost.source, "global")
  assert.equal(report.boost.text, "GLOBAL-BOOST")

  fs.rmSync(path.join(glCfgDir, "rules.md"))
  fs.rmSync(path.join(glCfgDir, "boost.md"))
  report = runStatus(["--workspace", root], { home })
  assert.equal(report.rules.source, "builtin")
  assert.equal(report.boost.source, "builtin")
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

test("config parse errors keep defaults (last-known-good semantics) and blank config is missing", () => {
  const { root, cfgDir } = makeWorkspace()
  const home = tempHome()
  const glCfgDir = path.join(home, ".config", "opencode", "refusal-purge")
  fs.mkdirSync(glCfgDir, { recursive: true })
  fs.writeFileSync(path.join(glCfgDir, "config.jsonc"), "{ not json", "utf8")
  writeConfig(cfgDir, {
    enabled: false,
    agents: ["custom"],
    inject: { boost: false },
    permission: { guard: false },
  })

  let report = runStatus(["--workspace", root], { home })
  assert.equal(report.config.global.status, "error")
  assert.equal(report.config.workspace.status, "ok")
  assert.ok(report.config.global.error, "expected parse error message")
  // Engine readConfig ignores both layers when either fails; fresh startup = DEFAULT_CONFIG.
  assert.equal(report.config.effective.enabled, true)
  assert.deepEqual(report.config.effective.agents, ["build"])
  assert.equal(report.config.effective.inject.boost, true)
  assert.equal(report.config.effective.permission.guard, true)
  assert.ok(report.warnings.some((w) => /config error/.test(w) && /last-known-good/.test(w)), report.warnings.join("\n"))

  // Blank config.jsonc counts as missing in runtime/config-store (readJsoncFile), not an error.
  fs.rmSync(path.join(glCfgDir, "config.jsonc"))
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "   \n", "utf8")
  report = runStatus(["--workspace", root], { home })
  assert.equal(report.config.workspace.status, "missing")
  assert.equal(report.warnings.some((w) => /config error/.test(w)), false, report.warnings.join("\n"))
  assert.equal(report.config.effective.enabled, true)

  // Valid global config still applies when the workspace config is blank (missing).
  fs.writeFileSync(path.join(glCfgDir, "config.jsonc"), JSON.stringify({ inject: { boost: false } }), "utf8")
  report = runStatus(["--workspace", root], { home })
  assert.equal(report.config.global.status, "ok")
  assert.equal(report.config.workspace.status, "missing")
  assert.equal(report.config.effective.inject.boost, false)

  // Valid global config + broken workspace config still yields defaults (both layers ignored).
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "[broken", "utf8")
  report = runStatus(["--workspace", root], { home })
  assert.equal(report.config.global.status, "ok")
  assert.equal(report.config.workspace.status, "error")
  assert.equal(report.config.effective.inject.boost, true)

  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})

test("status CLI validates flag values and unknown options, and reports a missing workspace", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-status-cwd-"))
  const missingValue = runStatusRaw(["--workspace", "--json"], { cwd })
  assert.equal(missingValue.status, 2)
  assert.match(missingValue.stderr, /missing value for --workspace/)
  assert.equal(missingValue.stdout, "")
  assert.deepEqual(fs.readdirSync(cwd), [])

  const missingModel = runStatusRaw(["--model", "--json"], { cwd })
  assert.equal(missingModel.status, 2)
  assert.match(missingModel.stderr, /missing value for --model/)

  const unknown = runStatusRaw(["--bogus"], { cwd })
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /unknown option: --bogus/)

  const positional = runStatusRaw(["extra"], { cwd })
  assert.equal(positional.status, 2)
  assert.match(positional.stderr, /unexpected argument: extra/)

  const help = runStatusRaw(["--help"], { cwd })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage: node scripts\/status\.mjs/)

  const { root } = makeWorkspace()
  const eq = runStatus([`--workspace=${root}`], { cwd })
  assert.equal(eq.workspace, root)

  const gh = runStatusRaw(["--workspace", "sub", "--json"], { cwd })
  assert.equal(gh.status, 0, gh.stderr)
  const ghReport = JSON.parse(gh.stdout)
  assert.equal(ghReport.workspace, path.join(cwd, "sub"))
  assert.ok(ghReport.warnings.some((w) => /workspace directory not found/.test(w)), ghReport.warnings.join("\n"))

  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(cwd, { recursive: true, force: true })
})

test("preset selection handles globs, model variants and missing preset variants", () => {
  const { root, cfgDir } = makeWorkspace()
  fs.mkdirSync(path.join(cfgDir, "presets"), { recursive: true })
  fs.writeFileSync(path.join(cfgDir, "presets", "ds.md"), "DS-RULES", "utf8")
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    presets: [
      { match: "other/model", variant: "default" },
      { match: "magpie/qoder-cn/*", rulesFile: "presets/ds.md", variant: "max" },
      { match: "exact/model", variant: "default" },
      { match: "novar/model" },
    ],
  })

  let report = runStatus(["--workspace", root, "--model", "magpie/qoder-cn/dfmodel"])
  assert.equal(report.preset?.match, "magpie/qoder-cn/*")
  assert.equal(report.effectiveVariant, "max")
  assert.equal(report.rules.source, "preset")
  assert.equal(report.rules.text, "DS-RULES")

  report = runStatus(["--workspace", root, "--model", "magpie/qoder-cn/dfmodel#max"])
  assert.equal(report.preset?.match, "magpie/qoder-cn/*")
  assert.equal(report.effectiveVariant, "max")

  // Preset variant wins even when the CLI model has a different suffix.
  report = runStatus(["--workspace", root, "--model", "exact/model#max"])
  assert.equal(report.preset?.match, "exact/model")
  assert.equal(report.preset?.variant, "default")
  assert.equal(report.effectiveVariant, "default")

  report = runStatus(["--workspace", root, "--model", "novar/model"])
  assert.equal(report.preset?.match, "novar/model")
  assert.equal(report.preset?.variant, null)
  assert.equal(report.effectiveVariant, null)

  report = runStatus(["--workspace", root, "--model", "no/such-model"])
  assert.equal(report.preset, null)
  assert.equal(report.effectiveVariant, null)

  report = runStatus(["--workspace", root])
  assert.equal(report.model, null)
  assert.equal(report.preset, null)
  assert.equal(report.effectiveVariant, null)
  assert.equal(report.injectedBlock.presets, 4)
  fs.rmSync(root, { recursive: true, force: true })
})

test("audit summary counts invalid lines and redacts the last error", () => {
  const { root, cfgDir } = makeWorkspace()
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.writeFileSync(
    path.join(cfgDir, "audit.log"),
    [
      JSON.stringify({ ts: "2026-12-24T00:00:00.000Z", event: "loaded" }),
      "not-json",
      "null",
      "[]",
      "123",
      JSON.stringify({ ts: 12345, event: "custom-event" }),
      JSON.stringify({ ts: "2026-12-24T00:00:05.000Z", event: "error", where: "context", message: "Bearer abcdef123456 failed api_key=supersecret1234" }),
    ].join("\n") + "\n",
    "utf8",
  )
  const report = runStatus(["--workspace", root])
  assert.equal(report.audit.status, "ok")
  assert.equal(report.audit.lines, 7)
  assert.equal(report.audit.counts.invalid, 4)
  assert.equal(report.audit.counts.loaded, 1)
  assert.equal(report.audit.counts["custom-event"], 1)
  assert.equal(report.audit.errors, 1)
  assert.equal(report.audit.lastTs, "2026-12-24T00:00:05.000Z")
  assert.equal(report.audit.lastError.where, "context")
  assert.match(report.audit.lastError.message, /\*\*\*/)
  assert.equal(report.audit.lastError.message.includes("supersecret1234"), false)
  assert.equal(report.audit.lastError.message.includes("abcdef123456"), false)
  fs.rmSync(root, { recursive: true, force: true })
})
