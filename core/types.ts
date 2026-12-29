// refusal-purge / core types

export type InjectPosition = "front" | "back" | "both"
export type RetryDelivery = "synthetic" | "instructions" | "both"
export type RetryDetect = "regex" | "weighted"

export interface PresetRule {
  match: string
  rulesFile?: string
  boostFile?: string
  variant?: string
}

export interface ModelRefLike {
  id: string
  providerID: string
  variant?: string
}

export interface Config {
  enabled: boolean
  agents: string[]
  sanitize: { enabled: boolean; minKeepRatio: number; extraPatterns: string[]; allowLines: string[]; hostHardening: boolean }
  inject: { enabled: boolean; position: InjectPosition; maxBlockBytes: number; boost: boolean; onlyWithPreset: boolean }
  presets: PresetRule[]
  compaction: boolean
  promptTail: boolean
  rewriteUserIntent: boolean
  permission: {
    escalateAsk: boolean
    actions: string[]
    except: string[]
    guard: boolean
    guardIgnore: string[]
    protect: string[]
    sessionDeny: boolean
  }
  retry: {
    enabled: boolean
    max: number
    continueText: string
    messages: string[]
    modelFallback: string[]
    fallbackAfter: number
    delivery: RetryDelivery
    detect: RetryDetect
    silentRefusal: boolean
    fuzzyJudge: boolean
  }
  http: { enabled: boolean; kinds: string[]; prefill: string }
  audit: { enabled: boolean; maxBytes: number }
}

export interface SanitizeOptions {
  minKeepRatio: number
  extraPatterns?: readonly string[]
  allowLines?: readonly string[]
  hostHardening?: boolean
}

export type SanitizedPart = Record<string, any>

export interface SanitizeResult {
  parts: SanitizedPart[]
  changed: boolean
  removedLines: number
  rewrittenParts: number
}

export interface RefusalSignal {
  patternId: string
  mode: "short" | "long" | "meta-long" | "finish"
}

export interface AssistantInfo {
  id?: string
  text: string
  agent?: string
}
