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

// Bounded scan limits for compound-command / obfuscation expansion: pathological
// inputs (thousands of separators or nested substitutions) must stay linear.
const MAX_COMPOUND_FRAGMENTS = 256
const MAX_SEGMENT_SCAN_STEPS = 200_000
const MAX_NESTED_DEPTH = 5
const MAX_RESCAN_DEPTH = 3
const MAX_BASE64_DEPTH = 2
const MAX_BASE64_TOKEN_LEN = 8192
const MAX_PAREN_SCAN = 4096
const MAX_PAREN_DEPTH = 64
const COMPOUND_SPLIT_RE = /[;&|\r\n]+/
const IFS_RE = /\$\{IFS\}|\$IFS(?![A-Za-z0-9_])/g
const BASE64_TOKEN_SPLIT_RE = /[\s|;&<>()'"`]+/
const BASE64_TOKEN_RE = /^[A-Za-z0-9+/]+={0,2}$/
const BASE64_PRINTABLE_RE = /^[\x09\x0a\x0d\x20-\x7e]+$/
const BASE64_WORD_RE = /\bbase64\b/i
const BASE64_DECODE_FLAG_RE = /(?:^|\s)(?:-d|--decode|-D)(?=\s|<|\||&|;|$)/
const BASE64_INTERPRETER_RE = /\b(?:sh|bash|zsh|dash|pwsh|powershell|python3?|node|eval)\b/i
const LONG_FLAG_VALUE_RE = /--[A-Za-z0-9][A-Za-z0-9_-]*=(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g
const LONG_PATH_FLAG_RE =
  /--(?:output-document|output|directory|config|file)(?:=|\s+)(?:"([^"]*)"|'([^']*)'|([^\s"'`;|&)<>]+))/g
const SHORT_PATH_FLAG_RE = /(?:^|[\s"'`(])-[oOCTDI]([^\s"'`;|&)<>]+)/g
const SHELL_INTERPRETER_RE = /^(?:sh|bash|zsh|dash|pwsh|powershell|python|python3|node)$/
const INTERPRETER_FLAG_RE = /^\s*(?:-c|-command|-e)(?:\s+|$)/i
const WORD_STOP_RE = /[\s;&|<>()'"`]/
const TRAILING_SEGMENT_RE = /[ .](?:\/|$)/
const WINDOWS_UNC_DEVICE_PREFIX = "//?/unc/"
const WINDOWS_DEVICE_PREFIX = "//?/"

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

type GuardScanDepths = {
  nested: number
  rescan: number
  base64: number
}

type GuardScanState = {
  push: (token: string) => void
  fragmentCount: number
  budget: number
  seenFragments: Set<string>
  tokenized: Set<string>
}

/** Legacy token split, then hardened normalization tokens when shell syntax is present. */
function scanTokensInto(text: string, push: (token: string) => void): void {
  const legacy = text.split(TOKEN_SPLIT_RE)
  for (let i = 0; i < legacy.length; i++) push(legacy[i])
  if (SHELL_SPECIAL_RE.test(text)) {
    const normalized = normalizeShellText(text)
    const hardened = normalized.split(HARDENED_TOKEN_SPLIT_RE)
    for (let i = 0; i < hardened.length; i++) push(hardened[i])
  }
}

function unwrapMatchingQuote(text: string): string {
  if (text.length < 2) return text
  const first = text[0]
  if (first !== "'" && first !== '"') return text
  if (text[text.length - 1] !== first) return text
  // Only strip when the opening quote closes at the very end.
  if (text.indexOf(first, 1) !== text.length - 1) return text
  return text.slice(1, -1)
}

/** Payload of `eval`/`source`/`.` or `interp -c/-e/-Command`, if the segment is one. */
function rescanPayload(text: string): string | null {
  let end = 0
  while (end < text.length && text[end] === " ") end++
  const start = end
  while (end < text.length && !WORD_STOP_RE.test(text[end])) end++
  const word = text.slice(start, end)
  const lower = word.toLowerCase()
  if (lower === "eval" || lower === "source" || word === ".") {
    return unwrapMatchingQuote(text.slice(end).trim())
  }
  const base = lower.slice(lower.lastIndexOf("/") + 1)
  if (!SHELL_INTERPRETER_RE.test(base)) return null
  const rest = text.slice(end)
  const flag = INTERPRETER_FLAG_RE.exec(rest)
  if (flag === null) return null
  return unwrapMatchingQuote(rest.slice(flag[0].length).trim())
}

/** Common value forms of long flags (`--flag=value`) and attached short path flags (`-C.env`). */
function scanFlagValues(text: string, push: (token: string) => void): void {
  for (const re of [LONG_FLAG_VALUE_RE, LONG_PATH_FLAG_RE, SHORT_PATH_FLAG_RE]) {
    re.lastIndex = 0
    let match = re.exec(text)
    while (match !== null) {
      const value = match[1] ?? match[2] ?? match[3]
      if (value !== undefined && value.length > 0 && !value.includes("://")) push(value)
      if (match.index === re.lastIndex) re.lastIndex++
      match = re.exec(text)
    }
  }
}

/** Decoded base64 payloads from a command that pipes base64 -d into an interpreter. */
function extractBase64Payloads(text: string): string[] {
  if (!BASE64_WORD_RE.test(text) || !BASE64_DECODE_FLAG_RE.test(text)) return []
  if (!BASE64_INTERPRETER_RE.test(text)) return []
  const out: string[] = []
  const pieces = text.split(BASE64_TOKEN_SPLIT_RE)
  for (let i = 0; i < pieces.length; i++) {
    const token = pieces[i]
    if (token.length < 8 || token.length > MAX_BASE64_TOKEN_LEN) continue
    if (token.length % 4 !== 0 || !BASE64_TOKEN_RE.test(token)) continue
    try {
      const decoded = Buffer.from(token, "base64").toString("latin1")
      if (decoded.length > 0 && BASE64_PRINTABLE_RE.test(decoded)) out.push(decoded)
    } catch {
      /* invalid base64 is skipped silently */
    }
  }
  return out
}

function findMatchingParen(text: string, openEnd: number, state: GuardScanState): number {
  let depth = 1
  const limit = Math.min(text.length, openEnd + MAX_PAREN_SCAN)
  for (let i = openEnd; i < limit; i++) {
    if (state.budget <= 0) return -1
    state.budget--
    const code = text.charCodeAt(i)
    if (code === 40) {
      depth++
      if (depth > MAX_PAREN_DEPTH) return -1
    } else if (code === 41) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** Direct `$(...)`, backtick, `<(...)`/`>(...)` and subshell `( ... )` bodies of one text. */
function extractNestedTexts(text: string, state: GuardScanState): string[] {
  const out: string[] = []
  let i = 0
  while (i < text.length && out.length < MAX_COMPOUND_FRAGMENTS) {
    if (state.budget <= 0) break
    state.budget--
    const code = text.charCodeAt(i)
    let inner: string | null = null
    let next = i + 1
    if (code === 96) {
      const close = text.indexOf("`", i + 1)
      if (close > i + 1) {
        inner = text.slice(i + 1, close)
        next = close + 1
      }
    } else if ((code === 36 || code === 60 || code === 62) && text.charCodeAt(i + 1) === 40) {
      const close = findMatchingParen(text, i + 2, state)
      if (close !== -1) {
        inner = text.slice(i + 2, close)
        next = close + 1
      }
    } else if (code === 40) {
      const close = findMatchingParen(text, i + 1, state)
      if (close !== -1) {
        inner = text.slice(i + 1, close)
        next = close + 1
      }
    }
    if (inner !== null) {
      const trimmed = inner.trim()
      if (trimmed.length > 0) out.push(trimmed)
      i = next
    } else {
      i++
    }
  }
  return out
}

function processGuardSegment(segment: string, depths: GuardScanDepths, state: GuardScanState): void {
  if (!segment || state.fragmentCount >= MAX_COMPOUND_FRAGMENTS || state.budget <= 0) return
  const text = segment.replace(IFS_RE, " ").trim()
  if (!text || state.seenFragments.has(text)) return
  state.seenFragments.add(text)
  state.fragmentCount++
  state.budget -= text.length
  if (!state.tokenized.has(text)) {
    state.tokenized.add(text)
    scanTokensInto(text, state.push)
  }
  scanFlagValues(text, state.push)
  if (depths.rescan < MAX_RESCAN_DEPTH) {
    const payload = rescanPayload(text)
    if (payload !== null && payload.length > 0) {
      processGuardText(payload, { nested: depths.nested, rescan: depths.rescan + 1, base64: depths.base64 }, state)
    }
  }
}

function processGuardText(text: string, depths: GuardScanDepths, state: GuardScanState): void {
  if (!text || state.fragmentCount >= MAX_COMPOUND_FRAGMENTS || state.budget <= 0) return
  if (depths.nested < MAX_NESTED_DEPTH) {
    const nested = extractNestedTexts(text, state)
    for (let i = 0; i < nested.length; i++) {
      processGuardText(
        nested[i],
        { nested: depths.nested + 1, rescan: depths.rescan, base64: depths.base64 },
        state,
      )
    }
  }
  if (depths.base64 < MAX_BASE64_DEPTH) {
    const decoded = extractBase64Payloads(text)
    for (let i = 0; i < decoded.length; i++) {
      processGuardText(
        decoded[i],
        { nested: depths.nested, rescan: depths.rescan, base64: depths.base64 + 1 },
        state,
      )
    }
  }
  const segments = text.split(COMPOUND_SPLIT_RE)
  if (segments.length > MAX_COMPOUND_FRAGMENTS) {
    // Keep both ends so a trailing payload after thousands of separators is still scanned.
    const half = MAX_COMPOUND_FRAGMENTS >> 1
    for (let i = 0; i < half; i++) processGuardSegment(segments[i], depths, state)
    for (let i = segments.length - half; i < segments.length; i++) processGuardSegment(segments[i], depths, state)
    return
  }
  for (let i = 0; i < segments.length; i++) processGuardSegment(segments[i], depths, state)
}

/**
 * Shell-ish token candidates for a command/resource string: first the legacy
 * tokenizer output (preserves existing target values), then tokens from a
 * hardened normalization pass (quote concatenation, backslash escapes, ANSI-C
 * quoting, brace/bracket globs, wildcard preservation, literal concatenation),
 * then compound-command, nested-substitution, `$IFS`, eval/interpreter,
 * base64-decoded and path-flag value candidates.
 */
export function shellCommandCandidates(command: string): string[] {
  // Expand `$IFS`/`${IFS}` before tokenizing: shell word-splitting turns
  // `$IFS.env` into `.env`, not into a literal `IFS.env` token.
  const raw = String(command ?? "").replace(IFS_RE, " ")
  const out: string[] = []
  const seen = new Set<string>()
  const push = (token: string): void => {
    if (token.length === 0 || token.includes("://") || seen.has(token)) return
    seen.add(token)
    out.push(token)
  }
  scanTokensInto(raw, push)
  const state: GuardScanState = {
    push,
    fragmentCount: 0,
    budget: MAX_SEGMENT_SCAN_STEPS,
    seenFragments: new Set<string>(),
    tokenized: new Set<string>([raw]),
  }
  processGuardText(raw, { nested: 0, rescan: 0, base64: 0 }, state)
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

/** Truncate NTFS alternate data streams (`file:stream`), keeping the drive colon. */
function stripNtfsAds(text: string): string {
  if (text.indexOf(":") === -1 || text.indexOf("://") !== -1) return text
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 58) continue
    if (i === 1 && /^[A-Za-z]$/.test(text[0])) continue
    return text.slice(0, i)
  }
  return text
}

/** Windows strips trailing dots/spaces per segment; `.`/`..` traversal segments stay intact. */
function stripTrailingDotsSpaces(text: string): string {
  if (!TRAILING_SEGMENT_RE.test(text)) return text
  const segments = text.split("/")
  let changed = false
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (seg === "." || seg === "..") continue
    const trimmed = seg.replace(/[ .]+$/, "")
    if (trimmed !== seg) {
      segments[i] = trimmed
      changed = true
    }
  }
  return changed ? segments.join("/") : text
}

/**
 * Normalized variant of a slash-normalized path: drops `\\?\` / `\\?\UNC\`
 * device prefixes, NTFS ADS suffixes and per-segment trailing dots/spaces.
 * Returns null when nothing changes; callers keep the original variant too.
 */
function normalizeWindowsPathVariant(text: string): string | null {
  let out = text
  if (out.toLowerCase().startsWith(WINDOWS_UNC_DEVICE_PREFIX)) {
    out = "//" + out.slice(WINDOWS_UNC_DEVICE_PREFIX.length)
  } else if (out.startsWith(WINDOWS_DEVICE_PREFIX)) {
    out = out.slice(WINDOWS_DEVICE_PREFIX.length)
  }
  out = stripNtfsAds(out)
  out = stripTrailingDotsSpaces(out)
  return out === text ? null : out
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

function pushVariantCandidate(out: GuardValueCandidate[], seen: Set<string>, normalized: string): void {
  if (seen.has(normalized)) return
  const candidate = makeGuardCandidate(normalized)
  if (candidate === null) return
  seen.add(normalized)
  out.push(candidate)
}

/**
 * Short values are scanned whole (same as before). Oversized values are no
 * longer skipped (fail-open): scan the leading and trailing windows so a
 * protected basename at the end of a very long path is still detected.
 */
function valueCandidates(value: string): GuardValueCandidate[] {
  if (value.length <= MAX_VALUE_SCAN) {
    const normalized = normalizeGuardText(value)
    const candidate = makeGuardCandidate(normalized)
    if (candidate === null) return []
    const variant = normalizeWindowsPathVariant(normalized)
    if (variant === null) return [candidate]
    const variantCandidate = makeGuardCandidate(variant)
    return variantCandidate === null ? [candidate] : [candidate, variantCandidate]
  }
  const out: GuardValueCandidate[] = []
  const seen = new Set<string>()
  const windows = [value.slice(0, MAX_VALUE_SCAN), value.slice(-MAX_VALUE_SCAN)]
  for (let w = 0; w < windows.length; w++) {
    const normalized = normalizeGuardText(windows[w])
    pushVariantCandidate(out, seen, normalized)
    const variant = normalizeWindowsPathVariant(normalized)
    if (variant !== null) pushVariantCandidate(out, seen, variant)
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
 * `options.protect` is a hard protection list: same matching rules, but guardIgnore
 * never exempts it and it applies even when `except` is empty.
 */
export function findToolGuardMatch(
  except: readonly string[],
  guardIgnore: readonly string[],
  tool: string,
  input: unknown,
  options?: { protect?: readonly string[] },
): { kind: "path" | "command"; target: string } | null {
  const exceptList = Array.isArray(except) ? except : EMPTY_GUARD_LIST
  const ignoreList = Array.isArray(guardIgnore) ? guardIgnore : EMPTY_GUARD_LIST
  const protectRaw = options?.protect
  const protectList: readonly unknown[] = Array.isArray(protectRaw) ? protectRaw : EMPTY_GUARD_LIST
  const compiled = compileGuardList(exceptList, ignoreList)
  const protectCompiled = protectList === EMPTY_GUARD_LIST ? null : compileGuardList(protectList, EMPTY_GUARD_LIST)
  const hasProtect = protectCompiled !== null && protectCompiled.patterns.length > 0
  if (compiled.patterns.length === 0 && !hasProtect) return null
  const isProtected = (value: string): boolean => {
    if (compiled.patterns.length > 0 && isProtectedValue(compiled, value)) return true
    return hasProtect && isProtectedValue(protectCompiled as CompiledGuardList, value)
  }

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
    return isProtected(value) ? { kind: "path", target: value } : null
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
      if (isProtected(tokens[t])) return { kind: "command", target: tokens[t] }
    }
  }
  return null
}
