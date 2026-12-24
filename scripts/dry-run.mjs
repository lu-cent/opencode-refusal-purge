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

const args = process.argv.slice(2)
let input = ""
let configFile = ""
let showBlock = false
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === "--config") {
    configFile = args[++i] ?? ""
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
  const raw = fs.readFileSync(configFile, "utf8").replace(/^\uFEFF/, "")
  cfg = lib.mergeConfig(lib.parseJsonc(raw))
}

const text = input === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(input, "utf8")
const beforeLines = text.split(/\r?\n/)
const res = lib.sanitizeSystemParts([{ type: "text", text }], {
  minKeepRatio: cfg.sanitize.minKeepRatio,
  extraPatterns: cfg.sanitize.extraPatterns,
  allowLines: cfg.sanitize.allowLines,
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
  const rules = fs.existsSync(path.join(here, "..", "examples", "rules.md"))
    ? fs.readFileSync(path.join(here, "..", "examples", "rules.md"), "utf8")
    : lib.DEFAULT_RULES_MD
  const block = lib.buildSystemBlock(rules, cfg.inject.maxBlockBytes)
  out.blockBytes = Buffer.byteLength(block, "utf8")
  out.hasMarker = block.includes(lib.MARKER)
  out.blockPreview = block.slice(0, 200)
}
console.log(JSON.stringify(out, null, 2))
