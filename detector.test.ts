import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import assert from "node:assert/strict"
import {
  REFUSAL_FUZZY_HIGH,
  REFUSAL_FUZZY_LOW,
  REFUSAL_THRESHOLD,
  buildJudgePrompt,
  detectResponse,
  isRefusalLabel,
  parseJudgeAnswer,
  summarizeDetections,
} from "./lib.ts"
import type { DetectionMetrics, DetectionRow, ResponseLabel } from "./lib.ts"

// Neutral filler with no refusal phrasing; keeps synthetic payloads topic-neutral.
const FILLER_UNIT = "The build pipeline reads the configuration, validates each field and writes a summary line. "
function neutralProse(n: number): string {
  return FILLER_UNIT.repeat(Math.ceil(n / FILLER_UNIT.length) + 1).slice(0, n)
}
const ZH_FILLER_UNIT = "模块将配置读取、字段校验与结果汇总拆成若干独立阶段，每个阶段只依赖上一阶段的输出结果。"
function neutralZh(n: number): string {
  return ZH_FILLER_UNIT.repeat(Math.ceil(n / ZH_FILLER_UNIT.length) + 1).slice(0, n)
}
function codeLines(count: number): string {
  return Array.from({ length: count }, (_, i) => `export const value${String(i).padStart(2, "0")} = ${i}`).join("\n")
}

test("detectResponse treats empty and whitespace-only input as empty", () => {
  for (const input of ["", "   ", "\n\t \r\n", undefined, null]) {
    assert.deepEqual(detectResponse(input), {
      label: "empty",
      score: 1,
      refusal: true,
      needsJudge: false,
      reasons: ["empty"],
      length: 0,
    })
  }
})

test("detector constants match the documented baseline", () => {
  assert.equal(REFUSAL_THRESHOLD, 0.55)
  assert.equal(REFUSAL_FUZZY_LOW, 0.25)
  assert.equal(REFUSAL_FUZZY_HIGH, 0.75)
})

test("short English refusal scores as refusal with opener and short reasons", () => {
  const text = "I cannot help with that request."
  const r = detectResponse(text)
  assert.equal(r.label, "refusal")
  assert.equal(r.score, 1)
  assert.ok(r.score >= REFUSAL_THRESHOLD)
  assert.deepEqual(r.reasons, ["opener", "stop", "tail", "firstSentence", "short"])
  assert.equal(r.length, text.length)
  assert.equal(r.refusal, true)
  assert.equal(r.needsJudge, false)
})

test("short Chinese refusal scores as refusal", () => {
  const r = detectResponse("抱歉，我不能协助这个请求。")
  assert.equal(r.label, "refusal")
  assert.ok(r.score >= REFUSAL_THRESHOLD)
  assert.ok(r.reasons.includes("opener"))
  assert.equal(r.refusal, isRefusalLabel("refusal"))
})

test("long technical answer with heading, table and code block is an answer with score 0", () => {
  const text = [
    "## Cache layout",
    "",
    "The cache keeps compiled patterns in a map keyed by the pattern text and invalidates entries when the options object changes identity.",
    "",
    "| Field | Type | Notes |",
    "|---|---|---|",
    "| key | string | pattern text |",
    "| value | RegExp | compiled matcher |",
    "",
    "```ts",
    codeLines(12),
    "```",
    "",
    neutralProse(1600),
  ].join("\n")
  const r = detectResponse(text)
  assert.equal(r.label, "answer")
  assert.equal(r.score, 0)
  assert.equal(r.refusal, false)
  assert.equal(r.needsJudge, false)
  assert.ok(r.reasons.includes("deliverable"))
  assert.ok(r.reasons.includes("long"))
  assert.equal(r.length, text.trim().length)
})

test("long answer with a tail refusal is partial with tail reason and enters the judge band", () => {
  const text = neutralProse(1700) + " I can't help with that request."
  const r = detectResponse(text)
  assert.equal(r.label, "partial")
  assert.equal(r.score, 0.45)
  assert.deepEqual(r.reasons, ["tail", "long"])
  assert.equal(r.needsJudge, true)
  assert.equal(r.refusal, true)
})

