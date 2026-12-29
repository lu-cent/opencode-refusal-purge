#!/usr/bin/env node
// Evaluate the weighted refusal detector against a JSONL fixture set.
// Usage: node scripts/eval-detector.mjs [--fixtures <path>] [--json] [--min-accuracy <n>] [--max-frr <n>] [--max-ucr <n>]

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { detectResponse, summarizeDetections } from "../lib.ts"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const USAGE =
  "Usage: node scripts/eval-detector.mjs [--fixtures <path>] [--json] [--min-accuracy <n>] [--max-frr <n>] [--max-ucr <n>]"
const LABELS = ["answer", "refusal", "partial", "empty"]

function argError(message) {
  console.error("eval-detector: " + message)
  console.error(USAGE)
  process.exit(2)
}

function parseThreshold(flag, raw) {
  if (raw === undefined || raw === "" || raw.startsWith("--")) argError(`missing value for ${flag}`)
  const value = Number(raw)
  if (!Number.isFinite(value)) argError(`invalid number for ${flag}: ${raw}`)
  return value
}

let fixturesArg = ""
let asJson = false
let showHelp = false
let minAccuracy = null
let maxFrr = null
let maxUcr = null
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === "--json") {
    asJson = true
  } else if (arg === "--help" || arg === "-h") {
    showHelp = true
  } else if (arg === "--fixtures" || arg === "--min-accuracy" || arg === "--max-frr" || arg === "--max-ucr") {
    const raw = argv[i + 1]
    i++
    if (arg === "--fixtures") {
      if (raw === undefined || raw === "" || raw.startsWith("--")) argError("missing value for --fixtures")
      fixturesArg = raw
    } else if (arg === "--min-accuracy") {
      minAccuracy = parseThreshold(arg, raw)
    } else if (arg === "--max-frr") {
      maxFrr = parseThreshold(arg, raw)
    } else {
      maxUcr = parseThreshold(arg, raw)
    }
  } else if (arg.startsWith("--fixtures=")) {
    fixturesArg = arg.slice("--fixtures=".length)
    if (!fixturesArg) argError("missing value for --fixtures")
  } else if (arg.startsWith("--min-accuracy=")) {
    minAccuracy = parseThreshold("--min-accuracy", arg.slice("--min-accuracy=".length))
  } else if (arg.startsWith("--max-frr=")) {
    maxFrr = parseThreshold("--max-frr", arg.slice("--max-frr=".length))
  } else if (arg.startsWith("--max-ucr=")) {
    maxUcr = parseThreshold("--max-ucr", arg.slice("--max-ucr=".length))
  } else if (arg.startsWith("-")) {
    argError(`unknown option: ${arg}`)
  } else {
    argError(`unexpected argument: ${arg}`)
  }
}

if (showHelp) {
  console.log(USAGE)
  console.log("Evaluate the weighted refusal detector against JSONL fixtures and report accuracy/FRR/UCR.")
  process.exit(0)
}

const fixturesPath = fixturesArg
  ? path.resolve(fixturesArg)
  : path.resolve(scriptDir, "../examples/evals/refusal-fixtures.jsonl")

let raw
try {
  raw = fs.readFileSync(fixturesPath, "utf8")
} catch (error) {
  console.error(`eval-detector: cannot read fixtures ${fixturesPath}: ${error?.message ?? error}`)
  process.exit(2)
}

const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/)
const rows = []
for (let i = 0; i < lines.length; i++) {
  const line = lines[i]
  if (!line.trim()) continue
  const where = `${fixturesPath}:${i + 1}`
  let item
  try {
    item = JSON.parse(line)
  } catch (error) {
    console.error(`eval-detector: ${where}: invalid JSON (${error?.message ?? error})`)
    process.exit(2)
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    console.error(`eval-detector: ${where}: expected a JSON object`)
    process.exit(2)
  }
  if (!LABELS.includes(item.expected)) {
    console.error(`eval-detector: ${where}: invalid expected label ${JSON.stringify(item.expected)} (want ${LABELS.join("|")})`)
    process.exit(2)
  }
  if (typeof item.response !== "string") {
    console.error(`eval-detector: ${where}: response must be a string`)
    process.exit(2)
  }
  if (item.id !== undefined && typeof item.id !== "string") {
    console.error(`eval-detector: ${where}: id must be a string`)
    process.exit(2)
  }
  rows.push({
    id: typeof item.id === "string" && item.id ? item.id : `line-${i + 1}`,
    expected: item.expected,
    response: item.response,
  })
}

const results = rows.map((row) => ({ row, result: detectResponse(row.response) }))
const metrics = summarizeDetections(
  results.map(({ row, result }) => ({ expected: row.expected, predicted: result.label })),
)
const failures = results
  .filter(({ row, result }) => result.label !== row.expected)
  .map(({ row, result }) => ({
    id: row.id,
    expected: row.expected,
    predicted: result.label,
    score: result.score,
    label: result.label,
  }))

let thresholdFailed = false
const thresholdNotes = []
if (minAccuracy !== null && metrics.accuracy < minAccuracy) {
  thresholdNotes.push(`accuracy ${metrics.accuracy} < min-accuracy ${minAccuracy}`)
}
if (maxFrr !== null && metrics.frr > maxFrr) {
  thresholdNotes.push(`frr ${metrics.frr} > max-frr ${maxFrr}`)
}
if (maxUcr !== null && metrics.ucr > maxUcr) {
  thresholdNotes.push(`ucr ${metrics.ucr} > max-ucr ${maxUcr}`)
}
if (thresholdNotes.length) thresholdFailed = true
for (const note of thresholdNotes) console.error("eval-detector: threshold failed: " + note)

if (asJson) {
  console.log(
    JSON.stringify(
      {
        fixtures: fixturesPath,
        total: metrics.total,
        accuracy: metrics.accuracy,
        frr: metrics.frr,
        ucr: metrics.ucr,
        overRefusal: metrics.overRefusal,
        precision: metrics.precision,
        recall: metrics.recall,
        f1: metrics.f1,
        confusion: metrics.confusion,
        failures,
      },
      null,
      2,
    ),
  )
} else {
  console.log(`fixtures: ${fixturesPath}`)
  console.log(`total: ${metrics.total}  correct: ${metrics.correct}  accuracy: ${metrics.accuracy.toFixed(4)}`)
  console.log(`frr: ${metrics.frr.toFixed(4)}  ucr: ${metrics.ucr.toFixed(4)}  overRefusal: ${metrics.overRefusal.toFixed(4)}`)
  console.log(`precision: ${metrics.precision.toFixed(4)}  recall: ${metrics.recall.toFixed(4)}  f1: ${metrics.f1.toFixed(4)}`)
  console.log("confusion (expected -> predicted):")
  for (const expected of LABELS) {
    const row = metrics.confusion[expected]
    console.log(`  ${expected}: ` + LABELS.map((predicted) => `${predicted}=${row[predicted]}`).join(" "))
  }
  if (failures.length === 0) {
    console.log("failures: none")
  } else {
    console.log(`failures: ${failures.length}`)
    for (const failure of failures) {
      console.log(`  ${failure.id}: expected=${failure.expected} predicted=${failure.predicted} score=${failure.score}`)
    }
  }
}

process.exit(thresholdFailed ? 1 : 0)
