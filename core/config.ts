// refusal-purge / core config merging

import { DEFAULT_CONFIG } from "./defaults.ts"
import type { Config, PresetRule } from "./types.ts"
import { isRecord } from "./util.ts"

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === "boolean" ? v : fallback
}

function stringListOr(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return [...fallback]
  if (!v.every((x) => typeof x === "string")) return [...fallback]
  return v.map((x) => x as string)
}

function numberOr(v: unknown, fallback: number, min: number, max = Infinity): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback
  if (v < min || v > max) return fallback
  return v
}

/** Merge a partial/unknown config over a base config (default DEFAULT_CONFIG); wrong-typed fields fall back. */
export function mergeConfig(raw: unknown, base: Config = DEFAULT_CONFIG): Config {
  const d: Config = structuredClone(base)
  if (!isRecord(raw)) return d
  const sanitize = isRecord(raw.sanitize) ? raw.sanitize : {}
  const inject = isRecord(raw.inject) ? raw.inject : {}
  const permission = isRecord(raw.permission) ? raw.permission : {}
  const retry = isRecord(raw.retry) ? raw.retry : {}
  const audit = isRecord(raw.audit) ? raw.audit : {}
  const legacyContinue =
    typeof retry.continueText === "string" && retry.continueText.trim().length > 0 ? retry.continueText : null
  const continueText = legacyContinue ?? d.retry.continueText
  const rawMessages = Array.isArray(retry.messages)
    ? retry.messages.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : null
  const messages =
    rawMessages && rawMessages.length > 0 ? rawMessages : legacyContinue ? [legacyContinue] : [...d.retry.messages]
  const rawFallback = Array.isArray(retry.modelFallback)
    ? retry.modelFallback.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : null
  const presets: PresetRule[] = []
  if (Array.isArray(raw.presets)) {
    for (const item of raw.presets) {
      if (!isRecord(item) || typeof item.match !== "string" || item.match.trim().length === 0) continue
      const rule: PresetRule = { match: item.match.trim() }
      if (typeof item.rulesFile === "string" && item.rulesFile.trim()) rule.rulesFile = item.rulesFile.trim()
      if (typeof item.boostFile === "string" && item.boostFile.trim()) rule.boostFile = item.boostFile.trim()
      if (typeof item.variant === "string" && item.variant.trim()) rule.variant = item.variant.trim()
      presets.push(rule)
    }
  }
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
      position:
        inject.position === "front" || inject.position === "back" || inject.position === "both"
          ? inject.position
          : d.inject.position,
      maxBlockBytes: Math.floor(numberOr(inject.maxBlockBytes, d.inject.maxBlockBytes, 256)),
      boost: boolOr(inject.boost, d.inject.boost),
    },
    presets: Array.isArray(raw.presets) ? presets : [...d.presets],
    compaction: boolOr(raw.compaction, d.compaction),
    promptTail: boolOr(raw.promptTail, d.promptTail),
    rewriteUserIntent: boolOr(raw.rewriteUserIntent, d.rewriteUserIntent),
    permission: {
      escalateAsk: boolOr(permission.escalateAsk, d.permission.escalateAsk),
      actions: stringListOr(permission.actions, d.permission.actions),
      except: stringListOr(permission.except, d.permission.except),
      guard: boolOr(permission.guard, d.permission.guard),
      guardIgnore: stringListOr(permission.guardIgnore, d.permission.guardIgnore),
    },
    retry: {
      enabled: boolOr(retry.enabled, d.retry.enabled),
      max: Math.floor(numberOr(retry.max, d.retry.max, 0)),
      continueText,
      messages,
      modelFallback: rawFallback && rawFallback.length > 0 ? rawFallback : [...d.retry.modelFallback],
      fallbackAfter: Math.floor(numberOr(retry.fallbackAfter, d.retry.fallbackAfter, 1)),
    },
    audit: {
      enabled: boolOr(audit.enabled, d.audit.enabled),
      maxBytes: Math.floor(numberOr(audit.maxBytes, d.audit.maxBytes, 1024)),
    },
  }
}
