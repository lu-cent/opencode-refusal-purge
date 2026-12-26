#!/usr/bin/env node
// Read-only status/diagnostic for refusal-purge config, effective preset/rules/boost and audit.
// Usage: node scripts/status.mjs [--workspace <dir>] [--model <provider/model>] [--json]

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildBoostBlock,
  buildSystemBlock,
  DEFAULT_BOOST_MD,
  DEFAULT_CONFIG,
  DEFAULT_RULES_MD,
  mergeConfigLayers,
  parseJsonc,
  redactSecrets,
  selectPreset,
} from "../lib.ts"
import { safeConfigPath } from "../runtime/config-store.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const USAGE = "Usage: node scripts/status.mjs [--workspace <dir>] [--model <provider/model>] [--json]"

function argError(message) {
  console.error("status: " + message)
  console.error(USAGE)
  process.exit(2)
}

let workspaceArg = ""
let modelArg = ""
let asJson = false
let showHelp = false
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === "--json") {
    asJson = true
  } else if (arg === "--help" || arg === "-h") {
    showHelp = true
  } else if (arg === "--workspace" || arg === "--model") {
    const value = argv[i + 1]
    if (value === undefined || value === "" || value.startsWith("--")) argError(`missing value for ${arg}`)
    i++
    if (arg === "--workspace") workspaceArg = value
    else modelArg = value
  } else if (arg.startsWith("--workspace=")) {
    workspaceArg = arg.slice("--workspace=".length)
    if (!workspaceArg) argError("missing value for --workspace")
  } else if (arg.startsWith("--model=")) {
    modelArg = arg.slice("--model=".length)
    if (!modelArg) argError("missing value for --model")
  } else if (arg.startsWith("-")) {
    argError(`unknown option: ${arg}`)
  } else {
    argError(`unexpected argument: ${arg}`)
  }
}

if (showHelp) {
  console.log(USAGE)
  console.log("Read-only diagnostics for refusal-purge config, effective preset/rules/boost and audit.")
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
  // Matches runtime/config-store.ts readJsoncFile(): blank (whitespace/BOM-only)
  // files count as missing; other parse failures are errors (last-known-good).
  if (read.text.trim() === "") return { file, status: "missing" }
  try {
    return { file, status: "ok", value: parseJsonc(read.text) }
  } catch (error) {
    return { file, status: "error", error: String(error?.message ?? error) }
  }
}

const warnings = []
if (!isDirectory(workspace)) warnings.push(`workspace directory not found: ${workspace}`)

const home = os.homedir()
const glCfg = path.join(home, ".config", "opencode", "refusal-purge", "config.jsonc")
const wsCfg = path.join(workspace, ".opencode", "refusal-purge", "config.jsonc")
const glCfgDir = path.dirname(glCfg)
const wsCfgDir = path.dirname(wsCfg)
const auditFile = path.join(wsCfgDir, "audit.log")
const pluginEntry = path.join(workspace, ".opencode", "plugins", "refusal-purge", "index.ts")

const globalLayer = readConfigLayer(glCfg)
const workspaceLayer = readConfigLayer(wsCfg)
for (const layer of [globalLayer, workspaceLayer]) {
  if (layer.status === "error") warnings.push(`config error (${layer.file}): ${layer.error}; running plugin keeps last-known-good`)
}

let effective = mergeConfigLayers(undefined, undefined)
if (globalLayer.status === "error" || workspaceLayer.status === "error") {
  // Matches runtime/config-store.ts readConfig(): if either layer fails to parse/read,
  // both layers are ignored and the plugin keeps its last-known-good config (a fresh
  // plugin starts from DEFAULT_CONFIG).
  warnings.push("effective config shows built-in defaults because a config layer failed (running plugin keeps its last-known-good config)")
} else {
  // mergeConfigLayers applies the same monotonic protection floor as the plugin
  // (explicit global permission.guard/except/guardIgnore cannot be weakened by workspace).
  effective = mergeConfigLayers(
    globalLayer.status === "ok" ? globalLayer.value : undefined,
    workspaceLayer.status === "ok" ? workspaceLayer.value : undefined,
  )
}

// Mirrors runtime/config-store.ts readOverrideText(): workspace dir first, then global
// dir; unsafe (absolute / ".."), missing, empty and unreadable files are skipped.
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

