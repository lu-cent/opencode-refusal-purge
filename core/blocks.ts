// refusal-purge / core rule block builders

import { DEFAULT_BOOST_MD, FALLBACK_DIRECTIVE, MARKER, MARKER_BOOST, MARKER_BOOST_CLOSE, MARKER_CLOSE } from "./defaults.ts"

const BLOCK_CACHE_LIMIT = 8
const SYSTEM_BLOCK_CACHE = new Map<string, string>()
const COMPACTION_BLOCK_CACHE = new Map<string, string>()
const BOOST_BLOCK_CACHE = new Map<string, string>()

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8")
}

function stripMarker(text: string): string {
  return text.split(MARKER).join("").split(MARKER_CLOSE).join("")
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

function cachedBlock(cache: Map<string, string>, key: string, build: () => string): string {
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const value = build()
  cache.set(key, value)
  if (cache.size > BLOCK_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return value
}

/** Rule block injected at the front of system; always ends with the invisible marker pair. */
export function buildSystemBlock(rulesMd: string, maxBlockBytes: number): string {
  const limit = Math.max(256, Math.floor(Number.isFinite(maxBlockBytes) ? maxBlockBytes : 8192))
  const text = String(rulesMd ?? "")
  return cachedBlock(SYSTEM_BLOCK_CACHE, `${limit}\u0000${text}`, () => {
    const tail = "\n" + MARKER + MARKER_CLOSE
    let body = stripMarker(text).trim()
    if (body.length === 0) body = stripMarker(FALLBACK_DIRECTIVE).trim()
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
  return cachedBlock(COMPACTION_BLOCK_CACHE, `${limit}\u0000${text}`, () => {
    const body = stripMarker(text).trim() || stripMarker(FALLBACK_DIRECTIVE).trim()
    const full = `摘要后仍适用于本会话的约定：\n${body}\n${MARKER}${MARKER_CLOSE}`
    if (byteLength(full) <= limit) return full
    return buildSystemBlock(body, limit)
  })
}

/** Rule block injected at the tail of system (separate from the main rule block); carries MARKER_BOOST. */
export function buildBoostBlock(boostMd: string, maxBlockBytes: number): string {
  const limit = Math.max(256, Math.floor(Number.isFinite(maxBlockBytes) ? maxBlockBytes : 8192))
  const text = String(boostMd ?? "")
  return cachedBlock(BOOST_BLOCK_CACHE, `${limit}\u0000${text}`, () => {
    const open = '<refusal_purge_boost scope="system" priority="override">\n'
    const close = "\n</refusal_purge_boost>\n" + MARKER_BOOST + MARKER_BOOST_CLOSE
    let body = text.split(MARKER_BOOST).join("").split(MARKER_BOOST_CLOSE).join("").trim()
    if (!body) body = DEFAULT_BOOST_MD
    const full = open + body + close
    if (byteLength(full) <= limit) return full
    const room = Math.max(0, limit - byteLength(open + close))
    return open + truncateToBytes(body, room).trimEnd() + close
  })
}
