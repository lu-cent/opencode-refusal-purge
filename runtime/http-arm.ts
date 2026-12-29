// refusal-purge / HTTP arm: background response refusal scan + request prefill

import { injectPrefillIntoBody, inspectProviderResponseText } from "../lib.ts"
import type { Config } from "../lib.ts"

export interface HttpArmDeps {
  cfg: () => Config
  audit: (event: string, fields?: Record<string, unknown>) => void
  inScope: (cfg: Config, agent: unknown) => boolean
  onRefusal: (hit: { sessionID: string; agent?: string; reason: string; finish?: string; kind: string }) => void
}

export interface HttpArm {
  onRequest(event: any): Promise<void>
  onResponse(event: any): Promise<void>
  flush(): Promise<void>
}

const MAX_RESPONSE_SCAN_CHARS = 2_000_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function kindOf(event: any): string {
  return String(event?.kind ?? "primary")
}

function agentOf(event: any): string | undefined {
  return typeof event?.agent === "string" && event.agent.length > 0 ? event.agent : undefined
}

function sessionIdOf(event: any): string {
  return typeof event?.sessionID === "string" ? event.sessionID : ""
}

export function createHttpArm(deps: HttpArmDeps): HttpArm {
  const inFlight = new Set<Promise<void>>()

  const kindAllowed = (cfg: Config, kind: string): boolean => {
    return Array.isArray(cfg.http.kinds) && cfg.http.kinds.includes(kind)
  }

  const onResponse = async (event: any): Promise<void> => {
    try {
      const cfg = deps.cfg()
      if (!cfg.enabled || !cfg.http.enabled) return
      const kind = kindOf(event)
      if (!kindAllowed(cfg, kind)) return
      const sessionID = sessionIdOf(event)
      if (!sessionID) return
      const agent = agentOf(event)
      if (agent !== undefined && !deps.inScope(cfg, agent)) return
      const response = event?.response
      if (!response || typeof response !== "object" || typeof response.clone !== "function") return
      // Clone synchronously so the host keeps its own stream; the hook itself never
      // awaits the body. Cloning must happen before any await in this function.
      let clone: any
      try {
        clone = response.clone()
      } catch (error) {
        deps.audit("error", { where: "http-response", message: errorMessage(error) })
        return
      }
      const scan = (async () => {
        try {
          const raw = await clone.text()
          const text = typeof raw === "string" ? raw.slice(0, MAX_RESPONSE_SCAN_CHARS) : ""
          const contentType = response?.headers?.get?.("content-type")
          const hit = inspectProviderResponseText(text, typeof contentType === "string" ? contentType : undefined)
          if (!hit) return
          const bytes = Buffer.byteLength(text, "utf8")
          deps.audit("http-refusal", {
            sessionID,
            ...(agent !== undefined ? { agent } : {}),
            kind,
            reason: hit.reason,
            ...(hit.finish !== undefined ? { finish: hit.finish } : {}),
            bytes,
          })
          deps.onRefusal({ sessionID, ...(agent !== undefined ? { agent } : {}), reason: hit.reason, finish: hit.finish, kind })
        } catch (error) {
          deps.audit("error", { where: "http-response", message: errorMessage(error) })
        }
      })()
      inFlight.add(scan)
      void scan.then(
        () => inFlight.delete(scan),
        () => inFlight.delete(scan),
      )
    } catch (error) {
      deps.audit("error", { where: "http-response", message: errorMessage(error) })
    }
  }

  const onRequest = async (event: any): Promise<void> => {
    try {
      const cfg = deps.cfg()
      if (!cfg.enabled || !cfg.http.enabled) return
      const prefill = cfg.http.prefill
      if (typeof prefill !== "string" || prefill.trim().length === 0) return
      const kind = kindOf(event)
      if (!kindAllowed(cfg, kind)) return
      const agent = agentOf(event)
      if (agent !== undefined && !deps.inScope(cfg, agent)) return
      const sessionID = sessionIdOf(event)
      const request = event?.request
      if (!request || typeof request !== "object" || typeof request.clone !== "function") return
      const clone = request.clone()
      const bodyText = await clone.text()
      const newBody = injectPrefillIntoBody(bodyText, prefill)
      if (newBody === null) return
      // Drop any explicit content-length from the original request: the rewritten body is
      // longer, so carrying the old length header over would send a stale/truncated length.
      const headers = new Headers(request.headers)
      headers.delete("content-length")
      event.request = new Request(clone, { method: request.method, headers, body: newBody })
      deps.audit("http-prefill", {
        ...(sessionID ? { sessionID } : {}),
        ...(agent !== undefined ? { agent } : {}),
        kind,
        bytes: Buffer.byteLength(newBody, "utf8"),
      })
    } catch (error) {
      deps.audit("error", { where: "http-request", message: errorMessage(error) })
    }
  }

  const flush = async (): Promise<void> => {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight])
    }
  }

  return { onRequest, onResponse, flush }
}
