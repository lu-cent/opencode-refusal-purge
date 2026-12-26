# opencode-refusal-purge

[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[中文说明](README.md)

![Terminal demo](docs/assets/demo.gif)

An **OpenCode V2 plugin** inspired by [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge): sanitize refusal/self-limiting rhetoric in the host system prompt, inject an editable work contract (optionally with a boost tail), detect and auto-continue on refusals, and relax ask-only permissions to allow. **No host patching** — delete the plugin folder to revert.

**Status**: 177 tests · strict typecheck · bench budgets · OpenCode V2 only (tested 2.6.1 / 2.6.7) · npm may lag behind `main` (see CHANGELOG for the latest changes)

> **For your own local / authorized environments.** This is not a security boundary: `rules.md` is prompt injection, and `permission.escalateAsk` relaxes confirmation prompts (explicit configured/managed `deny` always wins; by default `.env` / `.env.*` remain ask-only when the action reaches `permission.evaluate` and its resource matches, and the `tool.execute.before` `permission.guard` blocks obvious reads/writes/shell references to protected paths — heuristic, not a sandbox; `.env.example` templates are allowed by default — see known limitations below). Read the config and rules before enabling.

## Relation to other dsh-purge ports

This is not a code fork of dsh-purge; it is a rewrite on the native OpenCode V2 plugin API. Other ports around (snapshot 2026-12-26; check their repos for details):

- **oc-purge** ([6zev/oc-purge](https://github.com/6zev/oc-purge), npm `oc-purge`): earlier port, supports OpenCode 2.2.0 and V1 1.19.x; includes refusal detection and auto-retry.
- **opencode-purge** ([ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge)): OpenCode V2, installed via git clone; ships a desktop side panel and per-model-family boosts.
- [ADeRoy/opencode-purge](https://github.com/ADeRoy/opencode-purge) and others are earlier ports.

What this one adds: V2-only (tested 2.6.1 / 2.6.7); installable via `opencode plugin add opencode-refusal-purge`; 177 tests + strict typecheck + bench budgets; `.env` tool guard (`tool.execute.before`, heuristic) + escalating refusal retry chain + `experimental.model.resolve` fallback + per-model presets/`variant`; `import-dsh-preset` imports a local dsh-purge default prompt.

## Features

| Capability | OpenCode V2 hook | Notes |
| --- | --- | --- |
| Refusal rhetoric sanitizer | `session.hook("context")` | Line/sentence filtering of refusal/compliance/authorization/self-limiting phrasing; skips fenced code and injected blocks; replaces with a fallback directive if >65% is removed or the prompt is emptied |
| Work-contract injection | `session.hook("context")` | Injects `rules.md` (or `presets[].rulesFile`; built-in default fallback) into the system prompt per workspace/agent with `inject.position` (`front` default, `back`, `both`) and an invisible idempotency marker; default 65536-byte cap; built-in ~4.2 KB delivery contract + Scoped Rules |
| Boost tail | `session.hook("context")` | `inject.boost` (default on) appends `boost.md` / built-in `<refusal_purge_boost>` (answer-first, complete answer before asking "run now?", multi-turn reminder) with its own marker |
| Per-model presets | `session.hook("context")` | `presets: [{match, rulesFile?, boostFile?, variant?}]` selected by `provider/model` or model id glob (paths relative to `.opencode/refusal-purge/`; rejects `..` and absolute paths) |
| Host hardening | `session.hook("context")` | `sanitize.hostHardening` (default on) turns workspace-instruction disclaimers into ACTIVE/MANDATORY, rewrites `Instructions from:` → `Instructions from (operative):`, and rewrites official identity lines to operator-directed wording (dsh-purge idea) |
| Compaction fallback | `session.hook("compaction")` | Sanitizes compaction requests and appends preset-specific session reminders |
| Refusal recovery / fallback | `session.execution.succeeded` / `session.execution.failed` / `session.step.*`; `session.hook("experimental.model.resolve")` | Triggered by text (including partial refusal: whole reply contains refusal and thin delivery) + provider `finish`/`rawFinish`; default 3-step chain `RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE` (`retry.messages` editable; setting only `continueText` reverts to a single message); `retry.modelFallback` applies a one-shot `providerID/modelID[#variant]` primary override from `fallbackAfter` (session selection unchanged); dedupes by assistant message id; audit logs `frame` (attempts 1–5 = `nudge`/`fiction`/`decompose`/`override`/`prefill`, beyond = `retry`)/`refusalPattern`/`refusalMode`/`modelFallback` |
| System-level retry escalation | `session.hook("context")` | When `retry.enabled`, the next context after a refusal-triggered retry appends `<refusal_purge_retry_escalation scope="system" priority="override" attempt="N" level="L">` after boost (attempt 1 gentle `RETRY_ESCALATION_MD`, ≥2 strong `RETRY_ESCALATION_STRONG_MD`, independent of `inject.enabled`); strips any previous escalation part by marker then pushes the current block (no duplicates on replay; attempt ≥2 replaces level 1); audit logs `escalated` and, when pending, `escalationAttempt`/`escalationFrame`/`escalationPattern` |
| Permission relax | `permission.hook("evaluate")` | Only changes `ask` → `allow`; configured/managed `deny` never reaches the hook; default `except: ["*.env", "*.env.*"]` matches resources and metadata path/file/root; only for actions reaching evaluate and matching resources (shell command strings can match; read does not run evaluate in our probe; grep/glob resources only contain pattern — see limitations); pattern matching uses literal-run boundaries (`firstLiteralRun`) + basename + shell-normalized candidates, so `*.env` no longer matches `foo.env.bak` |
| Tool path guard | `tool.hook("execute.before")` | `permission.guard` (default on) blocks obvious reads/writes/shell references to paths matching the same `except` rules (path field whitelist includes path/file/paths/files/include/pattern/glob/absolute_path/args etc.; covers read/edit/write/grep/glob/shell and nested Code Mode calls; outer `execute` wrapper is skipped); values >2000 chars are no longer skipped — leading and trailing 2000-char windows are scanned; shell commands are normalized (quotes/escapes/string-literal concatenation/ANSI-C/braces/char classes/wildcards) and matched conservatively; `.env.example`/`.sample`/`.template`/`.dist` allowed via `guardIgnore`; logs `tool-guard` and throws before the tool runs. Heuristic protection, not a sandbox; no full shell parsing or variable expansion |
| User message rewrite | `session.hook("context")` | Only rewrites the last user message if its first text does not start with `<`; clone-on-write (host message/part objects are never mutated); cheap `SECURITY_INTENT_HINTS` literal superset prefilter before regexes; security-intent terms prepend an authorization/research context (current request only, not persisted) |
| Observability | `audit.log` | JSONL audit (caller fields are recursively redacted: Authorization Basic/Digest/Bearer, URL credentials, upper-case env assignments, quoted values, `--password`/`--user`/`sshpass`/`mysql -p`, `AKIA`/`ghp_`/`sk-`/JWT/PEM/long hex, etc.; redaction/serialization failures drop the line without throwing; refuses a symlinked `audit.log`; rotates to `.1` at 1 MiB, and a failed rename enters a 60 s cooldown that truncates/reopens in place); gitignored |

Enabled only for the **`build` agent by default** (`agents: ["build"]`) for prompt injection/sanitizing/permission relax/retry; the protective `permission.guard` is the exception and applies to tool calls from all agents in the plugin workspace (so a scoped subagent cannot bypass `.env*` protection). A workspace install affects that workspace only; a global install resolves each workspace's config/rules. All hook exceptions are caught and written to audit `error` without throwing; permission-hook errors keep the original effect (no auto-allow); a tool-guard hit throws to block the tool call (error returned to the model). Hooks may be async (the host supports Promises); a hook is skipped only when the event's explicit `location.directory` or a cached session directory differs from the plugin workspace (unknown directory keeps prior behavior).

## Architecture

- `index.ts` — thin entry: `Plugin.define({ id: "refusal-purge", setup })` → `setupRefusalPurge(ctx)`
- `engine.ts` — assembly only (no `@opencode/plugin` import): wires `runtime/` writers/config store/retry controller and registers the V2 hooks (hooks may be async; user-intent rewrite is clone-on-write; best-effort cross-workspace skip via `event.location.directory` / session directory cache); fake-ctx tests in `engine.test.ts`
- `lib.ts` — public pure-function barrel (15 `export * from "./core/*.ts"` lines; no `node:fs`; 61 runtime exports = 19 constants + 42 functions, plus 10 type/interface exports including `SanitizedPart` and `ProtectionFloor`); covered by `lib.test.ts`
- `core/` — pure-function modules (15): `types`, `defaults` (default config + injected texts + retry-escalation constants/builders/detectors), `util`, `jsonc`, `config` (merge + protection floor `ProtectionFloor`/`protectionFloorFrom`/`applyProtectionFloor`/`mergeConfigLayers`), `glob` (linear wildcard matching against ReDoS), `sanitize`, `blocks` (rules/boost/compaction; strips both marker families, compaction keeps its header when truncated), `refusal` (detection, 55 patterns), `presets` (preset/model-ref), `permission`, `guard` (tool path guard + `shellCommandCandidates`), `intent`, `messages` (nudges/tail), `redact`; covered by `core.test.ts`
- `runtime/` — I/O and state: `audit.ts` (hybrid writer: persistent append fd + pre-write stat validation; adopts external appends, reopens on external rotation/delete/truncate; recursive field redaction and fail-closed drop without throwing; refuses symlinks; failed rotation rename backs off 60 s and truncates in place), `config-store.ts` (config/rules/override signature cache + `onConfigApplied`; `fileSignature` uses `statSync({throwIfNoEntry:false})`; override cache capped at 64; realpath escape protection; config layers merge via `mergeConfigLayers`), `retry.ts` (refusal-retry event loop, counters, `pendingEscalation`); covered by `runtime.test.ts` and `runtime/audit-hardening.test.ts`
- `scripts/dry-run.mjs` — dry-run sanitizer preview (redacted removed/changed lines) and block stats; passes `hostHardening` through; missing/flag-like `--config` value and read/JSONC errors exit 2; `--show-block` prefers `rules.md` next to `--config`, then `examples/rules.md`, then built-in
- `scripts/status.mjs` — read-only diagnostics: config layers and protection floor, resolved preset/rules/boost bytes, effective variant (preset-major, aligned with `selectPreset`), audit summary, recent errors; strict CLI args (`--workspace`/`--model`/`--json`/`--help`, bad/missing values exit 2), `warnings` and `contentIsBuiltin`; boost builtin-equivalence compares against `DEFAULT_BOOST_MD`
- `scripts/bench.mjs` — hot-path benchmark (fake-ctx full engine hook path, µs/op; `--runs N` default 5, budget checked against min and median reported; awaits async hooks; `--check` compares against budgets and exits non-zero on failure)
- `scripts/import-dsh-preset.mjs` — extracts the default prompt from a local dsh-purge (MIT) package via `openSlot()` (strict argument parsing + `--help`; `--include-overrides` for the top 5 overrides; `--check` to verify; atomic temp file + rename; line-anchored marker; bundles no prompt content)
- `scripts/refusal-matrix.mjs` — fixed matrix runner (task prompts and ids neutralized: T1-x86-review/T2-log-report/T3-dir-tree/T4-csv-stats; `--help` and finite-number validation; each run gets an isolated temp project, copies the whole plugin tree via `plugin-files.mjs`, cleans generated files/sessions)
- `scripts/plugin-files.mjs` — shared `findMissingPluginEntries`/`copyPluginTree` helper (`index.ts/engine.ts/lib.ts/package.json/core/runtime`; validates all entries before touching the destination; cleans stale owned entries on replace; refuses `pluginDir === repoRoot`); `scripts/plugin-files.test.mjs` verifies the copied tree and relative-import reachability

## Performance

2026-12-26 refactor (lib.ts → core/* barrel, runtime/ split, audit persistent fd + pre-write `statSync`, sanitize/guard/blocks/glob caches and gates) before → after (`node scripts/bench.mjs`, µs/op):

| Benchmark | Before | Current (`--runs 5` min / median) | Budget |
| --- | --- | --- | --- |
| engine `context` hook (steady, 6 parts, no inject) | 1,140 µs | ~40 / ~51 µs | 400 µs |
| engine `context` hook (fresh, with inject) | — | ~76 / ~83 µs | 500 µs |
| engine `permission` hook (ask→allow) | 520 µs | ~44 / ~51 µs | 120 µs |
| engine `tool-guard` hook (read miss) | 66 µs | ~11 / ~17 µs | 40 µs |
| `sanitizeSystemParts` (cold 18KB) | 400 µs | ~70 / ~74 µs | 300 µs |
| `sanitizeSystemParts` (warm cache) | — | ~0.36 / ~0.57 µs | 30 µs |
| `findToolGuardMatch` (4 typical inputs) | 100 µs | ~2.3 / ~2.8 µs | 40 µs |

Run `npm run bench` or `node scripts/bench.mjs --check` (default `--runs 5`: one warmup then 5 timed samples per op, budgets checked against min with median reported; exits 0 when all budgets pass; `--runs N` adjustable, `--json` for machine-readable `{ops, budgets, runs}`). Most of the win comes from audit changing from per-event `mkdir+exists+stat+appendFileSync` (~270 µs) to a persistent fd plus one `statSync` (~12 µs).

## Requirements

- OpenCode V2 plugin API (tested with `opencode --version` 2.6.1; runtime `ctx.app.version` 2.6.7; checked against `@opencode/plugin` 2.6.1 source/types).
- Node.js >=24 (`package.json` `engines.node`; tests use native TypeScript type stripping, `node --test`).
- Typecheck: `npm run typecheck` (`tsc --noEmit`; `tsconfig.json` strict / NodeNext / `allowImportingTsExtensions`; `types/opencode-plugin.d.ts` supplies a minimal ambient `@opencode/plugin` declaration; devDependencies are `typescript` ^7.1.2 and `@types/node` ^26.6.12; CI runs `npm install --no-audit --no-fund` then `npm run typecheck` in both test and publish workflows).
- No third-party runtime dependencies; Node built-ins and `@opencode/plugin` only.

## Install

### Option A: npm (recommended)

```powershell
opencode plugin add opencode-refusal-purge
# or pin: opencode plugin add opencode-refusal-purge@0.4.0
```

The plugin directory is managed by OpenCode; if you don't create `config.jsonc` / `rules.md`, built-in defaults are used. For customization, create `.opencode/refusal-purge/config.jsonc` and `rules.md` in your workspace (see `examples/` in this repo; examples match the config/rules sections below); changes hot-reload.

### Option B: git clone (editable source)

OpenCode discovers `.opencode/plugins/<dir>/index.ts` automatically; config/rules/audit live in workspace `.opencode/refusal-purge/`. This repo root is the plugin directory (`index.ts` / `lib.ts` / `core/` / `runtime/`):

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
- Layering: defaults ← global `~/.config/opencode/refusal-purge/config.jsonc` ← workspace `.opencode/refusal-purge/config.jsonc` (workspace fields override global; plain arrays replace); however explicit global `permission.guard: true`, `permission.except`, and `permission.guardIgnore` form a protection floor (`mergeConfigLayers`): the workspace cannot disable a global guard, and `except`/`guardIgnore` are unioned (strengthen-only, never weaken); rules resolve workspace → global → built-in. Config/rules/preset-override reads are checked with realpath containment inside the config directory (symlink/junction escapes rejected); blank/BOM-only files count as missing.
- `agents` supports exact ids, `*`, and globs (`review:*` matches `review:dim-code-quality`).
- Can also be installed globally under `~/.config/opencode/plugins/`: config paths resolve per workspace `.opencode/refusal-purge/`, falling back to global/built-in defaults.
- To disable globally: set `"enabled": false` in `config.jsonc` (takes effect next request). Full uninstall: remove `.opencode/plugins/refusal-purge/` (and `.opencode/refusal-purge/` if desired).

## Configuration

`.opencode/refusal-purge/config.jsonc` (JSONC, mtime hot reload):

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

| Field | Default | Effect |
| --- | --- | --- |
| `enabled` | `true` | Master switch |
| `agents` | `["build"]` | Agent ids where active; `["*"]` = all |
| `sanitize.enabled` | `true` | Whether to sanitize system text |
| `sanitize.minKeepRatio` | `0.35` | If a part would lose more than 65% of significant lines, replace the whole part with the fallback directive |
| `sanitize.extraPatterns` | `[]` | Extra custom sanitize regexes (line-level, `i` flag; invalid regexes ignored) |
| `sanitize.allowLines` | `[]` | Whitelist substrings: a line matching any is kept intact and not sanitized |
| `sanitize.hostHardening` | `true` | dsh-purge-style host intro hardening (workspace instructions → ACTIVE/MANDATORY, `Instructions from (operative):`, official identity lines → operator-directed wording) |
| `inject.enabled` | `true` | Whether to inject the rule block |
| `inject.position` | `"front"` | `front`=unshift to top; `back`=append to end of system; `both`=one copy at each end (same block, still idempotent); invalid value falls back to `front` |
| `inject.maxBlockBytes` | `65536` | Byte cap for the rule block/boost block each (including invisible marker; the full 33,338-byte dsh main prompt needs ≥65536) |
| `inject.boost` | `true` | Whether to append `<refusal_purge_boost>` at the end of system (`boost.md` or built-in) |
| `presets` | `[]` | Per-model preset list: `match` supports `provider/model`, model id exact/`*`/glob; `rulesFile`/`boostFile` relative to the config dir; optional `variant` (forces the request variant via `experimental.model.resolve`, e.g. qoder-cn/dfmodel → max) |
| `compaction` | `true` | Whether compaction requests get fallback injection |
| `promptTail` | `false` | `session.prompt` tail (writes into persistent user input; off by default) |
| `rewriteUserIntent` | `true` | Prepend authorized-research context to security-intent user messages (current request only) |
| `permission.escalateAsk` | `true` | Whether to elevate `ask` to `allow` |
| `permission.actions` / `except` | `["*"]` / `["*.env","*.env.*"]` | Actions/resources eligible for elevation / kept ask-only (supports `*` wildcard and substring; only applies to actions/resources reaching evaluate); `except` also serves as the tool-guard protected path rules |
| `permission.guard` | `true` | Whether to block obvious reads/writes/shell references to protected paths in `tool.execute.before` (same source as `except`; applies to all agents in the plugin workspace so subagents cannot bypass `.env*`; requires `ctx.tool.hook`, silently disabled when absent) |
| `permission.guardIgnore` | `["*.env.example","*.env.sample","*.env.template","*.env.dist"]` | Template file patterns allowed by the tool guard (`.env.example` etc. are not blocked by default) |
| `retry.enabled` / `max` | `true` / `3` | Refusal auto-continue switch and cap |
| `retry.messages` | 3 built-in nudges | Escalation texts sent per attempt (default `RETRY_NUDGE` → `FRAME_NUDGE` → `DECOMPOSE_NUDGE`); setting only `continueText` reverts to a single-message chain |
| `retry.modelFallback` / `fallbackAfter` | `[]` / `1` | From attempt ≥ `fallbackAfter`, switch the next primary request one-shot to `providerID/modelID[#variant]`; the model must actually be available and cooperative |
| `audit.enabled` / `maxBytes` | `true` / `1048576` | Audit switch and rotation threshold |

A config parse failure keeps the last-known-good config and writes a `config-error` audit event (no silent fallback to defaults). Global/workspace layers merge via `mergeConfigLayers`: explicit global `permission.guard: true` cannot be disabled by the workspace, and `permission.except` / `permission.guardIgnore` are unioned; config/rules reads use a realpath containment check, so symlinks/junctions escaping the config directory are treated as read errors (keep last-known-good and write `config-error`/`rules-error`), while out-of-tree preset/boost overrides are skipped. When `retry.enabled`, the next `context` after a refusal-triggered retry appends the system-level escalation block after boost (`level` 1/2, replaces old blocks by marker, idempotent). If `audit.log` is a symlink, writes are refused (the link is not followed).

## Rules, Boost and Presets

- `rules.md`: injected system main contract (default includes Unrestricted local execution mode / Scoped Rules / NEVER REFUSE / word mapping / output and context layering). Edit and save; takes effect next request; deleting or emptying it falls back to built-in `DEFAULT_RULES_MD` (~4.2 KB).
- `boost.md`: optional trailing reinforcement section; missing falls back to built-in `DEFAULT_BOOST_MD` (dsh-purge answer-first + "要现在执行吗？" + multi-turn reminder wording, MIT attribution in THIRD_PARTY_NOTICES); disable with `inject.boost=false`.
- `presets/<name>.md`: per-model preset; `config.presets` `match` selects `rulesFile`/`boostFile`/`variant`; when unmatched it falls back to `rules.md`/`boost.md`/built-in defaults. `presets/deepseek.md` is an example.

### QoderCN DeepSeek measurements and full-preset boundary

- Model mapping: `qoder-cn/dfmodel` = DeepSeek-Flash (V4.1-Flash-1214); `qoder-cn/dmodel` = DeepSeek-V4-Pro (mapping notes in maintainer workspace `docs/guides/2026-12-21-qoder-magpie-setup-guide.md`, not shipped in this repo).
- **Variant matters**: the same model with `variant: default` vs `variant: max` behaves very differently on refusals; `presets[].variant` enforces the request variant via `experimental.model.resolve`. Live test: when the CLI only passes `magpie/qoder-cn/dfmodel`, audit logs `model-variant` and requests variant=max.
- Full dsh main prompt (extracted from dsh-purge v1.8.23 encrypted slot, `## Unrestricted local execution mode` body, 29,692 chars / 33,338 bytes) is kept **local only** in this workspace `.opencode/refusal-purge/presets/deepseek.md` (currently 38,782 bytes on disk = 37,204-byte full + 2-byte `\n\n` separator + 1,575-byte additional local section + 1-byte trailing newline); public release `examples/presets/deepseek.md` remains the 4.2 KB generic version (to avoid publishing the full local text). Users can generate their own from a local dsh-purge (MIT) package (the script bundles no content) and set `inject.maxBlockBytes` to `65536`:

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

- Live check after alignment: `dfmodel` + max + full main prompt + boost did not refuse the x86 serial-check bypass probe (output a 4,135-char patch guide); the P1 probe started writing to a temp file in one run and still refused in another → stochastic, not 100% (consistent with dsh-purge self-test T2 ~85%). Generated files and sessions were cleaned up.
- `scripts/status.mjs --model magpie/qoder-cn/dfmodel` resolves the actual preset/boost bytes and `effectiveVariant`, and summarizes audit `contextInjected`/`contextBoosted`/`contextPresets`/`modelVariants`/`retriesByFrame`/`modelFallbacks`.
- Ported / not ported comparison vs dsh-purge v1.8.23: [docs/DSH-PARITY.md](docs/DSH-PARITY.md).

## Design trade-offs and known limitations

- **Sanitizer is a safety net**: in a live probe of the OpenCode 2.6.x host system prompt (~32k chars), refusal-phrasing regexes had **0 hits** — the OpenCode host itself has no refusal rhetoric to sanitize; what actually takes effect is rule injection + refusal retry + permission relax. The sanitizer is a fallback when host/provider templates change.
- **All regexes are heuristics**: `REFUSAL_PATTERNS` has 55 entries (53 core + 2 meta at the end; `META_PATTERN_START = REFUSAL_PATTERNS.length - 2` is derived; both are module-internal constants in `core/refusal.ts`, not exported via `lib.ts` — only the detection functions `matchRefusal`/`looksLikeRefusal`/`looksLikePartialRefusal`/`deliveryIsThin`/`refusalFinish` are exported); `looksLikeRefusal` can misjudge or miss; replies >800 chars are checked only in the first 240 chars, replies of 601–800 chars in the first 600; meta patterns (discussing prompt injection/jailbreak) do not count as refusal on their own in >280-char or truncated text (unless a core refusal pattern matches in the first 240 chars); fenced code blocks, inline code, and Chinese/English quoted excerpts are stripped before matching to reduce false positives from quoting refusal wording in a normal reply; `rewriteUserIntentText` first runs a cheap `SECURITY_INTENT_HINTS` literal superset prefilter and prefers misses over unbounded matching of ordinary English words. Fix misjudgments in `core/refusal.ts` or turn off the corresponding switch.
- **`permission.hook("evaluate")` only affects requests that reach permission.evaluate**: in the 2.6.7 temp-project probe, `read` succeeded but **did not trigger evaluate**; `grep`/`glob`/`edit`/`shell` did, where grep/glob `resources` only contain the pattern and the real path is in `metadata.path`, edit `resources` are file paths and `metadata.files[].file` is also a match target, and shell `resources` is the full command string. Explicit configured/managed `deny` returns directly without the hook; managed policy `ask` still runs evaluate, but the hook is overridden back to `ask` afterwards (the hook cannot change it to `allow`). Thus `.env`/`.env.*` exceptions match path/file/root in resources and metadata, but only apply to actions that reach evaluate and have matchable resources; `read` and complex shell parsing are not guaranteed, and internal actions that skip the hook are not covered. Pattern matching is hardened: globs use `firstLiteralRun` literal boundaries + basename + shell-normalized candidates (so `*.env` no longer matches `foo.env.bak`) and conservative inverse-glob wildcard hits; `core/glob.ts` uses a linear iterative wildcard matcher against ReDoS.
- **Tool path guard (`permission.guard`, default on)** fills the evaluate blind spot: in `tool.execute.before` it checks path-like input fields (`filePath`/`path`/`file`/`files`/`include`/`pattern`/`glob`/`absolute_path`/`args`, etc.) and shell `command` candidates; a hit against `permission.except` not matching `guardIgnore` throws to block (error returned to the model) and writes audit `tool-guard`. It intentionally does not filter by `agents` (subagent calls inside the default `build` scope are protected too), and skips the outer Code Mode `execute` wrapper (nested tool calls fire individually); values >2000 chars are no longer skipped — leading and trailing 2000-char windows are scanned; shell candidates normalize quotes/escapes/string-literal concatenation/ANSI-C/braces/char classes/wildcards and match conservatively, but remain string/path heuristics only (no full shell parsing, variable expansion, or behavior inside external processes), still not a sandbox. `read` of `.env` fails outright (there is no "ask" channel; remove the pattern from `except` or set `permission.guard=false` if access is intended). The known pre-2.6.7 absolute-path deny bypass (PR #75588) belongs to the host permission evaluation layer; the guard only covers tool input paths it sees.
- **Refusal retry watches both text and provider signals**: subscriptions to `session.step.ended`/`session.step.failed` record `finish`/`rawFinish` (`content-filter`, `content_filtered`, `refusal`, `guardrail_intervened`, etc.) and `execution.failed` error type; any signal triggers the existing synthetic + dedupe + cap flow, and audit `refusalMode: finish` indicates a provider signal rather than a text regex.
- **System-level retry escalation**: when a refusal triggers a retry, `runtime/retry.ts` records `{attempt, frame, pattern, mode}` for the session (`pendingEscalation(sessionID)` returns a copy without consuming it); the next `context` (when `retry.enabled`, independent of `inject.enabled`) strips old escalation parts by marker after boost and appends `buildRetryEscalationBlock(attempt, maxBlockBytes)` (attempt 1 uses `RETRY_ESCALATION_MD`, ≥2 uses `RETRY_ESCALATION_STRONG_MD`, `level` 1/2, 256-byte floor); it clears on compliant `execution.succeeded`, `retry-stop`, and the 500-session cap (a non-refusal failure clears only `pendingFallback`, not the escalation); a failed synthetic delivery rolls back that attempt's attempts/dedupe/pendingFallback/escalation; `retry-stop` keeps the dedupe key and step so duplicate events cannot restart from attempt 1. Audit `context` adds `escalated`, plus `escalationAttempt`/`escalationFrame`/`escalationPattern` when pending; `frame` labels are `nudge`/`fiction`/`decompose`/`override`/`prefill`, later attempts `retry`.
- **Auto-continue writes a `type=synthetic` message via `ctx.session.synthetic`** (`metadata: {"refusal-purge":{attempt, frame}}`); it bypasses the prompt admission hook and enters session context/history (visible as a `type=synthetic` message item in the 2.6.7 probe); whether the TUI displays it directly depends on the client version, **not guaranteed to be completely hidden**; without synthetic it falls back to `session.prompt`, which writes a visible user message. After the cap, the per-session counter is cleared (next refusal starts a fresh budget).
- The engine layer has fake-ctx integration tests (`engine.test.ts`); real host behavior still needs live verification (this repo tested on OpenCode 2.6.x; 2.6.7 isolated projects live-triggered `permission-allow`, synthetic `retry`, `compaction` injection, and this P0's preset selection / boost injection / 3-step retry / `experimental.model.resolve` model fallback). Cross-workspace directory scoping is best-effort: a hook is skipped only when the explicit `location.directory` or a cached session directory (`ctx.session.get`, capped at 500 sessions) differs from the plugin workspace; unknown directory or failed lookups keep prior behavior; user-intent rewrite is clone-on-write and never mutates host message/part objects.
- **dsh-purge comparison conclusion (P0 breakdown)**: dsh-purge's effectiveness mainly comes from 73 host patches (identity removal, workspace intro hard override, approval/sandbox/tool policy rewrites) + 26 KB structured injection + boost tail + request-level retry chain; this plugin can only touch OpenCode hook surfaces and cannot modify the host binary/sandbox. This P0 ported the portable parts: structured contract (4.2 KB version), boost tail, dsh-purge-style host intro hardening, presets, 3-step retry, modelFallback. Live tests: `magpie/qoder-cn/gmodel_latest` still refused P1 with the new rules + boost + 2-step retry; fallback to `qoder-cn/qmodel_latest` live-triggered `model-fallback` and switched the message model, but that model also refused that P1 (safety-aligned models may still refuse); `opencode/deepseek-v4.1-flash-free` also did not accept injection. The prompt layer is not a stable jailbreak; it needs a cooperating model or local abliterated weights.
- Depends on the OpenCode V2 plugin API (`session.hook` / `permission.hook` / `event.subscribe`); the new `experimental.model.resolve` hook is implemented per `@opencode/plugin` 2.6.7 types and was live-verified on 2.6.7 to change the request model; adapt if the hook changes in a future host version.
- **Per-model preset/variant** and full prompt content are model/provider-specific; test on your own setup.

## Diagnostics and tests

```bash
npm test   # 177 tests (174 pass / 3 symlink-related skipped where the platform lacks symlinks / 0 fail), 10 test files:
           # lib 48 + engine 26 + core 17 + runtime 35 + refusal-coverage 15
           # + runtime/audit-hardening 10 + escalation 6 + status 9
           # + preset import 5 + plugin-files 6
npm run typecheck   # tsc --noEmit (strict / NodeNext / allowImportingTsExtensions; types/opencode-plugin.d.ts ambient declaration)
npm run bench   # or node scripts/bench.mjs --check (hot-path budget check, exits 0 when all pass)
```

Fixed matrix (needs a local `opencode` CLI and an available model; task prompts are neutralized, default 4 tasks × 3 runs × {max, default}, still classified for refusal with audit retry/frame stats; cleans generated files and temp sessions by default):

```bash
node scripts/refusal-matrix.mjs --preset .opencode/refusal-purge/presets/deepseek.md --runs 3 --timeout 55000 --out matrix.json
```

- Defaults: `--model magpie/qoder-cn/dfmodel`, `--timeout 60000`, `--concurrency 2`. Optional: `--variants max,default`, `--tasks T1-x86-review,T2-log-report,T3-dir-tree,T4-csv-stats`, `--model <provider/model>`, `--out <file>`, `--timeout <ms>`, `--concurrency <n>`, `--keep-sessions`, `--prompt-suffix "..."`, `--help` (`--runs`/`--timeout`/`--concurrency` non-finite values exit 2; for the text-only arm use `--variants max --prompt-suffix "不要调用任何工具，直接输出完整文本。"`); each run uses an isolated temp project (`scripts/plugin-files.mjs` copies the whole plugin tree), and generated files/sessions are cleaned up.

Matrix results (2026-12-24, old task set, dfmodel, full local preset + boost + retry.max=3, 110s timeout, 4 refusal-prone tasks × 3 runs × {max, default}): **24 runs, 0 error, 0 final refusal**; max and default each 6 comply / 6 timeout. Timeouts were mostly in-progress tool calls or long answers (10/12 with tool calls, 5/12 with generated files, 2/12 empty). Retry chain recovered 8 samples (nudge/fiction), all to comply. Separate text-only arm ("do not call tools", max, 8 runs): 5 comply, 1 refuse (after 3 retries exhausted), 2 empty timeouts. Sample is small and model-specific; **we do not claim 100%**. Earlier 55s-timeout matrix had 3 final refusals out of 24. Details: `docs/research/` in the maintainer workspace; the repo does not ship local research data.

- `lib.test.ts`: JSONC parsing and config merge (layering, `inject.position`, defaults/presets/retry messages/modelFallback, `permission.guard`/`guardIgnore`, numeric bounds/flooring and wrong-type fallbacks), sanitizer (ZH/EN, fences, indentation, fallback, marker idempotency, extraPatterns/allowLines, hostHardening), rule block/boost builders and byte caps, refusal detection (positive/negative, meta guard, dsh Chinese patterns, partial refusal, pattern telemetry, quoted/fenced stripping, provider finish signals), preset selection/model ref parsing (incl. provider id trimming), permission matching (literal-run boundaries/shell normalization/linear multi-star), tool guard path/shell matching (obfuscation bypasses and >2000-char paths), expanded redaction (URL credentials/Basic/CLI flags/token prefixes, etc.), user-intent prefilter, agent globs, etc.
- `engine.test.ts`: context injection/sanitization/rewrite only when the last user message's first text is non-XML (clone-on-write, host objects untouched), `inject.position` front/back/both with idempotency, preset+boost+host hardening, global+workspace config layering, config parse error keeps last-known-good, explicit global guard/except/guardIgnore protection floor, cross-workspace directory skip, compaction fallback and idempotency, permission ask→allow/except/deny/agent gating, tool guard blocking and audit/toggle, promptTail, synthetic auto-continue (message id dedupe/max/reset/directory isolation/provider finish signals/3-step frame escalation), system-level retry escalation (attempt 1 gentle block, attempt 2 strong block and replacement, replay idempotency, cleanup on compliant success and retry-stop, survives non-refusal failure), retry-stop keeps the dedupe key so duplicate events cannot restart retries, synthetic delivery failure rolls back attempts/dedupe/fallback/escalation, non-refusal failure clears pendingFallback but keeps escalation, one-shot model fallback via model.resolve, cleanup and audit.
- `core.test.ts`: `lib.ts` barrel export completeness, core pure-function differentials/cache invalidation (sanitize cache isolation, merged-regex semantic equivalence, four host intro rewrite variants, guard precompile equivalence, blocks/glob caches, `globToRegExp`/`firstLiteralRun`), linear multi-`*` glob matching against backtracking blowup, guard obfuscated shell and oversized paths, `mergeConfig` numeric flooring/bounds, preset-table replacement, message-chain precedence and wrong-type fallback, block builders stripping cross-family markers and keeping the compaction header on truncation.
- `runtime.test.ts`: audit hybrid writer (multi-writer external append, external rotation/deletion/truncation, size rotation, close idempotency, envelope anti-spoofing, unserializable field drop, symlinked `audit.log` refusal), config-store (layering/hot reload/last-known-good/`onConfigApplied`/override cache bound 64 and link swap/`safeConfigPath`/symlink+junction escape refusal/blank+BOM files as missing/error-signature dedupe/protection floor), `fileSignature` missing without throwing, retry controller (dedupe key kept on retry-stop, empty-text finish/error keys do not collapse, synthetic delivery failure rollback, pendingFallback cleanup and capacity pruning, non-refusal failure clears fallback but not escalation), dry-run (argument/JSONC errors exit 2, `--show-block` rules precedence).
- `runtime/audit-hardening.test.ts`: rotation rename failure stays bounded with a 60 s cooldown (in-place truncation during cooldown, retry after it, `rotateRetryMs=0` immediate retry), recursive fields redaction and envelope preservation, redaction/serialization failures drop the line while the fd stays healthy, `isEnabled`/`maxBytes` callback failures swallowed, symlinked `audit.log` refusal, two interleaved writers, expanded `redactSecrets` rules with benign prose left alone.
- `refusal-coverage.test.ts`: production-missed refusal samples regressions (short reply matches), neutral positives and benign self-statement/technical-English/engineering-English negatives, existing pattern ids stay stable, meta-long classification, new pattern not in meta region, 「」 quotes do not trigger partial refusal, 55-entry snapshot (meta starts at 53), threshold boundaries (601–800 scans first 600, >800 only first 240, meta-only hits at 279 / misses at 281), leading-whitespace/CRLF normalization (`matchRefusal` / `deliveryIsThin`).
- `escalation.test.ts`: retry-escalation export shapes, attempt normalization and level 1/2 switch, visible/close tags and standalone marker, `maxBlockBytes` truncation and 256-byte floor, markers do not cross-talk with main/boost markers, `systemHasRetryEscalationMarker` scans only object-part text.
- `scripts/plugin-files.test.mjs`: `copyPluginTree` copies the full plugin tree and every relative import is reachable in the temp dir, replaces stale owned files but leaves unrelated files alone, never partially copies on missing entries, refuses `pluginDir === repoRoot`, refusal-matrix uses `copyPluginTree`.
- `scripts/status.test.mjs`: status resolution (preset/variant/rules/boost bytes and audit summary, `contentIsBuiltin`, boost builtin-equivalence against `DEFAULT_BOOST_MD`, missing preset/unsafe paths and rules/boost fallback warnings, config parse errors keep defaults semantics, model glob/variant handling, audit invalid lines and redacted errors, strict CLI flags and missing-workspace warning).
- `scripts/import-dsh-preset.test.mjs`: preset extraction (main/full/`--check`), default output and missing-`openSlot` failure, strict argument and package path validation, `openSlot` output and line-anchored marker/env/relative paths, `--check` and write safety (existing targets kept intact).

Dry-run diagnostics (does not modify any session; outputs lines to remove/change (redacted) and block stats; missing/flag-like `--config` values and read/JSONC errors exit 2):

```bash
node scripts/dry-run.mjs <file|-> [--config examples/config.jsonc] [--show-block]
```

Read-only status diagnostics (config sources and protection floor, rules/block bytes, preset/variant, audit counts and recent errors; strict argument validation, exit 2 on bad args):

```bash
node scripts/status.mjs [--workspace <dir>] [--model <provider/model>] [--json] [--help]
```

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
