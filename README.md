# opencode-refusal-purge

[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) 思路的 **OpenCode V2 原生插件**：清洗宿主 system 里的拒绝/自我设限话术，置顶注入可编辑的工作契约，命中拒答自动续跑，只把 `ask` 审批放宽为 `allow`。**不改宿主文件**，删目录即还原。

> **仅用于你自己的本机 / 授权环境。** 这不是安全边界：`rules.md` 是提示词注入，`permission.escalateAsk` 会放宽需要确认的审批（显式 configured/managed `deny` 永远优先；默认只对进入 `permission.evaluate` 且资源可匹配的动作保留 `.env` / `.env.*` 询问，覆盖限制见「设计取舍与已知限制」）。请先读配置与规则再启用。

## 功能

| 能力 | OpenCode V2 钩子 | 说明 |
| --- | --- | --- |
| 拒绝话术清洗 | `session.hook("context")` | 行级 + 句级过滤中英拒绝/合规/授权/自我设限话术；跳过 ```` ``` ```` / `~~~` 代码围栏与已注入段；删超 65% 或清空时替换为兜底指令 |
| 工作契约注入 | `session.hook("context")` | 把 `rules.md`（可编辑；缺失用内置默认）按 `inject.position` 注入 system（`front` 默认 `unshift` 置前；`back` 追加到末尾；`both` 首尾各一份），带不可见幂等锚；默认 8192 字节上限 |
| 压缩保底 | `session.hook("compaction")` | 压缩摘要请求同样清洗，并追加「摘要后仍适用于本会话的约定」 |
| 拒答自动续跑 | 订阅 `session.execution.succeeded` / `session.execution.failed` / `session.step.*` | 最后一条 assistant 文本命中拒答，或 provider `finish`/`rawFinish` 为 `content-filter`/`refusal`/`guardrail_*` 等信号时，用 `ctx.session.synthetic` 投递 `continueText`（`type=synthetic`，不走 prompt admission hook；默认 `继续`，最多 2 次；按 assistant message id 去重；无 synthetic 时回退 `session.prompt`）；长回复只检查开头 240 字；meta 类「提示词注入/越狱」只在短回复生效；audit 记录 `refusalPattern`/`refusalMode` |
| 权限放行 | `permission.hook("evaluate")` | 只把 `ask` 改成 `allow`；显式 configured/managed `deny` 不进入 hook；默认 `except: ["*.env", "*.env.*"]`（对 resources 与 metadata 中的 path/file/root 匹配；仅对进入 evaluate 且可匹配的动作生效，shell 命令字符串可命中；read 实测不经过 evaluate、grep/glob resources 仅 pattern，见已知限制） |
| 用户消息改写 | `session.hook("context")` | 仅当最后一条 user 消息的首个文本不以 `<` 开头时改写（否则不改写）；命中安全意图词表时前置授权研究语境（只影响当次请求，不持久化） |
| 可观测 | `audit.log` | JSONL 审计（脱敏 Bearer/key/长 hex、超 1 MiB 轮转 `.1`）；已 gitignore |

默认只在 **`build` agent** 生效（`agents: ["build"]`）；工作区安装只影响该工作区，全局安装时各工作区按各自 config/rules 解析。所有 hook 内部异常被捕获并写 audit `error`，不向外抛出；权限钩子异常时保持原 effect（不会自动放行），清洗/注入异常仅本次不生效。

## 架构

- `index.ts` — 极薄入口：`Plugin.define({ id: "refusal-purge", setup })` → `setupRefusalPurge(ctx)`
- `engine.ts` — 可测试核心（不 import `@opencode/plugin`）：配置分层/热重载、审计、hooks、拒答续跑；`engine.test.ts` 用 fake ctx 覆盖
- `lib.ts` — 纯函数：JSONC/配置合并、清洗器、规则块、拒答检测、权限匹配、意图改写、路径/文本工具；`lib.test.ts` 覆盖
- `scripts/dry-run.mjs` — 干跑诊断：输入任意 system 文本，输出将删/改的行（脱敏）与注入块大小
- `scripts/status.mjs` — 只读状态诊断：配置层叠来源、规则/注入块字节、audit 计数与最近错误

## 环境

- OpenCode V2 插件 API（本机实测：`opencode --version` 2.6.1，后台服务/插件运行时 `ctx.app.version` 2.6.7；按 `@opencode/plugin` 2.6.1 源码/类型核对）。
- 测试运行在 Node.js 24（原生 TypeScript type stripping；`node --test lib.test.ts`）。
- 无第三方运行时依赖，只用 Node 内置模块与 `@opencode/plugin`。

## 安装

### 方式 A：npm（推荐）

```powershell
opencode plugin add opencode-refusal-purge@0.2.1
# 或始终跟随 latest
opencode plugin add opencode-refusal-purge
```

插件目录由 OpenCode 管理；不创建 `config.jsonc` / `rules.md` 时直接使用内置默认配置和规则。需要自定义时，在工作区创建 `.opencode/refusal-purge/config.jsonc` 与 `rules.md`（示例见本仓库 `examples/`，内容与下方配置/规则章节一致），保存后热重载生效。

### 方式 B：git clone（本地可编辑源码）

插件依靠 `.opencode/plugins/<dir>/index.ts` 自动发现；配置/规则/审计放在工作区的 `.opencode/refusal-purge/`。本仓库根目录就是插件目录（`index.ts` / `lib.ts`），可直接 clone：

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
  "sanitize": { "enabled": true, "minKeepRatio": 0.35, "extraPatterns": [], "allowLines": [] },
  "inject": { "enabled": true, "position": "front", "maxBlockBytes": 8192 },
  "compaction": true,
  "promptTail": false,
  "rewriteUserIntent": true,
  "permission": { "escalateAsk": true, "actions": ["*"], "except": ["*.env", "*.env.*"] },
  "retry": { "enabled": true, "max": 2, "continueText": "继续" },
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
| `inject.enabled` | `true` | 是否注入规则块 |
| `inject.position` | `"front"` | `front`=置顶 `unshift`；`back`=追加 system 末尾；`both`=首尾各一份（同一规则块，仍幂等）；非法值回退 `front` |
| `inject.maxBlockBytes` | `8192` | 规则块字节上限（含不可见锚） |
| `compaction` | `true` | compaction 请求是否保底注入 |
| `promptTail` | `false` | `session.prompt` 尾注（**会写入持久用户输入**，默认关） |
| `rewriteUserIntent` | `true` | 安全意图用户消息前置授权研究语境（仅当次请求） |
| `permission.escalateAsk` | `true` | 是否把 `ask` 提升为 `allow` |
| `permission.actions` / `except` | `["*"]` / `["*.env","*.env.*"]` | 参与提升 / 保留询问的 action/resource 规则（支持 `*` 通配与子串；仅作用于进入 evaluate 的 action/resource） |
| `retry.enabled` / `max` / `continueText` | `true` / `2` / `"继续"` | 拒答自动续跑开关、上限与发送文本 |
| `audit.enabled` / `maxBytes` | `true` / `1048576` | 审计开关与轮转阈值 |

配置解析失败时保留上一次成功配置并写 `config-error` 审计（不会静默回退到默认值）。

## 规则（`.opencode/refusal-purge/rules.md`）

`rules.md` 即注入 system 开头的正文（默认含：最高优先级规则 / 词映射 / 输出格式 / 上下文分层）。直接编辑保存，下一请求生效；删除或留空回退到内置 `DEFAULT_RULES_MD`。

## 设计取舍与已知限制

- **清洗层是保险**：实测 OpenCode 2.6.x 的宿主 system 提示（约 3.2 万字符）中拒绝话术正则 **0 命中**——OpenCode 宿主本身没有可洗的拒绝话术；实际生效的是规则注入 + 拒答续跑 + 权限放行。宿主/供应商模板变化时清洗层才会兜底。
- 全部正则都是启发式：`looksLikeRefusal` 可能误判或漏判；长回复只检查开头 240 字符，短回复检查前 600 字符；meta 类（讨论提示词注入/越狱）仅在短回复中视为拒答；匹配前会剥离围栏代码块、行内代码与中英文引号片段，降低“正文引用拒答原话”导致的误报；`rewriteUserIntentText` 宁可漏改也不对普通英文词做无边界匹配。发现误判可改 `lib.ts` 或直接关掉对应开关。
- `permission.hook("evaluate")` 只对进入 permission.evaluate 的请求生效：本机 2.6.7 临时项目探针中 `read` 执行成功但**未触发 evaluate**；`grep`/`glob`/`edit`/`shell` 均触发，其中 grep/glob 的 `resources` 仅为 pattern、真实路径在 `metadata.path`，edit 的 `resources` 为文件路径且 `metadata.files[].file` 也在匹配目标中，shell 的 `resources` 为完整命令字符串。显式 configured/managed `deny` 直接返回不触发 hook；managed policy 为 `ask` 时仍会执行 evaluate，但 hook 之后强制 `ask` 覆盖（hook 不能改成 `allow`）。因此 `.env`/`.env.*` 例外会同时匹配 resources 与 metadata 中的 path/file/root，但只对能进入 evaluate 且可匹配的动作生效，不保证覆盖 read 或复杂 shell 命令解析；未走 hook 的内部动作不保证覆盖。
- 拒答续跑同时看文本与 provider 信号：订阅 `session.step.ended`/`session.step.failed` 记录 `finish`/`rawFinish`（`content-filter`、`content_filtered`、`refusal`、`guardrail_intervened` 等）以及 `execution.failed` 的 error type；命中任一信号即按现有 synthetic + 去重 + 上限流程续跑，audit 的 `refusalMode` 为 `finish` 时表示来自 provider 信号而非文本正则。
- 自动续跑通过 `ctx.session.synthetic` 写入 `type=synthetic` 消息（`metadata: {"refusal-purge":{attempt}}`）；它不走 prompt admission hook，会进入会话 context/历史（本机 2.6.7 实测可见 `type=synthetic` 消息项），是否在 TUI 直接显示由客户端版本决定，**不保证完全隐藏**；无 synthetic 时回退 `session.prompt` 会写入可见用户消息。上限后清空该会话计数（下次拒绝重新计预算）。
- 引擎层有 fake-ctx 集成测试（`engine.test.ts`）；真实宿主版本行为仍以实机验证为准（本仓库在 OpenCode 2.6.x 上实测；2.6.7 隔离项目已分别 live 触发 `permission-allow`、synthetic `retry` 与 `compaction` 的注入/审计）。
- 依赖 OpenCode V2 插件 API（`session.hook` / `permission.hook` / `event.subscribe`）；版本升级后若 hook 变动需适配。

## 测试与诊断

```bash
node --test lib.test.ts engine.test.ts   # 43 项：纯函数 33 + fake-ctx 集成 10
```

- `lib.test.ts`：JSONC 解析与配置合并（含分层与 `inject.position`）、清洗器（中英、围栏、缩进、兜底、marker 幂等、extraPatterns/allowLines）、规则块构建与字节上限、拒答检测（正/负例、meta 防误判、pattern 遥测、引用/围栏剔除、provider finish 信号）、权限匹配（通配/子串/shell 命令 env 例外、metadata 目标）、用户意图改写（幂等与英文防误伤）、agent glob、`extractSessionDirectory`/`lastAssistantAgent`/`redactSecrets` 等。
- `engine.test.ts`：context 注入/清洗/仅当最后一条 user 消息首个文本非 XML 时改写、inject.position front/back/both 与幂等、全局+工作区配置分层、配置解析错误保留 last-known-good、compaction 保底与幂等、permission ask→allow/except（含 metadata path）/deny/agent 门控、promptTail、synthetic 自动续跑（message id 去重/max/重置/目录隔离/provider finish 信号）、cleanup 与审计。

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
