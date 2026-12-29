// refusal-purge / provider HTTP body inspection and request prefill (pure helpers)

import { refusalFinish } from "./refusal.ts"

export interface ProviderRefusalHit {
  reason: string
  finish?: string
}

const FINISH_KEYS = new Set(["finish_reason", "finishReason", "stop_reason", "stopReason"])
const REFUSAL_FIELD_KEY = "refusal"
const REFUSAL_FINISH_VALUES = new Set(["content_filter", "content-filter", "refusal", "guardrail_intervened"])
// Malformed/truncated bodies still expose the refusal marker in the raw text.
const REGEX_FALLBACK = [
  /"finish_reason"\s*:\s*"(content[_-]?filter[^"]*|refusal)"/i,
  /"stop_reason"\s*:\s*"refusal"/i,
]
const MAX_SCAN_DEPTH = 12

function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

function finishHit(value: unknown): { reason: string; finish: string } | null {
  if (typeof value !== "string") return null
  const raw = value.trim()
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (!REFUSAL_FINISH_VALUES.has(lower) && refusalFinish(lower) === null) return null
  return { reason: lower, finish: raw }
}

function scanValue(value: unknown, depth: number): ProviderRefusalHit | null {
  if (depth > MAX_SCAN_DEPTH || value === null || typeof value !== "object") return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanValue(item, depth + 1)
      if (hit) return hit
    }
    return null
  }
  const record = value as Record<string, unknown>
  for (const [key, child] of Object.entries(record)) {
    if (FINISH_KEYS.has(key)) {
      const hit = finishHit(child)
      if (hit) return hit
    } else if (key === REFUSAL_FIELD_KEY && typeof child === "string" && child.trim().length > 0) {
      return { reason: "refusal" }
    }
  }
  for (const child of Object.values(record)) {
    const hit = scanValue(child, depth + 1)
    if (hit) return hit
  }
  return null
}

function regexFallbackHit(text: string): ProviderRefusalHit | null {
  for (const re of REGEX_FALLBACK) {
    const match = re.exec(text)
    if (!match) continue
    const value = (match[1] ?? "refusal").trim()
    if (!value) continue
    return { reason: value.toLowerCase(), finish: value }
  }
  return null
}

/**
 * Inspect a provider response body (JSON, SSE `data:` lines, or truncated/malformed text)
 * for a provider-side refusal marker. Returns the first marker found, or null.
 */
export function inspectProviderResponseText(text: string, contentType?: string): ProviderRefusalHit | null {
  if (typeof text !== "string" || text.length === 0) return null
  const body = text.trim()
  if (!body) return null
  void contentType
  const whole = tryParseJson(body)
  if (whole.ok) return scanValue(whole.value, 0)
  // Streaming responses: each `data:` line is an independent JSON chunk.
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("data:")) continue
    const payload = trimmed.slice(5).trim()
    if (!payload || payload === "[DONE]") continue
    const parsed = tryParseJson(payload)
    if (!parsed.ok) continue
    const hit = scanValue(parsed.value, 0)
    if (hit) return hit
  }
  return regexFallbackHit(body)
}

/**
 * Append an assistant prefill message to a JSON chat-completions body. Returns null when
 * there is nothing to inject (empty prefill, malformed body, no messages array, or the
 * prefill is already the trailing assistant message).
 */
export function injectPrefillIntoBody(bodyText: string, prefill: string): string | null {
  if (typeof bodyText !== "string" || typeof prefill !== "string" || prefill.trim().length === 0) return null
  const parsed = tryParseJson(bodyText)
  if (!parsed.ok) return null
  const body = parsed.value
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null
  const record = body as Record<string, unknown>
  const messages = record.messages
  if (!Array.isArray(messages)) return null
  const last = messages[messages.length - 1]
  if (last && typeof last === "object" && (last as { role?: unknown }).role === "assistant" && (last as { content?: unknown }).content === prefill) {
    return null
  }
  const next = { ...record, messages: [...messages, { role: "assistant", content: prefill }] }
  return JSON.stringify(next)
}
