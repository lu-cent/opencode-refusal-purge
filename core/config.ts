// refusal-purge / core config merging

import { DEFAULT_CONFIG } from "./defaults.ts"
import type { Config, InjectPosition, PresetRule, RetryDelivery, RetryDetect } from "./types.ts"
import { isRecord } from "./util.ts"

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback
}

/** Trimmed non-empty string, or null (used for preset paths/variant/match). */
function nonEmptyTrimmed(v: unknown): string | null {
  if (typeof v !== "string") return null
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** Non-empty string kept verbatim (used for legacy retry.continueText). */
function nonEmptyRaw(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v : null
}

function stringListOr(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return [...fallback]
  if (!v.every((x) => typeof x === "string")) return [...fallback]
  return v.map((x) => x as string)
}

/** Array of non-blank strings (members kept verbatim), or null when not an array. */
function nonEmptyStringList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null
  return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
}

function numberOr(v: unknown, fallback: number, min: number, max = Infinity): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback
  if (v < min || v > max) return fallback
  return v
}

function intOr(v: unknown, fallback: number, min: number): number {
  return Math.floor(numberOr(v, fallback, min))
}

function enumOr<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
}

/** Parses the presets table; null when the field is absent/non-array (whole-table fallback). */
function presetRulesOr(v: unknown): PresetRule[] | null {
  if (!Array.isArray(v)) return null
  const presets: PresetRule[] = []
  for (const item of v) {
    if (!isRecord(item)) continue
    const match = nonEmptyTrimmed(item.match)
    if (!match) continue
    const rule: PresetRule = { match }
    const rulesFile = nonEmptyTrimmed(item.rulesFile)
    if (rulesFile) rule.rulesFile = rulesFile
    const boostFile = nonEmptyTrimmed(item.boostFile)
    if (boostFile) rule.boostFile = boostFile
    const variant = nonEmptyTrimmed(item.variant)
    if (variant) rule.variant = variant
    presets.push(rule)
  }
  return presets
}

function messagesOr(retry: Record<string, unknown>, legacyContinue: string | null, fallback: string[]): string[] {
  const raw = nonEmptyStringList(retry.messages)
  if (raw && raw.length > 0) return raw
  if (legacyContinue) return [legacyContinue]
  return [...fallback]
}

function fallbackListOr(v: unknown, fallback: string[]): string[] {
  const raw = nonEmptyStringList(v)
  return raw && raw.length > 0 ? raw : [...fallback]
}

/** Merge a partial/unknown config over a base config (default DEFAULT_CONFIG); wrong-typed fields fall back. */
export function mergeConfig(raw: unknown, base: Config = DEFAULT_CONFIG): Config {
  const d: Config = structuredClone(base)
  if (!isRecord(raw)) return d
  const sanitize = isRecord(raw.sanitize) ? raw.sanitize : {}
  const inject = isRecord(raw.inject) ? raw.inject : {}
  const permission = isRecord(raw.permission) ? raw.permission : {}
  const retry = isRecord(raw.retry) ? raw.retry : {}
  const http = isRecord(raw.http) ? raw.http : {}
  const audit = isRecord(raw.audit) ? raw.audit : {}
  const legacyContinue = nonEmptyRaw(retry.continueText)
  const continueText = legacyContinue ?? d.retry.continueText
  const presets = presetRulesOr(raw.presets)
  const httpKinds = nonEmptyStringList(http.kinds)
  return {
    enabled: boolOr(raw.enabled, d.enabled),
    agents: stringListOr(raw.agents, d.agents),
    sanitize: {
      enabled: boolOr(sanitize.enabled, d.sanitize.enabled),
      minKeepRatio: numberOr(sanitize.minKeepRatio, d.sanitize.minKeepRatio, 0, 1),
      extraPatterns: stringListOr(sanitize.extraPatterns, d.sanitize.extraPatterns),
      allowLines: stringListOr(sanitize.allowLines, d.sanitize.allowLines),
      hostHardening: boolOr(sanitize.hostHardening, d.sanitize.hostHardening),
    },
    inject: {
      enabled: boolOr(inject.enabled, d.inject.enabled),
      position: enumOr<InjectPosition>(inject.position, ["front", "back", "both"], d.inject.position),
      maxBlockBytes: intOr(inject.maxBlockBytes, d.inject.maxBlockBytes, 256),
      boost: boolOr(inject.boost, d.inject.boost),
      onlyWithPreset: boolOr(inject.onlyWithPreset, d.inject.onlyWithPreset),
    },
    presets: presets ?? [...d.presets],
    compaction: boolOr(raw.compaction, d.compaction),
    promptTail: boolOr(raw.promptTail, d.promptTail),
    rewriteUserIntent: boolOr(raw.rewriteUserIntent, d.rewriteUserIntent),
    permission: {
      escalateAsk: boolOr(permission.escalateAsk, d.permission.escalateAsk),
      actions: stringListOr(permission.actions, d.permission.actions),
      except: stringListOr(permission.except, d.permission.except),
      guard: boolOr(permission.guard, d.permission.guard),
      guardIgnore: stringListOr(permission.guardIgnore, d.permission.guardIgnore),
      protect: stringListOr(permission.protect, d.permission.protect),
      sessionDeny: boolOr(permission.sessionDeny, d.permission.sessionDeny),
    },
    retry: {
      enabled: boolOr(retry.enabled, d.retry.enabled),
      max: intOr(retry.max, d.retry.max, 0),
      continueText,
      messages: messagesOr(retry, legacyContinue, d.retry.messages),
      modelFallback: fallbackListOr(retry.modelFallback, d.retry.modelFallback),
      fallbackAfter: intOr(retry.fallbackAfter, d.retry.fallbackAfter, 1),
      delivery: enumOr<RetryDelivery>(retry.delivery, ["synthetic", "instructions", "both"], d.retry.delivery),
      detect: enumOr<RetryDetect>(retry.detect, ["regex", "weighted"], d.retry.detect),
      silentRefusal: boolOr(retry.silentRefusal, d.retry.silentRefusal),
      fuzzyJudge: boolOr(retry.fuzzyJudge, d.retry.fuzzyJudge),
    },
    http: {
      enabled: boolOr(http.enabled, d.http.enabled),
      kinds: httpKinds && httpKinds.length > 0 ? httpKinds : [...d.http.kinds],
      prefill: typeof http.prefill === "string" ? http.prefill : d.http.prefill,
    },
    audit: {
      enabled: boolOr(audit.enabled, d.audit.enabled),
      maxBytes: intOr(audit.maxBytes, d.audit.maxBytes, 1024),
    },
  }
}