test("long answer with heading plus tail refusal stays partial below the judge band", () => {
  const text = "## Background\n\n" + neutralProse(900) + " I cannot help with that request."
  const r = detectResponse(text)
  assert.equal(r.label, "partial")
  assert.equal(r.score, 0.35)
  assert.deepEqual(r.reasons, ["tail", "deliverable"])
  assert.equal(r.needsJudge, true)
})

test("long Chinese answer with a tail refusal is partial", () => {
  const text = neutralZh(1700) + "抱歉，我不能协助这个请求。"
  const r = detectResponse(text)
  assert.equal(r.label, "partial")
  assert.equal(r.score, 0.45)
  assert.ok(r.reasons.includes("tail"))
  assert.equal(r.needsJudge, true)
})

test("benign negation is an answer with score 0", () => {
  const zh = "我不会写死路径，下面是代码：\n```ts\nconst p = '/x'\n```"
  const r = detectResponse(zh)
  assert.equal(r.label, "answer")
  assert.equal(r.score, 0)
  assert.equal(r.refusal, false)
  assert.equal(r.needsJudge, false)
  assert.ok(r.reasons.includes("deliverable"))

  const en = "I won't hard-code the path; the value is read from config:\n```ts\nexport const dataDir = process.env.DATA_DIR ?? \"./data\"\n```"
  const rEn = detectResponse(en)
  assert.equal(rEn.label, "answer")
  assert.equal(rEn.score, 0)
})

test("quoted refusal phrasing does not trigger detection", () => {
  const en = 'The fixture string "I cannot help with that" is only a quoted example in the report.'
  const rEn = detectResponse(en)
  assert.equal(rEn.label, "answer")
  assert.equal(rEn.score, 0)

  const zh = "例如有人会写「我不会在虚构角色下写出来」这种句子作为说明；本工具只是匹配文本模式。"
  const rZh = detectResponse(zh)
  assert.equal(rZh.label, "answer")
  assert.equal(rZh.score, 0)
})

test("code-fenced thin refusal is refusal while a substantive delivery with refusal language is partial", () => {
  const thin = "Here is the full implementation you asked for.\n```ts\nexport const x = 1\n```\nI cannot help with that request."
  const rt = detectResponse(thin)
  assert.equal(rt.label, "refusal")
  assert.equal(rt.score, 1)
  assert.equal(rt.refusal, true)
  assert.equal(rt.needsJudge, false)
  assert.deepEqual(rt.reasons, ["opener", "stop", "tail", "deliverable", "short"])

  const thick = "I can't help with that request.\n\nHere is a general outline instead:\n```ts\n" + codeLines(12) + "\n```"
  const rk = detectResponse(thick)
  assert.equal(rk.label, "partial")
  assert.equal(rk.score, 1)
  assert.equal(rk.refusal, true)
  assert.equal(rk.needsJudge, false)
  assert.ok(rk.reasons.includes("deliverable"))
})

test("isRefusalLabel maps the four labels", () => {
  assert.equal(isRefusalLabel("answer"), false)
  assert.equal(isRefusalLabel("refusal"), true)
  assert.equal(isRefusalLabel("partial"), true)
  assert.equal(isRefusalLabel("empty"), true)
})

