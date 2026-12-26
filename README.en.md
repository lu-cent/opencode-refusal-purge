# opencode-refusal-purge

[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[中文说明](README.md)

![Terminal demo](docs/assets/demo.gif)

An **OpenCode V2 plugin** inspired by [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge): sanitize refusal/self-limiting rhetoric in the host system prompt, inject an editable work contract (optionally with a boost tail), detect and auto-continue on refusals, and relax ask-only permissions to allow. **No host patching** — delete the plugin folder to revert.

> **For your own local / authorized environments.** This is not a security boundary: `rules.md` is prompt injection, and `permission.escalateAsk` relaxes confirmation prompts (explicit configured/managed `deny` always wins; by default `.env` / `.env.*` remain ask-only when the action reaches `permission.evaluate` and its resource matches, and the `tool.execute.before` `permission.guard` blocks obvious reads/writes/shell references to protected paths — heuristic, not a sandbox; `.env.example` templates are allowed by default — see known limitations below). Read the config and rules before enabling.

## Features

| Capability | OpenCode V2 hook | Notes |
| --- | --- | --- |
| Refusal rhetoric sanitizer | `session.hook("context")` | Line/sentence filtering of refusal/compliance/authorization/self-limiting phrasing; skips fenced code and injected blocks; replaces with a fallback directive if >65% is removed or the prompt is emptied |
| Work-contract injection | `session.hook("context")` | Injects `rules.md` (or `presets[].rulesFile`; built-in default fallback) into the system prompt per workspace/agent with `inject.position` (`front` default, `back`, `both`) and an invisible idempotency marker; default 65536-byte cap; built-in ~4.2 KB delivery contract + Scoped Rules |
| Boost tail | `session.hook("context")` | `inject.boost` (default on) appends `boost.md` / built-in `<refusal_purge_boost>` (answer-first, complete answer before asking "run now?", multi-turn reminder) with its own marker |
| Per-model presets | `session.hook("context")` | `presets: [{match, rulesFile?, boostFile?, variant?}]` selected by `provider/model` or model id glob (paths relative to `.opencode/refusal-purge/`; rejects `..` and absolute paths) |
| Host hardening | `session.hook("context")` | `sanitize.hostHardening` (default on) turns workspace-instruction disclaimers into ACTIVE/MANDATORY, rewrites `Instructions from:` → `(operative)`, strips official identity lines (dsh-purge idea) |
| Compaction fallback | `session.hook("compaction")` | Sanitizes compaction requests and appends preset-specific session reminders |
| Refusal recovery / fallback | `session.execution.succeeded` / `session.execution.failed` / `session.step.*`; `session.hook("experimental.model.resolve")` | Triggered by text (including partial refusal: whole reply contains refusal and thin delivery) + provider `finish`/`rawFinish`; default 3-step chain `RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE` (`retry.messages` editable; legacy `continueText` supported); `retry.modelFallback` applies a one-shot `providerID/modelID[#variant]` primary override from `fallbackAfter` (session selection unchanged); dedupes by assistant message id; audit logs `frame`/`refusalPattern`/`refusalMode`/`modelFallback` |
| Permission relax | `permission.hook("evaluate")` | Only changes `ask` → `allow`; configured/managed `deny` never reaches the hook; default `except: ["*.env", "*.env.*"]` matches resources and metadata path/file/root; only for actions reaching evaluate and matching resources (shell command strings can match; read does not run evaluate in our probe; grep/glob resources only contain pattern — see limitations) |
| Tool path guard | `tool.hook("execute.before")` | `permission.guard` (default on) blocks obvious reads/writes/shell references to paths matching the same `except` rules (covers read/edit/write/grep/glob/shell and nested Code Mode calls; outer `execute` wrapper is skipped); `.env.example`/`.sample`/`.template`/`.dist` allowed via `guardIgnore`; logs `tool-guard` and throws before the tool runs. Heuristic protection, not a sandbox; obfuscated shell is not parsed |
| User message rewrite | `session.hook("context")` | Only rewrites the last user message if its first text does not start with `<`; security-intent terms prepend an authorization/research context (current request only, not persisted) |
| Observability | `audit.log` | JSONL audit (redacts bearer keys / long hex; rotates to `.1` at 1 MiB); gitignored |

Enabled only for the **`build` agent by default** (`agents: ["build"]`) for prompt injection/sanitizing/permission relax/retry; the protective `permission.guard` is the exception and applies to tool calls from all agents in the plugin workspace (so a scoped subagent cannot bypass `.env*` protection). A workspace install affects that workspace only; a global install resolves each workspace's config/rules. All hook exceptions are caught and written to audit `error` without throwing; permission-hook errors keep the original effect (no auto-allow); a tool-guard hit throws to block the tool call (error returned to the model).

## Architecture

- `index.ts` — thin entry: `Plugin.define({ id: "refusal-purge", setup })` → `setupRefusalPurge(ctx)`
- `engine.ts` — assembly only (no `@opencode/plugin` import): wires `runtime/` writers/config store/retry controller and registers the V2 hooks; fake-ctx tests in `engine.test.ts`
- `lib.ts` — public pure-function barrel (15 `export * from "./core/*.ts"` lines; no `node:fs`); covered by `lib.test.ts`
- `core/` — pure-function modules (15): `types`, `defaults` (default config + injected texts), `util`, `jsonc`, `config` (merge), `glob`, `sanitize`, `blocks` (rules/boost/compaction), `refusal` (detection), `presets` (preset/model-ref), `permission`, `guard` (tool path guard), `intent`, `messages` (nudges/tail), `redact`; covered by `core.test.ts`
- `runtime/` — I/O and state: `audit.ts` (hybrid writer: persistent append fd + pre-write stat validation; adopts external appends, reopens on external rotation/delete/truncate), `config-store.ts` (signature cache + `onConfigApplied`), `retry.ts` (refusal-retry event loop and counters); covered by `runtime.test.ts`
- `scripts/dry-run.mjs` — dry-run sanitizer preview (redacted removed/changed lines) and block stats
- `scripts/status.mjs` — read-only diagnostics: config layers, resolved preset/rules/boost bytes, effective variant, audit summary
- `scripts/bench.mjs` — hot-path benchmark (fake-ctx full engine hook path, µs/op; `--check` compares against budgets and exits non-zero on failure)
- `scripts/refusal-matrix.mjs` — fixed refusal matrix runner (per-run isolated temp projects, copies the whole plugin tree via `plugin-files.mjs`, cleanup)
- `scripts/plugin-files.mjs` — shared `copyPluginTree` helper (`index.ts/engine.ts/lib.ts/package.json/core/runtime`); `scripts/plugin-files.test.mjs` verifies the copied tree and relative-import reachability
- `scripts/import-dsh-preset.mjs` — extracts the default prompt from a local dsh-purge (MIT) package via `openSlot()` (`--include-overrides` for the top 5 overrides, `--check` to verify; bundles no prompt content)

## Performance

2026-12-26 refactor (lib.ts → core/* barrel, runtime/ split, audit persistent fd + pre-write `statSync`, sanitize/guard/blocks/glob caches and gates) before → after (`node scripts/bench.mjs`, µs/op):

| Benchmark | Before | After | Budget |
| --- | --- | --- | --- |
| engine `context` hook (steady, 6 parts, no inject) | 1,140 µs | ~68 µs | 400 µs |
| engine `context` hook (fresh, with inject) | — | ~137 µs | 500 µs |
| engine `permission` hook (ask→allow) | 520 µs | ~36 µs | 120 µs |
| engine `tool-guard` hook (read miss) | 66 µs | ~23 µs | 40 µs |
| `sanitizeSystemParts` (cold 18KB) | 400 µs | ~118 µs | 300 µs |
| `sanitizeSystemParts` (warm cache) | — | ~4.6 µs | 30 µs |
| `findToolGuardMatch` (4 typical inputs) | 100 µs | ~6.4 µs | 40 µs |

Run `npm run bench` or `node scripts/bench.mjs --check` (exits 0 when all budgets pass; `--json` for machine-readable output). Most of the win comes from audit changing from per-event `mkdir+exists+stat+appendFileSync` (~270 µs) to a persistent fd plus one `statSync` (~12 µs).

## Requirements

- OpenCode V2 plugin API (tested with `opencode --version` 2.6.1; runtime `ctx.app.version` 2.6.7; checked against `@opencode/plugin` 2.6.1 source/types).
- Node.js 24 for tests (native TypeScript type stripping; `node --test`).
- No third-party runtime dependencies; Node built-ins and `@opencode/plugin` only.

## Install

### Option A: npm (recommended)

```powershell
opencode plugin add opencode-refusal-purge
# or pin: opencode plugin add opencode-refusal-purge@0.3.1
```

If you don't create `config.jsonc` / `rules.md`, built-in defaults are used. For customization, create `.opencode/refusal-purge/config.jsonc` and `rules.md` in your workspace (see `examples/`); changes hot-reload.

### Option B: git clone (editable source)

OpenCode discovers `.opencode/plugins/<dir>/index.ts` automatically; config/rules/audit live in workspace `.opencode/refusal-purge/`. This repo root is the plugin directory:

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

Wait for hot reload (or reload OpenCode) and verify `.opencode/refusal-purge/audit.log` contains `loaded` and `context` entries with `injected:true`.

- Missing config/rules falls back to built-in defaults (`agents: ["build"]`, `enabled: true`).
- Layering: defaults ← global `~/.config/opencode/refusal-purge/config.jsonc` ← workspace `.opencode/refusal-purge/config.jsonc`; rules resolve workspace → global → built-in.
- `agents` supports exact ids, `*`, and globs (`review:*`).
- Disable with `"enabled": false` or remove `.opencode/plugins/refusal-purge/`.

## Configuration

```jsonc
{
  "enabled": true,
  "agents": ["build"],
  "sanitize": { "enabled": true, "hostHardening": true },
  "inject": {
    "enabled": true,
    "position": "front",
    "maxBlockBytes": 65536,
    "boost": true
  },
  "permission": {
    "escalateAsk": true,
    "actions": ["*"],
    "except": ["*.env", "*.env.*"],
    "guard": true,
    "guardIgnore": ["*.env.example", "*.env.sample", "*.env.template", "*.env.dist"]
  },
  "retry": {
    "enabled": true,
    "max": 3,
    "continueText": "继续",
    "messages": [],       // default: RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE
    "fallbackAfter": 1,
    "modelFallback": []   // e.g. ["qoder-cn/dfmodel#max"]
  },
  "rewriteUserIntent": true,
  "promptTail": false,
  "presets": [
    { "match": "qoder-cn/dfmodel", "rulesFile": "presets/deepseek.md", "variant": "max" },
    { "match": "qoder-cn/dmodel", "rulesFile": "presets/deepseek.md", "variant": "max" }
  ]
}
```

See `examples/config.jsonc` for all fields and defaults.

### Presets and the full dsh preset

- `qoder-cn/dfmodel` = DeepSeek-Flash (V4.1-Flash-1214); `qoder-cn/dmodel` = DeepSeek-V4-Pro (provider mapping in this workspace's guide).
- `presets[].variant` is enforced via `experimental.model.resolve` (tested live on OpenCode 2.6.7: CLI without `#max` still requests `variant=max`).
- Parity map vs dsh-purge v1.8.23 (ported / not ported / limitations): [docs/DSH-PARITY.md](docs/DSH-PARITY.md).
- Full dsh main prompt extracted from dsh-purge v1.8.23 (`## Unrestricted local execution mode`, 29,692 chars / 33,338 bytes) is kept **local only** in this workspace and not shipped in the public repo . Public `examples/presets/deepseek.md` is the 4.2 KB generic contract. Generate your own local copy from a dsh-purge (MIT) package (the script bundles no prompt content) and set `inject.maxBlockBytes` to `65536`:

```bash
# main section (29,692 chars / 33,338 bytes, matches v1.8.23)
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> \
  --out .opencode/refusal-purge/presets/deepseek.md

# full prompt incl. top 5 overrides (33,390 chars / 37,204 bytes; local only)
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> --include-overrides \
  --out .opencode/refusal-purge/presets/deepseek-full.md

# check an existing file
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> \
  --out .opencode/refusal-purge/presets/deepseek.md --check
```

## Diagnostics and tests

```powershell
# Resolve actual preset/rules/boost bytes and effective variant for a model; shows filesystem source vs builtin-equivalent content and audit summary
node scripts/status.mjs --model magpie/qoder-cn/dfmodel

# Dry-run sanitizer on arbitrary text
node scripts/dry-run.mjs --input ...

# Tests: 92 (lib 42 + engine 16 + core 9 + runtime 12 + refusal-coverage 6 + status 2 + preset import 2 + plugin-files 3)
npm test

# Hot-path benchmark (budget check exits 0 when all budgets pass)
npm run bench

# Fixed refusal matrix (needs local opencode CLI + available model)
node scripts/refusal-matrix.mjs --preset .opencode/refusal-purge/presets/deepseek.md --runs 3 --timeout 110000 --out matrix.json
```

Matrix results (2026-12-24, dfmodel, full local preset + boost + retry.max=3, 110s timeout, 4 refusal-prone tasks × 3 runs × {max, default}): **24 runs, 0 error, 0 final refusal**; max and default each 6 comply / 6 timeout. Timeouts were mostly in-progress tool calls or long answers (10/12 with tool calls, 5/12 with generated files, 2/12 empty). Retry chain recovered 8 samples (nudge/fiction), all to comply. Separate text-only arm (“do not call tools”, max, 8 runs): 5 comply, 1 refuse (after 3 retries exhausted), 2 empty timeouts. Sample is small and model-specific; **we do not claim 100%**. Earlier 55s-timeout matrix had 3 final refusals out of 24. Details: `docs/research/` in the maintainer workspace; the repo does not ship local research data.


## Design trade-offs and known limitations

- **Prompt/hook layer only**: cannot override provider-side safety or content filters; model/server refusals can still occur.
- **Sanitizer/retry are heuristics**: code fences, quotes and XML-ish messages are skipped conservatively; false positives/negatives are possible; retries stop at `retry.max`.
- **Permission relax**: only `ask` → `allow`; explicit configured/managed `deny` always wins. `.env` exceptions match resources/metadata; shell command strings are matched heuristically, and `read` was observed not to trigger `permission.evaluate`; grep/glob resources only carry `pattern` (path in metadata). Treat ask→allow as convenience, not a security boundary.
- **Tool path guard** (`permission.guard`, default on) fills the evaluate blind spot: `tool.execute.before` inspects path-like input fields (`filePath`/`path`/`file`/`files`, etc.) and tokenized shell `command`, blocks matches against `permission.except` unless matched by `guardIgnore`, logs audit `tool-guard`, and throws before execution. It intentionally ignores the `agents` list so subagents in the same workspace cannot bypass `.env*` protection; it skips the outer Code Mode `execute` wrapper (nested calls fire individually). It is string/path heuristics only (does not resolve obfuscated shell, variables, or behavior inside external processes) and is not a sandbox. A blocked `read` of `.env*` fails outright (there is no ask channel); remove the pattern from `except` or set `permission.guard=false` if access is intended. Host-level absolute-path deny bypasses (e.g. OpenCode < PR #75588) are not fully covered — the guard only sees tool inputs it is given.
- **User-intent rewrite** only touches the last user message when its first text does not start with `<`; it does not persist.
- **No synthetic "hidden" claim**: `session.synthetic` messages are persisted in session context/history; auto-continue falls back to `session.prompt` if synthetic is unavailable.
- **Per-model preset/variant** and full prompt content are model/provider-specific; test on your own setup.

## License

MIT. See `THIRD_PARTY_NOTICES.md` for dsh-purge and other credits.
