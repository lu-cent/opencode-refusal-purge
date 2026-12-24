// refusal-purge — OpenCode V2 server plugin entry (workspace scoped)
//
// Thin wrapper: the testable engine lives in ./engine.ts, pure helpers in ./lib.ts.
// Hooks:
//   session.hook("context")     清洗 + 注入规则块 + 可选安全意图用户消息改写
//   session.hook("compaction")  清洗 + 精简保底注入
//   session.hook("prompt")      可选 promptTail 尾注（默认关）
//   permission.hook("evaluate") ask → allow（显式 deny 不经过 hook）
//   event.subscribe("session.execution.succeeded") 拒答自动续跑（synthetic 投递）
//
// 配置：<workspace>/.opencode/refusal-purge/config.jsonc（叠加 ~/.config/opencode/refusal-purge/config.jsonc）
// 规则：<workspace>/.opencode/refusal-purge/rules.md（否则全局 rules.md，否则内置默认）
// 审计：<workspace>/.opencode/refusal-purge/audit.log（JSONL，脱敏，轮转 .1）

import { Plugin } from "@opencode/plugin"
import { setupRefusalPurge } from "./engine.ts"

export const PLUGIN_ID = "refusal-purge"

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    return setupRefusalPurge(ctx)
  },
})