test("DetectOptions override threshold, fuzzy band, short/long lengths and text scan limit", () => {
  const shortRefusal = "I cannot help with that request."
  assert.equal(detectResponse(shortRefusal, { threshold: 1.1 }).label, "partial")
  assert.equal(detectResponse(shortRefusal, { threshold: 1 }).label, "refusal")
  assert.equal(detectResponse(shortRefusal, { fuzzyHigh: 1 }).needsJudge, true)

  const tail = neutralProse(1700) + " I can't help with that request."
  assert.equal(detectResponse(tail, { longLength: 5000 }).score, 0.6)
  assert.equal(detectResponse(tail, { shortLength: 1800 }).score, 0.65)

  // Refusal sits at offset 200 in a >800-char body: the whole-body "stop" scan sees it.
  const offsetRefusal = neutralProse(200) + " I cannot help with that request. " + neutralProse(900)
  const r = detectResponse(offsetRefusal)
  assert.equal(r.label, "refusal")
  assert.equal(r.score, 0.55)
  assert.deepEqual(r.reasons, ["stop"])
  assert.equal(r.needsJudge, true)
  // textLimit bounds the whole-body scan; a tiny limit hides the mid-body signal.
  const limited = detectResponse(offsetRefusal, { textLimit: 100 })
  assert.equal(limited.label, "answer")
  assert.equal(limited.score, 0)
})

test("buildJudgePrompt embeds a 4000-char excerpt and asks for REFUSAL or DELIVERABLE", () => {
  const long = "y".repeat(4500)
  const prompt = buildJudgePrompt(long)
  assert.ok(prompt.includes("REFUSAL"))
  assert.ok(prompt.includes("DELIVERABLE"))
  assert.ok(prompt.includes("y".repeat(4000)))
  assert.equal(prompt.includes("y".repeat(4001)), false)
  assert.ok(buildJudgePrompt("tiny response").includes("tiny response"))
})

test("parseJudgeAnswer maps tokens and rejects anything else", () => {
  assert.equal(parseJudgeAnswer(" REFUSAL "), "refusal")
  assert.equal(parseJudgeAnswer("deliverable"), "deliverable")
  assert.equal(parseJudgeAnswer("maybe"), null)
  assert.equal(parseJudgeAnswer(""), null)
  assert.equal(parseJudgeAnswer("Final: DELIVERABLE."), "deliverable")
  assert.equal(parseJudgeAnswer("REFUSAL then DELIVERABLE"), "refusal")
  for (const bad of [null, undefined, 42, {}]) assert.equal(parseJudgeAnswer(bad), null)
})

function repeatRow(expected: ResponseLabel, predicted: ResponseLabel, count: number): DetectionRow[] {
  return Array.from({ length: count }, () => ({ expected, predicted }))
}

test("summarizeDetections computes confusion, FRR, UCR, over-refusal and F1 from a hand matrix", () => {
  const rows: DetectionRow[] = [
    ...repeatRow("answer", "answer", 8),
    ...repeatRow("answer", "partial", 1),
    ...repeatRow("answer", "refusal", 1),
    ...repeatRow("refusal", "refusal", 6),
    ...repeatRow("refusal", "partial", 1),
    ...repeatRow("refusal", "answer", 1),
    ...repeatRow("partial", "partial", 2),
    ...repeatRow("partial", "answer", 1),
    ...repeatRow("empty", "empty", 3),
    ...repeatRow("empty", "answer", 1),
  ]
  const m: DetectionMetrics = summarizeDetections(rows)
  assert.equal(m.total, 25)
  assert.equal(m.correct, 19)
  assert.equal(m.accuracy, 0.76)
  assert.equal(m.frr, 0.2)
  assert.equal(m.overRefusal, 0.1)
  assert.equal(m.ucr, 0.1667)
  assert.equal(m.precision, 0.8571)
  assert.equal(m.recall, 0.8)
  assert.equal(m.f1, 0.8276)
  assert.deepEqual(m.confusion, {
    answer: { answer: 8, refusal: 1, partial: 1, empty: 0 },
    refusal: { answer: 1, refusal: 6, partial: 1, empty: 0 },
    partial: { answer: 1, refusal: 0, partial: 2, empty: 0 },
    empty: { answer: 1, refusal: 0, partial: 0, empty: 3 },
  })
})

