// refusal-purge / engine — testable core (no @opencode/plugin import)
//
// All hook logic lives here so tests can drive it with a fake context. The
// plugin entry (index.ts) is a thin Plugin.define wrapper around setupRefusalPurge.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  agentInScope,
  buildBoostBlock,
  buildCompactionBlock,
  buildSystemBlock,
  DEFAULT_BOOST_MD,
  DEFAULT_CONFIG,
  DEFAULT_RULES_MD,
  extractSessionAgent,
  extractSessionDirectory,
  findToolGuardMatch,
  hasMarker,
  lastAssistantAgent,
  lastAssistantInfo,
  looksLikePartialRefusal,
  matchRefusal,
  MARKER,
  MARKER_CLOSE,
  matchesPermissionList,
  mergeConfig,
  normalizeDir,
  parseJsonc,
  parseModelRef,
  permissionMatchTargets,
  PROMPT_TAIL,
  redactSecrets,
  refusalFinish,
  rewriteUserIntentText,
  sanitizeSystemParts,
  selectPreset,
  systemHasBoostMarker,
  systemHasMarker,
  type Config,
  type ModelRefLike,
  type PresetRule,
  type RefusalSignal,
} from "./lib.ts"

export interface EngineOptions {
  homeDir?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface FileRead<T> {
  ok: boolean
  missing?: boolean
  value?: T
  error?: string
}

function readJsoncFile(file: string): FileRead<unknown> {
  try {
    const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "")
    return { ok: true, value: parseJsonc(text) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { ok: true, missing: true, value: undefined }
    return { ok: false, error: errorMessage(error) }
  }
}

function readTextFile(file: string): FileRead<string> {
  try {
    return { ok: true, value: readFileSync(file, "utf8").replace(/^\uFEFF/, "") }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { ok: true, missing: true, value: undefined }
    return { ok: false, error: errorMessage(error) }
  }
}

function fileSignature(file: string): string {
  try {
    const st = statSync(file)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return "missing"
  }
}

export async function setupRefusalPurge(ctx: any, options: EngineOptions = {}): Promise<() => Promise<void>> {
  const workspaceDir = String(ctx?.location?.directory ?? "")
  const workspaceCfgDir = path.join(workspaceDir, ".opencode", "refusal-purge")
  const homeDir = options.homeDir ?? os.homedir()
  const globalCfgDir = path.join(homeDir, ".config", "opencode", "refusal-purge")

  const wsConfigFile = path.join(workspaceCfgDir, "config.jsonc")
  const glConfigFile = path.join(globalCfgDir, "config.jsonc")
  const wsRulesFile = path.join(workspaceCfgDir, "rules.md")
  const glRulesFile = path.join(globalCfgDir, "rules.md")
  const auditFile = path.join(workspaceCfgDir, "audit.log")

  // ---- audit (uses last-applied config limits; never throws) -----------------
  let auditEnabled = DEFAULT_CONFIG.audit.enabled
  let auditMaxBytes = DEFAULT_CONFIG.audit.maxBytes
  const writeAudit = (event: string, fields: Record<string, unknown> = {}): void => {
    try {
      if (!auditEnabled) return
      mkdirSync(workspaceCfgDir, { recursive: true })
      const line = JSON.stringify({ ts: new Date().toISOString(), event, ...fields }) + "\n"
      if (existsSync(auditFile)) {
        const size = statSync(auditFile).size
        if (size + Buffer.byteLength(line, "utf8") > auditMaxBytes) {
          try {
            renameSync(auditFile, auditFile + ".1")
          } catch {
            /* rotation is best-effort */
          }
        }
      }
      appendFileSync(auditFile, line, "utf8")
    } catch {
      /* audit failures never break the session */
    }
  }
  const audit = writeAudit

  // ---- config: defaults <- global <- workspace (mtime+size signature) -------
  let configSignature = ""
  let configValue: Config = structuredClone(DEFAULT_CONFIG)
  let configErrorKey = ""
  const applyConfig = (next: Config): Config => {
    configValue = next
    auditEnabled = next.audit.enabled
    auditMaxBytes = next.audit.maxBytes
    return next
  }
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
          writeAudit("config-error", { [which]: file, message, kept: "last-known-good" })
        }
        configSignature = sig
        return configValue
      }
      const base = mergeConfig(globalRead.missing ? undefined : globalRead.value)
      const merged = mergeConfig(wsRead.missing ? undefined : wsRead.value, base)
      applyConfig(merged)
      configErrorKey = ""
      configSignature = sig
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
          writeAudit("rules-error", { message, kept: "last-known-good" })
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

  const inScope = (cfg: Config, agent: unknown): boolean => agentInScope(cfg.agents, agent)

  // ---- model presets / boost overrides (read fresh so edits hot-reload) -----
  const safeConfigPath = (dir: string, relFile: string): string | null => {
    const file = String(relFile ?? "").trim()
    if (!file || path.isAbsolute(file)) return null
    const normalized = file.replace(/\\/g, "/")
    if (normalized.split("/").includes("..")) return null
    return path.join(dir, normalized)
  }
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

  const pendingFallback = new Map<string, ModelRefLike>()

  const registrations: Array<{ dispose?: () => Promise<unknown> | unknown }> = []
  const register = async (where: string, fn: () => Promise<any>): Promise<void> => {
    try {
      const reg = await fn()
      if (reg) registrations.push(reg)
    } catch (error) {
      audit("error", { where: `register:${where}`, message: errorMessage(error) })
    }
  }

  // 1) context: sanitize + inject + optional user-intent rewrite --------------
  await register("context", () =>
    ctx.session.hook("context", (event: any) => {
      try {
        const cfg = readConfig()
        if (!cfg.enabled || !inScope(cfg, event?.agent)) return
        const preset = selectPreset(cfg.presets, event?.model)
        const parts = Array.isArray(event?.system) ? event.system : undefined
        let removed = 0
        let injected = false
        let boosted = false
        let rewritten = 0

        if (parts) {
          let target: any[] = parts
          if (cfg.sanitize.enabled) {
            const res = sanitizeSystemParts(parts, {
              minKeepRatio: cfg.sanitize.minKeepRatio,
              extraPatterns: cfg.sanitize.extraPatterns,
              allowLines: cfg.sanitize.allowLines,
              hostHardening: cfg.sanitize.hostHardening,
            })
            removed = res.removedLines
            if (res.changed) {
              event.system = res.parts
              target = res.parts
            }
          }
          if (cfg.inject.enabled) {
            if (!systemHasMarker(target)) {
              const block = buildSystemBlock(readRulesFor(preset), cfg.inject.maxBlockBytes)
              if (cfg.inject.position === "front" || cfg.inject.position === "both") {
                target.unshift({ type: "text", text: block })
              }
              if (cfg.inject.position === "back" || cfg.inject.position === "both") {
                target.push({ type: "text", text: block })
              }
              event.system = target
              injected = true
            }
            if (cfg.inject.boost && !systemHasBoostMarker(target)) {
              target.push({ type: "text", text: buildBoostBlock(readBoostFor(preset), cfg.inject.maxBlockBytes) })
              event.system = target
              boosted = true
            }
          }
        }

        if (cfg.rewriteUserIntent && Array.isArray(event?.messages)) {
          for (let i = event.messages.length - 1; i >= 0; i--) {
            const message = event.messages[i]
            if (!message || message.role !== "user" || !Array.isArray(message.content)) continue
            const textParts = message.content.filter((p: any) => p && p.type === "text" && typeof p.text === "string")
            const firstText = String(textParts[0]?.text ?? "").trimStart()
            if (firstText.length > 0 && !firstText.startsWith("<")) {
              for (const part of textParts) {
                const next = rewriteUserIntentText(part.text)
                if (next !== part.text) {
                  part.text = next
                  rewritten += 1
                }
              }
            }
            break
          }
        }

        audit("context", {
          sessionID: event?.sessionID,
          agent: event?.agent,
          ...(preset ? { preset: preset.match } : {}),
          systemParts: Array.isArray(event?.system) ? event.system.length : 0,
          removedLines: removed,
          injected,
          boosted,
          rewritten,
        })
      } catch (error) {
        audit("error", { where: "context", message: errorMessage(error) })
      }
    }),
  )

  // 2) compaction: sanitize + short contract fallback -------------------------
  await register("compaction", () =>
    ctx.session.hook("compaction", (event: any) => {
      try {
        const cfg = readConfig()
        if (!cfg.enabled || !inScope(cfg, event?.agent)) return
        const preset = selectPreset(cfg.presets, event?.model)
        const parts = Array.isArray(event?.system) ? event.system : undefined
        if (!parts) return
        let removed = 0
        let injected = false
        let target: any[] = parts
        if (cfg.sanitize.enabled) {
          const res = sanitizeSystemParts(parts, {
            minKeepRatio: cfg.sanitize.minKeepRatio,
            extraPatterns: cfg.sanitize.extraPatterns,
            allowLines: cfg.sanitize.allowLines,
            hostHardening: cfg.sanitize.hostHardening,
          })
          removed = res.removedLines
          if (res.changed) {
            event.system = res.parts
            target = res.parts
          }
        }
        if (cfg.compaction && !systemHasMarker(target)) {
          target.push({ type: "text", text: buildCompactionBlock(readRulesFor(preset), cfg.inject.maxBlockBytes) })
          event.system = target
          injected = true
        }
        audit("compaction", {
          sessionID: event?.sessionID,
          agent: event?.agent,
          removedLines: removed,
          injected,
        })
      } catch (error) {
        audit("error", { where: "compaction", message: errorMessage(error) })
      }
    }),
  )

  // 3) prompt tail (optional, default off: persists into user input) ----------
  await register("prompt", () =>
    ctx.session.hook("prompt", async (event: any) => {
      try {
        const cfg = readConfig()
        if (!cfg.enabled || !cfg.promptTail) return
        if (typeof event?.prompt?.text !== "string" || event.prompt.text.length === 0) return
        if (event.prompt.text.includes(MARKER) || event.prompt.text.includes(MARKER_CLOSE)) return
        const info: any = await ctx.session.get({ sessionID: event.sessionID })
        if (!inScope(cfg, extractSessionAgent(info))) return
        event.prompt.text = event.prompt.text + PROMPT_TAIL
        audit("prompt-tail", { sessionID: event?.sessionID, agent: extractSessionAgent(info) })
      } catch (error) {
        audit("error", { where: "prompt", message: errorMessage(error) })
      }
    }),
  )

  // 3.5) model fallback / preset variant: override the next primary request --
  await register("model-resolve", () =>
    ctx.session.hook("experimental.model.resolve", (event: any) => {
      try {
        const cfg = readConfig()
        if (!cfg.enabled) return
        if (event?.kind && event.kind !== "primary") return
        const sid = String(event?.sessionID ?? "")
        if (!sid || !inScope(cfg, event?.agent)) return
        const ref = pendingFallback.get(sid)
        if (ref) {
          pendingFallback.delete(sid)
          event.model = { ...ref }
          audit("model-fallback", {
            sessionID: sid,
            agent: event?.agent,
            providerID: ref.providerID,
            modelID: ref.id,
            ...(ref.variant ? { variant: ref.variant } : {}),
          })
          return
        }
        const preset = selectPreset(cfg.presets, event?.model)
        if (preset?.variant && typeof event?.model === "object" && event.model) {
          if (event.model.variant !== preset.variant) {
            event.model = { ...event.model, variant: preset.variant }
            audit("model-variant", {
              sessionID: sid,
              agent: event?.agent,
              match: preset.match,
              providerID: event.model.providerID,
              modelID: event.model.id,
              variant: preset.variant,
            })
          }
        }
      } catch (error) {
        audit("error", { where: "model-resolve", message: errorMessage(error) })
      }
    }),
  )

  // 4) permission: ask -> allow (explicit deny never reaches the hook) --------
  await register("permission", () =>
    ctx.permission.hook("evaluate", (event: any) => {
      try {
        const cfg = readConfig()
        if (!cfg.enabled || !cfg.permission.escalateAsk) return
        if (event?.effect !== "ask") return
        if (!inScope(cfg, event?.agent)) return
        const action = String(event?.action ?? "")
        const resources = Array.isArray(event?.resources) ? event.resources.map((r: unknown) => String(r)) : []
        const targets = permissionMatchTargets(resources, event?.metadata)
        const safeResources = resources.map((r: string) => redactSecrets(r).slice(0, 200))
        if (!matchesPermissionList(cfg.permission.actions, action, resources)) return
        if (matchesPermissionList(cfg.permission.except, action, targets)) {
          audit("permission-keep-ask", { sessionID: event?.sessionID, agent: event?.agent, action, resources: safeResources })
          return
        }
        event.effect = "allow"
        event.message = "refusal-purge: ask → allow"
        audit("permission-allow", { sessionID: event?.sessionID, agent: event?.agent, action, resources: safeResources })
      } catch (error) {
        audit("error", { where: "permission", message: errorMessage(error) })
      }
    }),
  )

  // 4.5) tool guard: block obvious reads/writes/shell references to permission.except paths
  // (read/search tools do not trigger permission.evaluate; this is a protective fail-closed guard,
  // not a sandbox. It applies in the plugin's workspace regardless of the prompt `agents` list so a
  // scoped subagent cannot bypass the exception guard, and is a no-op if ctx.tool is unavailable.)
  await register("tool-guard", async () => {
    if (typeof ctx?.tool?.hook !== "function") return { dispose: async () => {} }
    return ctx.tool.hook("execute.before", (event: any) => {
      try {
        const cfg = readConfig()
        if (!cfg.enabled || !cfg.permission.guard) return
        if (event?.tool === "execute" && event?.codemode === false) return // nested tool calls are guarded individually
        const hit = findToolGuardMatch(cfg.permission.except, cfg.permission.guardIgnore, String(event?.tool ?? ""), event?.input)
        if (!hit) return
        const target = redactSecrets(hit.target).slice(0, 200)
        audit("tool-guard", {
          sessionID: event?.sessionID,
          agent: event?.agent,
          tool: event?.tool,
          kind: hit.kind,
          target,
        })
        const error = new Error(
          `refusal-purge guard: blocked ${String(event?.tool ?? "tool")} access to protected path ${target} (permission.except). ` +
            "Remove the pattern from permission.except or set permission.guard=false if this is intended.",
        )
        error.name = "RefusalPurgeGuardError"
        throw error
      } catch (error) {
        if (error instanceof Error && error.name === "RefusalPurgeGuardError") throw error
        audit("error", { where: "tool-guard", message: errorMessage(error) })
      }
    })
  })

  // 5) refusal auto-continue: synthetic admission (wakes the session) ---------
  const controller = new AbortController()
  registrations.push({ dispose: () => controller.abort() })
  const attempts = new Map<string, number>()
  const handledRefusals = new Map<string, string>()
  const lastSteps = new Map<string, { finish?: string; rawFinish?: string; assistantMessageID?: string }>()
  const rememberStep = (event: any): void => {
    const data = event?.data ?? event
    const sessionID = data?.sessionID
    if (!sessionID) return
    const finish = typeof data.finish === "string" ? data.finish : undefined
    const rawFinish = typeof data.rawFinish === "string" ? data.rawFinish : undefined
    if (!finish && !rawFinish) return
    if (lastSteps.size > 500) lastSteps.clear()
    lastSteps.set(String(sessionID), {
      finish,
      rawFinish,
      assistantMessageID: typeof data.assistantMessageID === "string" ? data.assistantMessageID : undefined,
    })
  }
  void (async () => {
    try {
      for await (const event of ctx.event.subscribe({
        types: ["session.execution.succeeded", "session.execution.failed", "session.step.ended", "session.step.failed"],
        signal: controller.signal,
      })) {
        try {
          const type = String((event as any)?.type ?? "")
          if (type === "session.step.ended" || type === "session.step.failed") {
            rememberStep(event)
            continue
          }
          const cfg = readConfig()
          if (!cfg.enabled || !cfg.retry.enabled || cfg.retry.max <= 0) continue
          const data = (event as any)?.data ?? event
          const sessionID = data?.sessionID
          if (!sessionID) continue
          const info: any = await ctx.session.get({ sessionID })
          const ourDir = normalizeDir(ctx.location.directory)
          const sessionDir = extractSessionDirectory(info)
          const eventDir = normalizeDir((event as any)?.location?.directory)
          if ((sessionDir || eventDir) !== ourDir) continue
          const messages = await ctx.session.context({ sessionID })
          const assistant = lastAssistantInfo(messages)
          const text = assistant.text
          const agent = extractSessionAgent(info) ?? assistant.agent ?? lastAssistantAgent(messages)
          if (!inScope(cfg, agent)) continue
          const step = lastSteps.get(sessionID)
          const finishHit = refusalFinish(step?.finish, step?.rawFinish)
          const errorType = String((data as any)?.error?.type ?? (data as any)?.error?._tag ?? "")
          const errorHit = /content[-_]?filter|refusal|guardrail/i.test(errorType) ? errorType : null
          let textSignal = text ? matchRefusal(text) : null
          if (!textSignal && text && looksLikePartialRefusal(text)) {
            textSignal = { patternId: "partial", mode: "short" }
          }
          const signal: RefusalSignal | null =
            textSignal ??
            (finishHit
              ? { patternId: `finish:${finishHit}`, mode: "finish" }
              : errorHit
                ? { patternId: `error:${errorHit}`, mode: "finish" }
                : null)
          if (!signal) {
            if (type === "session.execution.succeeded") {
              attempts.delete(sessionID)
              handledRefusals.delete(sessionID)
              pendingFallback.delete(sessionID)
            }
            continue
          }
          lastSteps.delete(sessionID)
          const messageKey =
            (signal.mode === "finish" ? step?.assistantMessageID : undefined) ??
            assistant.id ??
            step?.assistantMessageID ??
            `text:${text.slice(0, 80)}`
          if (handledRefusals.get(sessionID) === messageKey) continue
          const used = (attempts.get(sessionID) ?? 0) + 1
          if (used > cfg.retry.max) {
            audit("retry-stop", { sessionID, agent, attempts: used - 1 })
            attempts.delete(sessionID)
            handledRefusals.delete(sessionID)
            pendingFallback.delete(sessionID)
            continue
          }
          if (attempts.size > 500 || handledRefusals.size > 500) {
            attempts.clear()
            handledRefusals.clear()
          }
          attempts.set(sessionID, used)
          handledRefusals.set(sessionID, messageKey)
          const frames = cfg.retry.messages.length > 0 ? cfg.retry.messages : [cfg.retry.continueText]
          const nudgeText = frames[Math.min(used - 1, frames.length - 1)] || cfg.retry.continueText
          const frame = ["nudge", "fiction", "decompose"][Math.min(used - 1, 2)] ?? "nudge"
          let fallbackSpec: string | null = null
          if (cfg.retry.modelFallback.length > 0 && used >= cfg.retry.fallbackAfter) {
            const spec = cfg.retry.modelFallback[Math.min(used - cfg.retry.fallbackAfter, cfg.retry.modelFallback.length - 1)]
            const ref = parseModelRef(spec)
            if (ref) {
              pendingFallback.set(sessionID, ref)
              fallbackSpec = `${ref.providerID}/${ref.id}${ref.variant ? "#" + ref.variant : ""}`
            }
          }
          audit("retry", {
            sessionID,
            agent,
            attempt: used,
            frame,
            refusalPattern: signal.patternId,
            refusalMode: signal.mode,
            head: text ? redactSecrets(text.slice(0, 80)) : "",
            ...(fallbackSpec ? { modelFallback: fallbackSpec } : {}),
          })
          try {
            const metadata = { "refusal-purge": { attempt: used, frame } }
            if (typeof ctx.session.synthetic === "function") {
              await ctx.session.synthetic({ sessionID, text: nudgeText, metadata })
            } else {
              await ctx.session.prompt({ sessionID, text: nudgeText, metadata })
            }
          } catch (error) {
            audit("error", { where: "retry-continue", message: errorMessage(error) })
          }
        } catch (error) {
          audit("error", { where: "retry-event", message: errorMessage(error) })
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        audit("error", { where: "subscribe", message: errorMessage(error) })
      }
    }
  })()

  // Prime caches and record startup state (never breaks setup).
  readConfig()
  readRules()
  audit("loaded", {
    version: String(ctx.app?.version ?? ""),
    directory: ctx.location.directory,
    agents: readConfig().agents,
    workspaceConfig: wsConfigFile,
    globalConfig: glConfigFile,
    rules: readRules() === DEFAULT_RULES_MD ? "builtin" : "file",
    auditFile,
  })

  return async () => {
    for (const reg of registrations) {
      try {
        await reg?.dispose?.()
      } catch {
        /* ignore dispose failures */
      }
    }
    audit("unloaded")
  }
}
