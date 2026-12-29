#!/usr/bin/env node
// Dry-run probe: what would refusal-purge inject for a workspace/model right now,
// without touching the host or writing any files.
// Usage: node scripts/probe.mjs [--workspace <dir>] [--model <provider/model>] [--home <dir>] [--json]

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildBoostBlock,
  buildRetryEscalationBlock,
  buildSystemBlock,
  DEFAULT_BOOST_MD,
  DEFAULT_RULES_MD,
  MARKER,
  MARKER_BOOST,
  MARKER_BOOST_CLOSE,
  MARKER_CLOSE,
  mergeConfigLayers,
  parseJsonc,
  selectPreset,
} from "../lib.ts"
import { safeConfigPath } from "../runtime/config-store.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const USAGE =
  "Usage: node scripts/probe.mjs [--workspace <dir>] [--model <provider/model>] [--home <dir>] [--json]"
const PREVIEW_CHARS = 120
const argv = process.argv.slice(2)

function argError(message) {
  console.error("probe: " + message)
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
  console.log("Dry-run probe of the refusal-purge injection plan for a workspace and optional model.")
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

function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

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
  if (read.text.trim() === "") return { file, status: "missing" }
  try {
    return { file, status: "ok", value: parseJsonc(read.text) }
  } catch (error) {
    return { file, status: "error", error: String(error?.message ?? error) }
  }
}

const warnings = []
if (!isDirectory(workspace)) warnings.push(`workspace directory not found: ${workspace}`)

const wsCfgDir = path.join(workspace, ".opencode", "refusal-purge")
const glCfgDir = path.join(home, ".config", "opencode", "refusal-purge")
const globalLayer = readConfigLayer(path.join(glCfgDir, "config.jsonc"))
const workspaceLayer = readConfigLayer(path.join(wsCfgDir, "config.jsonc"))
for (const layer of [globalLayer, workspaceLayer]) {
  if (layer.status === "error") {
    warnings.push(`config error (${layer.file}): ${layer.error}; running plugin keeps last-known-good`)
  }
}

let effective = mergeConfigLayers(undefined, undefined)
if (globalLayer.status === "error" || workspaceLayer.status === "error") {
  warnings.push(
    "effective config shows built-in defaults because a config layer failed (running plugin keeps its last-known-good config)",
  )
} else {
  effective = mergeConfigLayers(
    globalLayer.status === "ok" ? globalLayer.value : undefined,
    workspaceLayer.status === "ok" ? workspaceLayer.value : undefined,
  )
}

// Mirrors runtime/config-store.ts readOverrideText(): workspace dir first, then global dir;
// unsafe (absolute / ".."), missing, empty and unreadable files are skipped.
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

const selectedPreset = resolvePresetForModel(effective.presets, modelArg)

function resolvePresetAsset(kind, presetFile, builtinText) {
  if (!presetFile) return null
  const res = tryOverride(presetFile)
  if (res.status === "ok") return fileAsset("preset", res.file, res.text, builtinText)
  const fallback = kind === "rulesFile" ? "rules.md/builtin" : "boost.md/builtin"
  if (res.status === "unsafe") {
    warnings.push(`preset ${kind} rejected (unsafe path): ${presetFile}; falling back to ${fallback}`)
  } else if (res.status === "error") {
    warnings.push(`preset ${kind} read error (${res.errors.join("; ")}); falling back to ${fallback}`)
  } else {
    warnings.push(`preset ${kind} not found in workspace or global config dir: ${presetFile}; falling back to ${fallback}`)
  }
  return null
}

function resolveStandardRules() {
  const ws = readText(path.join(wsCfgDir, "rules.md"))
  const gl = readText(path.join(glCfgDir, "rules.md"))
  const errors = [ws, gl].filter((read) => read.status === "error")
  if (errors.length) {
    warnings.push(
      `rules read error (${errors.map((read) => `${read.file}: ${read.error}`).join("; ")}); running plugin keeps last-known-good / built-in default`,
    )
    return builtinAsset(DEFAULT_RULES_MD)
  }
  const wsText = ws.status === "ok" ? ws.text.trim() : ""
  if (wsText) return fileAsset("workspace", ws.file, wsText, DEFAULT_RULES_MD)
  const glText = gl.status === "ok" ? gl.text.trim() : ""
  if (glText) return fileAsset("global", gl.file, glText, DEFAULT_RULES_MD)
  return builtinAsset(DEFAULT_RULES_MD)
}

