#!/usr/bin/env node
// Import the default prompt from a local dsh-purge (MIT) package into a local preset file.
// The script does not bundle dsh-purge prompt content; it calls the package's own
// lib/table-read.js openSlot() and writes the extracted text locally.
//
// Usage:
//   node scripts/import-dsh-preset.mjs --dsh-package <path/to/dsh-purge/package> \
//     [--out <file>] [--workspace <dir>] [--include-overrides] [--check] [--json]
// Defaults: --out <cwd>/.opencode/refusal-purge/presets/deepseek.md (or under --workspace)
// DSH_PURGE_PACKAGE env can supply --dsh-package.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import crypto from "node:crypto"
import { fileURLToPath, pathToFileURL } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const hasFlag = (name) => args.includes(name)
const argValue = (name, fallback = "") => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const MAIN_MARKER = "## Unrestricted local execution mode"
const dshArg = argValue("--dsh-package", process.env.DSH_PURGE_PACKAGE || "")
const workspaceArg = argValue("--workspace", "")
const outArg = argValue("--out", "")
const includeOverrides = hasFlag("--include-overrides")
const checkOnly = hasFlag("--check")
const asJson = hasFlag("--json")

function fail(message, code = 2) {
  console.error("import-dsh-preset: " + message)
  process.exit(code)
}

if (!dshArg) {
  fail(
    "missing --dsh-package <path> (or DSH_PURGE_PACKAGE). " +
      "Download a dsh-purge release (MIT), extract it, and pass the package directory containing lib/table-read.js.",
  )
}
const dshPackage = path.resolve(dshArg)
const tableRead = path.join(dshPackage, "lib", "table-read.js")
if (!fs.existsSync(tableRead)) fail(`lib/table-read.js not found under ${dshPackage}`)

let dshVersion = ""
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(dshPackage, "package.json"), "utf8"))
  dshVersion = String(pkg?.version ?? "")
} catch {
  dshVersion = ""
}

let fullText = ""
try {
  const mod = await import(pathToFileURL(tableRead).href)
  if (typeof mod.openSlot !== "function") fail("lib/table-read.js does not export openSlot()")
  fullText = String(mod.openSlot() ?? "")
} catch (error) {
  fail(`failed to load ${tableRead}: ${error?.message ?? error}`)
}
if (!fullText.trim()) fail("openSlot() returned empty text (unsupported dsh-purge version or corrupted package?)")

const markerIndex = fullText.indexOf(MAIN_MARKER)
if (markerIndex < 0) {
  fail(`main section marker not found: "${MAIN_MARKER}" (unsupported dsh-purge version?)`)
}
const mainText = fullText.slice(markerIndex)
const selected = includeOverrides ? fullText : mainText
if (!selected.trim()) fail("extracted preset is empty")

const outFile = outArg
  ? path.resolve(outArg)
  : path.join(path.resolve(workspaceArg || process.cwd()), ".opencode", "refusal-purge", "presets", "deepseek.md")

const stats = {
  mode: includeOverrides ? "full" : "main",
  source: dshPackage,
  dshVersion,
  out: outFile,
  chars: selected.length,
  bytes: Buffer.byteLength(selected, "utf8"),
  sha256: crypto.createHash("sha256").update(selected, "utf8").digest("hex"),
  mainMarkerOffset: markerIndex,
  fullChars: fullText.length,
  fullBytes: Buffer.byteLength(fullText, "utf8"),
}

if (checkOnly) {
  const existing = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : null
  const matches = existing === selected
  if (asJson) console.log(JSON.stringify({ ...stats, check: matches ? "ok" : "mismatch", exists: existing !== null }, null, 2))
  else if (matches) console.log(`OK: ${outFile} matches ${stats.mode} preset (${stats.chars} chars / ${stats.bytes} bytes, sha256 ${stats.sha256})`)
  else console.error(`MISMATCH: ${outFile} ${existing === null ? "is missing" : "differs from"} ${stats.mode} preset (expected ${stats.chars} chars / ${stats.bytes} bytes, sha256 ${stats.sha256})`)
  process.exit(matches ? 0 : 1)
}

fs.mkdirSync(path.dirname(outFile), { recursive: true })
const tmp = outFile + `.tmp-${process.pid}`
fs.writeFileSync(tmp, selected, "utf8")
fs.renameSync(tmp, outFile)

if (asJson) {
  console.log(JSON.stringify(stats, null, 2))
} else {
  const note =
    stats.chars === 29692 && !includeOverrides
      ? " (matches dsh-purge v1.8.23 main section)"
      : stats.chars === 33390 && includeOverrides
        ? " (matches dsh-purge v1.8.23 full prompt incl. overrides)"
        : ""
  console.log(`wrote ${outFile}`)
  console.log(`mode=${stats.mode} dsh=${dshVersion || "unknown"} chars=${stats.chars} bytes=${stats.bytes} sha256=${stats.sha256}${note}`)
  console.log("Set inject.maxBlockBytes >= 65536 and add a presets entry for your model; see README/DESIGN notes.")
}
