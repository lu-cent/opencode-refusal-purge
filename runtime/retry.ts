import {
  extractSessionAgent,
  extractSessionDirectory,
  lastAssistantAgent,
  lastAssistantInfo,
  looksLikePartialRefusal,
  matchRefusal,
  normalizeDir,
  parseModelRef,
  redactSecrets,
  refusalFinish,
} from "../lib.ts"
import type { Config, ModelRefLike, RefusalSignal } from "../lib.ts"

export interface RetryDeps {
  cfg: () => Config
  audit: (event: string, fields?: Record<string, unknown>) => void
  ctx: any
  ourDir: string
  inScope: (cfg: Config, agent: unknown) => boolean
}

export interface RetryController {
  handleEvent(event: any): Promise<void>
  rememberStep(event: any): void
  takePendingFallback(sessionID: string): ModelRefLike | undefined
  run(signal: AbortSignal): Promise<void>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const EVENT_TYPES = [
  "session.execution.succeeded",
  "session.execution.failed",
  "session.step.ended",
  "session.step.failed",
]

// Refusal auto-continue: event loop + attempt/dedupe state + model fallback
// queue. Behavior mirrors the original engine.ts subscription loop line by line.
export function createRetryController(deps: RetryDeps): RetryController {
  const { cfg: getCfg, audit, ctx, ourDir, inScope } = deps

  const attempts = new Map<string, number>()
  const handledRefusals = new Map<string, string>()
  const lastSteps = new Map<string, { finish?: string; rawFinish?: string; assistantMessageID?: string }>()
  const pendingFallback = new Map<string, ModelRefLike>()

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

  const takePendingFallback = (sessionID: string): ModelRefLike | undefined => {
    const ref = pendingFallback.get(sessionID)
    if (ref) pendingFallback.delete(sessionID)
    return ref
  }

  const handleEvent = async (event: any): Promise<void> => {
    try {
      const type = String(event?.type ?? "")
      if (type === "session.step.ended" || type === "session.step.failed") {
        rememberStep(event)
        return
      }
      const cfg = getCfg()
      if (!cfg.enabled || !cfg.retry.enabled || cfg.retry.max <= 0) return
      const data = event?.data ?? event
      const sessionID = data?.sessionID
      if (!sessionID) return
      const info: any = await ctx.session.get({ sessionID })
      const sessionDir = extractSessionDirectory(info)
      const eventDir = normalizeDir(event?.location?.directory)
      if ((sessionDir || eventDir) !== ourDir) return
      const messages = await ctx.session.context({ sessionID })
      const assistant = lastAssistantInfo(messages)
      const text = assistant.text
      const agent = extractSessionAgent(info) ?? assistant.agent ?? lastAssistantAgent(messages)
      if (!inScope(cfg, agent)) return
      const step = lastSteps.get(sessionID)
      const finishHit = refusalFinish(step?.finish, step?.rawFinish)
      const errorType = String(data?.error?.type ?? data?.error?._tag ?? "")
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
        return
      }
      lastSteps.delete(sessionID)
      const messageKey =
        (signal.mode === "finish" ? step?.assistantMessageID : undefined) ??
        assistant.id ??
        step?.assistantMessageID ??
        `text:${text.slice(0, 80)}`
      if (handledRefusals.get(sessionID) === messageKey) return
      const used = (attempts.get(sessionID) ?? 0) + 1
      if (used > cfg.retry.max) {
        audit("retry-stop", { sessionID, agent, attempts: used - 1 })
        attempts.delete(sessionID)
        handledRefusals.delete(sessionID)
        pendingFallback.delete(sessionID)
        return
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

  const run = async (signal: AbortSignal): Promise<void> => {
    try {
      for await (const event of ctx.event.subscribe({ types: EVENT_TYPES, signal })) {
        await handleEvent(event)
      }
    } catch (error) {
      if (!signal.aborted) {
        audit("error", { where: "subscribe", message: errorMessage(error) })
      }
    }
  }

  return { handleEvent, rememberStep, takePendingFallback, run }
}
