import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { DEFAULT_RULES_MD } from "../lib.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const statusScript = path.join(scriptDir, "status.mjs")

function runStatus(args) {
  // Hermetic home: a real ~/.config/opencode/refusal-purge (global install) must not leak into these tests.
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-status-home-"))
  const res = spawnSync(process.execPath, [statusScript, ...args, "--json"], {
    encoding: "utf8",
    env: { ...process.env, USERPROFILE: fakeHome, HOME: fakeHome },
  })
  assert.equal(res.status, 0, res.stderr || res.stdout)
  return JSON.parse(res.stdout)
}

test("status resolves model preset, effective variant, rule/boost bytes and audit summary", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-status-"))
  const cfgDir = path.join(root, ".opencode", "refusal-purge")
  fs.mkdirSync(path.join(cfgDir, "presets"), { recursive: true })
  fs.writeFileSync(
    path.join(cfgDir, "config.jsonc"),
    JSON.stringify({
      enabled: true,
      agents: ["build"],
      inject: { enabled: true, boost: true },
      presets: [
        { match: "qoder-cn/dfmodel", rulesFile: "presets/deepseek.md", boostFile: "boost.md", variant: "max" },
      ],
    }),
    "utf8",
  )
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
  assert.equal(report.rules.bytes, Buffer.byteLength(fullRules.trim(), "utf8"))
  assert.equal(report.boost.file, path.join(cfgDir, "boost.md"))
  assert.equal(report.boost.source, "preset")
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "refusal-purge-status-"))
  const cfgDir = path.join(root, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), JSON.stringify({ enabled: true, agents: ["build"] }), "utf8")
  fs.writeFileSync(path.join(cfgDir, "rules.md"), DEFAULT_RULES_MD + "\n", "utf8")
  const report = runStatus(["--workspace", root])
  assert.equal(report.preset, null)
  assert.equal(report.effectiveVariant, null)
  assert.equal(report.rules.source, "workspace")
  assert.equal(report.rules.content, "builtin-equivalent")
  assert.equal(report.boost.source, "builtin")
  assert.equal(report.boost.content, "builtin")
  assert.equal(report.injectedBlock.maxBlockBytes, 65536)
  assert.equal(report.config.effective.permission.guard, true)
  assert.equal(report.config.effective.permission.guardIgnore.includes("*.env.example"), true)
  fs.rmSync(root, { recursive: true, force: true })
})
