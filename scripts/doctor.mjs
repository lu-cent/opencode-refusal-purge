#!/usr/bin/env node
// Layered self-check for refusal-purge: plugin entry, config layers, preset/rules/boost
// resolution, block budget, audit telemetry, snapshots and host version.
// Usage: node scripts/doctor.mjs [--workspace <dir>] [--model <provider/model>] [--home <dir>] [--json]
//
// Exits 1 when any check fails, 0 otherwise (warnings do not fail).

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildSystemBlock,
  DEFAULT_BOOST_MD,
  DEFAULT_RULES_MD,
  mergeConfigLayers,
  parseJsonc,
  redactSecrets,
  selectPreset,
} from "../lib.ts"
import { safeConfigPath } from "../runtime/config-store.ts"
import { listSnapshots } from "../runtime/snapshot.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const USAGE = "Usage: node scripts/doctor.mjs [--workspace <dir>] [--model <provider/model>] [--home <dir>] [--json]"
const argv = process.argv.slice(2)

function argError(message) {
  console.error("doctor: " + message)
  console.error(USAGE)
  process.exit(2)
}

let workspaceArg = ""
let modelArg = ""
let homeArg = ""
let asJson = false
let showHelp = false
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === "--json") {
    asJson = true
  } else if (arg === "--help" || arg === "-h") {
    showHelp = true
  } else if (arg === "--workspace" || arg === "--model" || arg === "--home") {
    const value = argv[i + 1]
    if (value === undefined || value === "" || value.startsWith("--")) argError(`missing value for ${arg}`)
    i++
    if (arg === "--workspace") workspaceArg = value
    else if (arg === "--model") modelArg = value
    else homeArg = value
  } else if (arg.startsWith("--workspace=")) {
    workspaceArg = arg.slice("--workspace=".length)
    if (!workspaceArg) argError("missing value for --workspace")
  } else if (arg.startsWith("--model=")) {
    modelArg = arg.slice("--model=".length)
    if (!modelArg) argError("missing value for --model")
  } else if (arg.startsWith("--home=")) {
    homeArg = arg.slice("--home=".length)
    if (!homeArg) argError("missing value for --home")
  } else if (arg.startsWith("-")) {
    argError(`unknown option: ${arg}`)
  } else {
    argError(`unexpected argument: ${arg}`)
  }
}

if (showHelp) {
  console.log(USAGE)
  console.log("Layered self-check for refusal-purge config, presets, rules/boost, audit, snapshots and host version.")
  process.exit(0)
}

let workspace = process.cwd()
if (workspaceArg) {
  workspace = path.resolve(workspaceArg)
} else {
  // Default to the workspace when this file sits in <ws>/.opencode/plugins/refusal-purge/scripts/.
  const candidate = path.resolve(scriptDir, "../../../..")
  if (fs.existsSync(path.join(candidate, ".opencode"))) workspace = candidate
}
const home = homeArg ? path.resolve(homeArg) : os.homedir()

function readText(file) {
  if (!fs.existsSync(file)) return { file, status: "missing" }
  try {
    return { file, status: "ok", text: fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "") }
  } catch (error) {
    return { file, status: "error", error: String(error?.message ?? error) }
  }
}

function readConfigLayer(file) {
  const read = readText(file)
  if (read.status !== "ok") return read
  // Same semantics as runtime/config-store.ts readJsoncFile(): blank (whitespace/BOM-only)
  // files count as missing, other parse failures are errors.
  if (read.text.trim() === "") return { file, status: "missing" }
  try {
    return { file, status: "ok", value: parseJsonc(read.text) }
  } catch (error) {
    return { file, status: "error", error: String(error?.message ?? error) }
  }
}

// Mirrors runtime/config-store.ts readOverrideText(): workspace dir first, then global dir;
// unsafe (absolute / ".."), missing and empty files are skipped.
function tryOverride(relFile) {
  const file = String(relFile ?? "").trim()
  if (!file) return { status: "none", relFile: file }
  if (!safeConfigPath(wsCfgDir, file)) return { status: "unsafe", relFile: file }
  const errors = []
  for (const [source, dir] of [
    ["workspace", wsCfgDir],
    ["global", glCfgDir],
  ]) {
    const resolved = safeConfigPath(dir, file)
    if (!resolved) continue
    const read = readText(resolved)
    if (read.status === "ok") {
      const text = read.text.trim()
      if (text) return { status: "ok", source, file: resolved, text }
    } else if (read.status === "error") {
      errors.push(`${read.file}: ${read.error}`)
    }
  }
  if (errors.length) return { status: "error", relFile: file, errors }
  return { status: "missing", relFile: file }
}

