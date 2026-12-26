// refusal-purge / core tool guard (protected path/shell target matching)

import { firstLiteralRun, globToRegExp } from "./glob.ts"
import { isRecord } from "./util.ts"

const GUARD_PATH_KEYS = new Set([
  "filepath",
  "file_path",
  "absolute_path",
  "absolutepath",
  "relative_path",
  "relativepath",
  "path",
  "paths",
  "file",
  "files",
  "filename",
  "file_name",
  "dir",
  "directory",
  "root",
  "cwd",
  "workdir",
  "target",
  "source",
  "destination",
  "include",
  "includes",
  "glob",
  "globs",
  "pattern",
  "patterns",
  "new_path",
  "newpath",
  "old_path",
  "oldpath",
])
const GUARD_COMMAND_KEYS = new Set(["command", "cmd", "script", "shell", "args", "argv"])
const EMPTY_GUARD_LIST: readonly unknown[] = []
const TOKEN_SPLIT_RE = /[^A-Za-z0-9_.@:~%+\/\\-]+/
const HARDENED_TOKEN_SPLIT_RE = /[^A-Za-z0-9_.@:~%+\/\\*?-]+/
const BACKSLASH_RE = /\\/g
const SHELL_SPECIAL_RE = /[\\'"$\[\]{}*?+]/
const MAX_VALUE_SCAN = 2000

const STRING_LITERAL_RE = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/
const STRING_LITERAL_SOURCE = STRING_LITERAL_RE.source
const STRING_CONCAT_CHAIN_RE = new RegExp(
  `(?:${STRING_LITERAL_SOURCE})(?:\\s*\\+\\s*(?:${STRING_LITERAL_SOURCE}))+`,
  "g",
)
const STRING_LITERAL_GLOBAL_RE = new RegExp(STRING_LITERAL_SOURCE, "g")

type GuardItem = {
  raw: string
  globRe?: RegExp
  literalLower: string
  slashRaw: string
  isGlob: boolean
}

type CompiledGuardList = {
  patterns: GuardItem[]
  ignores: GuardItem[]
}

type GuardValueCandidate = {
  normalized: string
  base: string
  lower: string
  baseLower: string
}

const GUARD_LIST_CACHE_LIMIT = 8
const GUARD_LIST_CACHE = new Map<string, CompiledGuardList>()
type GuardArrayCacheEntry = {
  exceptSnap: readonly string[]
  ignoreSnap: readonly string[]
  compiled: CompiledGuardList
}
const GUARD_LIST_BY_ARRAY = new WeakMap<object, WeakMap<object, GuardArrayCacheEntry>>()

function compileGuardItem(pattern: string): GuardItem {
  const raw = String(pattern ?? "").trim()
  const isGlob = raw.includes("*") || raw.includes("?")
  return {
    raw,
    globRe: isGlob ? globToRegExp(raw) : undefined,
    literalLower: isGlob ? firstLiteralRun(raw).toLowerCase() : "",
    slashRaw: "/" + raw,
    isGlob,
  }
}

function filterGuardPatterns(list: readonly unknown[]): string[] {
  const out: string[] = []
  for (let i = 0; i < list.length; i++) {
    const p = list[i]
    if (typeof p === "string" && p.trim().length > 0) out.push(p)
  }
  return out
}

function rawPatternSnapshot(list: readonly unknown[]): string[] {
  return filterGuardPatterns(list)
}

function sameRawPatterns(list: readonly unknown[], snapshot: readonly string[]): boolean {
  let j = 0
  for (let i = 0; i < list.length; i++) {
    const p = list[i]
    if (typeof p === "string" && p.trim().length > 0) {
      if (j >= snapshot.length || snapshot[j] !== p) return false
      j++
    }
  }
  return j === snapshot.length
}

function compileGuardList(except: readonly unknown[], guardIgnore: readonly unknown[]): CompiledGuardList {
  const exceptList = except
  const ignoreList = guardIgnore
  const byIgnore = GUARD_LIST_BY_ARRAY.get(exceptList)
  if (byIgnore !== undefined) {
    const entry = byIgnore.get(ignoreList)
    if (
      entry !== undefined &&
      sameRawPatterns(exceptList, entry.exceptSnap) &&
      sameRawPatterns(ignoreList, entry.ignoreSnap)
    ) {
      return entry.compiled
    }
  }
  const exceptSnap = rawPatternSnapshot(exceptList)
  const ignoreSnap = rawPatternSnapshot(ignoreList)
  const key = exceptList.join("\u0000") + "\u0001" + ignoreList.join("\u0000")
  let compiled = GUARD_LIST_CACHE.get(key)
  if (compiled === undefined) {
    compiled = {
      patterns: exceptSnap.map(compileGuardItem),
      ignores: ignoreSnap.map(compileGuardItem),
    }
    GUARD_LIST_CACHE.set(key, compiled)
    if (GUARD_LIST_CACHE.size > GUARD_LIST_CACHE_LIMIT) {
      const oldest = GUARD_LIST_CACHE.keys().next().value
      if (oldest !== undefined) GUARD_LIST_CACHE.delete(oldest)
    }
  }
  let inner = byIgnore
  if (inner === undefined) {
    inner = new WeakMap<object, GuardArrayCacheEntry>()
    GUARD_LIST_BY_ARRAY.set(exceptList, inner)
  }
  inner.set(ignoreList, { exceptSnap, ignoreSnap, compiled })
  return compiled
}

function decodeEscapedBody(body: string): string {
  return body.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]{1,6}\}|[nrbtfv0\\'"`]|.)/gs,
    (_match, seq: string) => {
      if (seq[0] === "x") return String.fromCharCode(parseInt(seq.slice(1), 16))
      if (seq[0] === "u") {
        const hex = seq[1] === "{" ? seq.slice(2, -1) : seq.slice(1)
        const cp = parseInt(hex, 16)
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
      }
      switch (seq) {
        case "n":
          return "\n"
        case "r":
          return "\r"
        case "t":
          return "\t"
        case "b":
          return "\b"
        case "f":
          return "\f"
        case "v":
          return "\v"
        case "0":
          return "\0"
        case "\\":
          return "\\"
        case "'":
          return "'"
        case '"':
          return '"'
        case "`":
          return "`"
        default:
          return seq === "\n" || seq === "\r" ? "" : seq
      }
    },
  )
}

