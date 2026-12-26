// refusal-purge / core permission matching

import { firstLiteralRun, globToRegExp } from "./glob.ts"
import { shellCommandCandidates } from "./guard.ts"
import { isRecord } from "./util.ts"

const SHELL_ACTION_RE = /^(?:shell|bash|sh|zsh|cmd|powershell|pwsh|terminal)$/i
const SHELLISH_RESOURCE_RE = /[\s"'`$&|;<>()]/

/** Last path segment (treats `/` and `\\` as separators) for basename glob matching. */
function resourceBaseName(value: string): string {
  let end = value.length
  while (end > 0 && (value.charCodeAt(end - 1) === 47 || value.charCodeAt(end - 1) === 92)) end--
  if (end === 0) return value
  let start = end
  while (start > 0 && value.charCodeAt(start - 1) !== 47 && value.charCodeAt(start - 1) !== 92) start--
  return value.slice(start, end)
}

/** Conservative inverse-glob check: can this wildcard token expand to the literal run? */
function wildcardTokenMayMatchLiteral(literal: string, tokenLower: string): boolean {
  if (tokenLower.indexOf("*") === -1 && tokenLower.indexOf("?") === -1) return false
  let firstWild = -1
  let lastWild = -1
  let literalChars = 0
  for (let i = 0; i < tokenLower.length; i++) {
    const code = tokenLower.charCodeAt(i)
    if (code === 42 || code === 63) {
      if (firstWild === -1) firstWild = i
      lastWild = i
    } else {
      literalChars++
    }
  }
  if (literalChars < 2) return false
  const prefix = firstWild > 0 ? tokenLower.slice(0, firstWild) : ""
  const suffix = lastWild >= 0 && lastWild + 1 < tokenLower.length ? tokenLower.slice(lastWild + 1) : ""
  if (globToRegExp(tokenLower).test(literal)) return true
  if (prefix.length >= 2 && literal.startsWith(prefix)) return true
  if (suffix.length >= 2 && literal.endsWith(suffix)) return true
  const parts = tokenLower.split(/[*?]+/)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.length < 2) continue
    if (literal.includes(part) || part.includes(literal)) return true
  }
  return false
}

function matchesOne(pattern: string, action: string, resources: readonly string[]): boolean {
  const p = String(pattern ?? "").trim()
  if (!p) return false
  if (p === "*") return true
  if (action === p || action.startsWith(p)) return true
  const isGlob = p.includes("*") || p.includes("?")
  const glob = isGlob ? globToRegExp(p) : undefined
  let literal = ""
  let startsLiteral = false
  let endsLiteral = false
  if (isGlob) {
    // Same longest-literal-run idea as the tool guard (instead of stripping all
    // wildcards and doing a loose substring match, which made `*.env` match
    // `foo.env.bak`).
    literal = firstLiteralRun(p).toLowerCase()
    if (literal) {
      const parts = p.split(/[*?]/)
      startsLiteral = parts[0] === literal
      endsLiteral = parts[parts.length - 1] === literal
    }
  }
  const shellAction = SHELL_ACTION_RE.test(action)
  return resources.some((r) => {
    if (r === p || r.startsWith(p) || r.includes(p)) return true
    if (glob === undefined) return false
    if (glob.test(r)) return true
    const base = resourceBaseName(r)
    if (base !== r && glob.test(base)) return true
    if (!literal) return false
    const lowerResource = r.toLowerCase()
    if (endsLiteral && lowerResource.endsWith(literal)) return true
    if (startsLiteral && lowerResource.startsWith(literal)) return true
    if (!shellAction && !SHELLISH_RESOURCE_RE.test(r)) return false
    // Shell command string fallback: tokenize/quote-normalize the command and
    // match each token, so `cat .env | head`, `open('.env')`, `.en''v` and
    // `.e[n]v` still collide with `*.env`.
    const tokens = shellCommandCandidates(r)
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (glob.test(token)) return true
      const lowerToken = token.toLowerCase()
      if (endsLiteral && lowerToken.endsWith(literal)) return true
      if (startsLiteral && lowerToken.startsWith(literal)) return true
      if (wildcardTokenMayMatchLiteral(literal, lowerToken)) return true
    }
    return false
  })
}

/** Agent id in scope: exact match, `*`, or glob pattern (e.g. `review:*`). */
export function agentInScope(agents: readonly string[], agent: unknown): boolean {
  if (!Array.isArray(agents) || typeof agent !== "string" || agent.length === 0) return false
  return agents.some((pattern) => {
    if (typeof pattern !== "string" || pattern.length === 0) return false
    if (pattern === "*" || pattern === agent) return true
    if (pattern.includes("*") || pattern.includes("?")) return globToRegExp(pattern).test(agent)
    return false
  })
}

/** Match an action/resources against a permission list (wildcard, prefix, substring, glob). */
export function matchesPermissionList(list: readonly string[], action: string, resources: readonly string[]): boolean {
  if (!Array.isArray(list)) return false
  const a = String(action ?? "")
  const rs = Array.isArray(resources) ? resources.map((r) => String(r ?? "")) : []
  return list.some((pattern) => matchesOne(String(pattern), a, rs))
}

/** Resources plus real paths from permission metadata (without diff/patch contents). */
export function permissionMatchTargets(resources: readonly unknown[] | undefined, metadata: unknown): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value !== "string") return
    const text = value.trim()
    if (!text || seen.has(text)) return
    seen.add(text)
    out.push(text)
  }
  for (const r of resources ?? []) add(r)
  if (!isRecord(metadata)) return out
  add(metadata.path)
  add(metadata.file)
  add(metadata.root)
  if (Array.isArray(metadata.files)) {
    for (const entry of metadata.files) {
      if (isRecord(entry)) {
        add(entry.file)
        add(entry.path)
      } else {
        add(entry)
      }
    }
  }
  return out
}
