// refusal-purge / core glob matching

const GLOB_CACHE_LIMIT = 256
const GLOB_CACHE = new Map<string, RegExp>()
const MAX_GLOB_PATTERN_LENGTH = 4096
const MAX_GLOB_SOURCE_LENGTH = 4096
const LINE_SEP = 0x2028
const PARA_SEP = 0x2029

function isLineTerminator(code: number): boolean {
  return code === 10 || code === 13 || code === LINE_SEP || code === PARA_SEP
}

function lowerCharCode(code: number): number {
  if (code >= 65 && code <= 90) return code + 32
  if (code < 128) return code
  const lower = String.fromCharCode(code).toLowerCase()
  return lower.length === 1 ? lower.charCodeAt(0) : code
}

/**
 * Linear-time glob matcher: `*` matches a run of non-line-terminator characters,
 * `?` matches one non-line-terminator character; anchored and case-insensitive.
 * Iterative (no regex backtracking), so many `*` wildcards cannot blow up.
 */
function wildcardMatch(patternLower: string, input: string): boolean {
  const m = patternLower.length
  if (m > MAX_GLOB_PATTERN_LENGTH) return input.toLowerCase() === patternLower
  const n = input.length
  let pi = 0
  let si = 0
  let star = -1
  let mark = 0
  while (si < n) {
    if (pi < m) {
      const pc = patternLower.charCodeAt(pi)
      const scRaw = input.charCodeAt(si)
      if (pc === 42) {
        // *
        star = pi
        pi++
        mark = si
        continue
      }
      if (pc === 63) {
        // ?
        if (!isLineTerminator(scRaw)) {
          pi++
          si++
          continue
        }
      } else if (pc === lowerCharCode(scRaw)) {
        pi++
        si++
        continue
      }
    }
    if (star === -1) return false
    if (isLineTerminator(input.charCodeAt(mark))) return false
    mark++
    si = mark
    pi = star + 1
  }
  while (pi < m && patternLower.charCodeAt(pi) === 42) pi++
  return pi === m
}

/**
 * Convert a glob pattern (`*` and `?`) to a case-insensitive anchored RegExp
 * (module-level cache). The returned RegExp keeps the compiled source, but its
 * `test` is backed by a linear-time matcher so patterns with many `*` cannot
 * trigger catastrophic regex backtracking on long inputs.
 */
export function globToRegExp(pattern: string): RegExp {
  const key = String(pattern ?? "")
  const cached = GLOB_CACHE.get(key)
  if (cached !== undefined) return cached
  const collapsed = key.replace(/\*{2,}/g, "*")
  let re: RegExp
  if (collapsed.length <= MAX_GLOB_SOURCE_LENGTH) {
    const escaped = collapsed.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
    re = new RegExp("^" + escaped + "$", "i")
  } else {
    re = /^(?!)$/i
  }
  const patternLower = key.toLowerCase()
  Object.defineProperty(re, "test", {
    value(input: string): boolean {
      return wildcardMatch(patternLower, String(input))
    },
    writable: true,
    configurable: true,
  })
  GLOB_CACHE.set(key, re)
  if (GLOB_CACHE.size > GLOB_CACHE_LIMIT) {
    const oldest = GLOB_CACHE.keys().next().value
    if (oldest !== undefined) GLOB_CACHE.delete(oldest)
  }
  return re
}

/** Longest run of literal characters (no `*` or `?`) in a glob pattern; `""` when none exists. */
export function firstLiteralRun(pattern: string): string {
  const parts = String(pattern ?? "").split(/[*?]/)
  let best = ""
  for (const part of parts) {
    if (part.length >= best.length) best = part
  }
  return best
}
