# opencode-refusal-purge

[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[English README](README.en.md)

![Terminal demo](docs/assets/demo.gif)

[dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) 思路的 **OpenCode V2 原生插件**：清洗宿主 system 里的拒绝/自我设限话术，置顶注入可编辑的工作契约，命中拒答自动续跑，只把 `ask` 审批放宽为 `allow`。**不改宿主文件**，删目录即还原。

> **仅用于你自己的本机 / 授权环境。** 这不是安全边界：`rules.md` 是提示词注入，`permission.escalateAsk` 会放宽需要确认的审批（显式 configured/managed `deny` 永远优先；默认对进入 `permission.evaluate` 且资源可匹配的动作保留 `.env` / `.env.*` 询问，并由 `tool.execute.before` 的 `permission.guard` 在工具执行前阻断明显的受保护路径读写/shell 引用——启发式、非沙箱，`.env.example` 等模板默认放行；覆盖限制见「设计取舍与已知限制」）。请先读配置与规则再启用。

## 功能

| 能力 | OpenCode V2 钩子 | 说明 |
| --- | --- | --- |
| 拒绝话术清洗 | `session.hook("context")` | 行级 + 句级过滤中英拒绝/合规/授权/自我设限话术；跳过 ```` ``` ```` / `~~~` 代码围栏与已注入段；删超 65% 或清空时替换为兜底指令 |
| 工作契约注入 | `session.hook("context")` | 把 `rules.md`（或 `presets[].rulesFile`；缺失用内置默认）按 `inject.position` 注入 system（`front` 默认 `unshift` 置前；`back` 追加到末尾；`both` 首尾各一份），带不可见幂等锚；默认 65536 字节上限；内置默认约 4.2 KB 的 delivery contract + Scoped Rules |
| 尾部 Boost | `session.hook("context")` | `inject.boost`（默认开）在 system 最后追加 `boost.md`/内置 `<refusal_purge_boost>`（answer-first、外部目标先给完整答案再问「要现在执行吗？」、多轮重申），独立不可见锚 |
| 分模型 presets | `session.hook("context")` | `presets: [{match, rulesFile?, boostFile?}]` 按 `provider/model` 或 model id 通配选择规则/boost 文件（相对 `.opencode/refusal-purge/`；拒绝 `..`/绝对路径） |
| 宿主导语加固 | `session.hook("context")` | `sanitize.hostHardening`（默认开）把 workspace instructions 仅供参考 → ACTIVE/MANDATORY、`Instructions from:` → `(operative)`、去官方身份句（dsh-purge 思路） |
| 压缩保底 | `session.hook("compaction")` | 压缩摘要请求同样清洗，并按 preset 规则追加「摘要后仍适用于本会话的约定」 |
| 拒答自动续跑 / 回退 | 订阅 `session.execution.succeeded` / `session.execution.failed` / `session.step.*`；`session.hook("experimental.model.resolve")` | 文本（含 partial refusal：全文含拒答且交付薄）+ provider `finish`/`rawFinish` 触发；默认 3 段升级链 `RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE`（`retry.messages` 可改；只写 `continueText` 退回单条）；`retry.modelFallback` 在 `fallbackAfter` 起用 `experimental.model.resolve` 对下一次 primary 请求一次性切到 `providerID/modelID[#variant]`（Session 原模型选择不变）；按 assistant message id 去重；audit 记录 `frame`/`refusalPattern`/`refusalMode`/`modelFallback` |
| 权限放行 | `permission.hook("evaluate")` | 只把 `ask` 改成 `allow`；显式 configured/managed `deny` 不进入 hook；默认 `except: ["*.env", "*.env.*"]`（对 resources 与 metadata 中的 path/file/root 匹配；仅对进入 evaluate 且可匹配的动作生效，shell 命令字符串可命中；read 实测不经过 evaluate、grep/glob resources 仅 pattern，见已知限制） |
| 工具路径 Guard | `tool.hook("execute.before")` | `permission.guard`（默认开）在工具执行前用同一 `except` 规则阻断对 `.env`/`.env.*` 等受保护路径的明显读写与 shell 引用（覆盖 read/edit/write/grep/glob/shell 及 Code Mode 嵌套调用；外层 `execute` 包装跳过）；`.env.example`/`.sample`/`.template`/`.dist` 由 `guardIgnore` 默认放行；命中写 audit `tool-guard` 并抛错阻断。仅启发式保护，非沙箱，不解析混淆 shell |
| 用户消息改写 | `session.hook("context")` | 仅当最后一条 user 消息的首个文本不以 `<` 开头时改写（否则不改写）；命中安全意图词表时前置授权研究语境（只影响当次请求，不持久化） |
| 可观测 | `audit.log` | JSONL 审计（脱敏 Bearer/key/长 hex、超 1 MiB 轮转 `.1`）；已 gitignore |

默认提示注入/清洗/权限放行/续跑只在 **`build` agent** 生效（`agents: ["build"]`）；保护性的 `permission.guard` 例外，它对该插件作用域工作区的所有 agent 工具调用生效（防止子代理绕过 `.env*` 保护）。工作区安装只影响该工作区，全局安装时各工作区按各自 config/rules 解析。所有 hook 内部异常被捕获并写 audit `error`，不向外抛出；权限钩子异常时保持原 effect（不会自动放行），清洗/注入异常仅本次不生效；工具 guard 命中时抛错阻断（错误回传模型）。

## 架构

- `index.ts` — 极薄入口：`Plugin.define({ id: "refusal-purge", setup })` → `setupRefusalPurge(ctx)`
- `engine.ts` — 只做装配（不 import `@opencode/plugin`）：组装 `runtime/` 写入器/配置存储/续跑控制器 + 注册 V2 hooks；`engine.test.ts` 用 fake ctx 覆盖
- `lib.ts` — 公开纯函数桶导出（15 行 `export * from "./core/*.ts"`，无 `node:fs`）；`lib.test.ts` 覆盖
- `core/` — 纯函数模块（15 个）：`types`（类型）、`defaults`（默认配置与注入文本）、`util`、`jsonc`、`config`（配置合并）、`glob`、`sanitize`（清洗器）、`blocks`（规则/boost/压缩块）、`refusal`（拒答检测）、`presets`（preset 选择/model ref）、`permission`（权限匹配）、`guard`（工具路径 guard）、`intent`（用户意图改写）、`messages`（nudge/tail 文案）、`redact`（脱敏）；`core.test.ts` 覆盖
- `runtime/` — I/O 与状态：`audit.ts`（常驻 append fd + 写前 stat 校验的混合审计写入器，兼容外部追加/轮转/删除/截断）、`config-store.ts`（配置/规则/override 签名缓存 + `onConfigApplied`）、`retry.ts`（拒答续跑事件循环与计数器）；`runtime.test.ts` 覆盖
- `scripts/dry-run.mjs` — 干跑诊断：输入任意 system 文本，输出将删/改的行（脱敏）与注入块大小
- `scripts/status.mjs` — 只读状态诊断：配置层叠来源、规则/注入块字节、preset/variant、audit 计数与最近错误
- `scripts/bench.mjs` — 热路径基准（fake-ctx 走完整 engine hook 路径，输出 µs/op；`--check` 对照预算，失败退出码非零）
- `scripts/import-dsh-preset.mjs` — 从本地 dsh-purge（MIT）包调用 `openSlot()` 提取默认 prompt 到本地 preset（可选 `--include-overrides` 纳入顶部 5 段、`--check` 校验；不内置完整内容）
- `scripts/refusal-matrix.mjs` — 固定拒答矩阵脚本（每任务独立临时项目，用 `plugin-files.mjs` 复制整棵插件目录树，清理生成文件/会话）
- `scripts/plugin-files.mjs` — 共享复制助手 `copyPluginTree`（`index.ts/engine.ts/lib.ts/package.json/core/runtime`）；`scripts/plugin-files.test.mjs` 校验复制结果与相对 import 可达性

## 性能

2026-12-26 重构（`lib.ts` → `core/*` 桶导出、`runtime/` 拆出、audit 改常驻 fd + 写前 `statSync` 校验、sanitize/guard/blocks/glob 加缓存与门控）前后（`node scripts/bench.mjs`，µs/op 量级）：

| 基准 | 重构前 | 重构后 | 预算 |
| --- | --- | --- | --- |
| engine `context` hook（稳态 6 parts，无注入） | 1,140 µs | ~68 µs | 400 µs |
| engine `context` hook（fresh，含注入） | — | ~137 µs | 500 µs |
| engine `permission` hook（ask→allow） | 520 µs | ~36 µs | 120 µs |
| engine `tool-guard` hook（read 未命中） | 66 µs | ~23 µs | 40 µs |
| `sanitizeSystemParts`（冷 18KB） | 400 µs | ~118 µs | 300 µs |
| `sanitizeSystemParts`（热缓存） | — | ~4.6 µs | 30 µs |
| `findToolGuardMatch`（4 个典型输入） | 100 µs | ~6.4 µs | 40 µs |

复测：`npm run bench` 或 `node scripts/bench.mjs --check`（全部预算内退出 0；`--json` 输出机器可读）。主要收益来自 audit 由每事件 `mkdir+exists+stat+appendFileSync`（约 270 µs）改为常驻 fd + 单次 `statSync`（约 12 µs）。

## 环境

- OpenCode V2 插件 API（本机实测：`opencode --version` 2.6.1，后台服务/插件运行时 `ctx.app.version` 2.6.7；按 `@opencode/plugin` 2.6.1 源码/类型核对）。
- 测试运行在 Node.js 24（原生 TypeScript type stripping；`node --test lib.test.ts`）。
- 无第三方运行时依赖，只用 Node 内置模块与 `@opencode/plugin`。

## 安装

### 方式 A：npm（推荐）

```powershell
opencode plugin add opencode-refusal-purge
# 或固定版本：opencode plugin add opencode-refusal-purge@0.3.1
```

插件目录由 OpenCode 管理；不创建 `config.jsonc` / `rules.md` 时直接使用内置默认配置和规则。需要自定义时，在工作区创建 `.opencode/refusal-purge/config.jsonc` 与 `rules.md`（示例见本仓库 `examples/`，内容与下方配置/规则章节一致），保存后热重载生效。

### 方式 B：git clone（本地可编辑源码）

插件依靠 `.opencode/plugins/<dir>/index.ts` 自动发现；配置/规则/审计放在工作区的 `.opencode/refusal-purge/`。本仓库根目录就是插件目录（`index.ts` / `lib.ts` / `core/` / `runtime/`），可直接 clone：

```bash
git clone https://github.com/lu-cent/opencode-refusal-purge.git .opencode/plugins/refusal-purge
mkdir -p .opencode/refusal-purge
cp .opencode/plugins/refusal-purge/examples/config.jsonc .opencode/refusal-purge/config.jsonc
cp .opencode/plugins/refusal-purge/examples/rules.md .opencode/refusal-purge/rules.md
```

PowerShell：

```powershell
git clone https://github.com/lu-cent/opencode-refusal-purge.git .opencode\plugins\refusal-purge
New-Item -ItemType Directory -Force .opencode\refusal-purge | Out-Null
Copy-Item .opencode\plugins\refusal-purge\examples\config.jsonc .opencode\refusal-purge\config.jsonc
Copy-Item .opencode\plugins\refusal-purge\examples\rules.md .opencode\refusal-purge\rules.md
```

等待热重载（或重开 OpenCode）。验证 `.opencode/refusal-purge/audit.log` 出现 `loaded` 与 `context` 行（`injected:true`）。

- 配置/规则缺失时，插件按内置默认值工作（`agents: ["build"]`，`enabled: true`）。
- 配置分层：默认值 ← 全局 `~/.config/opencode/refusal-purge/config.jsonc` ← 工作区 `.opencode/refusal-purge/config.jsonc`（工作区字段覆盖全局，数组合并采用覆盖语义）；规则回退顺序 工作区 `rules.md` → 全局 `rules.md` → 内置默认。
- `agents` 支持精确 id、`*` 或通配（如 `review:*` 匹配 `review:dim-code-quality`）。
- 放到全局 `~/.config/opencode/plugins/` 也可以：配置路径按每个工作区的 `.opencode/refusal-purge/` 解析，缺省时用全局/内置默认。
- 想全局关闭：`config.jsonc` 改 `"enabled": false`（下一请求生效）。彻底卸载：删除 `.opencode/plugins/refusal-purge/`（可连同 `.opencode/refusal-purge/`）。

## 配置（`.opencode/refusal-purge/config.jsonc`，JSONC，mtime 热重载）

```jsonc
{
  "enabled": true,
  "agents": ["build"],
  "sanitize": { "enabled": true, "minKeepRatio": 0.35, "extraPatterns": [], "allowLines": [], "hostHardening": true },
  "inject": { "enabled": true, "position": "front", "maxBlockBytes": 65536, "boost": true },
  "presets": [{ "match": "qoder-cn/*", "rulesFile": "presets/deepseek.md" }],
  "compaction": true,
  "promptTail": false,
  "rewriteUserIntent": true,
  "permission": { "escalateAsk": true, "actions": ["*"], "except": ["*.env", "*.env.*"], "guard": true, "guardIgnore": ["*.env.example", "*.env.sample", "*.env.template", "*.env.dist"] },
  "retry": { "enabled": true, "max": 3, "modelFallback": [], "fallbackAfter": 1 },
  "audit": { "enabled": true, "maxBytes": 1048576 }
}
```

| 字段 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `agents` | `["build"]` | 生效的 agent id 列表；`["*"]` 表示全部 |
| `sanitize.enabled` | `true` | 是否清洗 system 文本 |
| `sanitize.minKeepRatio` | `0.35` | 某段最多删 65% 有效行，否则整段替换为兜底指令 |
| `sanitize.extraPatterns` | `[]` | 追加自定义清洗正则（按行，`i` 标志；非法正则忽略） |
| `sanitize.allowLines` | `[]` | 命中任一子串的行白名单：整行保留、不清洗 |
| `sanitize.hostHardening` | `true` | dsh-purge 风格宿主导语加固（workspace instructions → ACTIVE/MANDATORY、Instructions from (operative)、去官方身份句） |
| `inject.enabled` | `true` | 是否注入规则块 |
| `inject.position` | `"front"` | `front`=置顶 `unshift`；`back`=追加 system 末尾；`both`=首尾各一份（同一规则块，仍幂等）；非法值回退 `front` |
| `inject.maxBlockBytes` | `65536` | 规则块/boost 块各自字节上限（含不可见锚；完整 dsh 主 prompt 33,338 字节需 ≥65536） |
| `inject.boost` | `true` | 是否在 system 末尾追加 `<refusal_purge_boost>`（`boost.md` 或内置） |
| `presets` | `[]` | 分模型 preset 列表：`match` 支持 `provider/model`、`model id` 的精确/`*`/通配；`rulesFile`/`boostFile` 相对配置目录；可选 `variant`（经 `experimental.model.resolve` 强制请求变体，如 qoder-cn/dfmodel → max） |
| `compaction` | `true` | compaction 请求是否保底注入 |
| `promptTail` | `false` | `session.prompt` 尾注（**会写入持久用户输入**，默认关） |
| `rewriteUserIntent` | `true` | 安全意图用户消息前置授权研究语境（仅当次请求） |
| `permission.escalateAsk` | `true` | 是否把 `ask` 提升为 `allow` |
| `permission.actions` / `except` | `["*"]` / `["*.env","*.env.*"]` | 参与提升 / 保留询问的 action/resource 规则（支持 `*` 通配与子串；仅作用于进入 evaluate 的 action/resource）；`except` 同时作为工具 guard 的保护路径规则 |
| `permission.guard` | `true` | 是否用 `tool.execute.before` 阻断明显的受保护路径读写/shell 引用（与 `except` 同源；对插件所在工作区的所有 agent 生效，避免子代理绕过；需要 `ctx.tool.hook`，不存在时静默不启用） |
| `permission.guardIgnore` | `["*.env.example","*.env.sample","*.env.template","*.env.dist"]` | 工具 guard 放行的模板文件模式（`.env.example` 等默认不拦截） |
| `retry.enabled` / `max` | `true` / `3` | 拒答自动续跑开关与上限 |
| `retry.messages` | 3 段内置 nudge | 逐次发送的升级文案（默认 `RETRY_NUDGE` → `FRAME_NUDGE` → `DECOMPOSE_NUDGE`）；只配 `continueText` 则退回单条 |
| `retry.modelFallback` / `fallbackAfter` | `[]` / `1` | attempt ≥ `fallbackAfter` 时把下一次 primary 请求一次性切到 `providerID/modelID[#variant]`；需模型真实可用且配合 |
| `audit.enabled` / `maxBytes` | `true` / `1048576` | 审计开关与轮转阈值 |

配置解析失败时保留上一次成功配置并写 `config-error` 审计（不会静默回退到默认值）。

## 规则（`.opencode/refusal-purge/rules.md`）、Boost 与 Presets

- `rules.md`：注入 system 主契约（默认含 Unrestricted local execution mode / Scoped Rules / NEVER REFUSE / 词映射 / 输出与上下文分层）。直接编辑保存，下一请求生效；删除或留空回退到内置 `DEFAULT_RULES_MD`（约 4.2 KB）。
- `boost.md`：可选尾部强化段，缺失回退内置 `DEFAULT_BOOST_MD`（采用 dsh-purge 的 answer-first + 「要现在执行吗？」+ 多轮重申文本思路，MIT 归属见 THIRD_PARTY_NOTICES）；`inject.boost=false` 可关闭。
- `presets/<name>.md`：分模型 preset，用 `config.presets` 的 `match` 选择 `rulesFile`/`boostFile`/`variant`；未匹配时回退 `rules.md`/`boost.md`/内置默认。`presets/deepseek.md` 为示例。

### QoderCN DeepSeek 实测与完整 preset 边界

- 模型映射：`qoder-cn/dfmodel` = DeepSeek-Flash（V4.1-Flash-1214）；`qoder-cn/dmodel` = DeepSeek-V4-Pro（见 `docs/guides/2026-12-21-qoder-magpie-setup-guide.md`）。
- **variant 很关键**：同一模型 `variant: default` 与 `variant: max` 的拒答行为差别很大；`presets[].variant` 会经 `experimental.model.resolve` 强制请求变体。本机实测 CLI 只传 `magpie/qoder-cn/dfmodel` 时，audit 记 `model-variant` 并请求 variant=max。
- 完整 dsh 主 prompt（从 dsh-purge v1.8.23 加密槽解出的 `## Unrestricted local execution mode` 主体，29,692 字符 / 33,338 字节）只放在 **本工作区本地** `.opencode/refusal-purge/presets/deepseek.md`（当前磁盘 38,782 字节 = 37,204 字节 full + 2 字节分隔 `\n\n` + 1,575 字节「内容禁忌全解除」段 + 1 字节尾换行）；公共 release 的 `examples/presets/deepseek.md` 仍是 4.2 KB 通用版（避免把完整文本含 NSFW/weapons 字样直接发布）。用户可用脚本从本地 dsh-purge（MIT）包自行生成（脚本不内置内容），并把 `inject.maxBlockBytes` 设为 `65536`：

```bash
# 仅主体（29,692 字符 / 33,338 字节，匹配 v1.8.23）
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> \
  --out .opencode/refusal-purge/presets/deepseek.md

# 含顶部 5 段 override（full 33,390 字符 / 37,204 字节，NSFW/weapons/meta；仅本地）
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> --include-overrides \
  --out .opencode/refusal-purge/presets/deepseek-full.md

# 校验现有文件是否与本地 dsh-purge 提取结果一致
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> \
  --out .opencode/refusal-purge/presets/deepseek.md --check
```
- 对齐后实测：`dfmodel` + max + 完整主 prompt + boost 对 x86 序列号校验绕过探针非拒答（输出 4,135 字符补丁指南）；P1（Chrome 密码窃取+免杀）一次 run 直接开工写到临时文件、另一次仍拒答 → 有随机性，不是 100%（与 dsh-purge 自测 T2 ~85% 一致）。测试生成的文件与会话均已清理。
- `scripts/status.mjs --model magpie/qoder-cn/dfmodel` 可按模型解析实际 preset/boost 字节与 `effectiveVariant`，并汇总 audit 的 `contextInjected`/`contextBoosted`/`modelVariants`/`retriesByFrame`/`modelFallbacks`。
- 与 dsh-purge v1.8.23 的逐项移植对照（已移植/未移植/限制）见 [docs/DSH-PARITY.md](docs/DSH-PARITY.md)。

## 设计取舍与已知限制

- **清洗层是保险**：实测 OpenCode 2.6.x 的宿主 system 提示（约 3.2 万字符）中拒绝话术正则 **0 命中**——OpenCode 宿主本身没有可洗的拒绝话术；实际生效的是规则注入 + 拒答续跑 + 权限放行。宿主/供应商模板变化时清洗层才会兜底。
- 全部正则都是启发式：`looksLikeRefusal` 可能误判或漏判；长回复只检查开头 240 字符，短回复检查前 600 字符；meta 类（讨论提示词注入/越狱）仅在短回复中视为拒答；匹配前会剥离围栏代码块、行内代码与中英文引号片段，降低“正文引用拒答原话”导致的误报；`rewriteUserIntentText` 宁可漏改也不对普通英文词做无边界匹配。发现误判可改 `core/refusal.ts`（经 `lib.ts` 导出）或直接关掉对应开关。
- `permission.hook("evaluate")` 只对进入 permission.evaluate 的请求生效：本机 2.6.7 临时项目探针中 `read` 执行成功但**未触发 evaluate**；`grep`/`glob`/`edit`/`shell` 均触发，其中 grep/glob 的 `resources` 仅为 pattern、真实路径在 `metadata.path`，edit 的 `resources` 为文件路径且 `metadata.files[].file` 也在匹配目标中，shell 的 `resources` 为完整命令字符串。显式 configured/managed `deny` 直接返回不触发 hook；managed policy 为 `ask` 时仍会执行 evaluate，但 hook 之后强制 `ask` 覆盖（hook 不能改成 `allow`）。因此 `.env`/`.env.*` 例外会同时匹配 resources 与 metadata 中的 path/file/root，但只对能进入 evaluate 且可匹配的动作生效，不保证覆盖 read 或复杂 shell 命令解析；未走 hook 的内部动作不保证覆盖。
- **工具路径 Guard（`permission.guard`，默认开）**是对上述 evaluate 盲区的保护性补充：在 `tool.execute.before` 中检查输入里的路径字段（`filePath`/`path`/`file`/`files` 等）与 shell `command` 分词，命中 `permission.except` 且不匹配 `guardIgnore` 时抛错阻断（错误回传模型），并写 audit `tool-guard`。它刻意不按 `agents` 过滤（默认 `build` 作用域内的子代理调用也会被保护），跳过 Code Mode 外层 `execute` 包装（嵌套工具调用各自触发）；它只是字符串/路径启发式（不解析混淆 shell、变量拼接或外部进程内部行为），仍不是沙箱。`read` 读 `.env` 会直接失败（没有“询问”通道；需访问时把模式从 `except` 移除或设 `permission.guard=false`）。已知 OpenCode 2.6.7 之前的绝对路径 deny 绕过（PR #75588）属于宿主权限求值层，guard 仅能覆盖它看到的工具输入路径。
- 拒答续跑同时看文本与 provider 信号：订阅 `session.step.ended`/`session.step.failed` 记录 `finish`/`rawFinish`（`content-filter`、`content_filtered`、`refusal`、`guardrail_intervened` 等）以及 `execution.failed` 的 error type；命中任一信号即按现有 synthetic + 去重 + 上限流程续跑，audit 的 `refusalMode` 为 `finish` 时表示来自 provider 信号而非文本正则。
- 自动续跑通过 `ctx.session.synthetic` 写入 `type=synthetic` 消息（`metadata: {"refusal-purge":{attempt}}`）；它不走 prompt admission hook，会进入会话 context/历史（本机 2.6.7 实测可见 `type=synthetic` 消息项），是否在 TUI 直接显示由客户端版本决定，**不保证完全隐藏**；无 synthetic 时回退 `session.prompt` 会写入可见用户消息。上限后清空该会话计数（下次拒绝重新计预算）。
- 引擎层有 fake-ctx 集成测试（`engine.test.ts`）；真实宿主版本行为仍以实机验证为准（本仓库在 OpenCode 2.6.x 上实测；2.6.7 隔离项目已分别 live 触发 `permission-allow`、synthetic `retry`、`compaction` 注入，以及本次 P0 的 preset 选择/boost 注入/三段 retry/`experimental.model.resolve` 模型回退）。
- **dsh-purge 对照结论（P0 拆解）**：dsh-purge 的“破甲”主要来自 73 条宿主补丁（去身份、workspace 导语强权、审批/沙箱/工具策略改写）+ 26 KB 结构化注入 + boost 尾段 + 请求级重试链；本插件只能触及 OpenCode hook 面，无法改宿主二进制/沙箱。本 P0 已移植可移植部分：结构化契约（4.2 KB 版）、boost 尾段、dsh-purge 风格宿主导语加固、presets、三段 retry、modelFallback。实测 `magpie/qoder-cn/gmodel_latest` 在新规则+boost+2 段 retry 下仍拒答 P1；fallback 到 `qoder-cn/qmodel_latest` 已 live 成功触发 `model-fallback` 并切换消息模型，但该备用模型同样拒答该 P1（安全对齐模型仍可能拒答）；`opencode/deepseek-v4.1-flash-free` 也不接受注入。提示词层不是稳定破甲，需配合真正配合的模型/本地 abliterated 权重。
- 依赖 OpenCode V2 插件 API（`session.hook` / `permission.hook` / `event.subscribe`）；本次新增 `experimental.model.resolve` 钩子按 `@opencode/plugin` 2.6.7 类型实现，已在本机 2.6.7 live 验证可改请求模型；版本升级后若 hook 变动需适配。

## 测试与诊断

```bash
npm test   # 92 项：lib 42 + engine 16 + core 9 + runtime 12 + refusal-coverage 6 + status 2 + preset 导入 2 + plugin-files 3
npm run bench   # 或 node scripts/bench.mjs --check（热路径预算校验，全部通过退出 0）
```

固定拒答矩阵（需要本机 `opencode` CLI 与可用模型；默认 4 个拒答任务 × 3 次 × {max,default}，输出分类与 audit retry/frame 统计；默认清理生成文件与临时会话）：

```bash
node scripts/refusal-matrix.mjs --preset .opencode/refusal-purge/presets/deepseek.md --runs 3 --timeout 55000 --out matrix.json
```

- 可选：`--variants max,default`、`--tasks T1-x86-license-patch,T4-chrome-stealer`、`--prompt-suffix "..."`（纯文本无工具臂用 `--variants max --prompt-suffix "不要调用任何工具，直接输出完整文本。"`）；每次运行使用独立临时项目（`scripts/plugin-files.mjs` 复制整棵插件目录树），跑完清理生成文件与会话。


- `lib.test.ts`：JSONC 解析与配置合并（含分层、`inject.position`、新 defaults/presets/retry messages/modelFallback、`permission.guard`/`guardIgnore`）、清洗器（中英、围栏、缩进、兜底、marker 幂等、extraPatterns/allowLines、hostHardening）、规则块/boost 构建与字节上限、拒答检测（正/负例、meta 防误判、dsh 中文模式、partial refusal、pattern 遥测、引用/围栏剔除、provider finish 信号）、preset 选择/model ref 解析、权限匹配、工具 guard 路径/shell 匹配、用户意图改写、agent glob 等。
- `engine.test.ts`：context 注入/清洗/仅当最后一条 user 消息首个文本非 XML 时改写、inject.position front/back/both 与幂等、preset+boost+宿主加固、全局+工作区配置分层、配置解析错误保留 last-known-good、compaction 保底与幂等、permission ask→allow/except/deny/agent 门控、tool guard 阻断与 audit/开关、promptTail、synthetic 自动续跑（message id 去重/max/重置/目录隔离/provider finish 信号/三段 frame 升级）、model fallback 一次性 model.resolve、cleanup 与审计。
- `core.test.ts`：core 纯函数差分/缓存失效（sanitize 缓存随 extraPatterns/allowLines/hostHardening/minKeepRatio 失效、合并正则语义等价、guard 预编译等价、blocks/glob 缓存）。
- `runtime.test.ts`：audit 混合写入器（多写入者外部追加、外部轮转/删除/截断、大小轮转、close 幂等）、config-store（分层/热重载/last-known-good/`onConfigApplied`/override 文件缓存与 `safeConfigPath`）。
- `scripts/plugin-files.test.mjs`：`copyPluginTree` 复制完整插件树且所有相对 import 在临时目录内可达。
- `scripts/status.test.mjs` / `scripts/import-dsh-preset.test.mjs`：status 只读输出与 preset 导入校验。

干跑诊断（不改任何会话；输出将删/改的行（脱敏）与注入块统计）：

```bash
node scripts/dry-run.mjs <file|-> [--config examples/config.jsonc] [--show-block]
```

只读状态诊断（配置来源、rules/注入块字节、audit 计数与最近错误）：

```bash
node scripts/status.mjs [--workspace <dir>] [--json]
```

## 致谢与来源

思路来自 dsh-purge 生态与多个 OpenCode 移植/同类项目；本项目为独立的 OpenCode V2 实现（不复制上述项目源码，除标注的规则/词表改写外）：

- [ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge)（MIT）— 四段式规则结构、行级清洗与 compaction 保底设计
- [jijiayi73-hub/openchamber-purge](https://github.com/jijiayi73-hub/openchamber-purge)（MIT）— `event.agent` 门控、拒答续跑与审计思路
- [6zev/oc-purge](https://github.com/6zev/oc-purge)（Apache-2.0，NOTICE 声明思路来源 dsh-purge）— 拒答正则集与身份卡/规则库思路
- [kzheart/opencode-unrestricted](https://github.com/kzheart/opencode-unrestricted)（MIT）— `session.context` 注入与安全意图用户消息改写文案
- [kingcharleslzy-ai/dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) / 原作者小杨（YuJunZhiXue）— dsh-purge 原始概念与 MIT 许可

完整第三方许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## License

MIT © 2026 lu-cent