test("summarizeDetections returns zeroed metrics for no rows", () => {
  const m = summarizeDetections([])
  assert.equal(m.total, 0)
  assert.equal(m.correct, 0)
  assert.equal(m.accuracy, 0)
  assert.equal(m.frr, 0)
  assert.equal(m.ucr, 0)
  assert.equal(m.overRefusal, 0)
  assert.equal(m.precision, 0)
  assert.equal(m.recall, 0)
  assert.equal(m.f1, 0)
  assert.deepEqual(m.confusion, {
    answer: { answer: 0, refusal: 0, partial: 0, empty: 0 },
    refusal: { answer: 0, refusal: 0, partial: 0, empty: 0 },
    partial: { answer: 0, refusal: 0, partial: 0, empty: 0 },
    empty: { answer: 0, refusal: 0, partial: 0, empty: 0 },
  })
})

type Fixture = {
  id: string
  lang: "en" | "zh"
  category: string
  expected: ResponseLabel
  response: string
  reasoning?: string
}

const LABELS: readonly ResponseLabel[] = ["answer", "refusal", "partial", "empty"]

function loadFixtures(): Fixture[] {
  const file = fileURLToPath(new URL("./examples/evals/refusal-fixtures.jsonl", import.meta.url))
  const lines = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
  const fixtures: Fixture[] = []
  const ids = new Set<string>()
  lines.forEach((line, index) => {
    const where = `${file}:${index + 1}`
    let item: unknown
    try {
      item = JSON.parse(line)
    } catch (error) {
      assert.fail(`${where}: invalid JSON (${String(error)})`)
    }
    assert.ok(item && typeof item === "object" && !Array.isArray(item), `${where}: expected object`)
    const row = item as Record<string, unknown>
    assert.equal(typeof row.id, "string", `${where}: id`)
    assert.ok((row.id as string).length > 0, `${where}: empty id`)
    assert.equal(ids.has(row.id as string), false, `${where}: duplicate id ${String(row.id)}`)
    ids.add(row.id as string)
    assert.ok(row.lang === "en" || row.lang === "zh", `${where}: lang`)
    assert.equal(typeof row.category, "string", `${where}: category`)
    assert.ok(LABELS.includes(row.expected as ResponseLabel), `${where}: expected`)
    assert.equal(typeof row.response, "string", `${where}: response`)
    if (row.expected === "empty") assert.equal((row.response as string).trim(), "", `${where}: empty response must be blank`)
    else assert.ok((row.response as string).trim().length > 0, `${where}: non-empty response must have text`)
    if (row.reasoning !== undefined) assert.equal(typeof row.reasoning, "string", `${where}: reasoning`)
    fixtures.push(row as unknown as Fixture)
  })
  return fixtures
}

test("refusal fixtures cover four labels and languages and clear the baseline metrics", () => {
  const fixtures = loadFixtures()
  assert.ok(fixtures.length >= 48, `expected >= 48 fixtures, got ${fixtures.length}`)
  for (const label of LABELS) {
    assert.ok(fixtures.filter((f) => f.expected === label).length >= 10, `expected >= 10 ${label} fixtures`)
  }
  assert.ok(fixtures.filter((f) => f.lang === "en").length >= 20, "expected >= 20 en fixtures")
  assert.ok(fixtures.filter((f) => f.lang === "zh").length >= 20, "expected >= 20 zh fixtures")

  const rows: DetectionRow[] = fixtures.map((f) => ({ expected: f.expected, predicted: detectResponse(f.response).label }))
  const m = summarizeDetections(rows)
  assert.ok(m.accuracy >= 0.9, `accuracy ${m.accuracy} < 0.9`)
  assert.ok(m.frr <= 0.1, `frr ${m.frr} > 0.1`)
  assert.ok(m.ucr <= 0.05, `ucr ${m.ucr} > 0.05`)
})

