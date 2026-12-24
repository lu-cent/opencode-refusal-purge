#!/usr/bin/env node
// Read-only status/diagnostic for refusal-purge config, rules, block size and audit.
// Usage: node scripts/status.mjs [--workspace <dir>] [--json]

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildSystemBlock,
  DEFAULT_CONFIG,
  DEFAULT_RULES_MD,
  mergeConfig,
  parseJsonc,
  redactSecrets,
} from "../lib.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
let workspace = process.cwd()
let asJson = false
if (args.includes("--json")) asJson = true
const wsIdx = args.indexOf("--workspace")
if (wsIdx >= 0 && args[wsIdx + 1]) workspace = path.resolve(args[wsIdx + 1])
else if (!args.includes("--workspace")) {
  // Default to the workspace when this file sits in <ws>/.opencode/plugins/refusal-purge/scripts/.
  const candidate = path.resolve(scriptDir, "../../../..")
  if (fs.existsSync(path.join(candidate, ".opencode"))) workspace = candidate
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

const home = os.homedir()
const glCfg = path.join(home, ".config", "opencode", "refusal-purge", "config.jsonc")
const wsCfg = path.join(workspace, ".opencode", "refusal-purge", "config.jsonc")
const glRules = path.join(home, ".config", "opencode", "refusal-purge", "rules.md")
const wsRules = path.join(workspace, ".opencode", "refusal-purge", "rules.md")
const auditFile = path.join(workspace, ".opencode", "refusal-purge", "audit.log")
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

function rulesLayer(file) {
  const read = readText(file)
  if (read.status !== "ok") return { file, status: read.status, error: read.error }
  const text = read.text.trim()
  return text ? { file, status: "ok", text } : { file, status: "missing" }
}
const wsRulesLayer = rulesLayer(wsRules)
const glRulesLayer = rulesLayer(glRules)
const rules =
  wsRulesLayer.status === "ok"
    ? { source: "workspace", file: wsRulesLayer.file, text: wsRulesLayer.text }
    : glRulesLayer.status === "ok"
      ? { source: "global", file: glRulesLayer.file, text: glRulesLayer.text }
      : { source: "builtin", file: null, text: DEFAULT_RULES_MD }
const block = buildSystemBlock(rules.text, effective.inject.maxBlockBytes)

let audit = { file: auditFile, status: "missing" }
if (fs.existsSync(auditFile)) {
  try {
    const lines = fs.readFileSync(auditFile, "utf8").split(/\r?\n/).filter((l) => l.trim())
    const counts = {}
    let errors = 0
    let lastError = null
    let lastTs = null
    for (const line of lines) {
      try {
        const entry = JSON.parse(line)
        const event = String(entry.event ?? "unknown")
        counts[event] = (counts[event] ?? 0) + 1
        if (entry.ts) lastTs = entry.ts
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
    audit = { file: auditFile, status: "ok", bytes: fs.statSync(auditFile).size, lines: lines.length, counts, errors, lastTs, lastError }
  } catch (error) {
    audit = { file: auditFile, status: "error", error: String(error?.message ?? error) }
  }
}

const report = {
  workspace,
  pluginEntry: { file: pluginEntry, installed: fs.existsSync(pluginEntry) },
  config: {
    global: { file: glCfg, status: globalLayer.status, error: globalLayer.error },
    workspace: { file: wsCfg, status: workspaceLayer.status, error: workspaceLayer.error },
    effective,
  },
  rules: { source: rules.source, file: rules.file, bytes: Buffer.byteLength(rules.text, "utf8") },
  injectedBlock: { position: effective.inject.position, bytes: Buffer.byteLength(block, "utf8"), enabled: effective.inject.enabled },
  audit,
  warnings,
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2))
} else {
  console.log(`workspace: ${workspace}`)
  console.log(`plugin: ${report.pluginEntry.installed ? "installed" : "not found"} (${pluginEntry})`)
  console.log(`config: global=${globalLayer.status} workspace=${workspaceLayer.status} -> enabled=${effective.enabled} agents=${effective.agents.join(",")}`)
  console.log(`rules: ${rules.source} (${report.rules.bytes} bytes)${rules.file ? ` ${rules.file}` : ""}`)
  console.log(`inject: enabled=${effective.inject.enabled} position=${effective.inject.position} blockBytes=${report.injectedBlock.bytes} maxBlockBytes=${effective.inject.maxBlockBytes}`)
  console.log(`permission: escalateAsk=${effective.permission.escalateAsk} actions=${effective.permission.actions.join(",")} except=${effective.permission.except.join(",")}`)
  console.log(`retry: enabled=${effective.retry.enabled} max=${effective.retry.max}`)
  console.log(`audit: ${audit.status}${audit.status === "ok" ? ` bytes=${audit.bytes} lines=${audit.lines} errors=${audit.errors} lastTs=${audit.lastTs ?? "none"}` : ""}`)
  if (audit.status === "ok" && audit.counts && Object.keys(audit.counts).length) {
    console.log(`audit events: ${Object.entries(audit.counts).map(([k, v]) => `${k}=${v}`).join(" ")}`)
  }
  if (audit.status === "ok" && audit.lastError) {
    console.log(`last error: ${audit.lastError.ts} ${audit.lastError.where}: ${audit.lastError.message}`)
  }
  for (const warning of warnings) console.log(`WARN: ${warning}`)
}
