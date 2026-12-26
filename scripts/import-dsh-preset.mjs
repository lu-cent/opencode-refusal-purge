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
import path from "node:path"
import crypto from "node:crypto"
import { pathToFileURL } from "node:url"

const args = process.argv.slice(2)
const USAGE =
  "Usage: node scripts/import-dsh-preset.mjs --dsh-package <path/to/dsh-purge/package> " +
  "[--out <file>] [--workspace <dir>] [--include-overrides] [--check] [--json]"
const MAIN_MARKER = "## Unrestricted local execution mode"

function fail(message, code = 2) {
  console.error("import-dsh-preset: " + message)
  process.exit(code)
}

function argError(message) {
  fail(message + "\n" + USAGE)
}

const opts = {
  dshPackage: process.env.DSH_PURGE_PACKAGE || "",
  workspace: "",
  out: "",
  includeOverrides: false,
  checkOnly: false,
  asJson: false,
  help: false,
}
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg === "--include-overrides") opts.includeOverrides = true
  else if (arg === "--check") opts.checkOnly = true
  else if (arg === "--json") opts.asJson = true
  else if (arg === "--help" || arg === "-h") opts.help = true
  else if (arg === "--dsh-package" || arg === "--workspace" || arg === "--out") {
    const value = args[i + 1]
    if (value === undefined || value === "" || value.startsWith("--")) argError(`missing value for ${arg}`)
    i++
    if (arg === "--dsh-package") opts.dshPackage = value
    else if (arg === "--workspace") opts.workspace = value
    else opts.out = value
  } else if (arg.startsWith("--dsh-package=")) {
    opts.dshPackage = arg.slice("--dsh-package=".length)
    if (!opts.dshPackage) argError("missing value for --dsh-package")
  } else if (arg.startsWith("--workspace=")) {
    opts.workspace = arg.slice("--workspace=".length)
    if (!opts.workspace) argError("missing value for --workspace")
  } else if (arg.startsWith("--out=")) {
    opts.out = arg.slice("--out=".length)
    if (!opts.out) argError("missing value for --out")
  } else if (arg.startsWith("-")) {
    argError(`unknown option: ${arg}`)
  } else {
    argError(`unexpected argument: ${arg}`)
  }
}
if (opts.help) {
  console.log(USAGE)
  process.exit(0)
}

if (!opts.dshPackage) {
  fail(
    "missing --dsh-package <path> (or DSH_PURGE_PACKAGE). " +
      "Download a dsh-purge release (MIT), extract it, and pass the package directory containing lib/table-read.js.",
  )
}
const dshPackage = path.resolve(opts.dshPackage)
let packageStat = null
try {
  packageStat = fs.statSync(dshPackage)
} catch {
  packageStat = null
}
if (!packageStat) fail(`dsh-package directory not found: ${dshPackage}`)
if (!packageStat.isDirectory()) fail(`dsh-package is not a directory: ${dshPackage}`)
const tableRead = path.join(dshPackage, "lib", "table-read.js")
if (!fs.existsSync(tableRead)) fail(`lib/table-read.js not found under ${dshPackage}`)

let dshVersion = ""
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(dshPackage, "package.json"), "utf8"))
  dshVersion = String(pkg?.version ?? "")
} catch {
  dshVersion = ""
}

let mod = null
try {
  mod = await import(pathToFileURL(tableRead).href)
} catch (error) {
  fail(`failed to load ${tableRead}: ${error?.message ?? error}`)
}
if (typeof mod.openSlot !== "function") fail("lib/table-read.js does not export openSlot()")
let fullText = ""
try {
  fullText = String(mod.openSlot() ?? "")
} catch (error) {
  fail(`openSlot() failed in ${tableRead}: ${error?.message ?? error}`)
}
if (!fullText.trim()) fail("openSlot() returned empty text (unsupported dsh-purge version or corrupted package?)")

// The heading must start a line so an incidental inline mention cannot be sliced as the main section.
const markerMatch = /^## Unrestricted local execution mode/m.exec(fullText)
if (!markerMatch) {
  fail(`main section marker not found at line start: "${MAIN_MARKER}" (unsupported dsh-purge version?)`)
}
const markerIndex = markerMatch.index
const mainText = fullText.slice(markerIndex)
const selected = opts.includeOverrides ? fullText : mainText
if (!selected.trim()) fail("extracted preset is empty")

const workspaceDir = opts.workspace ? path.resolve(opts.workspace) : process.cwd()
if (opts.workspace) {
  let wsOk = false
  try {
    wsOk = fs.statSync(workspaceDir).isDirectory()
  } catch {
    wsOk = false
  }
  if (!wsOk) fail(`workspace directory not found: ${workspaceDir}`)
}
const outFile = opts.out
  ? path.resolve(opts.out)
  : path.join(workspaceDir, ".opencode", "refusal-purge", "presets", "deepseek.md")

const stats = {
  mode: opts.includeOverrides ? "full" : "main",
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

if (opts.checkOnly) {
  let existing = null
  let stat = null
  try {
    stat = fs.statSync(outFile)
  } catch (error) {
    if (error?.code !== "ENOENT") fail(`cannot read ${outFile}: ${error?.message ?? error}`)
  }
  if (stat) {
    if (!stat.isFile()) fail(`cannot read ${outFile}: not a regular file`)
    try {
      existing = fs.readFileSync(outFile, "utf8")
    } catch (error) {
      fail(`cannot read ${outFile}: ${error?.message ?? error}`)
    }
  }
  const matches = existing === selected
  if (opts.asJson) console.log(JSON.stringify({ ...stats, check: matches ? "ok" : "mismatch", exists: existing !== null }, null, 2))
  else if (matches) console.log(`OK: ${outFile} matches ${stats.mode} preset (${stats.chars} chars / ${stats.bytes} bytes, sha256 ${stats.sha256})`)
  else console.error(`MISMATCH: ${outFile} ${existing === null ? "is missing" : "differs from"} ${stats.mode} preset (expected ${stats.chars} chars / ${stats.bytes} bytes, sha256 ${stats.sha256})`)
  process.exit(matches ? 0 : 1)
}

// Never overwrite a directory/special file; write to a sibling temp file and rename
// so a failure leaves any existing preset untouched.
let targetStat = null
try {
  targetStat = fs.statSync(outFile)
} catch {
  targetStat = null
}
if (targetStat && !targetStat.isFile()) fail(`output path is not a regular file: ${outFile}`)

const tmp = `${outFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
try {
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(tmp, selected, "utf8")
  fs.renameSync(tmp, outFile)
} catch (error) {
  try {
    fs.rmSync(tmp, { force: true })
  } catch {
    /* ignore cleanup failure */
  }
  fail(`failed to write ${outFile}: ${error?.message ?? error}`)
}

if (opts.asJson) {
  console.log(JSON.stringify(stats, null, 2))
} else {
  const note =
    stats.chars === 29692 && !opts.includeOverrides
      ? " (matches dsh-purge v1.8.23 main section)"
      : stats.chars === 33390 && opts.includeOverrides
        ? " (matches dsh-purge v1.8.23 full prompt incl. overrides)"
        : ""
  console.log(`wrote ${outFile}`)
  console.log(`mode=${stats.mode} dsh=${dshVersion || "unknown"} chars=${stats.chars} bytes=${stats.bytes} sha256=${stats.sha256}${note}`)
  console.log("Set inject.maxBlockBytes >= 65536 and add a presets entry for your model; see README/DESIGN notes.")
}
