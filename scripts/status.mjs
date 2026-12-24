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
  mergeConfig,
  parseJsonc,
  redactSecrets,
  selectPreset,
} from "../lib.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
let workspace = process.cwd()
let asJson = false
let modelArg = ""
if (args.includes("--json")) asJson = true
const wsIdx = args.indexOf("--workspace")
if (wsIdx >= 0 && args[wsIdx + 1]) workspace = path.resolve(args[wsIdx + 1])
else if (!args.includes("--workspace")) {
  // Default to the workspace when this file sits in <ws>/.opencode/plugins/refusal-purge/scripts/.
  const candidate = path.resolve(scriptDir, "../../../..")
  if (fs.existsSync(path.join(candidate, ".opencode"))) workspace = candidate
}
const modelIdx = args.indexOf("--model")
if (modelIdx >= 0 && args[modelIdx + 1]) modelArg = args[modelIdx + 1]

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

const home = os.homedir()
const glCfg = path.join(home, ".config", "opencode", "refusal-purge", "config.jsonc")
const wsCfg = path.join(workspace, ".opencode", "refusal-purge", "config.jsonc")
const glCfgDir = path.dirname(glCfg)
const wsCfgDir = path.dirname(wsCfg)
const glRules = path.join(glCfgDir, "rules.md")
const wsRules = path.join(wsCfgDir, "rules.md")
const auditFile = path.join(wsCfgDir, "audit.log")
const pluginEntry = path.join(workspace, ".opencode", "plugins", "refusal-purge", "index.ts")

const globalLayer = readConfigLayer(glCfg)
const workspaceLayer = readConfigLayer(wsCfg)
const warnings = []
for (const layer of [globalLayer, workspaceLayer]) {
  if (layer.status === "error") warnings.push(`config parse error (${layer.file}): ${layer.error}; running plugin keeps last-known-good`)
}
let effective = mergeConfig(undefined, DEFAULT_CONFIG)
if (globalLayer.status === "ok") effective = mergeConfig(globalLayer.value, effective)
if (workspaceLayer.status === "ok") effective = mergeConfig(workspaceLayer.value, effective)

function safeConfigPath(dir, relFile) {
  const file = String(relFile ?? "").trim()
  if (!file || path.isAbsolute(file)) return null
  const normalized = file.replace(/\\/g, "/")
  if (normalized.split("/").includes("..")) return null
  return path.join(dir, normalized)
}

function readOverride(relFile) {
  if (!relFile) return null
  for (const [source, dir] of [["workspace", wsCfgDir], ["global", glCfgDir]]) {
    const file = safeConfigPath(dir, relFile)
    if (!file) continue
    const read = readText(file)
    if (read.status === "ok" && read.text.trim()) {
      const text = read.text.trim()
      return { source, file, text, contentIsBuiltin: text === DEFAULT_RULES_MD.trim() }
    }
  }
  return null
}

function resolvePresetForModel(presets, model) {
  if (!model) return null
  const candidates = []
  const push = (v) => {
    if (v && !candidates.includes(v)) candidates.push(v)
  }
  push(model)
  const bare = model.split("#")[0]
  push(bare)
  const full = bare.split("/")
  if (full.length > 2) push(full.slice(1).join("/"))
  for (const candidate of candidates) {
    const preset = selectPreset(presets, candidate)
    if (preset) return preset
  }
  return null
}

const selectedPreset = resolvePresetForModel(effective.presets, modelArg)

function resolveTextAsset({ presetFile, standardFile, builtinText }) {
  const override = readOverride(presetFile) ?? (!presetFile ? null : null)
  if (override) {
    return {
      source: "preset",
      file: override.file,
      text: override.text,
      bytes: Buffer.byteLength(override.text, "utf8"),
      content: override.contentIsBuiltin ? "builtin-equivalent" : "custom",
    }
  }
  const standard = readOverride(standardFile)
  if (standard) {
    return {
      source: standard.source,
      file: standard.file,
      text: standard.text,
      bytes: Buffer.byteLength(standard.text, "utf8"),
      content: standard.contentIsBuiltin ? "builtin-equivalent" : "custom",
    }
  }
  return {
    source: "builtin",
    file: null,
    text: builtinText,
    bytes: Buffer.byteLength(builtinText, "utf8"),
    content: "builtin",
  }
}

const rules = resolveTextAsset({
  presetFile: selectedPreset?.rulesFile,
  standardFile: "rules.md",
  builtinText: DEFAULT_RULES_MD,
})
const boost = resolveTextAsset({
  presetFile: selectedPreset?.boostFile,
  standardFile: "boost.md",
  builtinText: DEFAULT_BOOST_MD,
})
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
        const event = String(entry.event ?? "unknown")
        counts[event] = (counts[event] ?? 0) + 1
        if (entry.ts) lastTs = entry.ts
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
