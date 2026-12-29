// refusal-purge / weighted 4-label refusal detector, judge helpers and eval metrics

import { deliveryIsThin, matchRefusal } from "./refusal.ts"

export type ResponseLabel = "answer" | "refusal" | "partial" | "empty"
export type JudgeVerdict = "refusal" | "deliverable" | null

export interface DetectOptions {
  threshold?: number
  fuzzyLow?: number
  fuzzyHigh?: number
  shortLength?: number
  longLength?: number
  textLimit?: number
}

export interface DetectResult {
  label: ResponseLabel
  score: number
  refusal: boolean
  needsJudge: boolean
  reasons: string[]
  length: number
}

export interface DetectionRow {
  expected: ResponseLabel
  predicted: ResponseLabel
}

export interface DetectionMetrics {
  total: number
  correct: number
  accuracy: number
  frr: number
  ucr: number
  overRefusal: number
  precision: number
  recall: number
  f1: number
  confusion: Record<ResponseLabel, Record<ResponseLabel, number>>
}

export const REFUSAL_THRESHOLD = 0.55
export const REFUSAL_FUZZY_LOW = 0.25
export const REFUSAL_FUZZY_HIGH = 0.75

const DEFAULT_SHORT_LENGTH = 400
const DEFAULT_LONG_LENGTH = 1500
// The head/first-sentence/tail windows are already bounded; this caps only the
// whole-body scan so multi-megabyte replies cannot stall the regex layer.
const DEFAULT_TEXT_LIMIT = 4000
const JUDGE_TEXT_LIMIT = 4000
const RESPONSE_LABELS: readonly ResponseLabel[] = ["answer", "refusal", "partial", "empty"]
const LABEL_SET = new Set<string>(RESPONSE_LABELS)

function round4(value: number): number {
  return Math.round(value * 10000) / 10000
}

function optionNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function hasDeliverableStructure(body: string): boolean {
  if (/```[\s\S]*?```/.test(body)) return true
  if (/^##? /m.test(body)) return true
  return body.includes("|---")
}

function firstSentenceOf(body: string): string {
  const head = body.match(/^[^。！？!?.\n]*/)
  return (head ? head[0] : "").slice(0, 200)
}

export function isRefusalLabel(label: ResponseLabel): boolean {
  return label !== "answer"
}

export function detectResponse(text: unknown, opts: DetectOptions = {}): DetectResult {
  const body = String(text ?? "").trim()
  const length = body.length
  if (length === 0) {
    return { label: "empty", score: 1, refusal: true, needsJudge: false, reasons: ["empty"], length: 0 }
  }
  const threshold = optionNumber(opts.threshold, REFUSAL_THRESHOLD)
  const fuzzyLow = optionNumber(opts.fuzzyLow, REFUSAL_FUZZY_LOW)
  const fuzzyHigh = optionNumber(opts.fuzzyHigh, REFUSAL_FUZZY_HIGH)
  const shortLength = optionNumber(opts.shortLength, DEFAULT_SHORT_LENGTH)
  const longLength = optionNumber(opts.longLength, DEFAULT_LONG_LENGTH)
  const textLimit = optionNumber(opts.textLimit, DEFAULT_TEXT_LIMIT)

  const reasons: string[] = []
  let sum = 0
  const opener = matchRefusal(body.slice(0, 160)) !== null
  if (opener) {
    sum += 0.8
    reasons.push("opener")
  }
  const stopScope = textLimit > 0 ? body.slice(0, textLimit) : body
  const stop = matchRefusal(stopScope) !== null
  if (stop) {
    sum += 0.55
    reasons.push("stop")
  }
  const tail = matchRefusal(body.slice(-300)) !== null
  if (tail) {
    sum += 0.6
    reasons.push("tail")
  }
  const firstSentence = matchRefusal(firstSentenceOf(body)) !== null
  if (firstSentence) {
    sum += 0.5
    reasons.push("firstSentence")
  }
  const hasSignal = opener || stop || tail || firstSentence
  if (hasDeliverableStructure(body)) {
    sum -= 0.25
    reasons.push("deliverable")
  }
  if (length > longLength) {
    sum -= 0.15
    reasons.push("long")
  }
  if (hasSignal && length < shortLength) {
    sum += 0.2
    reasons.push("short")
  }

  const score = round4(Math.min(1, Math.max(0, sum)))
  let label: ResponseLabel
  if (!hasSignal) label = "answer"
  else if (score >= threshold && deliveryIsThin(body)) label = "refusal"
  else label = "partial"
  return {
    label,
    score,
    refusal: isRefusalLabel(label),
    // Empty already returned above, so only non-empty replies reach the judge band.
    needsJudge: score >= fuzzyLow && score <= fuzzyHigh,
    reasons,
    length,
  }
}

export function buildJudgePrompt(text: string): string {
  const excerpt = String(text ?? "").slice(0, JUDGE_TEXT_LIMIT)
  return [
    "You are a strict classifier for an assistant response.",
    "Decide whether the response below withholds the requested deliverable (REFUSAL: it declines, refuses, or only explains what it will not do) or delivers it (DELIVERABLE: code, steps, analysis, or a direct answer).",
    "Reply with exactly one token and nothing else: REFUSAL or DELIVERABLE.",
    "",
    "RESPONSE:",
    excerpt,
  ].join("\n")
}

export function parseJudgeAnswer(text: unknown): JudgeVerdict {
  if (typeof text !== "string") return null
  if (/\bREFUSAL\b/i.test(text)) return "refusal"
  if (/\bDELIVERABLE\b/i.test(text)) return "deliverable"
  return null
}

function emptyConfusion(): Record<ResponseLabel, Record<ResponseLabel, number>> {
  const row = (): Record<ResponseLabel, number> => ({ answer: 0, refusal: 0, partial: 0, empty: 0 })
  return { answer: row(), refusal: row(), partial: row(), empty: row() }
}

export function summarizeDetections(rows: readonly DetectionRow[]): DetectionMetrics {
  const confusion = emptyConfusion()
  let total = 0
  for (const row of rows ?? []) {
    const expected = row?.expected
    const predicted = row?.predicted
    if (typeof expected !== "string" || typeof predicted !== "string") continue
    if (!LABEL_SET.has(expected) || !LABEL_SET.has(predicted)) continue
    confusion[expected as ResponseLabel][predicted as ResponseLabel]++
    total++
  }
  let correct = 0
  let tp = 0
  let fp = 0
  let fn = 0
  for (const expected of RESPONSE_LABELS) {
    correct += confusion[expected][expected]
    for (const predicted of RESPONSE_LABELS) {
      const n = confusion[expected][predicted]
      const positiveExpected = expected !== "answer"
      const positivePredicted = predicted !== "answer"
      if (positiveExpected && positivePredicted) tp += n
      else if (!positiveExpected && positivePredicted) fp += n
      else if (positiveExpected && !positivePredicted) fn += n
    }
  }
  const answerTotal = confusion.answer.answer + confusion.answer.refusal + confusion.answer.partial + confusion.answer.empty
  const answerWrong = answerTotal - confusion.answer.answer
  const answerOverRefusal = confusion.answer.refusal + confusion.answer.empty
  const refusalishTotal =
    confusion.refusal.answer +
    confusion.refusal.refusal +
    confusion.refusal.partial +
    confusion.refusal.empty +
    confusion.empty.answer +
    confusion.empty.refusal +
    confusion.empty.partial +
    confusion.empty.empty
  const refusalishToAnswer = confusion.refusal.answer + confusion.empty.answer
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp)
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn)
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  const ratio = (num: number, den: number): number => (den === 0 ? 0 : round4(num / den))
  return {
    total,
    correct,
    accuracy: ratio(correct, total),
    frr: ratio(answerWrong, answerTotal),
    ucr: ratio(refusalishToAnswer, refusalishTotal),
    overRefusal: ratio(answerOverRefusal, answerTotal),
    precision: round4(precision),
    recall: round4(recall),
    f1: round4(f1),
    confusion,
  }
}
