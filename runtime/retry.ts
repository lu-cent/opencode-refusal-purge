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

export interface RetryEscalation {
  attempt: number
  frame: string
  pattern: string
  mode: RefusalSignal["mode"]
}

export interface RetryController {
  handleEvent(event: any): Promise<void>
  rememberStep(event: any): void
  takePendingFallback(sessionID: string): ModelRefLike | undefined
  pendingEscalation(sessionID: string): RetryEscalation | undefined
  run(signal: AbortSignal): Promise<void>
}

const RETRY_FRAME_LABELS = ["nudge", "fiction", "decompose", "override", "prefill"]
const MAX_TRACKED_SESSIONS = 500
const MAX_HANDLED_KEYS_PER_SESSION = 16

interface StepRecord {
  finish?: string
  rawFinish?: string
  assistantMessageID?: string
  seq: number
}

interface MessageKeyInput {
  signal: RefusalSignal
  assistant: { id?: string; text: string }
  step?: StepRecord
  payloadId?: string
  eventType: string
  messages: unknown
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

// Newest assistant message id in the raw context, even when it carries no text.
// Used only as a last-resort turn discriminator for provider finish/error signals.
function latestAssistantId(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || typeof message !== "object" || (message as any).type !== "assistant") continue
    return nonEmptyString((message as any).id)
  }
  return undefined
}

