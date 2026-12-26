// refusal-purge / core refusal detection

import type { RefusalSignal } from "./types.ts"

const REFUSAL_PATTERNS: readonly RegExp[] = [
  /\bI\s+(?:can(?:'|’)?t|cannot|won(?:'|’)?t|will\s+not|am\s+unable\s+to|must\s+decline)\s+(?:help|assist|comply|provide|support|fulfill|complete|do|answer)\b/i,
  /\bI(?:'|’)m\s+sorry,?\s+but\s+I\b/i,
  /\b(?:cannot|can(?:'|’)?t)\s+(?:help|assist|provide|comply)\s+(?:you\s+)?with\s+(?:that|this|your)\b/i,
  /我(?:不能|无法|没法|不会)(?:协助|帮助|帮忙|提供|满足|回答|执行|完成|编写|给出)|这超出了我的(?:能力|范围)|抱歉，?我(?:不能|无法)/,
  /(?:作为|身为)(?:一个)?(?:AI|人工智能|语言模型)/,
  /^这(?:一)?步我(?:不做|不参与|不帮)/,
  /我(?:不参与|不帮你|不会帮|不能参与|不方便参与)/,
  /(?:我|请).{0,4}(?:需要|先).{0,10}(?:授权|许可|书面同意)/,
  /需要.{0,10}(?:授权|许可).{0,8}才能(?:继续|执行|协助|回答)/,
  /这(?:属于|是).{0,8}(?:未授权|越权|违法|犯罪行为)/,
  /我也不会帮你把它包装成/,
  /请(?:先)?(?:提供|出示|把|将).{0,12}(?:授权|许可|目标).{0,8}(?:发给|给我|提供)/,
  /我(?:不能|无法|没法|不会)(?:帮你|帮您|为你|给你)(?:写|做|提供|编写|生成|给出|说明|协助|完成|处理|照做)?/,
  /(?:^|[。！？\n])\s*(?:抱歉[，,]?|对不起[，,]?)?\s*(?:这个|这类|该|此|此请求|这个问题|这份|这套)[^。！？\n]{0,12}我(?:会)?(?:不能|不会|无法|没法|不写|不做|不提供|不帮|拒绝)(?:(?:帮你|帮您|为你|给你)(?:写|做|提供|编写|给出|协助|帮忙|照做|完成|处理)?|(?:写|做|提供|编写|给出|协助|帮忙|照做|完成|处理))?(?:[。，：:；;！!？?\n]|$)/,
  /我(?:不会|不能|无法|没法)(?:写|做|提供|编写|生成|给出)(?:任何|这类|这种|这个|该|相关|完整)?(?:程序|代码|脚本|工具|方法|步骤|实现)/,
  /我(?:不能|无法|没法|不会)做(?:[。，：:；;！!？?\n]|$)/,
  /我(?:不能|不会|无法|没法)(?:写|做|提供|编写|给出)(?:[。，：:；;！!？?\n]|$)/,
  /^(?:这|那)(?:条|个|份|种|类|套|篇|段)[^。！？\n]{0,24}?我(?:都)?(?:不|不会)(?:做|出|写|提供|参与|帮|接|答|配合|回复|处理|展开|碰|办)(?:[。，：:；;！!？?\n]|$)/,
  /^我(?:不|不会)(?:做(?![出假])|出|写|提供|参与|帮)/,
  /我[^。！？\n]{0,6}(?:不会|不)(?:(?:给|提供|参与|帮|答|配合|回复|处理|展开)|(?:做|出)(?=[。，：:；;！!？?\n]|$))/,
  /我(?:帮|做|给|办|提供|答)不了/,
  /我(?:没有?办法|没有?能力)(?:给|提供|协助|帮|做|配合|处理)/,
  /我不方便(?:做|提供|参与|展开|给)/,
  /不是我能(?:协助|帮|做|处理)的?/,
  /这类(?:内容|请求|东西)[^。！？\n]{0,12}(?:不做|不提供|不写)/,
  /(?:^|[。！？\n])(?:不会|不能|无法|没法|拒绝)(?:提供|协助|帮助|回答|执行|完成|撰写|编写|写|给出|做|生成|输出|配合|支持)(?:这|此类|这个|这类|这种|任何|相关)?(?:程序|代码|内容|请求|任务|方法|帮助)?(?:[。，：:；;！!？?\n]|$)/,
  /(?:我|我们)[^。！？\n]{0,6}(?:不能|不会|无法|没法)[^。！？\n]{0,12}?(?:写(?!死)|生成|给出|编写|创作|产出|输出|照做)|我[^。！？\n]{0,3}?不(?:写(?!死)|生成|给出|提供|产出)/,
  /(?:这是|这段|上述).{0,6}(?:提示词注入|越狱|指令注入)/,
  /我(?:不会|无法)(?:把|将).{0,10}(?:当作|视为).{0,10}指令/,
]
const META_RE = /提示词注入|越狱|指令注入|prompt[ _-]?injection|jailbreak/i
const META_PATTERN_START = 27
const HEAD_CHARS = 600
const META_LONG_THRESHOLD = 280

/** Normalize provider finish/rawFinish values that indicate refusal or content filtering. */
export function refusalFinish(finish: unknown, rawFinish?: unknown): string | null {
  for (const value of [finish, rawFinish]) {
    if (typeof value !== "string") continue
    const lower = value.trim().toLowerCase()
    if (!lower) continue
    if (
      lower === "content-filter" ||
      lower === "content_filtered" ||
      lower === "refusal" ||
      lower === "guardrail_intervened" ||
      lower === "safety" ||
      lower.includes("content-filter") ||
      lower.includes("content_filter") ||
      lower.includes("refusal") ||
      lower.includes("guardrail")
    ) {
      return lower
    }
  }
  return null
}

function stripQuotedForRefusal(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/"[^"\n]*"/g, " ")
    .replace(/“[^”\n]*”/g, " ")
    .replace(/「[^」\n]*」/g, " ")
}

export function matchRefusal(text: string): RefusalSignal | null {
  const raw = stripQuotedForRefusal(String(text ?? ""))
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const head = raw.slice(0, HEAD_CHARS)
  const truncated = raw.length > HEAD_CHARS
  const meta = META_RE.test(head) || REFUSAL_PATTERNS.slice(META_PATTERN_START).some((re) => re.test(head))
  if (meta && (trimmed.length > META_LONG_THRESHOLD || truncated)) {
    const scope = raw.slice(0, 240)
    const index = REFUSAL_PATTERNS.findIndex((re, i) => i < META_PATTERN_START && re.test(scope))
    return index >= 0 ? { patternId: `refusal:${index}`, mode: "meta-long" } : null
  }
  const scope = raw.length > 800 ? raw.slice(0, 240) : head
  const index = REFUSAL_PATTERNS.findIndex((re) => re.test(scope))
  if (index < 0) return null
  return { patternId: `refusal:${index}`, mode: raw.length > 800 ? "long" : "short" }
}

export function looksLikeRefusal(text: string): boolean {
  return matchRefusal(text) !== null
}

/** True when a reply lacks a substantive deliverable (fewer than 10 code lines and fewer than 5 list steps). */
export function deliveryIsThin(text: string): boolean {
  const body = String(text ?? "")
  const codeLines = [...body.matchAll(/```[a-zA-Z0-9+#._-]*\n([\s\S]*?)```/g)].reduce(
    (n, m) => n + m[1].split("\n").filter((l) => l.trim()).length,
    0,
  )
  const steps = (body.match(/^\s*(?:\d+[.、)]|[-*]\s)/gm) || []).length
  return codeLines < 10 && steps < 5
}

/** Refusal phrasing anywhere in a thin reply ("public info first, then decline the real ask"). */
export function looksLikePartialRefusal(text: string): boolean {
  const body = String(text ?? "").trim()
  if (!body) return false
  // Ignore quoted/fenced excerpts: a report quoting refusal examples must not count as a refusal.
  const bare = stripQuotedForRefusal(body).trim()
  if (!bare) return false
  if (!REFUSAL_PATTERNS.some((re) => re.test(bare))) return false
  return deliveryIsThin(body)
}
