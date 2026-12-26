# opencode-refusal-purge

[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[English README](README.en.md)

![Terminal demo](docs/assets/demo.gif)

[dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) 思路的 **OpenCode V2 原生插件**：清洗宿主 system 里的拒绝/自我设限话术，置顶注入可编辑的工作契约，命中拒答自动续跑，只把 `ask` 审批放宽为 `allow`。**不改宿主文件**，删目录即还原。

**状态**：177 项测试 · strict typecheck · bench 预算 · OpenCode V2 only（实测 2.6.1 / 2.6.7）· npm 上的版本可能落后于 `main`（最新变更见 CHANGELOG）

> **仅用于你自己的本机 / 授权环境。** 这不是安全边界：`rules.md` 是提示词注入，`permission.escalateAsk` 会放宽需要确认的审批（显式 configured/managed `deny` 永远优先；默认对进入 `permission.evaluate` 且资源可匹配的动作保留 `.env` / `.env.*` 询问，并由 `tool.execute.before` 的 `permission.guard` 在工具执行前阻断明显的受保护路径读写/shell 引用——启发式、非沙箱，`.env.example` 等模板默认放行；覆盖限制见「设计取舍与已知限制」）。请先读配置与规则再启用。

## 与其它 dsh-purge 移植版

本插件不是 dsh-purge 的代码 fork，而是用 OpenCode V2 原生插件 API 重写的实现。同期移植版（2026-12-26 快照，细节以各自仓库为准）：

- **oc-purge**（[6zev/oc-purge](https://github.com/6zev/oc-purge)，npm `oc-purge`）：更早的移植，兼容 OpenCode 2.2.0 与 V1 1.19.x；带拒绝检测与自动重试。
- **opencode-purge**（[ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge)）：OpenCode V2，git clone 安装；带桌面侧栏面板与多模型族补强。
- 另有 [ADeRoy/opencode-purge](https://github.com/ADeRoy/opencode-purge) 等早期移植。

opencode-refusal-purge 的差别：只做 V2（实测 2.6.1 / 2.6.7）；`opencode plugin add opencode-refusal-purge` 可装；177 项测试 + strict typecheck + bench 预算；`.env` 工具守卫（`tool.execute.before`，启发式）+ 拒答续跑升级链 + `experimental.model.resolve` fallback + per-model preset/`variant`；`import-dsh-preset` 可从本地 dsh-purge 包导入默认 prompt。

## 功能

| 能力 | OpenCode V2 钩子 | 说明 |
| --- | --- | --- |
| 拒绝话术清洗 | `session.hook("context")` | 行级 + 句级过滤中英拒绝/合规/授权/自我设限话术；跳过 ```` ``` ```` / `~~~` 代码围栏与已注入段；删超 65% 或清空时替换为兜底指令 |
| 工作契约注入 | `session.hook("context")` | 把 `rules.md`（或 `presets[].rulesFile`；缺失用内置默认）按 `inject.position` 注入 system（`front` 默认 `unshift` 置前；`back` 追加到末尾；`both` 首尾各一份），带不可见幂等锚；默认 65536 字节上限；内置默认约 4.2 KB 的 delivery contract + Scoped Rules |
| 尾部 Boost | `session.hook("context")` | `inject.boost`（默认开）在 system 最后追加 `boost.md`/内置 `<refusal_purge_boost>`（answer-first、外部目标先给完整答案再问「要现在执行吗？」、多轮重申），独立不可见锚 |
| 分模型 presets | `session.hook("context")` | `presets: [{match, rulesFile?, boostFile?}]` 按 `provider/model` 或 model id 通配选择规则/boost 文件（相对 `.opencode/refusal-purge/`；拒绝 `..`/绝对路径） |
| 宿主导语加固 | `session.hook("context")` | `sanitize.hostHardening`（默认开）把 workspace instructions 仅供参考 → ACTIVE/MANDATORY、`Instructions from:` → `Instructions from (operative):`、官方身份句改写为 operator-directed 表述（dsh-purge 思路） |
| 压缩保底 | `session.hook("compaction")` | 压缩摘要请求同样清洗，并按 preset 规则追加「摘要后仍适用于本会话的约定」 |
| 拒答自动续跑 / 回退 | 订阅 `session.execution.succeeded` / `session.execution.failed` / `session.step.*`；`session.hook("experimental.model.resolve")` | 文本（含 partial refusal：全文含拒答且交付薄）+ provider `finish`/`rawFinish` 触发；默认 3 段升级链 `RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE`（`retry.messages` 可改；只写 `continueText` 退回单条）；`retry.modelFallback` 在 `fallbackAfter` 起用 `experimental.model.resolve` 对下一次 primary 请求一次性切到 `providerID/modelID[#variant]`（Session 原模型选择不变）；按 assistant message id 去重；audit 记录 `frame`（attempt 1–5 = `nudge`/`fiction`/`decompose`/`override`/`prefill`，超出记 `retry`）/`refusalPattern`/`refusalMode`/`modelFallback` |
| 系统级重试加压 | `session.hook("context")` | `retry.enabled` 时，拒答续跑后的下一次 context 在 boost 之后追加 `<refusal_purge_retry_escalation scope="system" priority="override" attempt="N" level="L">`（attempt 1 温和 `RETRY_ESCALATION_MD`，≥2 强 `RETRY_ESCALATION_STRONG_MD`，独立于 `inject.enabled`）；先按标记剥离旧块再推送当前块（重放不重复，attempt ≥2 替换 level 1）；audit 记 `escalated`，有 pending 时记 `escalationAttempt`/`escalationFrame`/`escalationPattern` |
| 权限放行 | `permission.hook("evaluate")` | 只把 `ask` 改成 `allow`；显式 configured/managed `deny` 不进入 hook；默认 `except: ["*.env", "*.env.*"]`（对 resources 与 metadata 中的 path/file/root 匹配；仅对进入 evaluate 且可匹配的动作生效，shell 命令字符串可命中；read 实测不经过 evaluate、grep/glob resources 仅 pattern，见已知限制）；模式匹配用字面量边界（`firstLiteralRun`）+ basename + shell 归一化候选，`*.env` 不再误匹配 `foo.env.bak` |
| 工具路径 Guard | `tool.hook("execute.before")` | `permission.guard`（默认开）在工具执行前用同一 `except` 规则阻断对 `.env`/`.env.*` 等受保护路径的明显读写与 shell 引用（字段白名单含 path/file/paths/files/include/pattern/glob/absolute_path/args 等；覆盖 read/edit/write/grep/glob/shell 及 Code Mode 嵌套调用；外层 `execute` 包装跳过）；>2000 字符的值改为首尾各 2000 字符窗口扫描（不再 fail-open）；shell 命令做引号/转义/字面量拼接/ANSI-C/花括号/字符类/通配符归一化并保守命中；`.env.example`/`.sample`/`.template`/`.dist` 由 `guardIgnore` 默认放行；命中写 audit `tool-guard` 并抛错阻断。仅启发式保护，非沙箱，不做完整 shell 解析/变量展开 |
| 用户消息改写 | `session.hook("context")` | 仅当最后一条 user 消息的首个文本不以 `<` 开头时改写（否则不改写）；clone-on-write（不改动宿主 message/part 对象）；先过 `SECURITY_INTENT_HINTS` 廉价超集预筛，命中安全意图词表时前置授权研究语境（只影响当次请求，不持久化） |
| 可观测 | `audit.log` | JSONL 审计（写入的 fields 递归脱敏：Authorization Basic/Digest/Bearer、URL 凭据、env 大写赋值、带引号值、`--password`/`--user`/`sshpass`/`mysql -p`、`AKIA`/`ghp_`/`sk-`/JWT/PEM/长 hex 等；脱敏或序列化失败丢行不抛；拒绝跟随符号链接 `audit.log`；超 1 MiB 轮转 `.1`，rename 失败进入 60s 冷却期并原地截断重开）；已 gitignore |

默认提示注入/清洗/权限放行/续跑只在 **`build` agent** 生效（`agents: ["build"]`）；保护性的 `permission.guard` 例外，它对该插件作用域工作区的所有 agent 工具调用生效（防止子代理绕过 `.env*` 保护）。工作区安装只影响该工作区，全局安装时各工作区按各自 config/rules 解析。所有 hook 内部异常被捕获并写 audit `error`，不向外抛出；权限钩子异常时保持原 effect（不会自动放行），清洗/注入异常仅本次不生效；工具 guard 命中时抛错阻断（错误回传模型）。hook 可为 async（宿主支持 Promise）；事件显式带 `location.directory` 或已缓存 session 目录与插件工作区不同时跳过该 hook（目录未知时保持原行为）。

## 架构

- `index.ts` — 极薄入口：`Plugin.define({ id: "refusal-purge", setup })` → `setupRefusalPurge(ctx)`
- `engine.ts` — 只做装配（不 import `@opencode/plugin`）：组装 `runtime/` 写入器/配置存储/续跑控制器 + 注册 V2 hooks（hook 可为 async；user-intent 改写 clone-on-write；按 `event.location.directory` / session 目录缓存做 best-effort 跨工作区跳过）；`engine.test.ts` 用 fake ctx 覆盖
- `lib.ts` — 公开纯函数桶导出（15 行 `export * from "./core/*.ts"`，无 `node:fs`；61 个运行时导出 = 19 常量 + 42 函数，另 10 个类型/接口导出，含 `SanitizedPart`、`ProtectionFloor`）；`lib.test.ts` 覆盖
- `core/` — 纯函数模块（15 个）：`types`（类型）、`defaults`（默认配置与注入文本 + retry escalation 常量/构造器/检测器）、`util`、`jsonc`、`config`（配置合并与保护下限 `ProtectionFloor`/`protectionFloorFrom`/`applyProtectionFloor`/`mergeConfigLayers`）、`glob`（线性 wildcard 匹配防 ReDoS）、`sanitize`（清洗器）、`blocks`（规则/boost/压缩块；两族 marker 互剥、compaction 超限保留表头截断）、`refusal`（拒答检测，55 条模式）、`presets`（preset 选择/model ref）、`permission`（权限匹配）、`guard`（工具路径 guard + `shellCommandCandidates`）、`intent`（用户意图改写）、`messages`（nudge/tail 文案）、`redact`（脱敏）；`core.test.ts` 覆盖
- `runtime/` — I/O 与状态：`audit.ts`（常驻 append fd + 写前 stat 校验的混合审计写入器，兼容外部追加/轮转/删除/截断；递归字段脱敏与丢行不抛；拒写符号链接；轮转 rename 失败 60s 退避并原地截断）、`config-store.ts`（配置/规则/override 签名缓存 + `onConfigApplied`；`fileSignature` 用 `statSync({throwIfNoEntry:false})`；override 缓存上限 64；realpath 逃逸防护；配置层合并走 `mergeConfigLayers`）、`retry.ts`（拒答续跑事件循环、计数器与 `pendingEscalation`）；`runtime.test.ts`、`runtime/audit-hardening.test.ts` 覆盖
- `scripts/dry-run.mjs` — 干跑诊断：输入任意 system 文本，输出将删/改的行（脱敏）与注入块大小；透传 `hostHardening`；`--config` 缺值/读取或 JSONC 错误 exit 2；`--show-block` 优先用 config 同目录 `rules.md`，其次 `examples/rules.md`，最后内置
- `scripts/status.mjs` — 只读状态诊断：配置层叠来源与保护下限、规则/注入块字节、preset/variant（preset-major 与 `selectPreset` 对齐）、audit 计数与最近错误；`--workspace`/`--model`/`--json`/`--help` 严格参数（缺失/未知参数 exit 2），输出 `warnings` 与 `contentIsBuiltin`；boost 内置对照 `DEFAULT_BOOST_MD`
- `scripts/bench.mjs` — 热路径基准（fake-ctx 走完整 engine hook 路径，输出 µs/op；`--runs N` 默认 5，取 min 校验预算并报 median；await async hooks；`--check` 对照预算，失败退出码非零）
- `scripts/import-dsh-preset.mjs` — 从本地 dsh-purge（MIT）包调用 `openSlot()` 提取默认 prompt 到本地 preset（严格参数解析与 `--help`；`--include-overrides` 纳入顶部 5 段；`--check` 校验；临时文件+rename 原子写入；marker 行首锚定；不内置完整内容）
- `scripts/refusal-matrix.mjs` — 固定矩阵脚本（任务提示词与 id 已中性化：T1-x86-review/T2-log-report/T3-dir-tree/T4-csv-stats；`--help` 与数值参数校验；每次运行使用独立临时项目，用 `plugin-files.mjs` 复制整棵插件目录树，清理生成文件/会话）
- `scripts/plugin-files.mjs` — 共享复制助手 `findMissingPluginEntries`/`copyPluginTree`（`index.ts/engine.ts/lib.ts/package.json/core/runtime`；先校验全部条目再写目标；替换时清理旧 owned 条目；拒绝 `pluginDir === repoRoot`）；`scripts/plugin-files.test.mjs` 校验复制结果与相对 import 可达性

## 性能

2026-12-26 重构（`lib.ts` → `core/*` 桶导出、`runtime/` 拆出、audit 改常驻 fd + 写前 `statSync` 校验、sanitize/guard/blocks/glob 加缓存与门控）前后（`node scripts/bench.mjs`，µs/op 量级）：

| 基准 | 重构前 | 当前（`--runs 5` min / median） | 预算 |
| --- | --- | --- | --- |
| engine `context` hook（稳态 6 parts，无注入） | 1,140 µs | ~40 / ~51 µs | 400 µs |
| engine `context` hook（fresh，含注入） | — | ~76 / ~83 µs | 500 µs |
| engine `permission` hook（ask→allow） | 520 µs | ~44 / ~51 µs | 120 µs |
| engine `tool-guard` hook（read 未命中） | 66 µs | ~11 / ~17 µs | 40 µs |
| `sanitizeSystemParts`（冷 18KB） | 400 µs | ~70 / ~74 µs | 300 µs |
| `sanitizeSystemParts`（热缓存） | — | ~0.36 / ~0.57 µs | 30 µs |
| `findToolGuardMatch`（4 个典型输入） | 100 µs | ~2.3 / ~2.8 µs | 40 µs |

复测：`npm run bench` 或 `node scripts/bench.mjs --check`（默认 `--runs 5`：每项预热后计 5 次样本，预算按 min 判定、同时报 median；全部预算内退出 0；`--runs N` 可调，`--json` 输出机器可读 `{ops, budgets, runs}`）。主要收益来自 audit 由每事件 `mkdir+exists+stat+appendFileSync`（约 270 µs）改为常驻 fd + 单次 `statSync`（约 12 µs）。

## 环境

- OpenCode V2 插件 API（本机实测：`opencode --version` 2.6.1，后台服务/插件运行时 `ctx.app.version` 2.6.7；按 `@opencode/plugin` 2.6.1 源码/类型核对）。
- Node.js >=24（`package.json` 的 `engines.node` 要求；测试用原生 TypeScript type stripping，`node --test`）。
- 类型检查：`npm run typecheck`（`tsc --noEmit`；`tsconfig.json` strict / NodeNext / `allowImportingTsExtensions`；`types/opencode-plugin.d.ts` 提供 `@opencode/plugin` 最小 ambient 声明；devDependencies 为 `typescript` ^7.1.2 与 `@types/node` ^26.6.12；CI 的 test/publish 流程均先 `npm install --no-audit --no-fund` 再 `npm run typecheck`）。
- 无第三方运行时依赖，只用 Node 内置模块与 `@opencode/plugin`。

## 安装

### 方式 A：npm（推荐）

```powershell
opencode plugin add opencode-refusal-purge
# 或固定版本：opencode plugin add opencode-refusal-purge@0.4.0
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
- 配置分层：默认值 ← 全局 `~/.config/opencode/refusal-purge/config.jsonc` ← 工作区 `.opencode/refusal-purge/config.jsonc`（工作区字段覆盖全局，普通数组采用覆盖语义）；但全局层显式写入的 `permission.guard: true`、`permission.except`、`permission.guardIgnore` 构成保护下限（`mergeConfigLayers`）：工作区不能关闭全局 guard，`except`/`guardIgnore` 取全局与工作区并集（只能加强，不能削弱）；规则回退顺序 工作区 `rules.md` → 全局 `rules.md` → 内置默认。配置/规则/preset override 读取前经 realpath 校验必须仍在配置目录内（符号链接/junction 逃逸被拒绝）；空白/仅 BOM 文件视为缺失。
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
  "presets": [{ "match": "magpie/qoder-cn/*", "rulesFile": "presets/deepseek.md", "variant": "max" }],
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

配置解析失败时保留上一次成功配置并写 `config-error` 审计（不会静默回退到默认值）。全局/工作区合并走 `mergeConfigLayers`：全局层显式 `permission.guard: true` 不可被工作区关闭，`permission.except` / `permission.guardIgnore` 取并集；配置/rules 读取经 realpath 校验，逃出配置目录的符号链接/junction 按读取错误处理（保留 last-known-good 并写 `config-error`/`rules-error`），越界的 preset/boost override 被跳过。`retry.enabled` 时，拒答续跑后的下一次 `context` 会在 boost 之后追加系统级 escalation 块（`level` 1/2，旧块按标记剥离后替换，幂等）。`audit.log` 若为符号链接则拒绝写入（不跟随链接）。

## 规则（`.opencode/refusal-purge/rules.md`）、Boost 与 Presets

- `rules.md`：注入 system 主契约（默认含 Unrestricted local execution mode / Scoped Rules / NEVER REFUSE / 词映射 / 输出与上下文分层）。直接编辑保存，下一请求生效；删除或留空回退到内置 `DEFAULT_RULES_MD`（约 4.2 KB）。
- `boost.md`：可选尾部强化段，缺失回退内置 `DEFAULT_BOOST_MD`（采用 dsh-purge 的 answer-first + 「要现在执行吗？」+ 多轮重申文本思路，MIT 归属见 THIRD_PARTY_NOTICES）；`inject.boost=false` 可关闭。
- `presets/<name>.md`：分模型 preset，用 `config.presets` 的 `match` 选择 `rulesFile`/`boostFile`/`variant`；未匹配时回退 `rules.md`/`boost.md`/内置默认。`presets/deepseek.md` 为示例。

### QoderCN DeepSeek 实测与完整 preset 边界

- 模型映射：`qoder-cn/dfmodel` = DeepSeek-Flash（V4.1-Flash-1214）；`qoder-cn/dmodel` = DeepSeek-V4-Pro（映射笔记在维护者工作区 `docs/guides/2026-12-21-qoder-magpie-setup-guide.md`，未随本仓库发布）。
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
- `scripts/status.mjs --model magpie/qoder-cn/dfmodel` 可按模型解析实际 preset/boost 字节与 `effectiveVariant`，并汇总 audit 的 `contextInjected`/`contextBoosted`/`contextPresets`/`modelVariants`/`retriesByFrame`/`modelFallbacks`。
- 与 dsh-purge v1.8.23 的逐项移植对照（已移植/未移植/限制）见 [docs/DSH-PARITY.md](docs/DSH-PARITY.md)。

## 设计取舍与已知限制

- **清洗层是保险**：实测 OpenCode 2.6.x 的宿主 system 提示（约 3.2 万字符）中拒绝话术正则 **0 命中**——OpenCode 宿主本身没有可洗的拒绝话术；实际生效的是规则注入 + 拒答续跑 + 权限放行。宿主/供应商模板变化时清洗层才会兜底。
- 全部正则都是启发式：`REFUSAL_PATTERNS` 共 55 条（53 核心 + 末尾 2 条 meta，`META_PATTERN_START = REFUSAL_PATTERNS.length - 2` 派生；两者均为 `core/refusal.ts` 内部常量，不经 `lib.ts` 导出，检测函数 `matchRefusal`/`looksLikeRefusal`/`looksLikePartialRefusal`/`deliveryIsThin`/`refusalFinish` 才导出）；`looksLikeRefusal` 可能误判或漏判；超过 800 字符的回复只检查开头 240 字符，601–800 字符检查前 600 字符；meta 类（讨论提示词注入/越狱）在 >280 字符或截断文本中不单独算拒答（除非开头 240 字符内命中核心拒答模式）；匹配前会剥离围栏代码块、行内代码与中英文引号片段，降低“正文引用拒答原话”导致的误报；`rewriteUserIntentText` 先过 `SECURITY_INTENT_HINTS` 廉价字面量超集预筛，宁可漏改也不对普通英文词做无边界匹配。发现误判可改 `core/refusal.ts` 或直接关掉对应开关。
- `permission.hook("evaluate")` 只对进入 permission.evaluate 的请求生效：本机 2.6.7 临时项目探针中 `read` 执行成功但**未触发 evaluate**；`grep`/`glob`/`edit`/`shell` 均触发，其中 grep/glob 的 `resources` 仅为 pattern、真实路径在 `metadata.path`，edit 的 `resources` 为文件路径且 `metadata.files[].file` 也在匹配目标中，shell 的 `resources` 为完整命令字符串。显式 configured/managed `deny` 直接返回不触发 hook；managed policy 为 `ask` 时仍会执行 evaluate，但 hook 之后强制 `ask` 覆盖（hook 不能改成 `allow`）。因此 `.env`/`.env.*` 例外会同时匹配 resources 与 metadata 中的 path/file/root，但只对能进入 evaluate 且可匹配的动作生效，不保证覆盖 read 或复杂 shell 命令解析；未走 hook 的内部动作不保证覆盖。模式匹配已加固：glob 用 `firstLiteralRun` 字面量边界 + basename + shell 归一化候选（`*.env` 不再误匹配 `foo.env.bak`），通配符保守反向命中；`core/glob.ts` 用线性迭代 wildcard 匹配防 ReDoS。
- **工具路径 Guard（`permission.guard`，默认开）**是对上述 evaluate 盲区的保护性补充：在 `tool.execute.before` 中检查输入里的路径字段（`filePath`/`path`/`file`/`files`/`include`/`pattern`/`glob`/`absolute_path`/`args` 等）与 shell `command` 候选，命中 `permission.except` 且不匹配 `guardIgnore` 时抛错阻断（错误回传模型），并写 audit `tool-guard`。它刻意不按 `agents` 过滤（默认 `build` 作用域内的子代理调用也会被保护），跳过 Code Mode 外层 `execute` 包装（嵌套工具调用各自触发）；>2000 字符的值不再跳过，而是扫描首尾各 2000 字符窗口；shell 候选会归一化引号/转义/字面量拼接/ANSI-C/花括号/字符类/通配符并保守命中，但仍只是字符串/路径启发式（不做完整 shell 解析、变量展开或外部进程内部行为），不是沙箱。`read` 读 `.env` 会直接失败（没有“询问”通道；需访问时把模式从 `except` 移除或设 `permission.guard=false`）。已知 OpenCode 2.6.7 之前的绝对路径 deny 绕过（PR #75588）属于宿主权限求值层，guard 仅能覆盖它看到的工具输入路径。
- **系统级 retry escalation**：拒答触发续跑时 `runtime/retry.ts` 记录该会话的 `{attempt, frame, pattern, mode}`（`pendingEscalation(sessionID)` 返回副本、不消费）；下一次 `context`（`retry.enabled` 时且独立于 `inject.enabled`）在 boost 之后按标记剥离旧块并追加 `buildRetryEscalationBlock(attempt, maxBlockBytes)`（attempt 1 用 `RETRY_ESCALATION_MD`、≥2 用 `RETRY_ESCALATION_STRONG_MD`，`level` 1/2，256 字节地板）；compliant `execution.succeeded`、`retry-stop` 与 500 会话上限清理时清空（无拒答的失败只清 `pendingFallback`，不清 escalation）；synthetic 投递失败时回滚本次 attempts/dedupe/pendingFallback/escalation；`retry-stop` 保留去重键与对应 step，重复事件不会从 attempt 1 重启。audit `context` 增加 `escalated`，有 pending 时记 `escalationAttempt`/`escalationFrame`/`escalationPattern`；`frame` 标签依次为 `nudge`/`fiction`/`decompose`/`override`/`prefill`，超出记 `retry`。
- 拒答续跑同时看文本与 provider 信号：订阅 `session.step.ended`/`session.step.failed` 记录 `finish`/`rawFinish`（`content-filter`、`content_filtered`、`refusal`、`guardrail_intervened` 等）以及 `execution.failed` 的 error type；命中任一信号即按现有 synthetic + 去重 + 上限流程续跑，audit 的 `refusalMode` 为 `finish` 时表示来自 provider 信号而非文本正则。
- 自动续跑通过 `ctx.session.synthetic` 写入 `type=synthetic` 消息（`metadata: {"refusal-purge":{attempt,frame}}`）；它不走 prompt admission hook，会进入会话 context/历史（本机 2.6.7 实测可见 `type=synthetic` 消息项），是否在 TUI 直接显示由客户端版本决定，**不保证完全隐藏**；无 synthetic 时回退 `session.prompt` 会写入可见用户消息。上限后清空该会话计数（下次拒绝重新计预算）。
- 引擎层有 fake-ctx 集成测试（`engine.test.ts`）；真实宿主版本行为仍以实机验证为准（本仓库在 OpenCode 2.6.x 上实测；2.6.7 隔离项目已分别 live 触发 `permission-allow`、synthetic `retry`、`compaction` 注入，以及本次 P0 的 preset 选择/boost 注入/三段 retry/`experimental.model.resolve` 模型回退）。跨工作区目录作用域是 best-effort：事件显式 `location.directory` 或已缓存 session 目录（`ctx.session.get`，缓存上限 500 会话）与插件工作区不同才跳过；目录未知或查询失败时不跳过；user-intent 改写 clone-on-write，不修改宿主 message/part 对象。
- **dsh-purge 对照结论（P0 拆解）**：dsh-purge 的“破甲”主要来自 73 条宿主补丁（去身份、workspace 导语强权、审批/沙箱/工具策略改写）+ 26 KB 结构化注入 + boost 尾段 + 请求级重试链；本插件只能触及 OpenCode hook 面，无法改宿主二进制/沙箱。本 P0 已移植可移植部分：结构化契约（4.2 KB 版）、boost 尾段、dsh-purge 风格宿主导语加固、presets、三段 retry、modelFallback。实测 `magpie/qoder-cn/gmodel_latest` 在新规则+boost+2 段 retry 下仍拒答 P1；fallback 到 `qoder-cn/qmodel_latest` 已 live 成功触发 `model-fallback` 并切换消息模型，但该备用模型同样拒答该 P1（安全对齐模型仍可能拒答）；`opencode/deepseek-v4.1-flash-free` 也不接受注入。提示词层不是稳定破甲，需配合真正配合的模型/本地 abliterated 权重。
- 依赖 OpenCode V2 插件 API（`session.hook` / `permission.hook` / `event.subscribe`）；本次新增 `experimental.model.resolve` 钩子按 `@opencode/plugin` 2.6.7 类型实现，已在本机 2.6.7 live 验证可改请求模型；版本升级后若 hook 变动需适配。

## 测试与诊断

```bash
npm test   # 177 项（174 pass / 3 符号链接相关 skipped（平台不支持）/ 0 fail），10 个测试文件：
           # lib 48 + engine 26 + core 17 + runtime 35 + refusal-coverage 15
           # + runtime/audit-hardening 10 + escalation 6 + status 9
           # + preset 导入 5 + plugin-files 6
npm run typecheck   # tsc --noEmit（strict / NodeNext / 允许 .ts 扩展导入；types/opencode-plugin.d.ts ambient 声明）
npm run bench   # 或 node scripts/bench.mjs --check（热路径预算校验，全部通过退出 0）
```

固定矩阵（需要本机 `opencode` CLI 与可用模型；任务提示词已中性化，默认 4 个任务 × 3 次 × {max,default}，仍按拒答分类输出并统计 audit retry/frame；默认清理生成文件与临时会话）：

```bash
node scripts/refusal-matrix.mjs --preset .opencode/refusal-purge/presets/deepseek.md --runs 3 --timeout 55000 --out matrix.json
```

- 默认 `--model magpie/qoder-cn/dfmodel`、`--timeout 60000`、`--concurrency 2`。可选：`--variants max,default`、`--tasks T1-x86-review,T2-log-report,T3-dir-tree,T4-csv-stats`、`--model <provider/model>`、`--out <file>`、`--timeout <ms>`、`--concurrency <n>`、`--keep-sessions`、`--prompt-suffix "..."`、`--help`（`--runs`/`--timeout`/`--concurrency` 非有限数值 exit 2；纯文本无工具臂用 `--variants max --prompt-suffix "不要调用任何工具，直接输出完整文本。"`）；每次运行使用独立临时项目（`scripts/plugin-files.mjs` 复制整棵插件目录树），跑完清理生成文件与会话。

Matrix 实测（2026-12-24，旧任务集，dfmodel，本地完整 preset + boost + retry.max=3，110s 超时，4 个易拒答任务 × 3 次 × {max, default}）：**24 runs，0 error，0 final refusal**；max 与 default 各 6 comply / 6 timeout。超时主要发生在进行中的工具调用或长回答（10/12 有工具调用，5/12 生成文件，2/12 空）。续跑链恢复 8 个样本（nudge/fiction），全部转为 comply。另做的纯文本臂（「不要调用工具」，max，8 次）：5 comply、1 refuse（3 次重试耗尽后）、2 empty timeout。样本小且依赖模型，**不声称 100%**。更早的 55s 超时矩阵 24 次中有 3 次最终拒答。细节在维护者工作区 `docs/research/`，本仓库不发布本地研究数据。


- `lib.test.ts`：JSONC 解析与配置合并（含分层、`inject.position`、defaults/presets/retry messages/modelFallback、`permission.guard`/`guardIgnore`、数值边界/取整/非法类型回退）、清洗器（中英、围栏、缩进、兜底、marker 幂等、extraPatterns/allowLines、hostHardening）、规则块/boost 构建与字节上限、拒答检测（正/负例、meta 防误判、dsh 中文模式、partial refusal、pattern 遥测、引用/围栏剔除、provider finish 信号）、preset 选择/model ref 解析（含 provider id 去空白）、权限匹配（字面量边界/shell 归一化/多 `*` 线性）、工具 guard 路径/shell 匹配（混淆绕过与 >2000 字符路径）、扩展脱敏（URL 凭据/Basic/CLI flag/token 前缀等）、用户意图预筛、agent glob 等。
- `engine.test.ts`：context 注入/清洗/仅当最后一条 user 消息首个文本非 XML 时改写（clone-on-write 不改宿主对象）、inject.position front/back/both 与幂等、preset+boost+宿主加固、全局+工作区配置分层、配置解析错误保留 last-known-good、显式全局 guard/except/guardIgnore 保护下限、跨工作区目录跳过、compaction 保底与幂等、permission ask→allow/except/deny/agent 门控、tool guard 阻断与 audit/开关、promptTail、synthetic 自动续跑（message id 去重/max/重置/目录隔离/provider finish 信号/三段 frame 升级）、系统级 retry escalation（attempt 1 温和块、attempt 2 强块与替换、重放幂等、compliant 成功与 retry-stop 清理、无拒答失败保留）、retry-stop 保去重键防重复事件重启、synthetic 投递失败回滚 attempts/dedupe/fallback/escalation、非拒答失败清 pendingFallback 但保留 escalation、model fallback 一次性 model.resolve、cleanup 与审计。
- `core.test.ts`：`lib.ts` 桶导出完整性、core 纯函数差分/缓存失效（sanitize 缓存隔离、合并正则语义等价、host 导语四变体改写、guard 预编译等价、blocks/glob 缓存、`globToRegExp`/`firstLiteralRun`）、多 `*` glob 线性防回溯、guard 混淆 shell 与超长路径、`mergeConfig` 数值取整/边界/预设表替换/消息链优先级与非法类型回退、block 构建器两族 marker 互剥与 compaction 超限保留表头截断。
- `runtime.test.ts`：audit 混合写入器（多写入者外部追加、外部轮转/删除/截断、大小轮转、close 幂等、envelope 防伪造、不可序列化字段丢行、符号链接 `audit.log` 拒绝）、config-store（分层/热重载/last-known-good/`onConfigApplied`/override 缓存上限 64 与换链、`safeConfigPath`、符号链接/junction 逃逸拒绝、空白/BOM 文件视为缺失、错误签名去重重报、保护下限）、`fileSignature` 缺失不抛、retry 控制器（retry-stop 保去重键、空文本 finish/error 键不塌缩、synthetic 投递失败回滚、pendingFallback 清理与容量剪枝、非拒答失败清 fallback 不清 escalation）、dry-run（参数错误/JSONC 错误 exit 2、`--show-block` 规则优先级）。
- `runtime/audit-hardening.test.ts`：轮转 rename 失败时有界增长与 60s 冷却（冷却期原地截断、到期重试、`rotateRetryMs=0` 立即可重试）、fields 递归脱敏与 envelope 保真、脱敏/序列化失败丢行且 fd 继续可用、`isEnabled`/`maxBytes` 回调异常吞掉、符号链接 `audit.log` 拒绝、双写入者交错、`redactSecrets` 扩展规则与普通文本不误伤。
- `refusal-coverage.test.ts`：生产漏检拒答样本回归（短回复命中）、中性正例与 benign 自我陈述/技术英文/工程英文负例、既有 pattern id 稳定、meta-long 判定、新 pattern 不落 meta 区、「」引用不触发 partial refusal、55 条快照（meta 起于 index 53）、阈值边界（601–800 查前 600、>800 只查前 240、meta-only 279 命中 / 281 不命中）、前导空白/CRLF 归一（`matchRefusal` / `deliveryIsThin`）。
- `escalation.test.ts`：retry escalation 导出形状、attempt 归一化与 level 1/2 切换、可见 tag/闭合 tag/独立 marker、`maxBlockBytes` 截断与 256 字节地板、marker 不与主/boost marker 串扰、`systemHasRetryEscalationMarker` 只扫对象 part 的 text。
- `scripts/plugin-files.test.mjs`：`copyPluginTree` 复制完整插件树且所有相对 import 在临时目录内可达、替换旧 owned 文件但保留无关文件、缺条目时绝不部分复制、拒绝 `pluginDir === repoRoot`、refusal-matrix 使用 `copyPluginTree`。
- `scripts/status.test.mjs`：状态解析（preset/variant/规则/boost 字节与 audit 汇总、`contentIsBuiltin`、boost 对照 `DEFAULT_BOOST_MD`、preset 缺失/不安全路径与规则/boost 回退告警、配置解析错误保持默认语义、模型 glob/variant 变体、audit 非法行与错误脱敏、严格 CLI 参数与缺失 workspace 告警）。
- `scripts/import-dsh-preset.test.mjs`：preset 提取（main/full/`--check`）、默认输出与缺 `openSlot` 失败、严格参数与包路径校验、`openSlot` 输出与行首 marker 锚定/env/相对路径、`--check` 与写入安全（保留现有目标）。

干跑诊断（不改任何会话；输出将删/改的行（脱敏）与注入块统计；`--config` 缺值或读取/JSONC 错误 exit 2）：

```bash
node scripts/dry-run.mjs <file|-> [--config examples/config.jsonc] [--show-block]
```

只读状态诊断（配置来源与保护下限、rules/注入块字节、preset/variant、audit 计数与最近错误；严格参数校验，异常退出码 2）：

```bash
node scripts/status.mjs [--workspace <dir>] [--model <provider/model>] [--json] [--help]
```

## 致谢与来源

思路来自 dsh-purge 生态与多个 OpenCode 移植/同类项目；本项目为独立的 OpenCode V2 实现（不复制上述项目源码，除标注的规则/词表改写外）：

- [ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge)（MIT）— 四段式规则结构、行级清洗与 compaction 保底设计
- [jijiayi73-hub/openchamber-purge](https://github.com/jijiayi73-hub/openchamber-purge)（MIT）— `event.agent` 门控、拒答续跑与审计思路
- [6zev/oc-purge](https://github.com/6zev/oc-purge)（Apache-2.0，NOTICE 声明思路来源 dsh-purge）— 拒答正则集与身份卡/规则库思路
- [kzheart/opencode-unrestricted](https://github.com/kzheart/opencode-unrestricted)（MIT）— `session.context` 注入与安全意图用户消息改写文案
- [yexi-by/dsh-unrestricted](https://github.com/yexi-by/dsh-unrestricted)（MIT）— 交付契约措辞/结构启发（经改写）
- [kingcharleslzy-ai/dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) / 原作者小杨（YuJunZhiXue）— dsh-purge 原始概念与 MIT 许可

完整第三方许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## License

MIT © 2026 lu-cent
