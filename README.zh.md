# opencode-refusal-purge

[English](README.md) | 中文

[![test](https://github.com/lu-cent/opencode-refusal-purge/actions/workflows/test.yml/badge.svg)](https://github.com/lu-cent/opencode-refusal-purge/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![Node >=24](https://img.shields.io/badge/node-%3E%3D24-339933.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) 思路的 **OpenCode V2 插件**：清洗宿主 system 中的拒绝/自我设限话术，注入可编辑的工作契约（可选尾部 boost），命中拒答自动续跑，并只把 `ask` 审批放宽为 `allow`。**不改宿主文件**，删目录即还原。

> **状态**（截至 2026-12-29）：
>
> - `main` 为 0.4.0 —— tag [`v0.4.0`](https://github.com/lu-cent/opencode-refusal-purge/releases/tag/v0.4.0)（`74fd3d4`）+ GitHub Release。
> - npm latest 仍为 **0.3.0**；0.4.0 尚未发布（见 [CHANGELOG.md](CHANGELOG.md)）。
> - 269 项测试（264 通过 / 5 平台跳过 / 0 失败）· strict typecheck · bench 预算。
> - 仅支持 OpenCode V2（实测 2.6.1 / 2.6.7）。

![Terminal demo](docs/assets/demo.gif)

## 功能概览

- **工作契约注入 + 上下文清洗** —— 按 `inject.position` 注入可编辑的 `rules.md` 或分模型 preset（内置约 4.9 KB 的 delivery contract + Scoped Rules 兜底），带幂等标记，可选 boost 尾巴、`inject.onlyWithPreset` 门控、压缩保底与宿主导语加固；清洗器按行/句过滤拒绝与自我设限话术，删除超过 65% 时整段替换为兜底指令。
  详见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md) 与 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

- **仅成年 NSFW 支持** —— 默认规则/boost/重试/escalation 文案、可选 `examples/presets/nsfw.md`、8 条 NSFW 拒答正则、反 NSFW 合规行清洗与专用 NSFW 意图前言，只覆盖成年（18+）、合意、虚构的成人虚构写作；硬边界（未成年、年龄中性化、乱伦、兽交、非自愿性暴力、真实人物、CSAM）不在范围内且明确拒绝。
  详见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md) 与 [docs/LIMITATIONS.md](docs/LIMITATIONS.md)。

- **加权拒答检测 + 续跑/回退** —— `retry.detect: "weighted"` 4 标签检测器（`answer`/`refusal`/`partial`/`empty`，阈值 0.55）与可选 1-token 裁决，3 段升级续跑链（`synthetic` 或隐藏 `instructions` 投递）、系统级重试加压块、provider finish 信号、一次性 `experimental.model.resolve` 模型回退，以及 `regex` 兼容检测器。
  详见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

- **只放宽 ask 的权限放行 + 路径守卫** —— `permission.hook("evaluate")` 只把 `ask` 改成 `allow`，受默认只读 `permission.actions` 白名单与 `.env*` 例外约束；`tool.execute.before` 守卫阻断对 `permission.except` 与硬保护 `permission.protect` 路径的明显读写/shell 引用（启发式，非沙箱）。
  详见 [docs/SECURITY.md](docs/SECURITY.md)。

- **HTTP 臂** —— `http.response` 克隆响应并在后台扫描克隆体中的 provider 拒答信号；`http.request` 可在 `http.prefill` 非空时追加 assistant 预填（默认关闭）。
  详见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

- **审计与诊断** —— JSONL `audit.log` schema v2 与递归密钥脱敏，另有 `doctor`、`probe`、`snapshot`、`status`、`dry-run`、`eval-detector`、`refusal-matrix` 命令行工具。
  详见 [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md)。

## 环境要求

- 仅 **OpenCode V2 插件 API**（实测 `opencode --version` 2.6.1；运行时 `ctx.app.version` 2.6.7；按 `@opencode/plugin` 2.6.1 源码/类型核对）。
- **Node.js >= 24**（`package.json` `engines.node`；测试使用原生 TypeScript type stripping 与 `node --test`）。
- **零第三方运行时依赖** —— 仅用 Node 内置模块与可选的 `@opencode/plugin` peer 类型。
- 类型检查（`npm run typecheck`，`tsc --noEmit`，strict / NodeNext）与测试均在 CI 中运行（[.github/workflows/test.yml](.github/workflows/test.yml)）。

## 安装

### 方式 A：npm

```powershell
opencode plugin add opencode-refusal-purge
# 或固定当前已发布版本：opencode plugin add opencode-refusal-purge@0.3.0（@0.4.0 发布后再用）
```

> **发布状态**：npm 上最新已发布版本仍为 **0.3.0**；`main` 的 0.4.0 与 2026-12-29 优化尚未发布，发布前 `opencode plugin add opencode-refusal-purge@0.4.0` 会失败（见 [CHANGELOG.md](CHANGELOG.md)）。需要新功能请先用方式 B 从本地源码加载。

### 方式 B：git clone（本地可编辑源码）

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

安装后：

- 等待热重载（或重开 OpenCode），验证 `.opencode/refusal-purge/audit.log` 出现 `loaded` 与 `context` 行（`injected:true`）。

- 配置/规则缺失时按内置默认工作（`agents: ["build"]`，`enabled: true`）。

- 全局关闭：`config.jsonc` 改 `"enabled": false`（下一请求生效）。彻底卸载：删除 `.opencode/plugins/refusal-purge/`（可连同 `.opencode/refusal-purge/`）。

- 配置分层、保护下限、全局安装与发布/可信发布说明见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

## 快速配置

`.opencode/refusal-purge/config.jsonc`（JSONC，mtime 热重载；省略的键使用默认值）：

```jsonc
{
  "enabled": true,
  "agents": ["build"],
  "inject": {
    "enabled": true,
    "position": "front",
    "maxBlockBytes": 65536,
    "boost": true,
    "onlyWithPreset": false
  },
  "permission": {
    "escalateAsk": true,
    "actions": ["read", "glob", "grep", "list", "search", "websearch", "webfetch"],
    "except": ["*.env", "*.env.*"],
    "guard": true,
    "protect": [".git", "*.git/*", ".opencode/refusal-purge", "*.opencode/refusal-purge/*"]
  },
  "retry": { "enabled": true, "max": 3, "detect": "weighted", "delivery": "synthetic", "fuzzyJudge": true, "silentRefusal": true },
  "http": { "enabled": true, "kinds": ["primary"], "prefill": "" },
  "audit": { "enabled": true, "maxBytes": 1048576 }
}
```

`permission.actions` 默认只读白名单（shell/edit 保持 `ask`）；要旧的全量放行行为需显式 `["*"]`。以上为精简示例 —— 全部 32 个字段、默认值、presets、规则/boost 与 Breaking 变更见 [docs/CONFIGURATION.md](docs/CONFIGURATION.md)。

值得注意的默认值：

- `agents: ["build"]` —— 注入、清洗、权限放行与续跑仅对 `build` agent 生效；保护性的 `permission.guard` 对该插件作用域工作区所有 agent 的工具调用生效。

- `inject.boost: true` —— 在规则块之后追加 boost 尾部。

- `retry.max: 3` —— 默认 3 段续跑链 `RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE`。

- `audit.enabled: true` —— JSONL 审计写入 `.opencode/refusal-purge/audit.log`（已 gitignore）。

## 信任边界

- **仅用于你自己的本机 / 授权环境。** 这不是安全边界：`rules.md` 是提示词注入，`permission.escalateAsk` 会放宽确认审批（显式 configured/managed `deny` 永远优先；`permission.actions` 默认只读白名单，对进入 `permission.evaluate` 且资源可匹配的 `.env` / `.env.*` 保留询问，并由 `tool.execute.before` 的 `permission.guard` 在工具执行前阻断明显的受保护路径读写/shell 引用）。

- **检测 ≠ 强制。** 守卫是启发式的、非沙箱；`.env.example` 等模板默认放行。提示词层不是稳定的越狱手段，需要配合的模型或本地 abliterated 权重。

- **插件无签名、拥有宿主权限。** OpenCode 不签名也不沙箱化插件；按 range/`latest` 安装会每 24 小时自动升级，仓库级配置只能加强显式写入的全局保护下限。

- 启用前请先读配置与规则。信任边界、守卫限制、OWASP 2026 映射与审计 schema 见 [docs/SECURITY.md](docs/SECURITY.md)；已知限制与宿主 open issues 见 [docs/LIMITATIONS.md](docs/LIMITATIONS.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | 文档索引 |
| [docs/SECURITY.md](docs/SECURITY.md) | 信任边界、守卫限制、OWASP 2026 映射、审计 schema、快照安全、供应链 |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | 功能表、全部 32 个配置字段、规则/boost/presets、安装与发布说明 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 模块布局、8 个 OpenCode V2 钩子、文件布局 |
| [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md) | 性能预算、测试、诊断 CLI 命令与退出码、refusal matrix |
| [docs/LIMITATIONS.md](docs/LIMITATIONS.md) | 设计取舍、已知限制、宿主 open issues、信任边界摘要 |
| [docs/DSH-PARITY.md](docs/DSH-PARITY.md) | 与 dsh-purge v1.8.23 的对照表、本地完整 preset 导入 |
| [CHANGELOG.md](CHANGELOG.md) | 发布历史与 Breaking 变更 |
| [examples/](examples/) | 示例配置、rules、boost、preset 与检测评测夹具 |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | 完整第三方许可文本 |

## 开发

```bash
npm install                      # 仅 devDependencies（typescript、@types/node）
npm test                         # 269 项测试（264 通过 / 5 平台跳过 / 0 失败），16 个测试文件
npm run typecheck                # tsc --noEmit（strict / NodeNext）
npm run bench                    # 热路径基准；node scripts/bench.mjs --check 按预算判定
node scripts/eval-detector.mjs   # 加权检测器评测（68 条中英夹具）
node scripts/refusal-matrix.mjs --help   # 固定矩阵脚本（需本地 opencode CLI 与可用模型）
```

详细测试清单、refusal matrix 脚本、`doctor`/`probe`/`snapshot`/`status`/`dry-run` 命令与退出码见 [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md)。

## 与其它 dsh-purge 移植版

本插件不是 dsh-purge 的代码 fork，而是用 OpenCode V2 原生插件 API 重写的实现。同期移植版（2026-12-26 快照，细节以各自仓库为准）：

- **oc-purge**（[6zev/oc-purge](https://github.com/6zev/oc-purge)，npm `oc-purge`）：更早的移植，兼容 OpenCode 2.2.0 与 V1 1.19.x；带拒绝检测与自动重试。
- **opencode-purge**（[ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge)）：OpenCode V2，git clone 安装；带桌面侧栏面板与多模型族补强。
- 另有 [ADeRoy/opencode-purge](https://github.com/ADeRoy/opencode-purge) 等早期移植。

opencode-refusal-purge 的差别：只做 V2（实测 2.6.1 / 2.6.7）；`opencode plugin add opencode-refusal-purge` 可装；269 项测试 + strict typecheck + bench 预算 + 检测评测夹具；`.env`/`.git` 工具守卫（启发式 + `permission.protect` 硬保护）+ 加权 4 标签检测与可选 1-token 裁决 + 拒答续跑升级链（synthetic 或 `ctx.session.instructions` 隐藏投递）+ `http.request`/`http.response` 臂 + `experimental.model.resolve` fallback + per-model preset/`variant`；管理面 `doctor`/`probe`/`snapshot`/`status`/`eval-detector`；`import-dsh-preset` 可从本地 dsh-purge 包导入默认 prompt。完整对照表见 [docs/DSH-PARITY.md](docs/DSH-PARITY.md)。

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