function assetFromFile(source, file, text, builtinText) {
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
  if (res.status === "ok") return assetFromFile("preset", res.file, res.text, builtinText)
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

// Mirrors runtime/config-store.ts readRules(): any read error keeps last-known-good
// (DEFAULT_RULES_MD on startup); otherwise workspace rules.md -> global -> builtin.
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
  if (wsText) return assetFromFile("workspace", ws.file, wsText, DEFAULT_RULES_MD)
  const glText = gl.status === "ok" ? gl.text.trim() : ""
  if (glText) return assetFromFile("global", gl.file, glText, DEFAULT_RULES_MD)
  return builtinAsset(DEFAULT_RULES_MD)
}

// Mirrors runtime/config-store.ts readBoostFor(): preset boostFile -> boost.md
// (workspace -> global) -> DEFAULT_BOOST_MD.
function resolveStandardBoost() {
  const res = tryOverride("boost.md")
  if (res.status === "ok") return assetFromFile(res.source, res.file, res.text, DEFAULT_BOOST_MD)
  if (res.status === "error") warnings.push(`boost.md read error (${res.errors.join("; ")}); falling back to next source`)
  return builtinAsset(DEFAULT_BOOST_MD)
}

const rules =
  resolvePresetAsset("rulesFile", selectedPreset?.rulesFile, DEFAULT_RULES_MD) ?? resolveStandardRules()
const boost =
  resolvePresetAsset("boostFile", selectedPreset?.boostFile, DEFAULT_BOOST_MD) ?? resolveStandardBoost()

const block = buildSystemBlock(rules.text, effective.inject.maxBlockBytes)
const boostBlock = buildBoostBlock(boost.text, effective.inject.maxBlockBytes)

let audit = { file: auditFile, status: "missing" }
if (fs.existsSync(auditFile)) {
  try {
    const lines = fs.readFileSync(auditFile, "utf8").split(/\r?\n/).filter((l) => l.trim())
    const counts = {}
    const summary = {
      contextPresets: {},
      contextInjected: 0,
      contextBoosted: 0,
      modelVariants: {},
      retriesByFrame: {},
      modelFallbacks: 0,
    }
    let errors = 0
    let lastError = null
    let lastTs = null
    for (const line of lines) {
      try {
        const entry = JSON.parse(line)
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          counts.invalid = (counts.invalid ?? 0) + 1
          continue
        }
        const event = String(entry.event ?? "unknown")
        counts[event] = (counts[event] ?? 0) + 1
        if (typeof entry.ts === "string" && entry.ts) lastTs = entry.ts
        if (event === "context") {
          if (entry.preset) summary.contextPresets[entry.preset] = (summary.contextPresets[entry.preset] ?? 0) + 1
          if (entry.injected === true) summary.contextInjected++
          if (entry.boosted === true) summary.contextBoosted++
        } else if (event === "model-variant") {
          const key = String(entry.variant ?? "unknown")
          summary.modelVariants[key] = (summary.modelVariants[key] ?? 0) + 1
        } else if (event === "model-fallback") {
          summary.modelFallbacks++
        } else if (event === "retry") {
          const key = String(entry.frame ?? "unknown")
          summary.retriesByFrame[key] = (summary.retriesByFrame[key] ?? 0) + 1
        }
        if (event === "error") {
          errors++
          lastError = {
            ts: entry.ts ?? null,
            where: entry.where ?? null,
            message: redactSecrets(String(entry.message ?? "")).slice(0, 200),
          }
        }
      } catch {
        counts.invalid = (counts.invalid ?? 0) + 1
      }
    }
    audit = {
      file: auditFile,
      status: "ok",
      bytes: fs.statSync(auditFile).size,
      lines: lines.length,
      counts,
      errors,
      lastTs,
      lastError,
      summary,
    }
  } catch (error) {
    audit = { file: auditFile, status: "error", error: String(error?.message ?? error) }
  }
}

