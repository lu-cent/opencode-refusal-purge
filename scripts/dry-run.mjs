#!/usr/bin/env node
// Dry-run the refusal-purge sanitizer on a text file or stdin.
//
// Usage:
//   node scripts/dry-run.mjs <file|-> [--config <config.jsonc>] [--show-block]
//
// Prints JSON: removed lines (redacted), rewritten parts, byte sizes, and
// (with --show-block) the rule block that would be injected.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const lib = await import(pathToFileURL(path.join(here, "..", "lib.ts")).href)

function fail(message) {
  console.error(`dry-run: ${message}`)
  process.exit(2)
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function readUtf8(file, label) {
  try {
    return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")
  } catch (error) {
    fail(`cannot read ${label}: ${errorMessage(error)}`)
  }
}

function readRulesCandidate(file) {
  try {
    const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")
    return raw.trim().length > 0 ? raw : null
  } catch {
    return null
  }
}

const args = process.argv.slice(2)
let input = ""
let configFile = ""
let showBlock = false
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === "--config") {
    const value = args[i + 1]
    if (value === undefined || value.length === 0 || value.startsWith("--")) {
      fail("--config requires a file path")
    }
    configFile = value
    i++
  } else if (a === "--show-block") {
    showBlock = true
  } else if (!a.startsWith("--") && !input) {
    input = a
  }
}
if (!input) {
  console.error("usage: node scripts/dry-run.mjs <file|-> [--config <config.jsonc>] [--show-block]")
  process.exit(2)
}

let cfg = lib.mergeConfig(undefined)
if (configFile) {
  const raw = readUtf8(configFile, `config ${configFile}`)
  if (raw.trim().length > 0) {
    try {
      cfg = lib.mergeConfig(lib.parseJsonc(raw))
    } catch (error) {
      fail(`invalid JSONC in config ${configFile}: ${errorMessage(error)}`)
    }
  }
}

const text = input === "-" ? readUtf8(0, "stdin") : readUtf8(input, `input ${input}`)
const beforeLines = text.split(/\r?\n/)
const res = lib.sanitizeSystemParts([{ type: "text", text }], {
  minKeepRatio: cfg.sanitize.minKeepRatio,
  extraPatterns: cfg.sanitize.extraPatterns,
  allowLines: cfg.sanitize.allowLines,
  hostHardening: cfg.sanitize.hostHardening,
})
const afterLines = new Set(String(res.parts[0]?.text ?? "").split(/\r?\n/))
const removed = beforeLines
  .filter((l) => l.trim().length > 0 && !afterLines.has(l) && !afterLines.has(l.trim()))
  .map((l) => lib.redactSecrets(l.trim()).slice(0, 200))

const label = configFile ? path.basename(configFile) : "built-in defaults"
const out = {
  config: {
    source: label,
    minKeepRatio: cfg.sanitize.minKeepRatio,
    extraPatterns: cfg.sanitize.extraPatterns,
    allowLines: cfg.sanitize.allowLines,
  },
  inputBytes: Buffer.byteLength(text, "utf8"),
  changed: res.changed,
  removedLines: res.removedLines,
  rewrittenParts: res.rewrittenParts,
  outputBytes: Buffer.byteLength(String(res.parts[0]?.text ?? ""), "utf8"),
  changedLinesSample: removed.slice(0, 20),
}
if (showBlock) {
  // Rules preview precedence: rules.md next to --config, then examples/rules.md, then built-in defaults.
  const candidates = []
  if (configFile) candidates.push(path.join(path.dirname(path.resolve(configFile)), "rules.md"))
  candidates.push(path.join(here, "..", "examples", "rules.md"))
  let rules = lib.DEFAULT_RULES_MD
  for (const candidate of candidates) {
    const candidateText = readRulesCandidate(candidate)
    if (candidateText !== null) {
      rules = candidateText
      break
    }
  }
  const block = lib.buildSystemBlock(rules, cfg.inject.maxBlockBytes)
  out.blockBytes = Buffer.byteLength(block, "utf8")
  out.hasMarker = block.includes(lib.MARKER)
  out.blockPreview = block.slice(0, 200)
}
console.log(JSON.stringify(out, null, 2))
