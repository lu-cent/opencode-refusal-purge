// refusal-purge / engine — testable core (no @opencode/plugin import)
//
// All hook logic lives here so tests can drive it with a fake context. The
// plugin entry (index.ts) is a thin Plugin.define wrapper around setupRefusalPurge.
// I/O and state live in runtime/{audit,config-store,retry}.ts; this file only
// assembles them and registers the hooks.

import os from "node:os"
import path from "node:path"
import { createAuditWriter } from "./runtime/audit.ts"
import { createConfigStore } from "./runtime/config-store.ts"
import { createRetryController } from "./runtime/retry.ts"
import type { RetryEscalation } from "./runtime/retry.ts"
import {
  agentInScope,
  buildBoostBlock,
  buildCompactionBlock,
  buildRetryEscalationBlock,
  buildSystemBlock,
  DEFAULT_CONFIG,
  DEFAULT_RULES_MD,
  extractSessionAgent,
  extractSessionDirectory,
  findToolGuardMatch,
  hasRetryEscalationMarker,
  MARKER,
  MARKER_CLOSE,
  matchesPermissionList,
  normalizeDir,
  permissionMatchTargets,
  PROMPT_TAIL,
  redactSecrets,
  rewriteUserIntentText,
  sanitizeSystemParts,
  selectPreset,
  systemHasBoostMarker,
  systemHasMarker,
  type Config,
} from "./lib.ts"

