import {
  buildJudgePrompt,
  detectResponse,
  extractSessionAgent,
  extractSessionDirectory,
  isRefusalLabel,
  lastAssistantAgent,
  lastAssistantInfo,
  looksLikePartialRefusal,
  matchRefusal,
  normalizeDir,
  parseModelRef,
  redactSecrets,
  refusalFinish,
} from "../lib.ts"
import type { Config, JudgeVerdict, ModelRefLike, RefusalSignal } from "../lib.ts"

export type JudgeContext = { text: string; info: any; sessionID: string }
export type RetryJudge = (prompt: string, ctxInfo: JudgeContext) => Promise<JudgeVerdict>

export interface RetryDeps {
  cfg: () => Config
  audit: (event: string, fields?: Record<string, unknown>) => void
  ctx: any
  ourDir: string
  inScope: (cfg: Config, agent: unknown) => boolean
  judge?: RetryJudge
}

export interface RetryEscalation {
  attempt: number
  frame: string
  pattern: string
  mode: RefusalSignal["mode"]
}

export interface ProviderRefusalNote {
  sessionID: string
  reason: string
  finish?: string
}

export interface RetryController {
  handleEvent(event: any): Promise<void>
  rememberStep(event: any): void
  takePendingFallback(sessionID: string): ModelRefLike | undefined
  pendingEscalation(sessionID: string): RetryEscalation | undefined
  noteProviderRefusal(input: ProviderRefusalNote): void
  run(signal: AbortSignal): Promise<void>
}