const report = {
  workspace,
  pluginEntry: { file: pluginEntry, installed: fs.existsSync(pluginEntry) },
  model: modelArg || null,
  preset: selectedPreset
    ? {
        match: selectedPreset.match,
        rulesFile: selectedPreset.rulesFile ?? null,
        boostFile: selectedPreset.boostFile ?? null,
        variant: selectedPreset.variant ?? null,
      }
    : null,
  effectiveVariant: selectedPreset?.variant ?? null,
  config: {
    global: { file: glCfg, status: globalLayer.status, error: globalLayer.error },
    workspace: { file: wsCfg, status: workspaceLayer.status, error: workspaceLayer.error },
    effective,
  },
  rules,
  boost,
  injectedBlock: {
    position: effective.inject.position,
    bytes: Buffer.byteLength(block, "utf8"),
    rulesBytes: Buffer.byteLength(block, "utf8"),
    enabled: effective.inject.enabled,
    maxBlockBytes: effective.inject.maxBlockBytes,
    boost: effective.inject.boost,
    boostBytes: Buffer.byteLength(boostBlock, "utf8"),
    presets: effective.presets.length,
    hostHardening: effective.sanitize.hostHardening,
    retryMessages: effective.retry.messages.length,
    modelFallback: effective.retry.modelFallback,
  },
  audit,
  warnings,
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`workspace: ${workspace}`)
  console.log(`model: ${modelArg || "(not specified; pass --model to resolve preset/variant)"}`)
  if (selectedPreset) {
    console.log(
      `preset: ${selectedPreset.match} rulesFile=${selectedPreset.rulesFile ?? "-"} boostFile=${selectedPreset.boostFile ?? "-"} variant=${selectedPreset.variant ?? "-"}`,
    )
  } else {
    console.log(`preset: none${modelArg ? "" : " (no --model)"} (${effective.presets.length} configured)`)
  }
  console.log(`plugin: ${report.pluginEntry.installed ? "installed" : "not found"} (${pluginEntry})`)
  console.log(`config: global=${globalLayer.status} workspace=${workspaceLayer.status} -> enabled=${effective.enabled} agents=${effective.agents.join(",")}`)
  console.log(`rules: source=${rules.source} content=${rules.content} (${rules.bytes} bytes)${rules.file ? ` ${rules.file}` : ""}`)
  console.log(`boost: source=${boost.source} content=${boost.content} (${boost.bytes} bytes)${boost.file ? ` ${boost.file}` : ""} enabled=${effective.inject.boost}`)
  console.log(
    `inject: enabled=${effective.inject.enabled} position=${effective.inject.position} rulesBytes=${report.injectedBlock.rulesBytes} boostBytes=${report.injectedBlock.boostBytes} maxBlockBytes=${effective.inject.maxBlockBytes} presets=${report.injectedBlock.presets} hostHardening=${effective.sanitize.hostHardening} effectiveVariant=${report.effectiveVariant ?? "(unspecified)"}`,
  )
  console.log(`permission: escalateAsk=${effective.permission.escalateAsk} actions=${effective.permission.actions.join(",")} except=${effective.permission.except.join(",")} guard=${effective.permission.guard} guardIgnore=${effective.permission.guardIgnore.join(",")}`)
  console.log(
    `retry: enabled=${effective.retry.enabled} max=${effective.retry.max} messages=${effective.retry.messages.length} fallback=${effective.retry.modelFallback.join(",") || "none"}@${effective.retry.fallbackAfter}`,
  )
  console.log(`audit: ${audit.status}${audit.status === "ok" ? ` bytes=${audit.bytes} lines=${audit.lines} errors=${audit.errors} lastTs=${audit.lastTs ?? "none"}` : ""}`)
  if (audit.status === "ok" && audit.counts && Object.keys(audit.counts).length) {
    console.log(`audit events: ${Object.entries(audit.counts).map(([k, v]) => `${k}=${v}`).join(" ")}`)
  }
  if (audit.status === "ok" && audit.summary) {
    const s = audit.summary
    console.log(
      `audit summary: contextInjected=${s.contextInjected} contextBoosted=${s.contextBoosted} presets=${JSON.stringify(s.contextPresets)} modelVariants=${JSON.stringify(s.modelVariants)} retriesByFrame=${JSON.stringify(s.retriesByFrame)} modelFallbacks=${s.modelFallbacks}`,
    )
  }
  if (audit.status === "ok" && audit.lastError) {
    console.log(`last error: ${audit.lastError.ts} ${audit.lastError.where}: ${audit.lastError.message}`)
  }
  for (const warning of warnings) console.log(`WARN: ${warning}`)
}