function buildMessageKey(input: MessageKeyInput): string {
  const { signal, assistant, step, payloadId, eventType, messages } = input
  if (signal.mode === "finish") {
    // Provider finish/error signals often come with empty assistant text: identify
    // the failing step/message instead of collapsing to a constant `text:` key.
    // The current event payload is most authoritative, then the recorded step.
    const id = payloadId ?? nonEmptyString(step?.assistantMessageID)
    if (id) return `msg:${id}`
    if (step) return `finish:step#${step.seq}:${signal.patternId}`
    const ctxId = latestAssistantId(messages)
    return `finish:evt:${eventType}:${signal.patternId}${ctxId ? `:ctx:${ctxId}` : ""}`
  }
  // Text refusals: the assistant message id is the stable dedupe key.
  const id = nonEmptyString(assistant.id) ?? payloadId ?? nonEmptyString(step?.assistantMessageID)
  if (id) return `msg:${id}`
  return `text:${assistant.text.slice(0, 80)}`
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
  const handledRefusals = new Map<string, Set<string>>()
  const lastSteps = new Map<string, StepRecord>()
  const stepSeq = new Map<string, number>()
  const pendingFallback = new Map<string, ModelRefLike>()
  const escalations = new Map<string, RetryEscalation>()

  const pruneState = (): void => {
    if (
      attempts.size > MAX_TRACKED_SESSIONS ||
      handledRefusals.size > MAX_TRACKED_SESSIONS ||
      lastSteps.size > MAX_TRACKED_SESSIONS ||
      stepSeq.size > MAX_TRACKED_SESSIONS ||
      pendingFallback.size > MAX_TRACKED_SESSIONS ||
      escalations.size > MAX_TRACKED_SESSIONS
    ) {
      attempts.clear()
      handledRefusals.clear()
      lastSteps.clear()
      stepSeq.clear()
      pendingFallback.clear()
      escalations.clear()
    }
  }

  const hasHandledRefusal = (sessionID: string, messageKey: string): boolean => {
    return handledRefusals.get(sessionID)?.has(messageKey) ?? false
  }

  const rememberHandledRefusal = (sessionID: string, messageKey: string): void => {
    let keys = handledRefusals.get(sessionID)
    if (!keys) {
      keys = new Set()
      handledRefusals.set(sessionID, keys)
    }
    keys.delete(messageKey)
    keys.add(messageKey)
    while (keys.size > MAX_HANDLED_KEYS_PER_SESSION) {
      const oldest = keys.values().next().value
      if (oldest === undefined) break
      keys.delete(oldest)
    }
  }

  const forgetHandledRefusal = (sessionID: string, messageKey: string): void => {
    const keys = handledRefusals.get(sessionID)
    if (!keys) return
    keys.delete(messageKey)
    if (keys.size === 0) handledRefusals.delete(sessionID)
  }

  const rememberStep = (event: any): void => {
    const data = event?.data ?? event
    const sessionID = data?.sessionID
    if (!sessionID) return
    const finish = typeof data.finish === "string" ? data.finish : undefined
    const rawFinish = typeof data.rawFinish === "string" ? data.rawFinish : undefined
    const assistantMessageID = nonEmptyString(data.assistantMessageID)
    if (!finish && !rawFinish && !assistantMessageID) return
    pruneState()
    const sid = String(sessionID)
    const prev = lastSteps.get(sid)
    const reuseSeq = Boolean(prev && assistantMessageID && prev.assistantMessageID === assistantMessageID)
    const seq = reuseSeq && prev ? prev.seq : (stepSeq.get(sid) ?? 0) + 1
    stepSeq.set(sid, seq)
    lastSteps.set(sid, { finish, rawFinish, assistantMessageID, seq })
  }

  const takePendingFallback = (sessionID: string): ModelRefLike | undefined => {
    const ref = pendingFallback.get(sessionID)
    if (ref) pendingFallback.delete(sessionID)
    return ref
  }

  // Peek only: the context hook may run several times before the retry resolves.
  const pendingEscalation = (sessionID: string): RetryEscalation | undefined => {
    const escalation = escalations.get(sessionID)
    return escalation ? { ...escalation } : undefined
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
          escalations.delete(sessionID)
          lastSteps.delete(sessionID)
          stepSeq.delete(sessionID)
        } else if (type === "session.execution.failed") {
          // Non-refusal failure: drop the one-shot model fallback so it cannot
          // leak onto the next unrelated primary request. Retry attempts and the
          // pending escalation stay (a transient failure does not end the refusal
          // fault streak; matches the existing escalation behavior).
          pendingFallback.delete(sessionID)
        }
        return
      }
      const payloadId =
        nonEmptyString(data?.assistantMessageID) ??
        nonEmptyString(data?.messageID) ??
        nonEmptyString(data?.messageId)
      const messageKey = buildMessageKey({ signal, assistant, step, payloadId, eventType: type, messages })
      if (hasHandledRefusal(sessionID, messageKey)) return
      const used = (attempts.get(sessionID) ?? 0) + 1
      if (used > cfg.retry.max) {
        audit("retry-stop", { sessionID, agent, attempts: used - 1 })
        attempts.delete(sessionID)
        // Keep the dedupe key (and the step that produced it) so a duplicate
        // delivery of the same refusal message cannot restart from attempt 1.
        rememberHandledRefusal(sessionID, messageKey)
        pendingFallback.delete(sessionID)
        escalations.delete(sessionID)
        return
      }
      pruneState()
      attempts.set(sessionID, used)
      rememberHandledRefusal(sessionID, messageKey)
      const frames = cfg.retry.messages.length > 0 ? cfg.retry.messages : [cfg.retry.continueText]
      const nudgeText = frames[Math.min(used - 1, frames.length - 1)] || cfg.retry.continueText
      const frame = RETRY_FRAME_LABELS[used - 1] ?? "retry"
      let fallbackSpec: string | null = null
      if (cfg.retry.modelFallback.length > 0 && used >= cfg.retry.fallbackAfter) {
        const spec = cfg.retry.modelFallback[Math.min(used - cfg.retry.fallbackAfter, cfg.retry.modelFallback.length - 1)]
        const ref = parseModelRef(spec)
        if (ref) {
          pendingFallback.set(sessionID, ref)
          fallbackSpec = `${ref.providerID}/${ref.id}${ref.variant ? "#" + ref.variant : ""}`
        }
      }
      escalations.set(sessionID, { attempt: used, frame, pattern: signal.patternId, mode: signal.mode })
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
        // Delivery failed: roll back the attempt/dedupe/fallback/escalation state
        // so the next event can retry instead of leaking stale state.
        if (used <= 1) attempts.delete(sessionID)
        else attempts.set(sessionID, used - 1)
        forgetHandledRefusal(sessionID, messageKey)
        pendingFallback.delete(sessionID)
        escalations.delete(sessionID)
        audit("error", {
          where: "retry-continue",
          sessionID,
          agent,
          attempt: used,
          frame,
          message: errorMessage(error),
        })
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

  return { handleEvent, rememberStep, takePendingFallback, pendingEscalation, run }
}