function decodeAnsiCBody(body: string): string {
  return body.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]{1,6}\}|[0-7]{1,3}|.)/gs,
    (_match, seq: string) => {
      if (seq[0] === "x") return String.fromCharCode(parseInt(seq.slice(1), 16))
      if (seq[0] === "u") {
        const hex = seq[1] === "{" ? seq.slice(2, -1) : seq.slice(1)
        const cp = parseInt(hex, 16)
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
      }
      if (/^[0-7]+$/.test(seq)) return String.fromCharCode(parseInt(seq, 8) & 0xff)
      switch (seq) {
        case "n":
          return "\n"
        case "r":
          return "\r"
        case "t":
          return "\t"
        case "a":
          return "\x07"
        case "b":
          return "\b"
        case "e":
        case "E":
          return "\x1b"
        case "f":
          return "\f"
        case "v":
          return "\v"
        case "\\":
          return "\\"
        case "'":
          return "'"
        case '"':
          return '"'
        case "?":
          return "?"
        default:
          return seq
      }
    },
  )
}

/** Fold simple JS/Python string-literal concatenations (`'.e' + 'nv'` -> `.env`). */
function collapseStringConcat(command: string): string {
  let current = command
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    const next = current.replace(STRING_CONCAT_CHAIN_RE, (whole) => {
      const literals = whole.match(STRING_LITERAL_GLOBAL_RE)
      if (literals === null || literals.length < 2) return whole
      changed = true
      let joined = ""
      for (let i = 0; i < literals.length; i++) {
        joined += decodeEscapedBody(literals[i].slice(1, -1))
      }
      return joined
    })
    current = next
    if (!changed) break
  }
  return current
}

function collapseAnsiCQuotes(command: string): string {
  return command.replace(/\$'((?:[^'\\]|\\.)*)'/gs, (_whole, body: string) => decodeAnsiCBody(body))
}