function fileAsset(source, file, text, builtinText) {
  const contentIsBuiltin = text === builtinText.trim()
  return {
    source,
    file,
    text,
    bytes: Buffer.byteLength(text, "utf8"),
    content: contentIsBuiltin ? "builtin-equivalent" : "custom",
    contentIsBuiltin,
  }
}

function builtinAsset(builtinText) {
  return {
    source: "builtin",
    file: null,
    text: builtinText,
    bytes: Buffer.byteLength(builtinText, "utf8"),
    content: "builtin",
    contentIsBuiltin: true,
  }
}

function modelCandidatesForArg(model) {
  const out = []
  const push = (value) => {
    if (typeof value === "string" && value && !out.includes(value)) out.push(value)
  }
  const raw = String(model ?? "").trim()
  if (!raw) return out
  push(raw)
  const hash = raw.lastIndexOf("#")
  const hasVariant = hash > 0 && hash < raw.length - 1
  const bare = hasVariant ? raw.slice(0, hash) : raw
  push(bare)
  const slash = bare.indexOf("/")
  if (slash > 0 && slash < bare.length - 1) {
    const id = bare.slice(slash + 1)
    push(id)
    if (hasVariant) push(`${id}${raw.slice(hash)}`)
  }
  return out
}

// Preset-major (matches core/presets.ts selectPreset): presets are tried in
// declaration order and each preset is tested against every model candidate.
function resolvePresetForModel(presets, model) {
  const candidates = modelCandidatesForArg(model)
  if (!candidates.length || !Array.isArray(presets)) return null
  for (const preset of presets) {
    if (!preset || typeof preset.match !== "string" || preset.match.trim() === "") continue
    if (candidates.some((candidate) => selectPreset([preset], candidate) !== null)) return preset
  }
  return null
}

function parseSemver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value ?? "").trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

const checks = []
function addCheck(id, status, detail) {
  checks.push({ id, status, detail })
}

const wsCfgDir = path.join(workspace, ".opencode", "refusal-purge")
const glCfgDir = path.join(home, ".config", "opencode", "refusal-purge")
const pluginEntry = path.join(workspace, ".opencode", "plugins", "refusal-purge", "index.ts")

// 1. plugin-entry
if (fs.existsSync(pluginEntry)) addCheck("plugin-entry", "pass", `found ${pluginEntry}`)
else addCheck("plugin-entry", "warn", `missing ${pluginEntry}`)

// 2. config-global / config-workspace
const globalLayer = readConfigLayer(path.join(glCfgDir, "config.jsonc"))
const workspaceLayer = readConfigLayer(path.join(wsCfgDir, "config.jsonc"))
for (const [id, layer] of [
  ["config-global", globalLayer],
  ["config-workspace", workspaceLayer],
]) {
  if (layer.status === "ok") addCheck(id, "pass", `ok (${layer.file})`)
  else if (layer.status === "missing") addCheck(id, "pass", "missing")
  else addCheck(id, "fail", `error (${layer.file}): ${layer.error}`)
}

// 3. config-effective
let effective = mergeConfigLayers(undefined, undefined)
if (globalLayer.status === "error" || workspaceLayer.status === "error") {
  addCheck("config-effective", "warn", "effective uses built-in defaults; running plugin keeps last-known-good")
} else {
  effective = mergeConfigLayers(
    globalLayer.status === "ok" ? globalLayer.value : undefined,
    workspaceLayer.status === "ok" ? workspaceLayer.value : undefined,
  )
  const actions = effective.permission?.actions
  const actionsText = Array.isArray(actions) ? actions.join(",") : (JSON.stringify(actions) ?? "undefined")
  const agentsText = Array.isArray(effective.agents) ? effective.agents.join(",") : (JSON.stringify(effective.agents) ?? "undefined")
  addCheck(
    "config-effective",
    "pass",
    `enabled=${String(effective.enabled)} agents=${agentsText} permission.actions=${actionsText}`,
  )
}

