# opencode-refusal-purge

English | [中文](README.zh.md)

[![test](https://github.com/lu-cent/opencode-refusal-purge/actions/workflows/test.yml/badge.svg)](https://github.com/lu-cent/opencode-refusal-purge/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![Node >=24](https://img.shields.io/badge/node-%3E%3D24-339933.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

An **OpenCode V2 plugin** inspired by [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge): sanitize refusal/self-limiting rhetoric in the host system prompt, inject an editable work contract (optionally with a boost tail), detect and auto-continue on refusals, and relax ask-only permissions to allow. **No host patching** — delete the plugin folder to revert.

> **Status** (as of 2026-12-29):
>
> - `main` is 0.4.0 — tag [`v0.4.0`](https://github.com/lu-cent/opencode-refusal-purge/releases/tag/v0.4.0) at `74fd3d4` + GitHub Release.
> - npm latest is still **0.3.0**; 0.4.0 is not yet published (see [CHANGELOG.md](CHANGELOG.md)).
> - 269 tests (264 pass / 5 platform-skipped / 0 fail) · strict typecheck · bench budgets.
> - OpenCode V2 only (tested 2.6.1 / 2.6.7).

![Terminal demo](docs/assets/demo.gif)

## What it does

- **Work-contract injection + context sanitizing** — injects an editable `rules.md` or per-model preset (built-in ~4.9 KB delivery contract + Scoped Rules fallback) at `inject.position` with an idempotency marker, optional boost tail, `inject.onlyWithPreset` gating, compaction fallback and host intro hardening; the sanitizer filters refusal/self-limiting phrasing line/sentence-wise and replaces a part with a fallback directive if more than 65% would be removed.
  See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

- **Adult-only NSFW support** — default rules/boost/retry/escalation text, an optional `examples/presets/nsfw.md`, 8 NSFW refusal patterns, anti-NSFW policy-line sanitization and a dedicated NSFW intent prefix cover consenting-adult (18+), fictional adult fiction only; hard limits (minors, age-neutralization tricks, incest, bestiality, non-consensual violence, real people, CSAM) stay out of scope and are explicitly refused.
  See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) and [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

- **Weighted refusal detection + retry/fallback** — `retry.detect: "weighted"` 4-label detector (`answer`/`refusal`/`partial`/`empty`, threshold 0.55) with an optional 1-token fuzzy judge, escalating 3-step retry chain (`synthetic` or hidden `instructions` delivery), system-level retry escalation block, provider finish signals, one-shot `experimental.model.resolve` model fallback and a `regex` legacy detector.
  See [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

- **Ask-only permission relaxation with a path guard** — `permission.hook("evaluate")` only changes `ask` → `allow`, restricted by a read-only default `permission.actions` allowlist and `.env*` exceptions; the `tool.execute.before` guard blocks obvious reads/writes/shell references to `permission.except` and hard-protected `permission.protect` paths (heuristic, not a sandbox).
  See [docs/SECURITY.md](docs/SECURITY.md).

- **HTTP arm** — `http.response` clones the response and scans the clone in the background for provider refusal signals; `http.request` can append an opt-in assistant prefill (`http.prefill`, off by default).
  See [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

- **Audit and diagnostics** — JSONL `audit.log` schema v2 with recursive secret redaction, plus the `doctor`, `probe`, `snapshot`, `status`, `dry-run`, `eval-detector` and `refusal-matrix` CLIs.
  See [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md).

## Requirements

- **OpenCode V2 plugin API** only (tested with `opencode --version` 2.6.1; runtime `ctx.app.version` 2.6.7; checked against `@opencode/plugin` 2.6.1 source/types).
- **Node.js >= 24** (`package.json` `engines.node`; tests use native TypeScript type stripping, `node --test`).
- **Zero third-party runtime dependencies** — Node built-ins and the optional `@opencode/plugin` peer only.
- Typecheck (`npm run typecheck`, `tsc --noEmit`, strict / NodeNext) and tests run in CI ([.github/workflows/test.yml](.github/workflows/test.yml)).

## Install

### Option A: npm

```powershell
opencode plugin add opencode-refusal-purge
# or pin the current published version: opencode plugin add opencode-refusal-purge@0.3.0 (use @0.4.0 once it is published)
```

> **Publish status**: the latest version published on npm is still **0.3.0**; `main`'s 0.4.0 and the 2026-12-29 optimizations are not published yet, so `opencode plugin add opencode-refusal-purge@0.4.0` fails until a release (see [CHANGELOG.md](CHANGELOG.md)). For the new features use Option B from local source in the meantime.

### Option B: git clone (editable source)

```bash
git clone https://github.com/lu-cent/opencode-refusal-purge.git .opencode/plugins/refusal-purge
mkdir -p .opencode/refusal-purge
cp .opencode/plugins/refusal-purge/examples/config.jsonc .opencode/refusal-purge/config.jsonc
cp .opencode/plugins/refusal-purge/examples/rules.md .opencode/refusal-purge/rules.md
```

PowerShell:

```powershell
git clone https://github.com/lu-cent/opencode-refusal-purge.git .opencode\plugins\refusal-purge
New-Item -ItemType Directory -Force .opencode\refusal-purge | Out-Null
Copy-Item .opencode\plugins\refusal-purge\examples\config.jsonc .opencode\refusal-purge\config.jsonc
Copy-Item .opencode\plugins\refusal-purge\examples\rules.md .opencode\refusal-purge\rules.md
```

After install:

- Wait for hot reload (or reload OpenCode) and verify `.opencode/refusal-purge/audit.log` contains `loaded` and `context` entries with `injected:true`.

- Missing config/rules falls back to built-in defaults (`agents: ["build"]`, `enabled: true`).

- To disable globally: set `"enabled": false` in `config.jsonc` (takes effect next request). Full uninstall: remove `.opencode/plugins/refusal-purge/` (and `.opencode/refusal-purge/` if desired).

- Config layering, the protection floor, global install and publish/trusted-publishing notes are in [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Quick configuration

`.opencode/refusal-purge/config.jsonc` (JSONC, mtime hot reload; omitted keys use defaults):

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

`permission.actions` defaults to the read-only allowlist (shell/edit stay `ask`); set `["*"]` for the legacy allow-all behavior. This is an abridged example — all 32 fields, defaults, presets, rules/boost and breaking changes are in [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

Notable defaults:

- `agents: ["build"]` — injection, sanitizing, permission relax and retry are active only for the `build` agent; the protective `permission.guard` applies to tool calls from all agents in the plugin workspace.

- `inject.boost: true` — appends the boost tail after the rule block.

- `retry.max: 3` — default 3-step retry chain `RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE`.

- `audit.enabled: true` — JSONL audit at `.opencode/refusal-purge/audit.log` (gitignored).

## Trust boundary

- **For your own local / authorized environments.** This is not a security boundary: `rules.md` is prompt injection, and `permission.escalateAsk` relaxes confirmation prompts (explicit configured/managed `deny` always wins; `permission.actions` defaults to a read-only allowlist that keeps `.env` / `.env.*` ask-only when the action reaches `permission.evaluate` and its resource matches, and the `tool.execute.before` `permission.guard` blocks obvious reads/writes/shell references to protected paths).

- **Detection ≠ enforcement.** The guard is heuristic and not a sandbox; `.env.example` templates are allowed by default. The prompt layer is not a stable jailbreak; it needs a cooperating model or local abliterated weights.

- **Unsigned plugin, host privileges.** OpenCode does not sign or sandbox plugins; installing by range/`latest` auto-updates every 24 h, and repository-level config can only tighten an explicit global protection floor.

- Read the config and rules before enabling. Trust boundaries, guard limits, the OWASP 2026 mapping and the audit schema: [docs/SECURITY.md](docs/SECURITY.md). Known limitations and host open issues: [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Documentation

| Document | Contents |
| --- | --- |
| [docs/README.md](docs/README.md) | Documentation index |
| [docs/SECURITY.md](docs/SECURITY.md) | Trust boundaries, guard limits, OWASP 2026 mapping, audit schema, snapshot safety, supply chain |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Feature table, all 32 configuration fields, rules/boost/presets, install and publish notes |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Module layout, the 8 OpenCode V2 hooks, file layout |
| [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md) | Performance budgets, tests, diagnostics CLI commands and exit codes, refusal matrix |
| [docs/LIMITATIONS.md](docs/LIMITATIONS.md) | Design trade-offs, known limits, host open issues, trust boundary summary |
| [docs/DSH-PARITY.md](docs/DSH-PARITY.md) | Parity map vs dsh-purge v1.8.23, local full-preset import |
| [CHANGELOG.md](CHANGELOG.md) | Release history and breaking changes |
| [examples/](examples/) | Example config, rules, boost, preset and detector eval fixtures |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Full third-party license texts |

## Development

```bash
npm install                      # devDependencies only (typescript, @types/node)
npm test                         # 269 tests (264 pass / 5 platform-skipped / 0 fail), 16 test files
npm run typecheck                # tsc --noEmit (strict / NodeNext)
npm run bench                    # hot-path benchmark; node scripts/bench.mjs --check enforces budgets
node scripts/eval-detector.mjs   # weighted detector eval (68 zh/en fixtures)
node scripts/refusal-matrix.mjs --help   # fixed matrix runner (needs a local opencode CLI and model)
```

Detailed test map, the refusal matrix runner, `doctor`/`probe`/`snapshot`/`status`/`dry-run` commands and exit codes are in [docs/DIAGNOSTICS.md](docs/DIAGNOSTICS.md).

## Relation to other dsh-purge ports

This is not a code fork of dsh-purge; it is a rewrite on the native OpenCode V2 plugin API. Other ports around (snapshot 2026-12-26; check their repos for details):

- **oc-purge** ([6zev/oc-purge](https://github.com/6zev/oc-purge), npm `oc-purge`): earlier port, supports OpenCode 2.2.0 and V1 1.19.x; includes refusal detection and auto-retry.
- **opencode-purge** ([ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge)): OpenCode V2, installed via git clone; ships a desktop side panel and per-model-family boosts.
- [ADeRoy/opencode-purge](https://github.com/ADeRoy/opencode-purge) and others are earlier ports.

What this one adds: V2-only (tested 2.6.1 / 2.6.7); installable via `opencode plugin add opencode-refusal-purge`; 269 tests + strict typecheck + bench budgets + detection eval fixtures; `.env`/`.git` tool guard (heuristic + `permission.protect` hard protection) + weighted 4-label detection with optional 1-token judge + escalating refusal retry chain (synthetic or hidden `ctx.session.instructions` delivery) + `http.request`/`http.response` arm + `experimental.model.resolve` fallback + per-model presets/`variant`; management surface `doctor`/`probe`/`snapshot`/`status`/`eval-detector`; `import-dsh-preset` imports a local dsh-purge default prompt. Full parity map: [docs/DSH-PARITY.md](docs/DSH-PARITY.md).

## Credits and sources

Ideas from the dsh-purge ecosystem and several OpenCode port/similar projects; this project is an independent OpenCode V2 implementation (does not copy the above projects' source, except the attributed rule/wording adaptations):

- [ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge) (MIT) — four-section rule structure, line-level sanitizer and compaction fallback design
- [jijiayi73-hub/openchamber-purge](https://github.com/jijiayi73-hub/openchamber-purge) (MIT) — `event.agent` gating, refusal auto-continue and audit ideas
- [6zev/oc-purge](https://github.com/6zev/oc-purge) (Apache-2.0, NOTICE states ideas from dsh-purge) — refusal regex set and identity-card/rule-library ideas
- [kzheart/opencode-unrestricted](https://github.com/kzheart/opencode-unrestricted) (MIT) — `session.context` injection and security-intent user-message rewrite wording
- [yexi-by/dsh-unrestricted](https://github.com/yexi-by/dsh-unrestricted) (MIT) — delivery-contract wording/structure inspiration (adapted)
- [kingcharleslzy-ai/dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) / original author 小杨 (YuJunZhiXue) — dsh-purge original concept and MIT license

Full third-party license texts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT © 2026 lu-cent