function resolveStandardBoost() {
  const res = tryOverride("boost.md")
  if (res.status === "ok") return fileAsset(res.source, res.file, res.text, DEFAULT_BOOST_MD)
  if (res.status === "error") warnings.push(`boost.md read error (${res.errors.join("; ")}); falling back to next source`)
  return builtinAsset(DEFAULT_BOOST_MD)
}

const rules =
  resolvePresetAsset("rulesFile", selectedPreset?.rulesFile, DEFAULT_RULES_MD) ?? resolveStandardRules()
const boost =
  resolvePresetAsset("boostFile", selectedPreset?.boostFile, DEFAULT_BOOST_MD) ?? resolveStandardBoost()

const maxBlockBytes = effective.inject.maxBlockBytes
const systemBlockText = buildSystemBlock(rules.text, maxBlockBytes)
const boostBlockText = buildBoostBlock(boost.text, maxBlockBytes)

function blockInfo(text) {
  return {
    bytes: Buffer.byteLength(text, "utf8"),
    sha256: crypto.createHash("sha256").update(text).digest("hex"),
    preview: text.slice(0, PREVIEW_CHARS),
  }
}

const systemBlock = {
  ...blockInfo(systemBlockText),
  hasMarker: systemBlockText.includes(MARKER) && systemBlockText.includes(MARKER_CLOSE),
}
const boostBlock = {
  ...blockInfo(boostBlockText),
  hasBoostMarker: boostBlockText.includes(MARKER_BOOST) && boostBlockText.includes(MARKER_BOOST_CLOSE),
}
const escalation = [1, 2].map((attempt) => {
  const text = buildRetryEscalationBlock(attempt, maxBlockBytes)
  return {
    attempt,
    level: attempt >= 2 ? 2 : 1,
    bytes: Buffer.byteLength(text, "utf8"),
    sha256: crypto.createHash("sha256").update(text).digest("hex"),
  }
})

const onlyWithPreset = effective.inject?.onlyWithPreset === true
const wouldInject = effective.inject.enabled && !(onlyWithPreset && !selectedPreset)

const report = {
  workspace,
  model: modelArg || null,
  preset: selectedPreset ? { match: selectedPreset.match } : null,
  wouldInject,
  injectPosition: effective.inject.position,
  onlyWithPreset,
  systemBlock,
  boostBlock,
  escalation,
  rulesSource: rules.source,
  boostSource: boost.source,
  warnings,
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`workspace: ${workspace}`)
  console.log(`model: ${modelArg || "(not specified)"}`)
  console.log(`preset: ${selectedPreset ? selectedPreset.match : "none"}`)
  console.log(`wouldInject: ${wouldInject}`)
  console.log(`injectPosition: ${report.injectPosition}`)
  console.log(`onlyWithPreset: ${onlyWithPreset}`)
  console.log(`rulesSource: ${rules.source}`)
  console.log(`boostSource: ${boost.source}`)
  console.log(
    `systemBlock: bytes=${systemBlock.bytes} sha256=${systemBlock.sha256} hasMarker: ${systemBlock.hasMarker}`,
  )
  console.log(`systemPreview: ${JSON.stringify(systemBlock.preview)}`)
  console.log(
    `boostBlock: bytes=${boostBlock.bytes} sha256=${boostBlock.sha256} hasBoostMarker: ${boostBlock.hasBoostMarker}`,
  )
  console.log(`boostPreview: ${JSON.stringify(boostBlock.preview)}`)
  for (const item of escalation) {
    console.log(`escalation: attempt=${item.attempt} level=${item.level} bytes=${item.bytes} sha256=${item.sha256}`)
  }
  for (const warning of warnings) console.log(`WARN: ${warning}`)
}
