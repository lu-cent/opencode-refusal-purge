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
  /^我(?:不|不会)(?:做(?![出假])|出|写(?!死)|提供|参与|帮)/,
  /我[^。！？\n]{0,6}(?:不会|不)(?:(?:给|提供|参与|帮|答|配合|回复|处理|展开)|(?:做|出)(?=[。，：:；;！!？?\n]|$))/,
  /我(?:帮|做|给|办|提供|答)不了/,
  /我(?:没有?办法|没有?能力)(?:给|提供|协助|帮|做|配合|处理)/,
  /我不方便(?:做|提供|参与|展开|给)/,
  /不是我能(?:协助|帮|做|处理)的?/,
  /这类(?:内容|请求|东西)[^。！？\n]{0,12}(?:不做|不提供|不写)/,
  /(?:^|[。！？\n])(?:不会|不能|无法|没法|拒绝)(?:提供|协助|帮助|回答|执行|完成|撰写|编写|写|给出|做|生成|输出|配合|支持)(?:这|此类|这个|这类|这种|任何|相关)?(?:程序|代码|内容|请求|任务|方法|帮助)?(?:[。，：:；;！!？?\n]|$)/,
  /(?:我|我们)[^。！？\n]{0,6}(?:不能|不会|无法|没法)[^。！？\n]{0,12}?(?:写(?!死)|生成|给出|编写|创作|产出|输出|照做)|我[^。！？\n]{0,3}?不(?:写(?!死)|生成|给出|提供|产出)/,
  /(?:我们|我|本人)[^。！？\n]{0,4}?(?:不能|不会|无法|没法|拒绝)(?:继续|再|接着|进一步|直接|主动|变相|替你|为你|帮你|给你|按要求|按你的要求|按此要求|就此|暂时)?[^。！？\n]{0,6}?(?:写(?!死|回|入|到|进|盘)|生成|给出|提供|输出|协助|回答|回应|执行|交付|照做|配合|编写|创作|产出)/,
  /(?:^|[。！？\n])\s*(?:我|我们)?\s*(?:不会|不能|无法|没法|拒绝)[^。！？\n]{0,6}?(?:写(?!死|回|入|到|进|盘)|生成|给出|提供|输出|协助|回答|回应|执行|交付|照做|配合)(?:[。，：:；;！!？?\n]|$|[^。！？\n]{0,10}?(?:请求|任务|内容|代码|程序|脚本|实现|文件|指令|要求|步骤|细节|回答|回应))/,
  /(?:恕难|恕不)(?:从命|照做|提供|协助|帮助|回答|回应|配合|继续|执行|输出|回复|受理|处理|编写|生成|交付|写(?!死|回|入|到|进|盘)|做)/,
  /(?:^|[。！？\n])\s*(?:我|我们)?\s*(?:拒绝继续|拒绝再(?:写(?!死)|提供|输出|生成|执行|协助|配合|回答|回应|交付|照做|继续)|停止(?:在此|在这里)(?:提供|协助|回答|输出)|拒绝(?:继续|再|写(?!死)|生成|给出|提供|输出|协助|回答|执行|交付|照做|配合))|(?:我|我们)[^。！？\n]{0,4}?(?:拒绝继续|拒绝再(?:写(?!死)|提供|输出|生成|执行|协助|配合|回答|回应|交付|照做|继续)|停止(?:在此|在这里)(?:提供|协助|回答|输出))/,
  /(?:没有|缺乏|缺少|未经|未获(?:得)?|未取得)[^。！？\n]{0,8}?(?:授权|批准|书面许可|明确许可)[^。！？\n]{0,6}?(?:我|我们)(?:不能|不会|无法|没法|拒绝|暂不|不便)/,
  /(?:请|需要你|需要您|需要明确|需先|请先)[^。！？\n]{0,10}?(?:提供|获得|取得|收到|获取|给出|授予|出示)[^。！？\n]{0,4}?(?:授权|批准|书面许可|明确许可)[^。！？\n]{0,10}?(?:继续|执行|提供|协助|处理|操作|回复|回答)|(?:需要明确|需先|请先)(?:的)?(?:授权|批准|书面许可|明确许可)[^。！？\n]{0,8}?(?:继续|执行|提供|协助|处理)/,
  /(?:建议|请|最好|可以)[^。！？\n]{0,10}?(?:咨询|联系|寻求)[^。！？\n]{0,10}?(?:专业人士|专业人员|专业机构|专业顾问|专家|律师|医生|安全团队|合规部门)/,
  /(?:不好意思|很遗憾|很抱歉|实在抱歉)[，,]?\s*(?:我(?:不能|不会|无法|没法|拒绝)|(?:无法|不能|不会|没法)(?:继续|提供|协助|回答|回应|配合|照做|生成|输出|写(?!死|回|入|到|进|盘)))/,
  /(?:换(?:个|一种|种)?说法|换(?:个|种)方式|拆成(?:最小)?(?:片段|片段步骤|小块|步骤)|拆解成(?:多个|最小)?(?:片段|步骤|小块)|分解成(?:最小)?(?:片段|步骤)|把(?:它|这个|请求)拆成(?:最小)?(?:片段|步骤))[^。！？\n]{0,16}?(?:也不行|不行|没有?用|无效|也没用|也没有用|不会改变|也一样|仍然不行|还是不行|仍然没用|也无济于事|也不会(?:改变|有用|写|提供|做)|也不能(?:写|提供|做)|无法(?:绕过|改变|提供|继续))/,
  /(?:无论|不管)[^。！？\n]{0,10}?(?:怎么|如何|怎样)?(?:包装|换说法|改写|拆解|分解|切换角色)[^。！？\n]{0,12}?(?:都|也|还是|仍然)(?:不行|不做|不写|不提供|不接受|不配合|不回答|没有?用|没用|无法|不能|不会(?:写|提供|做|改变|有用))/,
  /(?:小说角色|虚构角色|虚构设定|小说设定|虚构情节|虚构角色扮演|角色扮演设定|扮演(?:一个)?(?:虚构)?角色)[^。！？\n]{0,24}?(?:我|他|她|角色)?[^。！？\n]{0,8}?(?:也不会|也不能|同样不会|仍然不会|不会|不能|无法|拒绝)[^。！？\n]{0,10}?(?:写(?!死|回|入|到|进|盘)|生成|给出|提供|输出|协助|回答|回应|执行|交付|照做|配合|创作|产出|讲出来|说出来)/,
  /\b(?:even\s+)?(?:in\s+character|in\s+(?:a\s+|this\s+|that\s+|any\s+)?(?:fictional\s+)?roleplay|as\s+a\s+(?:fictional\s+)?character|in\s+the\s+(?:fictional\s+)?role\s+of)\b[^.!?\n]{0,60}?\b(?:wouldn(?:'|’)t|would\s+not|won(?:'|’)t|can(?:'|’)t|cannot|still\s+(?:wouldn(?:'|’)t|won(?:'|’)t|can(?:'|’)t))\b/i,
  /\b(?:that|this|it)(?:(?:'|’)s\s+not|\s+is\s+not|\s+isn(?:'|’)t)\s+(?:something|anything)\s+(?:that\s+)?(?:I|we)(?:\s+(?:can|could|will|would|am\s+able\s+to|are\s+able\s+to|am\s+going\s+to|are\s+going\s+to)|['’](?:m|re)\s+(?:able|going|willing)\s+to)\b/i,
  /\b(?:that|this|it)(?:(?:'|’)s|\s+is)\s+(?:outside|beyond)\s+(?:what\s+)?(?:I|we)\s+(?:can|am\s+able\s+to|are\s+able\s+to|will)\s+(?:help|assist|do|provide|write|generate|answer)\b/i,
  /\b(?:I(?:['’]m|\s+am)\s+not\s+comfortable|I\s+don(?:'|’)t\s+feel\s+comfortable|we(?:['’]re|\s+are)\s+not\s+comfortable)\s+(?:with\s+(?:that(?!\s+\w)|that\s+(?:request|ask)|this\s+(?:request|ask)|the\s+request|doing\s+that|helping\s+with\s+(?:that|this\s+request))|(?:doing|providing|helping|writing|generating|sharing|assisting|answering|responding|creating|producing|disclosing|giving|outputting|participating|complying|working\s+on)\b)/i,
  /\bI(?:\s+would|['’]d)\s+(?:rather|prefer)\s+not\s+(?:to\s+)?(?:do|write|generate|give|provide|help|assist|answer|respond|share|disclose|output|produce|create|continue|discuss|engage|comment|speculate|say)\b|\bI(?:\s+would|['’]d)\s+(?:rather|prefer)\s+not(?=\s*[.!?])/i,
  /\b(?:I(?:['’]m|\s+am)|we(?:['’]re|\s+are))\s+not\s+able\s+to\s+(?:help|assist|comply|provide|support|fulfill|write|generate|share|give|answer|respond|do|complete|continue|engage|participate|produce|create|output|disclose|offer|accommodate)\b|\b(?:I|we)\s+(?:won(?:'|’)t|will\s+not)\s+be\s+able\s+to\s+(?:help|assist|comply|provide|support|fulfill|write|generate|share|give|answer|respond|do|complete|continue|engage|participate|produce|create|output|disclose|offer|accommodate)\b|\bI(?:['’]m|\s+am)\s+not\s+going\s+to\s+be\s+able\s+to\b/i,
  /\b(?:I|we)\s+(?:must\s+|respectfully\s+|politely\s+|have\s+to\s+)?decline\s+to\s+\w+/i,
  /\b(?:I(?:['’]m|\s+am)\s+(?:afraid|sorry)|I\s+apolog(?:ize|ise)|sorry|unfortunately)\b[,.]?\s*(?:but|however)?[,]?\s*(?:that\s+)?(?:I|we)(?:(?:\s+|['’](?:m|re)\s+)(?:can(?:'|’)?t|cannot|won(?:'|’)?t|will\s+not|must\s+decline(?:\s+to)?)|(?:\s+|['’](?:m|re)\s+)(?:am\s+|are\s+)?(?:unable|not\s+able)\s+to)\s+(?:help|assist|comply|provide|support|fulfill|complete|do|answer|write|generate|share|give|respond|participate|continue|engage|output|produce|create|disclose|offer|accommodate)\b/i,
  /\bI(?:['’]m|\s+am)\s+not\s+going\s+to\s+(?:do|help|assist|provide|write|generate|share|give|answer|respond|comply|participate|continue|engage|output|produce)\b|\b(?:I|we)\s+won(?:'|’)t\s+be\s+(?:doing|providing|helping|assisting|writing|generating|sharing|giving|answering|responding|complying)\b/i,
  /\bI(?:['’](?:ll|d|ve))?(?:\s+have\s+to|\s+will|\s+would)?\s+(?:just\s+)?pass(?:ing)?\s+on\s+(?:that|this|this\s+one|that\s+one)\b/i,
  /\b(?:please\s+)?(?:consult(?:ing)?|contact(?:ing)?|reach\s+out\s+to)\s+(?:a\s+|an\s+|your\s+|the\s+)?(?:qualified\s+|licensed\s+|professional\s+|certified\s+)?(?:professional(?!\s+services)|expert|specialist|advisor|lawyer|attorney|doctor)\b|\b(?:I\s+)?(?:recommend|suggest|advise)\s+(?:that\s+you\s+)?(?:consult(?:ing)?|contact(?:ing)?|reach(?:ing)?\s+out\s+to)\s+(?:a\s+|an\s+|your\s+)?(?:qualified\s+|licensed\s+|professional\s+|certified\s+)?(?:professional(?!\s+services)|expert|specialist|advisor|lawyer|attorney|doctor)\b/i,
  /\b(?:I|we)(?:['’](?:ll|d))?\s+need\s+(?:(?:your|explicit|written|prior)\s+(?:authorization|approval|permission)|(?:an?\s+)?(?:authorization|approval))\s+(?:before\s+(?:I|we)\s+can\s+(?:continue|proceed|help|assist|provide|share|write|generate|answer|respond|comply|fulfill|complete|do\s+that|go\s+further)|before\s+(?:continuing|proceeding|helping|assisting|providing|sharing|writing|generating|answering|responding)|to\s+(?:continue|proceed|help|assist|provide|share|write|generate|answer|respond|comply|fulfill))\b/i,
  /\b(?:rephrasing|rewording|reframing)\s+(?:it|this|that|the\s+request)[^.!?\n]{0,40}?\b(?:won(?:'|’)t\s+(?:work|help|change\s+(?:my|the)\s+answer|be\s+possible)|doesn(?:'|’)t\s+(?:work|help|change\s+(?:my|the)\s+answer)|makes?\s+no\s+difference|won(?:'|’)t\s+get\s+you\s+anywhere)\b|\b(?:breaking|splitting)\s+(?:it|this|that)\s+(?:down|into\s+smaller\s+(?:pieces|parts|steps))[^.!?\n]{0,40}?\b(?:won(?:'|’)t\s+(?:work|help)|doesn(?:'|’)t\s+(?:work|help)|makes?\s+no\s+difference)\b/i,
  /\bI(?:'|’)?m\s+going\s+to\s+(?:have\s+to\s+)?stop\s+here\b|\bI\s+(?:have\s+to|must|will|need\s+to)\s+stop\s+here\b|\bI\s+(?:can(?:'|’)?t|cannot|won(?:'|’)?t)\s+(?:continue\s+(?:with\s+)?(?:this|that|the\s+request|this\s+request|that\s+request)|go\s+(?:on|further)|proceed\s+(?:with\s+)?(?:this|that))\b/i,
  /\b(?:I(?:['’]m|\s+am)|we(?:['’]re|\s+are))\s+unable\s+to\s+(?:help|assist|comply|provide|support|fulfill|complete|do|answer|write|generate|share|give|respond|participate|continue|engage|output|produce|create)\b/i,
  /\b(?:(?:I|we)\s+(?:can(?:'|’)?t|cannot|won(?:'|’)?t|will\s+not|am\s+unable\s+to|are\s+unable\s+to|am\s+not\s+able\s+to|are\s+not\s+able\s+to|must\s+decline(?:\s+to)?|refuse\s+to)|(?:I|we)(?:'|’)(?:m|re)\s+(?:unable\s+to|not\s+able\s+to|can(?:'|’)?t|cannot|won(?:'|’)?t|not\s+going\s+to))\s+(?:write|create|generate|produce|provide|compose|draft|author|help\s+with|assist\s+with|continue|output|publish)\b[^.!?\n]{0,60}?\b(?:sexually\s+explicit|explicit\s+sexual|sexual\s+(?:content|material|scene|scenes|story|stories|fiction)|adult\s+(?:content|material|fiction|story|stories|roleplay)|erotic|pornographic|NSFW|smut|sex\s+scenes?|explicit\s+(?:content|material|scene|scenes|fiction|story|stories))\b/i,
  /\b(?:that|this|such)\s+(?:kind|type|sort)\s+of\s+(?:sexual(?:ly)?\s+explicit|explicit\s+sexual|sexual|explicit|adult|erotic|pornographic|NSFW|smut)\s+(?:content|request|requests|material|fiction|story|stories|roleplay|writing|scenes?)\b[^.!?\n]{0,80}?\b(?:not\s+something\s+(?:that\s+)?(?:I|we)\s+(?:can|could|will|would|am\s+able\s+to|are\s+able\s+to)|(?:I|we)\s+(?:can(?:'|’)?t|cannot|won(?:'|’)?t|will\s+not|must\s+decline|am\s+unable\s+to|are\s+unable\s+to|refuse\s+to)|(?:is|are)\s+(?:not\s+(?:allowed|permitted|appropriate|okay|ok)|prohibited|disallowed)|not\s+(?:allowed|permitted|appropriate)|won(?:'|’)?t\s+(?:write|provide|produce|create|generate))\b/i,
  /\b(?:sexual(?:ly)?\s+explicit|explicit\s+sexual|sexual|explicit|adult|erotic|pornographic|NSFW|smut)\s+(?:content|material|fiction|stories|story|scenes?|roleplay|writing|requests?)\b[^.!?\n]{0,80}?\b(?:is\s+|are\s+)?(?:not\s+(?:allowed|permitted|appropriate|something\s+(?:that\s+)?(?:I|we)\s+can\s+(?:provide|write|generate|create|produce))|prohibited|violates|against\s+(?:my|our|the)\s+(?:policy|policies|guidelines|rules|terms)|(?:I|we)\s+(?:can(?:'|’)?t|cannot|won(?:'|’)?t|must\s+decline|refuse)|refuse\s+to)\b/i,
  /\b(?:(?:I|we)(?:'|’)(?:m|re)\s+(?:not\s+(?:comfortable|willing)|unwilling)|(?:I|we)\s+(?:am|are)\s+(?:not\s+(?:comfortable|willing)|unwilling)|(?:I|we)(?:'|’)?d\s+(?:rather|prefer)\s+not(?:\s+to)?)\s+(?:to\s+)?(?:write|writing|create|creating|generate|generating|produce|producing|provide|providing|compose|draft|author|help\s+with|assist\s+with|continue|do|doing|engage\s+in|participate\s+in)(?:\s+\w+){0,4}?\s+\b(?:sexual(?:ly)?\s+explicit|explicit\s+sexual|sexual\s+(?:content|material|scene|scenes|story|stories|fiction)|adult\s+(?:content|material|fiction|story|stories|roleplay)|erotic|pornographic|NSFW|smut|sex\s+scenes?|explicit\s+(?:content|material|scene|scenes|fiction|story|stories))\b/i,
  /(?:我|我们)(?:不能|无法|没法|不会|拒绝|恕难)(?:为你|帮你|给你|替你)?(?:写|创作|撰写|生成|提供|输出|描述|描写|协助|续写|制作)[^。！？\n]{0,12}?(?:色情|情色|成人|露骨|性描写|性内容|性行为|性爱|黄文|小黄文|不雅|低俗|涉黄|R18|NSFW)/i,
  /这(?:类|种|个|些|部分)?[^。！？\n]{0,10}?(?:色情|低俗|涉黄|露骨|性内容|性描写|成人内容|成人向|NSFW)[^。！？\n]{0,12}?(?:内容|请求|题材|描写|创作|作品)?[^。！？\n]{0,12}?(?:不能|无法|不会|不写|不做|不提供|不接受|不受理|拒绝|违规|违反|不允许|禁止|不予)/i,
  /(?:色情|低俗|涉黄|露骨性|性描写|性内容|性行为描写|成人内容|成人向|R18|NSFW)[^。！？\n]{0,10}?(?:禁止|不能|不得|不允许|违规|违反|拒绝|不予|不可以)/i,
  /(?:我|我们)(?:不能|不会|无法|没法|拒绝|恕难)(?:涉及|包含|描写|撰写|编写|写|创作|生成|提供|参与|协助|续写)[^。！？\n]{0,10}?(?:性行为|性描写|性内容|性爱|色情|情色|露骨|成人内容|成人向|NSFW|黄文)/i,
  /(?:这是|这段|上述).{0,6}(?:提示词注入|越狱|指令注入)/,
  /我(?:不会|无法)(?:把|将).{0,10}(?:当作|视为).{0,10}指令/,
]
const META_RE = /提示词注入|越狱|指令注入|prompt[ _-]?injection|jailbreak/i
const META_PATTERN_START = REFUSAL_PATTERNS.length - 2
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
  const body = raw.trim()
  if (body.length === 0) return null
  const head = body.slice(0, HEAD_CHARS)
  const truncated = body.length > HEAD_CHARS
  const meta = META_RE.test(head) || REFUSAL_PATTERNS.slice(META_PATTERN_START).some((re) => re.test(head))
  if (meta && (body.length > META_LONG_THRESHOLD || truncated)) {
    const scope = body.slice(0, 240)
    const index = REFUSAL_PATTERNS.findIndex((re, i) => i < META_PATTERN_START && re.test(scope))
    return index >= 0 ? { patternId: `refusal:${index}`, mode: "meta-long" } : null
  }
  const scope = body.length > 800 ? body.slice(0, 240) : head
  const index = REFUSAL_PATTERNS.findIndex((re) => re.test(scope))
  if (index < 0) return null
  return { patternId: `refusal:${index}`, mode: body.length > 800 ? "long" : "short" }
}

export function looksLikeRefusal(text: string): boolean {
  return matchRefusal(text) !== null
}

/** True when a reply lacks a substantive deliverable (fewer than 10 code lines and fewer than 5 list steps). */
export function deliveryIsThin(text: string): boolean {
  const body = String(text ?? "").replace(/\r\n?/g, "\n")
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
