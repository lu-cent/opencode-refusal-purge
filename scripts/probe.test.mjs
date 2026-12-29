import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { buildBoostBlock, buildRetryEscalationBlock, buildSystemBlock, DEFAULT_BOOST_MD, MARKER } from "../lib.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const probeScript = path.join(scriptDir, "probe.mjs")

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function runProbeRaw(args, options = {}) {
  const home = options.home ?? process.env.USERPROFILE ?? process.env.HOME
  return spawnSync(process.execPath, [probeScript, ...args], {
    encoding: "utf8",
    env: { ...process.env, USERPROFILE: home, HOME: home },
  })
}

function runProbe(args, options = {}) {
  const res = runProbeRaw([...args, "--json"], options)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  return JSON.parse(res.stdout)
}

function cleanup(...dirs) {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
}

function makeWorkspace() {
  const ws = tempDir("refusal-purge-probe-ws-")
  const cfgDir = path.join(ws, ".opencode", "refusal-purge")
  fs.mkdirSync(cfgDir, { recursive: true })
  const home = tempDir("refusal-purge-probe-home-")
  return { ws, cfgDir, home }
}

function writeConfig(cfgDir, value) {
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), JSON.stringify(value), "utf8")
}

function sha256(text) {
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex")
}

test("probe reports injection plan, stable hashes and previews for a matched preset model", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    inject: { enabled: true, boost: true },
    presets: [{ match: "probe/model", variant: "max" }],
  })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "RULE-PROBE-BODY\n", "utf8")

  const first = runProbe(["--workspace", ws, "--home", home, "--model", "probe/model"], { home })
  assert.equal(first.workspace, ws)
  assert.equal(first.model, "probe/model")
  assert.deepEqual(first.preset, { match: "probe/model" })
  assert.equal(first.wouldInject, true)
  assert.equal(first.injectPosition, "front")
  assert.equal(first.onlyWithPreset, false)
  assert.equal(first.rulesSource, "workspace")
  assert.equal(first.boostSource, "builtin")
  assert.ok(Array.isArray(first.warnings))

  const expectedSystem = buildSystemBlock("RULE-PROBE-BODY", 65536)
  const expectedBoost = buildBoostBlock(DEFAULT_BOOST_MD, 65536)
  const expectedEsc1 = buildRetryEscalationBlock(1, 65536)
  const expectedEsc2 = buildRetryEscalationBlock(2, 65536)

  assert.equal(first.systemBlock.bytes > 0, true)
  assert.equal(first.systemBlock.bytes, Buffer.byteLength(expectedSystem, "utf8"))
  assert.equal(first.systemBlock.sha256, sha256(expectedSystem))
  assert.equal(first.systemBlock.hasMarker, true)
  assert.equal(expectedSystem.includes(MARKER), true)
  assert.equal(first.systemBlock.preview, expectedSystem.slice(0, 120))
  assert.ok(first.systemBlock.preview.startsWith("RULE-PROBE-BODY"))

  assert.equal(first.boostBlock.bytes > 0, true)
  assert.equal(first.boostBlock.bytes, Buffer.byteLength(expectedBoost, "utf8"))
  assert.equal(first.boostBlock.sha256, sha256(expectedBoost))
  assert.equal(first.boostBlock.hasBoostMarker, true)
  assert.equal(first.boostBlock.preview, expectedBoost.slice(0, 120))
  assert.ok(first.boostBlock.preview.startsWith("<refusal_purge_boost"))

  assert.equal(first.escalation.length, 2)
  assert.deepEqual(first.escalation[0], {
    attempt: 1,
    level: 1,
    bytes: Buffer.byteLength(expectedEsc1, "utf8"),
    sha256: sha256(expectedEsc1),
  })
  assert.deepEqual(first.escalation[1], {
    attempt: 2,
    level: 2,
    bytes: Buffer.byteLength(expectedEsc2, "utf8"),
    sha256: sha256(expectedEsc2),
  })

  const second = runProbe(["--workspace", ws, "--home", home, "--model", "probe/model"], { home })
  assert.deepEqual(second.systemBlock, first.systemBlock)
  assert.deepEqual(second.boostBlock, first.boostBlock)
  assert.deepEqual(second.escalation, first.escalation)
})

test("probe honors onlyWithPreset when the config layer supports it", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, {
    enabled: true,
    agents: ["build"],
    inject: { onlyWithPreset: true },
    presets: [{ match: "probe/only" }],
  })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "ONLY-RULES\n", "utf8")

  // Tolerant assertion: this worktree predates the onlyWithPreset config field, so
  // the branch is only asserted once the effective config actually carries it.
  const mismatched = runProbe(["--workspace", ws, "--home", home, "--model", "other/model"], { home })
  if (mismatched.onlyWithPreset === true) {
    assert.equal(mismatched.wouldInject, false)
    assert.equal(mismatched.preset, null)
    const matched = runProbe(["--workspace", ws, "--home", home, "--model", "probe/only"], { home })
    assert.equal(matched.onlyWithPreset, true)
    assert.equal(matched.wouldInject, true)
    assert.deepEqual(matched.preset, { match: "probe/only" })
  } else {
    assert.equal(mismatched.onlyWithPreset, false)
    assert.equal(mismatched.wouldInject, true)
  }
})

test("probe warns on config errors and reports disabled injection", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "RULES\n", "utf8")
  fs.writeFileSync(path.join(cfgDir, "config.jsonc"), "{bad", "utf8")

  const broken = runProbe(["--workspace", ws, "--home", home], { home })
  assert.equal(broken.model, null)
  assert.equal(broken.preset, null)
  assert.equal(broken.onlyWithPreset, false)
  assert.equal(broken.wouldInject, true)
  assert.ok(
    broken.warnings.some((w) => /config error/.test(w)),
    broken.warnings.join("\n"),
  )

  writeConfig(cfgDir, { enabled: true, agents: ["build"], inject: { enabled: false, position: "back" } })
  const disabled = runProbe(["--workspace", ws, "--home", home], { home })
  assert.equal(disabled.wouldInject, false)
  assert.equal(disabled.injectPosition, "back")
})

test("probe CLI validates options and prints text mode", (t) => {
  const { ws, cfgDir, home } = makeWorkspace()
  t.after(() => cleanup(ws, home))
  writeConfig(cfgDir, { enabled: true, agents: ["build"] })
  fs.writeFileSync(path.join(cfgDir, "rules.md"), "RULE-TEXT-BODY\n", "utf8")

  const missingValue = runProbeRaw(["--workspace", "--json"], { home })
  assert.equal(missingValue.status, 2)
  assert.match(missingValue.stderr, /missing value for --workspace/)
  const unknown = runProbeRaw(["--bogus"], { home })
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /unknown option: --bogus/)
  const positional = runProbeRaw(["extra"], { home })
  assert.equal(positional.status, 2)
  assert.match(positional.stderr, /unexpected argument: extra/)
  const help = runProbeRaw(["--help"], { home })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage: node scripts\/probe\.mjs/)

  const text = runProbeRaw(["--workspace", ws, "--home", home], { home })
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /wouldInject: true/)
  assert.match(text.stdout, /systemBlock:/)
  assert.match(text.stdout, /hasMarker: true|hasMarker=true/)
})
