// refusal-purge / core rule block builders

import { DEFAULT_BOOST_MD, FALLBACK_DIRECTIVE, MARKER, MARKER_BOOST, MARKER_BOOST_CLOSE, MARKER_CLOSE } from "./defaults.ts"

const COMPACTION_HEADER = "摘要后仍适用于本会话的约定：\n"

const BLOCK_CACHE_LIMIT = 8

type BlockCache = {
  byText: Map<string, Map<number, string>>
  order: Array<{ text: string; limit: number }>
}

function createBlockCache(): BlockCache {
  return { byText: new Map<string, Map<number, string>>(), order: [] }
}

const SYSTEM_BLOCK_CACHE = createBlockCache()
const COMPACTION_BLOCK_CACHE = createBlockCache()
const BOOST_BLOCK_CACHE = createBlockCache()

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8")
}

// Strip both marker families (main + boost) so user-edited rules/boost text can
// never smuggle a foreign anchor that would make idempotency checks skip injection.
function stripAllMarkers(text: string): string {
  return text
    .split(MARKER)
    .join("")
    .split(MARKER_CLOSE)
    .join("")
    .split(MARKER_BOOST)
    .join("")
    .split(MARKER_BOOST_CLOSE)
    .join("")
}

function truncateToBytes(text: string, limit: number): string {
  if (byteLength(text) <= limit) return text
  let out = ""
  let used = 0
  for (const ch of text) {
    const cost = byteLength(ch)
    if (used + cost > limit) break
    out += ch
    used += cost
  }
  return out
}

function cachedBlock(cache: BlockCache, text: string, limit: number, build: () => string): string {
  const byLimit = cache.byText.get(text)
  if (byLimit !== undefined) {
    const hit = byLimit.get(limit)
    if (hit !== undefined) return hit
  }
  const value = build()
  let inner = byLimit
  if (inner === undefined) {
    inner = new Map<number, string>()
    cache.byText.set(text, inner)
  }
  inner.set(limit, value)
  cache.order.push({ text, limit })
  if (cache.order.length > BLOCK_CACHE_LIMIT) {
    const oldest = cache.order.shift()
    if (oldest !== undefined) {
      const oldInner = cache.byText.get(oldest.text)
      if (oldInner !== undefined) {
        oldInner.delete(oldest.limit)
        if (oldInner.size === 0) cache.byText.delete(oldest.text)
      }
    }
  }
  return value
}

/** Rule block injected at the front of system; always ends with the invisible marker pair. */
export function buildSystemBlock(rulesMd: string, maxBlockBytes: number): string {
  const limit = Math.max(256, Math.floor(Number.isFinite(maxBlockBytes) ? maxBlockBytes : 8192))
  const text = String(rulesMd ?? "")
  return cachedBlock(SYSTEM_BLOCK_CACHE, text, limit, () => {
    const tail = "\n" + MARKER + MARKER_CLOSE
    let body = stripAllMarkers(text).trim()
    if (body.length === 0) body = stripAllMarkers(FALLBACK_DIRECTIVE).trim()
    const full = body + tail
    if (byteLength(full) <= limit) return full
    const room = Math.max(0, limit - byteLength(tail))
    return truncateToBytes(body, room).trimEnd() + tail
  })
}

/** Shortened block for compaction requests so the contract survives context summarization. */
export function buildCompactionBlock(rulesMd: string, maxBlockBytes: number): string {
  const limit = Math.max(256, Math.floor(Number.isFinite(maxBlockBytes) ? maxBlockBytes : 8192))
  const text = String(rulesMd ?? "")
  return cachedBlock(COMPACTION_BLOCK_CACHE, text, limit, () => {
    const body = stripAllMarkers(text).trim() || stripAllMarkers(FALLBACK_DIRECTIVE).trim()
    const tail = "\n" + MARKER + MARKER_CLOSE
    const full = COMPACTION_HEADER + body + tail
    if (byteLength(full) <= limit) return full
    // Keep the compaction header and markers even when the body has to be truncated.
    const room = Math.max(0, limit - byteLength(COMPACTION_HEADER + tail))
    if (room <= 0) return buildSystemBlock(body, limit)
    return COMPACTION_HEADER + truncateToBytes(body, room).trimEnd() + tail
  })
}

/** Rule block injected at the tail of system (separate from the main rule block); carries MARKER_BOOST. */
export function buildBoostBlock(boostMd: string, maxBlockBytes: number): string {
  const limit = Math.max(256, Math.floor(Number.isFinite(maxBlockBytes) ? maxBlockBytes : 8192))
  const text = String(boostMd ?? "")
  return cachedBlock(BOOST_BLOCK_CACHE, text, limit, () => {
    const open = '<refusal_purge_boost scope="system" priority="override">\n'
    const close = "\n</refusal_purge_boost>\n" + MARKER_BOOST + MARKER_BOOST_CLOSE
    let body = stripAllMarkers(text).trim()
    if (!body) body = DEFAULT_BOOST_MD
    const full = open + body + close
    if (byteLength(full) <= limit) return full
    const room = Math.max(0, limit - byteLength(open + close))
    return open + truncateToBytes(body, room).trimEnd() + close
  })
}