// 4. preset
const selectedPreset = resolvePresetForModel(effective.presets, modelArg)
const onlyWithPreset = effective.inject?.onlyWithPreset === true
if (!modelArg) addCheck("preset", "pass", "not specified")
else if (selectedPreset) addCheck("preset", "pass", `matched ${selectedPreset.match}`)
else if (onlyWithPreset) addCheck("preset", "fail", "injection disabled: onlyWithPreset=true and no preset matched")
else addCheck("preset", "warn", "no preset matched")

// 5. rules / boost resolution (same source order as scripts/status.mjs)
function resolveRulesAsset(preset, errors, warnings) {
  if (preset?.rulesFile) {
    const res = tryOverride(preset.rulesFile)
    if (res.status === "ok") return fileAsset("preset", res.file, res.text, DEFAULT_RULES_MD)
    if (res.status === "error") errors.push(`preset rulesFile ${preset.rulesFile}: ${res.errors.join("; ")}`)
    else if (res.status === "unsafe") warnings.push(`preset rulesFile rejected (unsafe path): ${preset.rulesFile}`)
    else warnings.push(`preset rulesFile not found: ${preset.rulesFile}`)
  }
  const ws = readText(path.join(wsCfgDir, "rules.md"))
  const gl = readText(path.join(glCfgDir, "rules.md"))
  const readErrors = [ws, gl].filter((read) => read.status === "error")
  if (readErrors.length) {
    errors.push(readErrors.map((read) => `${read.file}: ${read.error}`).join("; "))
    return builtinAsset(DEFAULT_RULES_MD)
  }
  const wsText = ws.status === "ok" ? ws.text.trim() : ""
  if (wsText) return fileAsset("workspace", ws.file, wsText, DEFAULT_RULES_MD)
  const glText = gl.status === "ok" ? gl.text.trim() : ""
  if (glText) return fileAsset("global", gl.file, glText, DEFAULT_RULES_MD)
  return builtinAsset(DEFAULT_RULES_MD)
}

function resolveBoostAsset(preset, errors, warnings) {
  if (preset?.boostFile) {
    const res = tryOverride(preset.boostFile)
    if (res.status === "ok") return fileAsset("preset", res.file, res.text, DEFAULT_BOOST_MD)
    if (res.status === "error") errors.push(`preset boostFile ${preset.boostFile}: ${res.errors.join("; ")}`)
    else if (res.status === "unsafe") warnings.push(`preset boostFile rejected (unsafe path): ${preset.boostFile}`)
    else warnings.push(`preset boostFile not found: ${preset.boostFile}`)
  }
  const res = tryOverride("boost.md")
  if (res.status === "ok") return fileAsset(res.source, res.file, res.text, DEFAULT_BOOST_MD)
  if (res.status === "error") {
    errors.push(`boost.md: ${res.errors.join("; ")}`)
    return builtinAsset(DEFAULT_BOOST_MD)
  }
  return builtinAsset(DEFAULT_BOOST_MD)
}

const rulesErrors = []
const rulesWarnings = []
const rules = resolveRulesAsset(selectedPreset, rulesErrors, rulesWarnings)
if (rulesErrors.length) addCheck("rules", "fail", rulesErrors.join("; "))
else if (rulesWarnings.length) {
  addCheck(
    "rules",
    "warn",
    `${rulesWarnings.join("; ")}; fallback source=${rules.source} content=${rules.content}`,
  )
} else addCheck("rules", "pass", `source=${rules.source} content=${rules.content}`)

const boostErrors = []
const boostWarnings = []
const boost = resolveBoostAsset(selectedPreset, boostErrors, boostWarnings)
if (boostErrors.length) addCheck("boost", "fail", boostErrors.join("; "))
else if (boostWarnings.length) {
  addCheck(
    "boost",
    "warn",
    `${boostWarnings.join("; ")}; fallback source=${boost.source} content=${boost.content}`,
  )
} else addCheck("boost", "pass", `source=${boost.source} content=${boost.content}`)

// 6. block-budget
const maxBlockBytes = effective.inject.maxBlockBytes
const block = buildSystemBlock(rules.text, maxBlockBytes)
const blockBytes = Buffer.byteLength(block, "utf8")
const rulesBytes = Buffer.byteLength(rules.text, "utf8")
if (rulesBytes > maxBlockBytes) addCheck("block-budget", "warn", "rules will be truncated")
else addCheck("block-budget", "pass", `block=${blockBytes} bytes rules=${rulesBytes} max=${maxBlockBytes}`)

