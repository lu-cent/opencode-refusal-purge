// refusal-purge / core tool guard (protected path/shell target matching)

import { firstLiteralRun, globToRegExp } from "./glob.ts"
import { isRecord } from "./util.ts"

const GUARD_PATH_KEYS = new Set([
  "filepath",
  "file_path",
  "path",
  "file",
  "files",
  "paths",
  "dir",
  "directory",
  "root",
  "cwd",
  "workdir",
  "target",
  "source",
  "destination",
])
const GUARD_COMMAND_KEYS = new Set(["command", "cmd", "script", "shell"])

type GuardItem = {
  raw: string
  globRe?: RegExp
  literal: string
  isGlob: boolean
}

type CompiledGuardList = {
  patterns: GuardItem[]
  ignores: GuardItem[]
}

const GUARD_LIST_CACHE_LIMIT = 8
const GUARD_LIST_CACHE = new Map<string, CompiledGuardList>()

function compileGuardItem(pattern: string): GuardItem {
  const raw = String(pattern ?? "").trim()
  const isGlob = raw.includes("*") || raw.includes("?")
  return {
    raw,
    globRe: isGlob ? globToRegExp(raw) : undefined,
    literal: isGlob ? firstLiteralRun(raw) : "",
    isGlob,
  }
}

function filterGuardPatterns(list: readonly unknown[]): string[] {
  return list.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
}

function compileGuardList(except: readonly unknown[], guardIgnore: readonly unknown[]): CompiledGuardList {
  const key = except.join("\u0000") + "\u0001" + guardIgnore.join("\u0000")
  const cached = GUARD_LIST_CACHE.get(key)
  if (cached !== undefined) return cached
  const compiled: CompiledGuardList = {
    patterns: filterGuardPatterns(except).map(compileGuardItem),
    ignores: filterGuardPatterns(guardIgnore).map(compileGuardItem),
  }
  GUARD_LIST_CACHE.set(key, compiled)
  if (GUARD_LIST_CACHE.size > GUARD_LIST_CACHE_LIMIT) {
    const oldest = GUARD_LIST_CACHE.keys().next().value
    if (oldest !== undefined) GUARD_LIST_CACHE.delete(oldest)
  }
  return compiled
}

function commandTokens(command: string): string[] {
  return String(command ?? "")
    .split(/[^A-Za-z0-9_.@:~%+\/\\-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t.length <= 500 && !t.includes("://"))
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
  const exceptList: readonly unknown[] = Array.isArray(except) ? except : []
  const ignoreList: readonly unknown[] = Array.isArray(guardIgnore) ? guardIgnore : []
  const { patterns, ignores } = compileGuardList(exceptList, ignoreList)
  if (patterns.length === 0) return null

  const matchesItem = (item: GuardItem, normalized: string, base: string, lower: string): boolean => {
    if (item.isGlob) {
      if (item.literal && !lower.includes(item.literal.toLowerCase())) return false
      const re = item.globRe as RegExp
      return re.test(normalized) || re.test(base)
    }
    const raw = item.raw
    return normalized === raw || base === raw || normalized.endsWith("/" + raw)
  }
  const protectedValue = (value: string): boolean => {
    if (!value || value.length > 2000) return false
    const normalized = String(value ?? "").replace(/\\/g, "/")
    if (!normalized) return false
    const base = normalized.split("/").filter(Boolean).pop() ?? normalized
    const lower = normalized.toLowerCase()
    if (ignores.some((item) => matchesItem(item, normalized, base, lower))) return false
    return patterns.some((item) => matchesItem(item, normalized, base, lower))
  }

  const commands: string[] = []
  const seen = new Set<string>()
  const pathHit = (value: unknown): { kind: "path"; target: string } | null => {
    if (typeof value !== "string" || !value.trim()) return null
    if (seen.has(value)) return null
    seen.add(value)
    return protectedValue(value) ? { kind: "path", target: value } : null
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
      for (const [childKey, childValue] of Object.entries(value)) {
        const hit = walk(childValue, childKey, depth + 1)
        if (hit) return hit
      }
    }
    return null
  }

  const hit = walk(input, "", 0)
  if (hit) return hit
  for (const cmd of commands) {
    for (const token of commandTokens(cmd)) {
      if (protectedValue(token)) return { kind: "command", target: token }
    }
  }
  return null
}