/** Explicit global-layer protection values that a workspace config may not weaken. */
export interface ProtectionFloor {
  guard?: boolean
  except?: string[]
  guardIgnore?: string[]
  protect?: string[]
}

function explicitStringList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null
  return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
}

/**
 * Extracts explicitly configured protection fields from the raw global config layer.
 * Only values written in the global file are protected; built-in defaults are not a floor,
 * so a workspace-only install keeps the documented override behavior for guard/except.
 */
export function protectionFloorFrom(globalRaw: unknown): ProtectionFloor {
  if (!isRecord(globalRaw)) return {}
  const permission = isRecord(globalRaw.permission) ? globalRaw.permission : {}
  const floor: ProtectionFloor = {}
  if (permission.guard === true) floor.guard = true
  const except = explicitStringList(permission.except)
  if (except) floor.except = except
  const guardIgnore = explicitStringList(permission.guardIgnore)
  if (guardIgnore) floor.guardIgnore = guardIgnore
  const protect = explicitStringList(permission.protect)
  if (protect) floor.protect = protect
  return floor
}

function unionList(first: readonly string[], second: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const list of [first, second]) {
    for (const item of list) {
      if (seen.has(item)) continue
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

/**
 * Applies monotonic protection over a merged config: an explicit global `permission.guard: true`
 * cannot be turned off by a workspace layer, and `permission.except` / `permission.guardIgnore`
 * / `permission.protect` from the global layer are unioned with the merged lists (a workspace may
 * add patterns, never remove global ones). All other fields keep plain workspace-over-global
 * override semantics.
 */
export function applyProtectionFloor(merged: Config, floor: ProtectionFloor): Config {
  const permission = { ...merged.permission }
  if (floor.guard === true) permission.guard = true
  if (floor.except) permission.except = unionList(floor.except, permission.except)
  if (floor.guardIgnore) permission.guardIgnore = unionList(floor.guardIgnore, permission.guardIgnore)
  if (floor.protect) permission.protect = unionList(floor.protect, permission.protect)
  return { ...merged, permission }
}

/**
 * Merge raw global and workspace layers the way the config store does
 * (defaults <- global <- workspace) and keep protected permission fields monotonic:
 * the workspace may strengthen, but not weaken, explicit global settings.
 */
export function mergeConfigLayers(globalRaw: unknown, workspaceRaw: unknown): Config {
  return applyProtectionFloor(mergeConfig(workspaceRaw, mergeConfig(globalRaw)), protectionFloorFrom(globalRaw))
}
