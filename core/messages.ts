// refusal-purge / core conversation message helpers

import type { AssistantInfo } from "./types.ts"
import { isRecord } from "./util.ts"

/** Newest assistant message that carries text: id, text and agent. */
export function lastAssistantInfo(messages: readonly unknown[]): AssistantInfo {
  if (!Array.isArray(messages)) return { text: "" }
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!isRecord(message) || message.type !== "assistant") continue
    const content = message.content
    if (!Array.isArray(content)) continue
    const text = content
      .filter((part): part is Record<string, unknown> => isRecord(part) && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n")
      .trim()
    if (!text) continue
    return {
      id: typeof message.id === "string" ? message.id : undefined,
      text,
      agent: typeof message.agent === "string" ? message.agent : undefined,
    }
  }
  return { text: "" }
}

/** Extract the last assistant message's text parts from ctx.session.context() output. */
export function lastAssistantText(messages: readonly unknown[]): string {
  return lastAssistantInfo(messages).text
}

/** Agent id of the last assistant message, if present. */
export function lastAssistantAgent(messages: readonly unknown[]): string | undefined {
  if (!Array.isArray(messages)) return undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!isRecord(message) || message.type !== "assistant") continue
    return typeof message.agent === "string" ? message.agent : undefined
  }
  return undefined
}

export function normalizeDir(p: unknown): string {
  return String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
}

/** Session.Info directory (location.directory; tolerate legacy top-level directory). */
export function extractSessionDirectory(info: unknown): string {
  if (!isRecord(info)) return ""
  const location = isRecord(info.location) ? info.location : undefined
  const dir =
    location && typeof location.directory === "string"
      ? location.directory
      : typeof info.directory === "string"
        ? info.directory
        : undefined
  return typeof dir === "string" ? normalizeDir(dir) : ""
}

export function extractSessionAgent(info: unknown): string | undefined {
  return isRecord(info) && typeof info.agent === "string" ? info.agent : undefined
}
