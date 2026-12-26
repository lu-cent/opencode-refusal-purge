// refusal-purge / core glob matching

const GLOB_CACHE_LIMIT = 256
const GLOB_CACHE = new Map<string, RegExp>()

/** Convert a glob pattern (`*` and `?`) to a case-insensitive anchored RegExp (module-level cache). */
export function globToRegExp(pattern: string): RegExp {
  const key = String(pattern ?? "")
  const cached = GLOB_CACHE.get(key)
  if (cached !== undefined) return cached
  const escaped = key.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  const re = new RegExp("^" + escaped + "$", "i")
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
