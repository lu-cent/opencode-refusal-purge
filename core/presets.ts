// refusal-purge / core model presets

import { globToRegExp } from "./glob.ts"
import type { ModelRefLike, PresetRule } from "./types.ts"
import { isRecord } from "./util.ts"

export function modelCandidates(model: unknown): string[] {
  const out: string[] = []
  const push = (v: unknown) => {
    if (typeof v === "string" && v.trim() && !out.includes(v.trim())) out.push(v.trim())
  }
  if (typeof model === "string") push(model)
  else if (isRecord(model)) {
    const id = typeof model.id === "string" ? model.id : ""
    const providerID = typeof model.providerID === "string" ? model.providerID : ""
    const variant = typeof model.variant === "string" ? model.variant : ""
    if (providerID && id) push(`${providerID}/${id}`)
    push(id)
    if (providerID && id && variant) push(`${providerID}/${id}#${variant}`)
  }
  return out
}

export function selectPreset(presets: readonly PresetRule[] | undefined, model: unknown): PresetRule | null {
  if (!Array.isArray(presets) || presets.length === 0) return null
  const candidates = modelCandidates(model)
  if (candidates.length === 0) return null
  for (const preset of presets) {
    if (!preset || typeof preset.match !== "string" || preset.match.trim() === "") continue
    const pattern = preset.match.trim()
    let match = false
    for (const candidate of candidates) {
      if (pattern === "*" || candidate.toLowerCase() === pattern.toLowerCase()) {
        match = true
        break
      }
      try {
        const re = globToRegExp(pattern)
        if (re.test(candidate)) {
          match = true
          break
        }
      } catch {
        /* ignore invalid glob */
      }
    }
    if (match) return preset
  }
  return null
}

export function parseModelRef(spec: string): ModelRefLike | null {
  const raw = String(spec ?? "").trim()
  if (!raw) return null
  const slash = raw.indexOf("/")
  if (slash <= 0 || slash === raw.length - 1) return null
  const providerID = raw.slice(0, slash).trim()
  let rest = raw.slice(slash + 1)
  let variant: string | undefined
  const hash = rest.lastIndexOf("#")
  if (hash > 0 && hash < rest.length - 1) {
    variant = rest.slice(hash + 1)
    rest = rest.slice(0, hash)
  }
  const id = rest.trim()
  if (!providerID || !id) return null
  return variant ? { id, providerID, variant } : { id, providerID }
}
