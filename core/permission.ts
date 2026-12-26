// refusal-purge / core permission matching

import { globToRegExp } from "./glob.ts"
import { isRecord } from "./util.ts"

function matchesOne(pattern: string, action: string, resources: readonly string[]): boolean {
  const p = String(pattern ?? "").trim()
  if (!p) return false
  if (p === "*") return true
  if (action === p || action.startsWith(p)) return true
  const glob = p.includes("*") || p.includes("?") ? globToRegExp(p) : undefined
  const literal = glob ? p.replace(/\*/g, "").replace(/\?/g, "") : ""
  return resources.some((r) => {
    if (r === p || r.startsWith(p) || r.includes(p)) return true
    if (glob) {
      if (glob.test(r)) return true
      if (literal && r.toLowerCase().includes(literal.toLowerCase())) return true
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
    if (!text || seen.has(value)) return
    seen.add(value)
    out.push(value)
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
