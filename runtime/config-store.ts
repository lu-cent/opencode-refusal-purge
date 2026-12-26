import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { DEFAULT_BOOST_MD, DEFAULT_CONFIG, DEFAULT_RULES_MD, mergeConfig, parseJsonc } from "../lib.ts"
import type { Config, PresetRule } from "../lib.ts"

export interface ConfigStoreOptions {
  workspaceCfgDir: string
  globalCfgDir: string
  audit: (event: string, fields?: Record<string, unknown>) => void
  onConfigApplied?: (cfg: Config) => void
}

export interface ConfigStore {
  readConfig(): Config
  readRules(): string
  readRulesFor(preset: PresetRule | null): string
  readBoostFor(preset: PresetRule | null): string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface FileRead<T> {
  ok: boolean
  missing?: boolean
  value?: T
  error?: string
}

export function readJsoncFile(file: string): FileRead<unknown> {
  try {
    const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "")
    return { ok: true, value: parseJsonc(text) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { ok: true, missing: true, value: undefined }
    return { ok: false, error: errorMessage(error) }
  }
}

export function readTextFile(file: string): FileRead<string> {
  try {
    return { ok: true, value: readFileSync(file, "utf8").replace(/^\uFEFF/, "") }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { ok: true, missing: true, value: undefined }
    return { ok: false, error: errorMessage(error) }
  }
}

export function fileSignature(file: string): string {
  try {
    const st = statSync(file)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return "missing"
  }
}

export function safeConfigPath(dir: string, relFile: string): string | null {
  const file = String(relFile ?? "").trim()
  if (!file || path.isAbsolute(file)) return null
  const normalized = file.replace(/\\/g, "/")
  if (normalized.split("/").includes("..")) return null
  return path.join(dir, normalized)
}

// Config/rules/override store with mtime+size signature caching (no TTL or
// watch: every read performs the same statSync probes as the original engine).
export function createConfigStore(opts: ConfigStoreOptions): ConfigStore {
  const { workspaceCfgDir, globalCfgDir, audit, onConfigApplied } = opts
  const wsConfigFile = path.join(workspaceCfgDir, "config.jsonc")
  const glConfigFile = path.join(globalCfgDir, "config.jsonc")
  const wsRulesFile = path.join(workspaceCfgDir, "rules.md")
  const glRulesFile = path.join(globalCfgDir, "rules.md")

  // ---- config: defaults <- global <- workspace (mtime+size signature) -------
  let configSignature = ""
  let configValue: Config = structuredClone(DEFAULT_CONFIG)
  let configErrorKey = ""
  const readConfig = (): Config => {
    const sig = `${fileSignature(glConfigFile)}|${fileSignature(wsConfigFile)}`
    if (sig !== configSignature) {
      const globalRead = readJsoncFile(glConfigFile)
      const wsRead = readJsoncFile(wsConfigFile)
      if (!globalRead.ok || !wsRead.ok) {
        const which = !globalRead.ok ? "global" : "workspace"
        const file = !globalRead.ok ? glConfigFile : wsConfigFile
        const message = !globalRead.ok ? `global: ${globalRead.error}` : `workspace: ${wsRead.error}`
        if (message !== configErrorKey) {
          configErrorKey = message
          audit("config-error", { [which]: file, message, kept: "last-known-good" })
        }
        configSignature = sig
        return configValue
      }
      const base = mergeConfig(globalRead.missing ? undefined : globalRead.value)
      const merged = mergeConfig(wsRead.missing ? undefined : wsRead.value, base)
      configValue = merged
      configErrorKey = ""
      configSignature = sig
      onConfigApplied?.(merged)
    }
    return configValue
  }

  // ---- rules: workspace rules.md <- global rules.md <- built-in defaults -----
  let rulesSignature = ""
  let rulesValue = DEFAULT_RULES_MD
  let rulesErrorKey = ""
  const readRules = (): string => {
    const sig = `${fileSignature(glRulesFile)}|${fileSignature(wsRulesFile)}`
    if (sig !== rulesSignature) {
      const globalRead = readTextFile(glRulesFile)
      const wsRead = readTextFile(wsRulesFile)
      if (!globalRead.ok || !wsRead.ok) {
        const message = !globalRead.ok ? `global: ${globalRead.error}` : `workspace: ${wsRead.error}`
        if (message !== rulesErrorKey) {
          rulesErrorKey = message
          audit("rules-error", { message, kept: "last-known-good" })
        }
        rulesSignature = sig
        return rulesValue
      }
      const wsText = wsRead.missing ? "" : String(wsRead.value ?? "").trim()
      const glText = globalRead.missing ? "" : String(globalRead.value ?? "").trim()
      rulesValue = wsText.length > 0 ? wsText : glText.length > 0 ? glText : DEFAULT_RULES_MD
      rulesErrorKey = ""
      rulesSignature = sig
    }
    return rulesValue
  }

  // ---- model presets / boost overrides (read fresh so edits hot-reload) -----
  const overrideCache = new Map<string, { sig: string; text: string | null }>()
  const readOverrideText = (relFile?: string): string | null => {
    if (!relFile || typeof relFile !== "string") return null
    for (const dir of [workspaceCfgDir, globalCfgDir]) {
      const file = safeConfigPath(dir, relFile)
      if (!file) continue
      const sig = fileSignature(file)
      const cached = overrideCache.get(file)
      if (cached && cached.sig === sig) {
        if (cached.text) return cached.text
        continue
      }
      let text: string | null = null
      try {
        if (existsSync(file)) {
          const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim()
          if (raw) text = raw
        }
      } catch {
        text = null
      }
      overrideCache.set(file, { sig, text })
      if (text) return text
    }
    return null
  }

  const readRulesFor = (preset: PresetRule | null): string => readOverrideText(preset?.rulesFile) ?? readRules()
  const readBoostFor = (preset: PresetRule | null): string =>
    readOverrideText(preset?.boostFile) ?? readOverrideText("boost.md") ?? DEFAULT_BOOST_MD

  return { readConfig, readRules, readRulesFor, readBoostFor }
}