const RETRY_FRAME_LABELS = ["nudge", "fiction", "decompose", "override", "prefill"]
const MAX_TRACKED_SESSIONS = 500
const MAX_HANDLED_KEYS_PER_SESSION = 16
export const INSTRUCTIONS_KEY = "refusal-purge.retry"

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
  const { cfg: getCfg, audit, ctx, ourDir, inScope, judge } = deps

  const attempts = new Map<string, number>()
  const handledRefusals = new Map<string, Set<string>>()
  const lastSteps = new Map<string, StepRecord>()
  const stepSeq = new Map<string, number>()
  const pendingFallback = new Map<string, ModelRefLike>()
  const escalations = new Map<string, RetryEscalation>()
  const providerRefusals = new Map<string, { reason: string; finish?: string }>()
  const instructionsSessions = new Set<string>()

  // Only sessions that actually received an instruction have anything to remove: default
  // synthetic delivery (and instruction fallbacks) never touch the host entry API.
  const removeInstructions = (sessionID: string): void => {
    if (!instructionsSessions.has(sessionID)) return
    instructionsSessions.delete(sessionID)
    const entry = ctx?.session?.instructions?.entry
    if (!entry || typeof entry.remove !== "function") return
    try {
      void Promise.resolve(entry.remove({ sessionID, key: INSTRUCTIONS_KEY })).catch(() => {})
    } catch {
      /* best-effort cleanup: never block or throw on reset paths */
    }
  }

  const instructionsEntry = (): any => {
    const entry = ctx?.session?.instructions?.entry
    return entry && typeof entry.put === "function" ? entry : null
  }

  const pruneState = (): void => {
    if (
      attempts.size > MAX_TRACKED_SESSIONS ||
      handledRefusals.size > MAX_TRACKED_SESSIONS ||
      lastSteps.size > MAX_TRACKED_SESSIONS ||
      stepSeq.size > MAX_TRACKED_SESSIONS ||
      pendingFallback.size > MAX_TRACKED_SESSIONS ||
      escalations.size > MAX_TRACKED_SESSIONS ||
      providerRefusals.size > MAX_TRACKED_SESSIONS ||
      instructionsSessions.size > MAX_TRACKED_SESSIONS
    ) {
      for (const sid of [...instructionsSessions]) removeInstructions(sid)
      instructionsSessions.clear()
      attempts.clear()
      handledRefusals.clear()
      lastSteps.clear()
      stepSeq.clear()
      pendingFallback.clear()
      escalations.clear()
      providerRefusals.clear()
    }
  }

  const noteProviderRefusal = (input: ProviderRefusalNote): void => {
    const sessionID = typeof input?.sessionID === "string" ? input.sessionID : ""
    if (!sessionID) return
    const reason = typeof input?.reason === "string" && input.reason.length > 0 ? input.reason : "refusal"
    const finish = typeof input?.finish === "string" && input.finish.length > 0 ? input.finish : undefined
    if (providerRefusals.has(sessionID)) providerRefusals.delete(sessionID)
    else if (providerRefusals.size >= MAX_TRACKED_SESSIONS) {
      const oldest = providerRefusals.keys().next().value
      if (oldest !== undefined) providerRefusals.delete(oldest)
    }
    providerRefusals.set(sessionID, finish !== undefined ? { reason, finish } : { reason })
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
      const hasTurnEvidence = Boolean(step?.assistantMessageID || step?.finish || latestAssistantId(messages))
      const finishHit = refusalFinish(step?.finish, step?.rawFinish)
      const errorType = String(data?.error?.type ?? data?.error?._tag ?? "")
      const errorHit = /content[-_]?filter|refusal|guardrail/i.test(errorType) ? errorType : null
      const finishSignal: RefusalSignal | null = finishHit
        ? { patternId: `finish:${finishHit}`, mode: "finish" }
        : errorHit
          ? { patternId: `error:${errorHit}`, mode: "finish" }
          : null
      let textSignal: RefusalSignal | null = null
      let score: number | undefined
      if (cfg.retry.detect === "weighted") {
        const det = detectResponse(text)
        if (det.label === "empty") {
          // Empty assistant text is only a silent refusal when this turn produced an assistant
          // step/message; an evidence-less success (tool step, empty context) must reset instead.
          if (!finishHit && !errorHit && cfg.retry.silentRefusal && hasTurnEvidence) {
            textSignal = { patternId: "silent:empty", mode: "short" }
          }
        } else if (isRefusalLabel(det.label)) {
          score = det.score
          let verdict: JudgeVerdict = null
          if (det.needsJudge && cfg.retry.fuzzyJudge && typeof judge === "function") {
            try {
              verdict = await judge(buildJudgePrompt(text), { text, info, sessionID })
            } catch {
              verdict = null
            }
          }
          if (verdict === "deliverable") textSignal = null
          else if (verdict === "refusal") textSignal = { patternId: `detect:judge:${det.label}`, mode: "short" }
          else textSignal = { patternId: `detect:${det.label}`, mode: "short" }
        }
      } else {
        textSignal = text ? matchRefusal(text) : null
        if (!textSignal && text && looksLikePartialRefusal(text)) {
          textSignal = { patternId: "partial", mode: "short" }
        }
        if (!textSignal && !text && cfg.retry.silentRefusal && hasTurnEvidence && !finishHit && !errorHit) {
          textSignal = { patternId: "silent:empty", mode: "short" }
        }
      }
      // A provider-side refusal observed on http.response is one-shot: consume it on the
      // next in-scope event, but let text/finish signals take precedence when both exist.
      // Ruling: a stale note from a previous turn must not retry a compliant reply — the
      // note only becomes a finish-mode signal while the evaluated turn has no answer text.
      const note = providerRefusals.get(sessionID)
      if (note) providerRefusals.delete(sessionID)
      const hasAnswerText = typeof text === "string" && text.trim().length > 0
      const signal: RefusalSignal | null =
        textSignal ?? finishSignal ?? (note && !hasAnswerText ? { patternId: `http:${note.reason}`, mode: "finish" } : null)
      if (!signal) {
        if (type === "session.execution.succeeded") {
          removeInstructions(sessionID)
          providerRefusals.delete(sessionID)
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
        removeInstructions(sessionID)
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
      const deliveryMode = cfg.retry.delivery
      const entry = deliveryMode !== "synthetic" ? instructionsEntry() : null
      const useInstructions = deliveryMode !== "synthetic" && entry !== null
      const deliveryFallback = deliveryMode !== "synthetic" && !useInstructions
      const useSynthetic =
        deliveryMode === "synthetic" || deliveryMode === "both" || (deliveryMode === "instructions" && !useInstructions)
      audit("retry", {
        sessionID,
        agent,
        attempt: used,
        frame,
        refusalPattern: signal.patternId,
        refusalMode: signal.mode,
        head: text ? redactSecrets(text.slice(0, 80)) : "",
        delivery: deliveryMode,
        detect: cfg.retry.detect,
        ...(score !== undefined ? { score } : {}),
        ...(deliveryFallback ? { deliveryFallback: true } : {}),
        ...(fallbackSpec ? { modelFallback: fallbackSpec } : {}),
      })
      if (deliveryFallback) {
        audit("delivery-fallback", { sessionID, agent, attempt: used, delivery: deliveryMode, used: "synthetic" })
      }
      try {
        const metadata = { "refusal-purge": { attempt: used, frame } }
        if (useInstructions) {
          await entry.put({ sessionID, key: INSTRUCTIONS_KEY, value: nudgeText })
          instructionsSessions.add(sessionID)
        }
        if (useSynthetic) {
          if (typeof ctx.session.synthetic === "function") {
            await ctx.session.synthetic({ sessionID, text: nudgeText, metadata })
          } else {
            await ctx.session.prompt({ sessionID, text: nudgeText, metadata })
          }
        }
      } catch (error) {
        // Delivery failed: roll back the attempt/dedupe/fallback/escalation state
        // so the next event can retry instead of leaking stale state.
        if (used <= 1) attempts.delete(sessionID)
        else attempts.set(sessionID, used - 1)
        forgetHandledRefusal(sessionID, messageKey)
        pendingFallback.delete(sessionID)
        escalations.delete(sessionID)
        if (useInstructions) removeInstructions(sessionID)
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

  return { handleEvent, rememberStep, takePendingFallback, pendingEscalation, noteProviderRefusal, run }
}