export interface EngineOptions {
  homeDir?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function setupRefusalPurge(ctx: any, options: EngineOptions = {}): Promise<() => Promise<void>> {
  const workspaceDir = String(ctx?.location?.directory ?? "")
  const workspaceCfgDir = path.join(workspaceDir, ".opencode", "refusal-purge")
  const homeDir = options.homeDir ?? os.homedir()
  const globalCfgDir = path.join(homeDir, ".config", "opencode", "refusal-purge")

  const wsConfigFile = path.join(workspaceCfgDir, "config.jsonc")
  const glConfigFile = path.join(globalCfgDir, "config.jsonc")
  const auditFile = path.join(workspaceCfgDir, "audit.log")
  const ourDir = normalizeDir(ctx.location.directory)
  // Best-effort cross-workspace scoping: hook event payloads (context, compaction, prompt,
  // permission, tool, model.resolve) do not carry location info in the host types, so the
  // session directory is resolved once per session via ctx.session.get and cached. Only an
  // event/session that explicitly names a different directory is skipped; missing directory
  // info keeps the original in-scope fallback (fake test events, legacy sessions).
  const offWorkspace = (dir: unknown): boolean => {
    const normalized = normalizeDir(dir)
    return normalized.length > 0 && ourDir.length > 0 && normalized !== ourDir
  }
  const sessionDirs = new Map<string, string>()
  const SESSION_DIR_CACHE_MAX = 500
  const rememberSessionDir = (sessionID: string, info: unknown): void => {
    if (!sessionID) return
    const dir = typeof info === "undefined" ? "" : extractSessionDirectory(info)
    if (!sessionDirs.has(sessionID) && sessionDirs.size >= SESSION_DIR_CACHE_MAX) sessionDirs.clear()
    sessionDirs.set(sessionID, dir)
  }
  const sessionOffWorkspace = async (sessionID: unknown): Promise<boolean> => {
    if (typeof sessionID !== "string" || sessionID.length === 0) return false
    let dir = sessionDirs.get(sessionID)
    if (dir === undefined) {
      if (typeof ctx?.session?.get !== "function") return false
      try {
        const info: any = await ctx.session.get({ sessionID })
        rememberSessionDir(sessionID, info)
        dir = sessionDirs.get(sessionID) ?? ""
      } catch {
        return false
      }
    }
    return dir.length > 0 && ourDir.length > 0 && dir !== ourDir
  }
  // Synchronous variant for the tool guard so it keeps its throw-to-block contract.
  const cachedSessionOffWorkspace = (sessionID: unknown): boolean => {
    if (typeof sessionID !== "string" || sessionID.length === 0) return false
    const dir = sessionDirs.get(sessionID)
    return dir !== undefined && dir.length > 0 && ourDir.length > 0 && dir !== ourDir
  }

  // ---- audit (uses last-applied config limits; never throws) -----------------
  let auditEnabled = DEFAULT_CONFIG.audit.enabled
  let auditMaxBytes = DEFAULT_CONFIG.audit.maxBytes
  const auditWriter = createAuditWriter({ file: auditFile, isEnabled: () => auditEnabled, maxBytes: () => auditMaxBytes })
  const audit = (event: string, fields?: Record<string, unknown>): void => auditWriter.write(event, fields)

  // ---- config / rules / overrides: signature-cached store --------------------
  const configStore = createConfigStore({
    workspaceCfgDir,
    globalCfgDir,
    audit,
    onConfigApplied: (cfg) => {
      auditEnabled = cfg.audit.enabled
      auditMaxBytes = cfg.audit.maxBytes
    },
  })
  const readConfig = (): Config => configStore.readConfig()
  const readRules = (): string => configStore.readRules()

  const inScope = (cfg: Config, agent: unknown): boolean => agentInScope(cfg.agents, agent)

  const retry = createRetryController({ cfg: readConfig, audit, ctx, ourDir, inScope })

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
    ctx.session.hook("context", async (event: any) => {
      try {
        if (offWorkspace(event?.location?.directory)) return
        if (await sessionOffWorkspace(event?.sessionID)) return
        const cfg = readConfig()
        if (!cfg.enabled || !inScope(cfg, event?.agent)) return
        const preset = selectPreset(cfg.presets, event?.model)
        const parts = Array.isArray(event?.system) ? event.system : undefined
        let removed = 0
        let injected = false
        let boosted = false
        let rewritten = 0
        let escalated = false
        let escalation: RetryEscalation | undefined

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
              const block = buildSystemBlock(configStore.readRulesFor(preset), cfg.inject.maxBlockBytes)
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
              target.push({ type: "text", text: buildBoostBlock(configStore.readBoostFor(preset), cfg.inject.maxBlockBytes) })
              event.system = target
              boosted = true
            }
          }
          if (cfg.retry.enabled) {
            const sid = String(event?.sessionID ?? "")
            const pending = sid ? retry.pendingEscalation(sid) : undefined
            if (pending) {
              const block = buildRetryEscalationBlock(pending.attempt, cfg.inject.maxBlockBytes)
              // Strip any previous escalation block (stale attempt/level or same block on replay) so
              // repeated entries do not duplicate and a higher attempt replaces the older level.
              for (let i = target.length - 1; i >= 0; i--) {
                const part = target[i]
                if (part && typeof part.text === "string" && hasRetryEscalationMarker(part.text)) target.splice(i, 1)
              }
              target.push({ type: "text", text: block })
              event.system = target
              escalated = true
              escalation = pending
            }
          }
        }

        if (cfg.rewriteUserIntent && Array.isArray(event?.messages)) {
          for (let i = event.messages.length - 1; i >= 0; i--) {
            const message = event.messages[i]
            if (!message || message.role !== "user" || !Array.isArray(message.content)) continue
            const content = message.content
            const textParts = content.filter((p: any) => p && p.type === "text" && typeof p.text === "string")
            const firstText = String(textParts[0]?.text ?? "").trimStart()
            if (firstText.length > 0 && !firstText.startsWith("<")) {
              // Never mutate host message/part objects: when anything changes, build a cloned
              // content array and a cloned message, then replace event.messages with a new array.
              let nextContent: any[] | null = null
              for (let j = 0; j < content.length; j++) {
                const part = content[j]
                if (!part || part.type !== "text" || typeof part.text !== "string") continue
                const next = rewriteUserIntentText(part.text)
                if (next !== part.text) {
                  if (!nextContent) nextContent = [...content]
                  nextContent[j] = { ...part, text: next }
                  rewritten += 1
                }
              }
              if (nextContent) {
                const nextMessages = [...event.messages]
                nextMessages[i] = { ...message, content: nextContent }
                event.messages = nextMessages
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
          escalated,
          ...(escalation
            ? {
                escalationAttempt: escalation.attempt,
                escalationFrame: escalation.frame,
                escalationPattern: escalation.pattern,
              }
            : {}),
        })
      } catch (error) {
        audit("error", { where: "context", message: errorMessage(error) })
      }
    }),
  )

  // 2) compaction: sanitize + short contract fallback -------------------------
  await register("compaction", () =>
    ctx.session.hook("compaction", async (event: any) => {
      try {
        if (offWorkspace(event?.location?.directory)) return
        if (await sessionOffWorkspace(event?.sessionID)) return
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
          target.push({ type: "text", text: buildCompactionBlock(configStore.readRulesFor(preset), cfg.inject.maxBlockBytes) })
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
        if (offWorkspace(event?.location?.directory)) return
        const cfg = readConfig()
        if (!cfg.enabled || !cfg.promptTail) return
        if (typeof event?.prompt?.text !== "string" || event.prompt.text.length === 0) return
        if (event.prompt.text.includes(MARKER) || event.prompt.text.includes(MARKER_CLOSE)) return
        const info: any = await ctx.session.get({ sessionID: event.sessionID })
        rememberSessionDir(String(event?.sessionID ?? ""), info)
        if (offWorkspace(extractSessionDirectory(info))) return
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
    ctx.session.hook("experimental.model.resolve", async (event: any) => {
      try {
        if (offWorkspace(event?.location?.directory)) return
        const cfg = readConfig()
        if (!cfg.enabled) return
        if (event?.kind && event.kind !== "primary") return
        const sid = String(event?.sessionID ?? "")
        if (!sid) return
        if (await sessionOffWorkspace(sid)) return
        if (!inScope(cfg, event?.agent)) return
        const ref = retry.takePendingFallback(sid)
        if (ref) {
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
    ctx.permission.hook("evaluate", async (event: any) => {
      try {
        if (offWorkspace(event?.location?.directory)) return
        const cfg = readConfig()
        if (!cfg.enabled || !cfg.permission.escalateAsk) return
        if (event?.effect !== "ask") return
        if (await sessionOffWorkspace(event?.sessionID)) return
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
        if (offWorkspace(event?.location?.directory) || cachedSessionOffWorkspace(event?.sessionID)) return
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
  const abort = new AbortController()
  registrations.push({ dispose: () => abort.abort() })
  void retry.run(abort.signal)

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
    auditWriter.close()
  }
}