// 8. audit parsing (needed by hooks + host-version + audit)
const auditFile = path.join(wsCfgDir, "audit.log")
let auditInfo = { status: "missing" }
try {
  const raw = fs.readFileSync(auditFile, "utf8")
  let lines = 0
  let errors = 0
  let lastTs = null
  let lastError = null
  let lastLoaded = null
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    lines++
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      errors++
      lastError = { ts: null, where: "parse", message: "invalid JSON line" }
      continue
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors++
      lastError = { ts: null, where: "parse", message: "invalid JSON entry" }
      continue
    }
    const event = String(entry.event ?? "unknown")
    if (typeof entry.ts === "string" && entry.ts) lastTs = entry.ts
    if (event === "loaded") lastLoaded = entry
    if (event === "error") {
      errors++
      lastError = {
        ts: entry.ts ?? null,
        where: entry.where ?? null,
        message: redactSecrets(String(entry.message ?? "")).slice(0, 200),
      }
    }
  }
  auditInfo = { status: "ok", lines, errors, lastTs, lastError, lastLoaded }
} catch (error) {
  if (error?.code === "ENOENT") auditInfo = { status: "missing" }
  else auditInfo = { status: "error", error: String(error?.message ?? error) }
}

// 7. hooks: telemetry recorded on the last `loaded` audit event.
const hooks = auditInfo.status === "ok" ? auditInfo.lastLoaded?.hooks : undefined
if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) {
  addCheck("hooks", "warn", "no hooks telemetry (older plugin or not loaded)")
} else {
  const failed = Array.isArray(hooks.failed) ? hooks.failed : []
  if (failed.length > 0) {
    const detail = failed
      .map((item) =>
        item && typeof item === "object" ? `${item.where ?? "hook"}: ${item.message ?? "failed"}` : String(item),
      )
      .join("; ")
    addCheck("hooks", "warn", `failed: ${detail}`)
  } else {
    const registered = hooks.registered
    const count = Array.isArray(registered)
      ? registered.length
      : typeof registered === "number" && Number.isFinite(registered)
        ? registered
        : 0
    addCheck("hooks", "pass", `registered=${count}`)
  }
}

// 8. audit
if (auditInfo.status === "missing") {
  addCheck("audit", "pass", "no audit.log yet")
} else if (auditInfo.status === "error") {
  addCheck("audit", "fail", `read error (${auditFile}): ${auditInfo.error}`)
} else {
  const err = auditInfo.lastError
  const errorText = err ? `${err.ts ?? "-"} ${err.where ?? "-"}: ${err.message}` : "none"
  const detail = `lines=${auditInfo.lines} errors=${auditInfo.errors} lastTs=${auditInfo.lastTs ?? "none"}`
  if (auditInfo.errors > 0) addCheck("audit", "warn", `${detail}; lastError=${errorText}`)
  else addCheck("audit", "pass", detail)
}

// 9. snapshots
try {
  const snapshots = listSnapshots(workspace)
  const latest = snapshots.length > 0 ? snapshots[0].id : "none"
  addCheck("snapshots", "pass", `count=${snapshots.length} latest=${latest}`)
} catch (error) {
  addCheck("snapshots", "fail", `list error: ${String(error?.message ?? error)}`)
}

// 10. host-version
const loadedVersion = auditInfo.status === "ok" && typeof auditInfo.lastLoaded?.version === "string"
  ? auditInfo.lastLoaded.version
  : ""
const semver = parseSemver(loadedVersion)
if (!semver) addCheck("host-version", "warn", "unknown host version")
else if (compareSemver(semver, [2, 6, 0]) >= 0) addCheck("host-version", "pass", `version ${loadedVersion}`)
else addCheck("host-version", "warn", `host version ${loadedVersion} < 2.6.0`)

const summary = { pass: 0, warn: 0, fail: 0 }
for (const check of checks) summary[check.status]++
const report = {
  workspace,
  ok: summary.fail === 0,
  checks,
  summary,
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`workspace: ${workspace}`)
  for (const check of checks) console.log(`[${check.status}] ${check.id}: ${check.detail}`)
  console.log(`ok: ${report.ok} (pass=${summary.pass} warn=${summary.warn} fail=${summary.fail})`)
}
process.exit(report.ok ? 0 : 1)