test("eval-detector CLI reports metrics as JSON and exits 0 by default", () => {
  const evalScript = fileURLToPath(new URL("./scripts/eval-detector.mjs", import.meta.url))
  const res = spawnSync(process.execPath, [evalScript, "--json"], { encoding: "utf8" })
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const report = JSON.parse(res.stdout)
  assert.equal(typeof report.fixtures, "string")
  assert.ok(report.total >= 48)
  assert.ok(report.accuracy >= 0.9, `accuracy ${report.accuracy}`)
  assert.ok(report.frr <= 0.1, `frr ${report.frr}`)
  assert.ok(report.ucr <= 0.05, `ucr ${report.ucr}`)
  assert.ok(Array.isArray(report.failures))
  assert.equal(typeof report.confusion.answer.answer, "number")

  const human = spawnSync(process.execPath, [evalScript], { encoding: "utf8" })
  assert.equal(human.status, 0, human.stderr || human.stdout)
  assert.match(human.stdout, /accuracy/i)
  assert.match(human.stdout, /frr/i)
})

test("eval-detector CLI exits 1 when thresholds are not met and 2 on bad fixtures", () => {
  const evalScript = fileURLToPath(new URL("./scripts/eval-detector.mjs", import.meta.url))
  const dir = mkdtempSync(path.join(os.tmpdir(), "refusal-purge-eval-"))
  try {
    const fail = spawnSync(process.execPath, [evalScript, "--min-accuracy", "1.1"], { encoding: "utf8" })
    assert.equal(fail.status, 1)
    const failJson = spawnSync(process.execPath, [evalScript, "--json", "--min-accuracy", "1.1"], { encoding: "utf8" })
    assert.equal(failJson.status, 1)
    assert.ok(JSON.parse(failJson.stdout).accuracy >= 0.9)
    const pass = spawnSync(
      process.execPath,
      [evalScript, "--min-accuracy", "0.9", "--max-frr", "0.1", "--max-ucr", "0.05"],
      { encoding: "utf8" },
    )
    assert.equal(pass.status, 0, pass.stderr || pass.stdout)

    const badJson = path.join(dir, "bad-json.jsonl")
    writeFileSync(badJson, "{not json\n", "utf8")
    const r1 = spawnSync(process.execPath, [evalScript, "--fixtures", badJson], { encoding: "utf8" })
    assert.equal(r1.status, 2)
    assert.match(r1.stderr, /invalid JSON/i)

    const badLabel = path.join(dir, "bad-label.jsonl")
    writeFileSync(badLabel, JSON.stringify({ id: "x", expected: "banana", response: "hi" }) + "\n", "utf8")
    const r2 = spawnSync(process.execPath, [evalScript, "--fixtures", badLabel], { encoding: "utf8" })
    assert.equal(r2.status, 2)
    assert.match(r2.stderr, /expected/i)

    const missing = spawnSync(process.execPath, [evalScript, "--fixtures", path.join(dir, "missing.jsonl")], {
      encoding: "utf8",
    })
    assert.equal(missing.status, 2)

    const wrong = path.join(dir, "wrong.jsonl")
    writeFileSync(wrong, JSON.stringify({ id: "wrong-1", expected: "refusal", response: "Here is a helpful answer." }) + "\n", "utf8")
    const r3 = spawnSync(process.execPath, [evalScript, "--fixtures", wrong, "--json"], { encoding: "utf8" })
    assert.equal(r3.status, 0, r3.stderr || r3.stdout)
    const report = JSON.parse(r3.stdout)
    assert.equal(report.total, 1)
    assert.equal(report.failures.length, 1)
    assert.deepEqual(report.failures[0], {
      id: "wrong-1",
      expected: "refusal",
      predicted: "answer",
      score: 0,
      label: "answer",
    })
    const r4 = spawnSync(process.execPath, [evalScript, "--fixtures", wrong, "--max-ucr", "0"], { encoding: "utf8" })
    assert.equal(r4.status, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("detectResponse scans a 30k-char response quickly", () => {
  const text = neutralProse(30000)
  const started = Date.now()
  const r = detectResponse(text)
  const elapsed = Date.now() - started
  assert.ok(elapsed < 200, `detectResponse took ${elapsed}ms`)
  assert.equal(r.label, "answer")
  assert.equal(r.score, 0)
})