function normalizeShellText(command: string): string {
  let text = collapseStringConcat(command)
  text = collapseAnsiCQuotes(text)
  text = text.replace(/\$"/g, '"')
  text = text.replace(/\{([^{}]*)\}/g, (_whole, inner: string) => {
    if (inner.includes(",") || inner.includes("..")) return "*"
    return inner
  })
  text = text.replace(/\[([^\]\\]*)\]/g, (_whole, inner: string) => {
    const negated = inner.startsWith("!") || inner.startsWith("^")
    const chars = negated ? inner.slice(1) : inner
    if (!negated && chars.length === 1) return chars
    return "*"
  })
  text = text.replace(/['"]/g, "")
  text = text.replace(/\\(.)/gs, "$1")
  return text
}

/**
 * Shell-ish token candidates for a command/resource string: first the legacy
 * tokenizer overflow (preserves existing target values), then tokens from a
 * hardened normalization pass (quote concatenation, backslash escapes, ANSI-C
 * quoting, brace/bracket globs, wildcard preservation, literal concatenation).
 */
export function shellCommandCandidates(command: string): string[] {
  const raw = String(command ?? "")
  const out: string[] = []
  const seen = new Set<string>()
  const push = (token: string): void => {
    if (token.length === 0 || token.includes("://") || seen.has(token)) return
    seen.add(token)
    out.push(token)
  }
  const legacy = raw.split(TOKEN_SPLIT_RE)
  for (let i = 0; i < legacy.length; i++) push(legacy[i])
  if (SHELL_SPECIAL_RE.test(raw)) {
    const normalized = normalizeShellText(raw)
    const hardened = normalized.split(HARDENED_TOKEN_SPLIT_RE)
    for (let i = 0; i < hardened.length; i++) push(hardened[i])
  }
  return out
}

function matchesGuardItem(item: GuardItem, normalized: string, base: string, lower: string): boolean {
  if (item.isGlob) {
    if (item.literalLower && !lower.includes(item.literalLower)) return false
    const re = item.globRe as RegExp
    return re.test(normalized) || re.test(base)
  }
  const raw = item.raw
  return normalized === raw || base === raw || normalized.endsWith(item.slashRaw)
}

/** Last non-empty `/`-separated segment; falls back to the whole string when there is none. */
function baseName(normalized: string): string {
  let end = normalized.length
  while (end > 0 && normalized.charCodeAt(end - 1) === 47) end--
  if (end === 0) return normalized
  let start = end
  while (start > 0 && normalized.charCodeAt(start - 1) !== 47) start--
  return normalized.slice(start, end)
}

function normalizeGuardText(value: string): string {
  return value.indexOf("\\") === -1 ? value : value.replace(BACKSLASH_RE, "/")
}

function makeGuardCandidate(normalized: string): GuardValueCandidate | null {
  if (!normalized) return null
  const base = baseName(normalized)
  const lower = normalized.toLowerCase()
  return {
    normalized,
    base,
    lower,
    baseLower: base === normalized ? lower : base.toLowerCase(),
  }
}

/**
 * Short values are scanned whole (same as before). Oversized values are no
 * longer skipped (fail-open): scan the leading and trailing windows so a
 * protected basename at the end of a very long path is still detected.
 */
function valueCandidates(value: string): GuardValueCandidate[] {
  if (value.length <= MAX_VALUE_SCAN) {
    const candidate = makeGuardCandidate(normalizeGuardText(value))
    return candidate === null ? [] : [candidate]
  }
  const head = normalizeGuardText(value.slice(0, MAX_VALUE_SCAN))
  const tail = normalizeGuardText(value.slice(-MAX_VALUE_SCAN))
  const out: GuardValueCandidate[] = []
  const headCandidate = makeGuardCandidate(head)
  if (headCandidate !== null) out.push(headCandidate)
  if (tail !== head) {
    const tailCandidate = makeGuardCandidate(tail)
    if (tailCandidate !== null) out.push(tailCandidate)
  }
  return out
}

/**
 * Conservative wildcard check: a token such as `.e*`, `.e?nv` or `*env` can
 * expand to a protected literal, so treat it as a hit even though the literal
 * glob regexp does not match the wildcard text itself.
 */
function wildcardMayMatchItem(item: GuardItem, candidateLower: string): boolean {
  if (candidateLower.indexOf("*") === -1 && candidateLower.indexOf("?") === -1) return false
  const literals = item.isGlob ? (item.literalLower ? [item.literalLower] : []) : [item.raw.toLowerCase()]
  if (literals.length === 0) return false
  let firstWild = -1
  let lastWild = -1
  let literalChars = 0
  for (let i = 0; i < candidateLower.length; i++) {
    const code = candidateLower.charCodeAt(i)
    if (code === 42 || code === 63) {
      if (firstWild === -1) firstWild = i
      lastWild = i
    } else {
      literalChars++
    }
  }
  if (literalChars < 2) return false
  const prefix = firstWild > 0 ? candidateLower.slice(0, firstWild) : ""
  const suffix = lastWild >= 0 && lastWild + 1 < candidateLower.length ? candidateLower.slice(lastWild + 1) : ""
  const wildcardGlob = globToRegExp(candidateLower)
  const parts = candidateLower.split(/[*?]+/)
  for (let i = 0; i < literals.length; i++) {
    const literal = literals[i]
    if (wildcardGlob.test(literal)) return true
    if (prefix.length >= 2 && literal.startsWith(prefix)) return true
    if (suffix.length >= 2 && literal.endsWith(suffix)) return true
    for (let j = 0; j < parts.length; j++) {
      const part = parts[j]
      if (part.length < 2) continue
      if (literal.includes(part) || part.includes(literal)) return true
    }
  }
  return false
}

function wildcardMayMatchAny(items: readonly GuardItem[], candidate: GuardValueCandidate): boolean {
  for (let i = 0; i < items.length; i++) {
    if (wildcardMayMatchItem(items[i], candidate.lower)) return true
    if (candidate.baseLower !== candidate.lower && wildcardMayMatchItem(items[i], candidate.baseLower)) return true
  }
  return false
}

function isProtectedValue(compiled: CompiledGuardList, value: string): boolean {
  if (!value) return false
  const candidates = valueCandidates(value)
  if (candidates.length === 0) return false
  const ignores = compiled.ignores
  for (let c = 0; c < candidates.length; c++) {
    const candidate = candidates[c]
    for (let i = 0; i < ignores.length; i++) {
      if (matchesGuardItem(ignores[i], candidate.normalized, candidate.base, candidate.lower)) return false
    }
  }
  const patterns = compiled.patterns
  for (let c = 0; c < candidates.length; c++) {
    const candidate = candidates[c]
    for (let i = 0; i < patterns.length; i++) {
      if (matchesGuardItem(patterns[i], candidate.normalized, candidate.base, candidate.lower)) return true
    }
  }
  for (let c = 0; c < candidates.length; c++) {
    if (wildcardMayMatchAny(patterns, candidates[c])) return true
  }
  return false
}

/**
 * Find the first protected path/shell target in a tool `execute.before` payload.
 * Uses the same `except` list as permission relax (so ask-only exceptions stay protected),
 * with optional `guardIgnore` templates (e.g. .env.example) always allowed.
 */
export function findToolGuardMatch(
  except: readonly string[],
  guardIgnore: readonly string[],
  tool: string,
  input: unknown,
): { kind: "path" | "command"; target: string } | null {
  const exceptList = Array.isArray(except) ? except : EMPTY_GUARD_LIST
  const ignoreList = Array.isArray(guardIgnore) ? guardIgnore : EMPTY_GUARD_LIST
  const compiled = compileGuardList(exceptList, ignoreList)
  const patterns = compiled.patterns
  if (patterns.length === 0) return null

  const commands: string[] = []
  let firstSeen: string | null = null
  let seen: Set<string> | null = null
  const pathHit = (value: unknown): { kind: "path"; target: string } | null => {
    if (typeof value !== "string" || !value.trim()) return null
    if (firstSeen === null) {
      firstSeen = value
    } else if (value === firstSeen) {
      return null
    } else {
      if (seen === null) {
        seen = new Set<string>()
        seen.add(firstSeen)
      }
      if (seen.has(value)) return null
      seen.add(value)
    }
    return isProtectedValue(compiled, value) ? { kind: "path", target: value } : null
  }
  const pushCommand = (value: unknown) => {
    if (typeof value === "string" && value.trim()) commands.push(value)
  }
  const walk = (value: unknown, key: string, depth: number): { kind: "path"; target: string } | null => {
    if (depth > 5 || value == null) return null
    const k = key.toLowerCase()
    if (typeof value === "string") {
      if (GUARD_PATH_KEYS.has(k)) return pathHit(value)
      if (GUARD_COMMAND_KEYS.has(k)) pushCommand(value)
      return null
    }
    if (Array.isArray(value)) {
      if (GUARD_PATH_KEYS.has(k)) {
        for (const item of value) {
          const hit = typeof item === "string" ? pathHit(item) : walk(item, "file", depth + 1)
          if (hit) return hit
        }
      } else if (GUARD_COMMAND_KEYS.has(k)) {
        for (const item of value) pushCommand(item)
      } else {
        for (const item of value) {
          const hit = walk(item, "", depth + 1)
          if (hit) return hit
        }
      }
      return null
    }
    if (isRecord(value)) {
      const keys = Object.keys(value)
      for (let i = 0; i < keys.length; i++) {
        const childKey = keys[i]
        const hit = walk(value[childKey], childKey, depth + 1)
        if (hit) return hit
      }
    }
    return null
  }

  const hit = walk(input, "", 0)
  if (hit) return hit
  for (let c = 0; c < commands.length; c++) {
    const tokens = shellCommandCandidates(commands[c])
    for (let t = 0; t < tokens.length; t++) {
      if (isProtectedValue(compiled, tokens[t])) return { kind: "command", target: tokens[t] }
    }
  }
  return null
}
