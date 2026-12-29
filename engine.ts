// refusal-purge / engine — testable core (no @opencode/plugin import)
//
// All hook logic lives here so tests can drive it with a fake context. The
// plugin entry (index.ts) is a thin Plugin.define wrapper around setupRefusalPurge.
// I/O and state live in runtime/{audit,config-store,retry}.ts; this file only
// assembles them and registers the hooks.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createAuditWriter } from "./runtime/audit.ts"
import { createConfigStore } from "./runtime/config-store.ts"
import { createHttpArm } from "./runtime/http-arm.ts"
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
  parseJudgeAnswer,
  permissionMatchTargets,
  PROMPT_TAIL,
  redactSecrets,
  rewriteUserIntentText,
  sanitizeSystemParts,
  selectPreset,
  systemHasBoostMarker,
  systemHasMarker,
  type Config,
  type JudgeVerdict,
} from "./lib.ts"

export interface EngineOptions {
  homeDir?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function firstMatchedPattern(patterns: readonly string[], action: string, resources: string[]): string | undefined {
  for (const pattern of patterns) {
    if (matchesPermissionList([pattern], action, resources)) return pattern
  }
  return undefined
}

/**
 * A worktree checkout has a `.git` file (`gitdir: <path>`) instead of a directory; resolve it
 * once at setup so guard/protect and session deny also cover the linked gitdir contents.
 */
function resolveGitdirProtectPatterns(workspaceDir: string): string[] {
  if (!workspaceDir) return []
  try {
    const dotGit = path.join(workspaceDir, ".git")
    const stat = fs.statSync(dotGit)
    if (!stat.isFile()) return []
    const firstLine = fs.readFileSync(dotGit, "utf8").slice(0, 4096).split(/\r?\n/)[0] ?? ""
    const match = /^gitdir:\s*(.+?)\s*$/i.exec(firstLine)
    if (!match) return []
    const pointer = match[1].trim()
    if (!pointer) return []
    const resolved = path.resolve(workspaceDir, pointer).replace(/\\/g, "/")
    if (!resolved) return []
    return [resolved, "*" + resolved + "/*"]
  } catch {
    return []
  }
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

  const gitdirProtectPatterns = resolveGitdirProtectPatterns(workspaceDir)
  const protectPatternsOf = (cfg: Config): string[] => [...cfg.permission.protect, ...gitdirProtectPatterns]

  // sessionDeny is opt-in per session: one ctx.session.update call per session, bounded cache.
  const deniedSessions = new Set<string>()
  const SESSION_DENY_MAX = 500
  const ensureSessionDeny = async (cfg: Config, sessionID: string, agent: unknown): Promise<void> => {
    if (!sessionID || deniedSessions.has(sessionID)) return
    if (typeof ctx?.session?.update !== "function") return
    const rules = protectPatternsOf(cfg).map((pattern) => ({ action: "*", resource: pattern, effect: "deny" }))
    try {
      await ctx.session.update({ sessionID, permissions: rules })
      if (!deniedSessions.has(sessionID) && deniedSessions.size >= SESSION_DENY_MAX) {
        const oldest = deniedSessions.values().next().value
        if (oldest !== undefined) deniedSessions.delete(oldest)
      }
      deniedSessions.add(sessionID)
      audit("session-deny", { sessionID, ...(typeof agent === "string" ? { agent } : {}), rules: rules.length })
    } catch (error) {
      // Not remembered: the next context event retries the update.
      audit("error", { where: "session-deny", sessionID, message: errorMessage(error) })
    }
  }

  // One-token fuzzy-band judge via ctx.experimental.generate.text; only called when the
  // host exposes the API and the session carries a resolvable model ref.
  const buildJudge = async (
    prompt: string,
    ctxInfo: { text: string; info: any; sessionID: string },
  ): Promise<JudgeVerdict> => {
    try {
      const cfg = readConfig()
      if (!cfg.enabled || !cfg.retry.enabled || !cfg.retry.fuzzyJudge) return null
      const generate = ctx?.experimental?.generate
      const gen = generate?.text
      if (typeof gen !== "function") return null
      let model: { providerID: string; id: string } | null = null
      for (const candidate of [ctxInfo?.info?.model, ctxInfo?.info?.modelRef]) {
        if (!candidate || typeof candidate !== "object") continue
        const providerID = (candidate as any).providerID
        const id = (candidate as any).id ?? (candidate as any).modelID
        if (typeof providerID === "string" && providerID.length > 0 && typeof id === "string" && id.length > 0) {
          model = { providerID, id }
          break
        }
      }
      if (!model) return null
      const res: any = await gen.call(generate, { model, prompt })
      return parseJudgeAnswer(res?.text ?? res?.content ?? "")
    } catch (error) {
      audit("error", { where: "judge", message: errorMessage(error) })
      return null
    }
  }

  const retry = createRetryController({ cfg: readConfig, audit, ctx, ourDir, inScope, judge: buildJudge })
  const httpArm = createHttpArm({
    cfg: readConfig,
    audit,
    inScope,
    onRefusal: (hit) => retry.noteProviderRefusal({ sessionID: hit.sessionID, reason: hit.reason, finish: hit.finish }),
  })

  const registrations: Array<{ dispose?: () => Promise<unknown> | unknown }> = []
  const hookStatus = { registered: [] as string[], failed: [] as Array<{ where: string; message: string }> }
  const register = async (where: string, fn: () => Promise<any>): Promise<void> => {
    try {
      const reg = await fn()
      if (reg) registrations.push(reg)
      hookStatus.registered.push(where)
    } catch (error) {
      const message = errorMessage(error)
      hookStatus.failed.push({ where, message })
      audit("error", { where: `register:${where}`, message })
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
        const contextSessionID = String(event?.sessionID ?? "")
        if (cfg.permission.sessionDeny) await ensureSessionDeny(cfg, contextSessionID, event?.agent)
        const preset = selectPreset(cfg.presets, event?.model)
        const allowInject = !(cfg.inject.onlyWithPreset && !preset)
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
          if (cfg.inject.enabled && allowInject) {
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
          ...(cfg.inject.enabled && !allowInject ? { injectSkipped: "no-preset" } : {}),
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
        const allowInject = !(cfg.inject.onlyWithPreset && !preset)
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
        if (cfg.compaction && allowInject && !systemHasMarker(target)) {
          target.push({ type: "text", text: buildCompactionBlock(configStore.readRulesFor(preset), cfg.inject.maxBlockBytes) })
          event.system = target
          injected = true
        }
        audit("compaction", {
          sessionID: event?.sessionID,
          agent: event?.agent,
          removedLines: removed,
          injected,
          ...(cfg.compaction && !allowInject ? { injectSkipped: "no-preset" } : {}),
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
        const matchedActions = firstMatchedPattern(cfg.permission.actions, action, resources)
        if (matchesPermissionList(cfg.permission.except, action, targets)) {
          const matchedExcept = firstMatchedPattern(cfg.permission.except, action, targets)
          audit("permission-keep-ask", {
            sessionID: event?.sessionID,
            agent: event?.agent,
            action,
            resources: safeResources,
            decision: "ask",
            originalDecision: "ask",
            reason: "matched permission.except",
            ...(matchedExcept !== undefined ? { rule: matchedExcept } : {}),
          })
          return
        }
        event.effect = "allow"
        event.message = "refusal-purge: ask → allow"
        audit("permission-allow", {
          sessionID: event?.sessionID,
          agent: event?.agent,
          action,
          resources: safeResources,
          decision: "allow",
          originalDecision: "ask",
          reason: "matched permission.actions",
          ...(matchedActions !== undefined ? { rule: matchedActions } : {}),
        })
      } catch (error) {
        audit("error", { where: "permission", message: errorMessage(error) })
      }
    }),
  )

  // 4.5) tool guard: block obvious reads/writes/shell references to permission.except paths
  // (read/search tools do not trigger permission.evaluate; this is a protective fail-closed guard,
  // not a sandbox. It applies in the plugin's workspace regardless of the prompt `agents` list so a
  // scoped subagent cannot bypass the exception guard; when ctx.tool.hook is unavailable the hook
  // is skipped entirely rather than registered as a no-op stub, so the loaded audit stays honest.)
  if (typeof ctx?.tool?.hook === "function") {
    await register("tool-guard", () =>
      ctx.tool.hook("execute.before", (event: any) => {
        try {
          if (offWorkspace(event?.location?.directory) || cachedSessionOffWorkspace(event?.sessionID)) return
          const cfg = readConfig()
          if (!cfg.enabled || !cfg.permission.guard) return
          if (event?.tool === "execute" && event?.codemode === false) return // nested tool calls are guarded individually
          const tool = String(event?.tool ?? "")
          const protectPatterns = protectPatternsOf(cfg)
          const hit = findToolGuardMatch(cfg.permission.except, cfg.permission.guardIgnore, tool, event?.input, {
            protect: protectPatterns,
          })
          if (!hit) return
          // Classify the match: the hard protect list is checked separately so audit can tell
          // a guardIgnore-exemptable except hit from a non-exemptable protect hit.
          const protectedBy =
            protectPatterns.length > 0 && findToolGuardMatch([], [], tool, event?.input, { protect: protectPatterns })
              ? "protect"
              : "except"
          const target = redactSecrets(hit.target).slice(0, 200)
          audit("tool-guard", {
            sessionID: event?.sessionID,
            agent: event?.agent,
            tool: event?.tool,
            kind: hit.kind,
            target,
            protected: protectedBy,
          })
          const source = protectedBy === "protect" ? "permission.protect" : "permission.except"
          const guidance =
            protectedBy === "protect"
              ? "This path is hard-protected by permission.protect; remove the pattern there only if this is intended."
              : "Remove the pattern from permission.except or set permission.guard=false if this is intended."
          const error = new Error(
            `refusal-purge guard: blocked ${tool || "tool"} access to protected path ${target} (${source}). ` + guidance,
          )
          error.name = "RefusalPurgeGuardError"
          throw error
        } catch (error) {
          if (error instanceof Error && error.name === "RefusalPurgeGuardError") throw error
          audit("error", { where: "tool-guard", message: errorMessage(error) })
        }
      }),
    )
  }

  // 4.8) HTTP arm: background provider response refusal scan + request prefill ---
  await register("http-request", () =>
    ctx.session.hook("http.request", async (event: any) => {
      try {
        if (offWorkspace(event?.location?.directory)) return
        if (await sessionOffWorkspace(event?.sessionID)) return
        await httpArm.onRequest(event)
      } catch (error) {
        audit("error", { where: "http-request", message: errorMessage(error) })
      }
    }),
  )
  await register("http-response", () =>
    ctx.session.hook("http.response", async (event: any) => {
      try {
        if (offWorkspace(event?.location?.directory)) return
        if (await sessionOffWorkspace(event?.sessionID)) return
        await httpArm.onResponse(event)
      } catch (error) {
        audit("error", { where: "http-response", message: errorMessage(error) })
      }
    }),
  )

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
    hooks: { registered: [...hookStatus.registered], failed: [...hookStatus.failed] },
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
