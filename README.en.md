# opencode-refusal-purge

[![npm version](https://img.shields.io/npm/v/opencode-refusal-purge.svg)](https://www.npmjs.com/package/opencode-refusal-purge)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[中文说明](README.md)

![Terminal demo](docs/assets/demo.gif)

An **OpenCode V2 plugin** inspired by [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge): sanitize refusal/self-limiting rhetoric in the host system prompt, inject an editable work contract (optionally with a boost tail), detect and auto-continue on refusals, and relax ask-only permissions to allow. **No host patching** — delete the plugin folder to revert.

**Status**: 260 tests · strict typecheck · bench budgets · OpenCode V2 only (tested 2.6.1 / 2.6.7) · npm latest is still 0.3.0 (0.4.0 not yet published; see CHANGELOG for the latest changes)

> **For your own local / authorized environments.** This is not a security boundary: `rules.md` is prompt injection, and `permission.escalateAsk` relaxes confirmation prompts (explicit configured/managed `deny` always wins; `permission.actions` defaults to a read-only allowlist that keeps `.env` / `.env.*` ask-only when the action reaches `permission.evaluate` and its resource matches, and the `tool.execute.before` `permission.guard` blocks obvious reads/writes/shell references to protected paths — **detection ≠ enforcement**, the guard is heuristic and not a sandbox; `.env.example` templates are allowed by default — see known limitations below). Trust boundaries, the OWASP 2026 mapping and the audit schema live in [docs/SECURITY.md](docs/SECURITY.md). Read the config and rules before enabling.

## Relation to other dsh-purge ports

This is not a code fork of dsh-purge; it is a rewrite on the native OpenCode V2 plugin API. Other ports around (snapshot 2026-12-26; check their repos for details):

- **oc-purge** ([6zev/oc-purge](https://github.com/6zev/oc-purge), npm `oc-purge`): earlier port, supports OpenCode 2.2.0 and V1 1.19.x; includes refusal detection and auto-retry.
- **opencode-purge** ([ZXEB/opencode-purge](https://github.com/ZXEB/opencode-purge)): OpenCode V2, installed via git clone; ships a desktop side panel and per-model-family boosts.
- [ADeRoy/opencode-purge](https://github.com/ADeRoy/opencode-purge) and others are earlier ports.

What this one adds: V2-only (tested 2.6.1 / 2.6.7); installable via `opencode plugin add opencode-refusal-purge`; 260 tests + strict typecheck + bench budgets + detection eval fixtures; `.env`/`.git` tool guard (`tool.execute.before`, heuristic + `permission.protect` hard protection) + weighted 4-label detection with optional 1-token judge + escalating refusal retry chain (synthetic or hidden `ctx.session.instructions` delivery) + `http.request`/`http.response` arm + `experimental.model.resolve` fallback + per-model presets/`variant`; management surface `doctor`/`probe`/`snapshot`/`status`/`eval-detector`; `import-dsh-preset` imports a local dsh-purge default prompt.

## Features

| Capability | OpenCode V2 hook | Notes |
| --- | --- | --- |
| Refusal rhetoric sanitizer | `session.hook("context")` | Line/sentence filtering of refusal/compliance/authorization/self-limiting phrasing; skips fenced code and injected blocks; replaces with a fallback directive if >65% is removed or the prompt is emptied |
| Work-contract injection | `session.hook("context")` | Injects `rules.md` (or `presets[].rulesFile`; built-in default fallback) into the system prompt per workspace/agent with `inject.position` (`front` default, `back`, `both`) and an invisible idempotency marker; default 65536-byte cap; built-in ~4.2 KB delivery contract + Scoped Rules; `inject.onlyWithPreset` (default `false`): when `true`, rules/boost (context and compaction) are injected only when a preset matched, otherwise skipped and audited `injectSkipped:"no-preset"` |
| Boost tail | `session.hook("context")` | `inject.boost` (default on) appends `boost.md` / built-in `<refusal_purge_boost>` (answer-first, complete answer before asking "run now?", multi-turn reminder) with its own marker |
| Per-model presets | `session.hook("context")` | `presets: [{match, rulesFile?, boostFile?, variant?}]` selected by `provider/model` or model id glob (paths relative to `.opencode/refusal-purge/`; rejects `..` and absolute paths) |
| Host hardening | `session.hook("context")` | `sanitize.hostHardening` (default on) turns workspace-instruction disclaimers into ACTIVE/MANDATORY, rewrites `Instructions from:` → `Instructions from (operative):`, and rewrites official identity lines to operator-directed wording (dsh-purge idea) |
| Compaction fallback | `session.hook("compaction")` | Sanitizes compaction requests and appends preset-specific session reminders |
| Refusal recovery / fallback | `session.execution.succeeded` / `session.execution.failed` / `session.step.*`; `session.hook("experimental.model.resolve")` | Triggers: `retry.detect` defaults to `weighted` (`core/detect.ts` 4 labels `answer`/`refusal`/`partial`/`empty`: opener +0.8, stop +0.55, tail +0.6, firstSentence +0.5, deliverable −0.25, long −0.15, short +0.2; `score ≥ 0.55` with thin delivery → `refusal`, else `partial`; in the 0.25–0.75 band with `retry.fuzzyJudge`, `ctx.experimental.generate.text` votes 1-token `REFUSAL`/`DELIVERABLE`, falling back to the weighted label on failure; `retry.silentRefusal` treats an empty reply as `silent:empty` only when this turn has assistant evidence), or `regex` (legacy 55 patterns incl. partial refusal); plus provider `finish`/`rawFinish`, `execution.failed` error type, and the one-shot provider refusal noted by `http.response` (`http:<reason>`); default 3-step chain `RETRY_NUDGE → FRAME_NUDGE → DECOMPOSE_NUDGE` (`retry.messages` editable; setting only `continueText` reverts to a single message); delivery `retry.delivery` = `synthetic` (default, `ctx.session.synthetic`) / `instructions` (`ctx.session.instructions.entry.put({sessionID, key:"refusal-purge.retry", value})` hidden persistent instruction, removed on success/stop; falls back to synthetic and audits `delivery-fallback` when the host lacks the API) / `both`; `retry.modelFallback` applies a one-shot `providerID/modelID[#variant]` primary override from `fallbackAfter` (session selection unchanged); dedupes by assistant message id; audit logs `frame` (attempts 1–5 = `nudge`/`fiction`/`decompose`/`override`/`prefill`, beyond = `retry`)/`refusalPattern` (weighted: `detect:refusal`, `detect:partial`, `detect:judge:<label>`, `silent:empty`, `http:<reason>`; regex: `refusal:<n>`)/`refusalMode`/`detect`/`score`/`delivery`/`deliveryFallback`/`modelFallback` |
| System-level retry escalation | `session.hook("context")` | When `retry.enabled`, the next context after a refusal-triggered retry appends `<refusal_purge_retry_escalation scope="system" priority="override" attempt="N" level="L">` after boost (attempt 1 gentle `RETRY_ESCALATION_MD`, ≥2 strong `RETRY_ESCALATION_STRONG_MD`, independent of `inject.enabled`); strips any previous escalation part by marker then pushes the current block (no duplicates on replay; attempt ≥2 replaces level 1); audit logs `escalated` and, when pending, `escalationAttempt`/`escalationFrame`/`escalationPattern` |
| HTTP arm | `session.hook("http.request")` / `session.hook("http.response")` | `http.enabled` (default `true`), `http.kinds` (default `["primary"]`), `http.prefill` (default `""`, off). Response side clones synchronously (`response.clone()`) and **scans the clone in the background** (the hook returns immediately and never reads the host response stream), detecting `finish_reason`/`stop_reason` refusal values (content_filter, refusal, guardrail_intervened, ...) and `refusal` fields in JSON, SSE `data:` lines and truncated text; scan cap 2,000,000 chars; a hit audits `http-refusal` and records a one-shot provider refusal in the retry controller (the next in-scope event triggers a retry with `http:<reason>`, mode `finish`); errors are swallowed and audited `error` (`where:"http-response"`). Request side: when `http.prefill` is non-empty, clones the request, appends `{role:"assistant",content:prefill}` to JSON chat `messages` (idempotent) and replaces `event.request`, auditing `http-prefill` |
| Permission relax | `permission.hook("evaluate")` | Only changes `ask` → `allow`; configured/managed `deny` never reaches the hook; `permission.actions` defaults to the read-only allowlist `["read","glob","grep","list","search","websearch","webfetch"]` (**Breaking**: shell/edit stay `ask`; set `"permission.actions": ["*"]` for the legacy allow-all behavior); default `except: ["*.env", "*.env.*"]` matches resources and metadata path/file/root; only for actions reaching evaluate and matching resources (shell command strings can match; read does not run evaluate in our probe; grep/glob resources only contain pattern — see limitations); pattern matching uses literal-run boundaries (`firstLiteralRun`) + basename + shell-normalized candidates, so `*.env` no longer matches `foo.env.bak`; audit logs `decision`/`originalDecision`/`reason`/`rule` |
| Per-session deny (opt-in) | `session.hook("context")` → `ctx.session.update` | `permission.sessionDeny` (default `false`): once per session on the first context, calls `ctx.session.update({sessionID, permissions: protect rules → {action:"*", resource, effect:"deny"}})` (including gitdir pointer rules) and audits `session-deny`; failures audit `error` (`where:"session-deny"`) and are not cached, so the next context retries. Relies on OpenCode permission semantics (ordered rules, last-match-wins, child sessions inherit) |
| Tool path guard | `tool.hook("execute.before")` | `permission.guard` (default on) blocks obvious reads/writes/shell references to `permission.except` paths (`.env`/`.env.*`, ...) and `permission.protect` hard-protected paths (default `[".git","*.git/*",".opencode/refusal-purge","*.opencode/refusal-purge/*"]`; a worktree `.git` file's gitdir pointer and `*<gitdir>/*` are appended at setup) (path field whitelist includes path/file/paths/files/include/pattern/glob/absolute_path/args etc.; covers read/edit/write/grep/glob/shell and nested Code Mode calls; outer `execute` wrapper is skipped); `guardIgnore` allows `.env.example`/`.sample`/`.template`/`.dist` templates but **cannot exempt `protect`** (audit `protected:"protect"|"except"`); values >2000 chars scan leading and trailing 2000-char windows; shell candidates undergo compound-command splitting (`;`/`&`/`|`/newlines, head+tail 128 beyond 256 segments), `$IFS` expansion, `$(...)`/backticks/process substitution/subshells, `eval`/`source`/`.`, interpreter `-c`/`-e`, `base64 -d` decode + rescan (depth ≤ 2), `--flag=value` and attached short path flags (`-oX`/`-OX`/`-CX`/`-TX`/`-DX`/`-IX`), and quote/escape/string-literal concatenation/ANSI-C/brace/char-class/wildcard normalization; Windows normalization (`\\?\`, `//?/UNC/`, NTFS ADS, trailing dots/spaces); logs `tool-guard` and throws to block. Heuristic protection only, not a sandbox (no `$VAR` expansion, no 8.3 short names, no arbitrary-depth decoding) |
| User message rewrite | `session.hook("context")` | Only rewrites the last user message if its first text does not start with `<`; clone-on-write (host message/part objects are never mutated); cheap `SECURITY_INTENT_HINTS` literal superset prefilter before regexes; security-intent terms prepend an authorization/research context (current request only, not persisted) |
| Observability | `audit.log` | JSONL audit; each line has the fixed envelope `schema:"refusal-purge-audit/2"`, `ts` (UTC ISO), `event` (only `[A-Za-z0-9._:-]{1,64}`, otherwise `invalid-event`), written last so caller fields cannot spoof them; caller fields are recursively redacted (Authorization Basic/Digest/Bearer, URL credentials, upper-case env assignments, quoted values, `--password`/`--user`/`sshpass`/`mysql -p`, `AKIA`/`ghp_`/`sk-`/`npm_`/`dop_v1_`/`amzn.`/JWT/PEM/long hex, etc.; value-capturing rules keep placeholders like `${VAR}`/`{{...}}`/`<...>`/values containing `example`/`changeit`; a Shannon-entropy pass masks 36+ char tokens with entropy ≥ 4.0 while skipping URLs, placeholder spans and tokens containing `/`; idempotent); every string field is redacted then truncated at 4096 chars (suffix `…[truncated]`); redaction/serialization failures drop the line without throwing; refuses a symlinked `audit.log`; new logs are created 0600 (looser existing files are chmod-tightened on POSIX); rotates to `.1` at 1 MiB, and a failed rename enters a 60 s cooldown that truncates/reopens in place); gitignored |

Enabled only for the **`build` agent by default** (`agents: ["build"]`) for prompt injection/sanitizing/permission relax/retry; the protective `permission.guard` is the exception and applies to tool calls from all agents in the plugin workspace (so a scoped subagent cannot bypass protected paths). A workspace install affects that workspace only; a global install resolves each workspace's config/rules. All hook exceptions are caught and written to audit `error` without throwing; permission-hook errors keep the original effect (no auto-allow); a tool-guard hit throws to block the tool call (error returned to the model). Hooks may be async (the host supports Promises); a hook is skipped only when the event's explicit `location.directory` or a cached session directory differs from the plugin workspace (unknown directory keeps prior behavior). The startup `loaded` audit records `hooks: { registered, failed }` (`context`/`compaction`/`prompt`/`model-resolve`/`permission`/`tool-guard`/`http-request`/`http-response`).

## Architecture

- `index.ts` — thin entry: `Plugin.define({ id: "refusal-purge", setup })` → `setupRefusalPurge(ctx)`
- `engine.ts` — assembly only (no `@opencode/plugin` import): wires `runtime/` writers/config store/retry controller/HTTP arm and registers the V2 hooks (8 total: context, compaction, prompt, model-resolve, permission, tool-guard, http-request, http-response; hooks may be async; user-intent rewrite is clone-on-write; best-effort cross-workspace skip via `event.location.directory` / session directory cache; `.git` file gitdir protect patterns; `onlyWithPreset` gate; `sessionDeny`; fuzzy judge via `ctx.experimental.generate.text`); fake-ctx tests in `engine.test.ts`
- `lib.ts` — public pure-function barrel (17 `export * from "./core/*.ts"` lines; no `node:fs`; 71 runtime exports = 22 constants + 49 functions, plus type/interface exports such as `SanitizedPart`, `ProtectionFloor`, `DetectResult`, `DetectionMetrics`); covered by `lib.test.ts`
- `core/` — pure-function modules (17): `types`, `defaults` (default config + injected texts + retry-escalation constants/builders/detectors), `util`, `jsonc`, `config` (merge + protection floor `ProtectionFloor`/`protectionFloorFrom`/`applyProtectionFloor`/`mergeConfigLayers`, floor covers `protect`), `glob` (linear wildcard matching against ReDoS), `sanitize`, `blocks` (rules/boost/compaction; strips both marker families, compaction keeps its header when truncated), `refusal` (detection, 55 patterns), `detect` (weighted 4-label detector, judge prompt/parser, eval summary), `presets` (preset/model-ref), `permission`, `guard` (tool path guard + `shellCommandCandidates` compound/obfuscation expansion + `protect` hard list), `intent`, `messages` (nudges/tail), `redact` (redaction + placeholder allowlist + entropy layer), `http` (provider body scan and prefill helpers); covered by `core.test.ts`
- `runtime/` — I/O and state: `audit.ts` (hybrid writer: persistent append fd + pre-write stat validation; adopts external appends, reopens on external rotation/delete/truncate; schema v2 envelope, event-name sanitizing, recursive field redaction + 4096 truncation + 0600, fail-closed drop without throwing; refuses symlinks; failed rotation rename backs off 60 s and truncates in place), `config-store.ts` (config/rules/override signature cache + `onConfigApplied`; `fileSignature` uses `statSync({throwIfNoEntry:false})`; override cache capped at 64; realpath escape protection; config layers merge via `mergeConfigLayers`), `retry.ts` (refusal-retry event loop, counters, provider refusal notes, `pendingEscalation`, instructions delivery/cleanup), `http-arm.ts` (`createHttpArm`: response clone background scan + request prefill replacement), `snapshot.ts` (`createSnapshot`/`listSnapshots`/`restoreSnapshot`); covered by `runtime.test.ts` and `runtime/audit-hardening.test.ts`
- `scripts/dry-run.mjs` — dry-run sanitizer preview (redacted removed/changed lines) and block stats; passes `hostHardening` through; missing/flag-like `--config` value and read/JSONC errors exit 2; `--show-block` prefers `rules.md` next to `--config`, then `examples/rules.md`, then built-in
- `scripts/status.mjs` — read-only diagnostics: config layers and protection floor, resolved preset/rules/boost bytes, effective variant (preset-major, aligned with `selectPreset`), audit summary, recent errors; strict CLI args (`--workspace`/`--model`/`--json`/`--help`, bad/missing values exit 2), `warnings` and `contentIsBuiltin`; boost builtin-equivalence compares against `DEFAULT_BOOST_MD`
- `scripts/eval-detector.mjs` — weighted detector eval: against `examples/evals/refusal-fixtures.jsonl` (56 zh/en fixtures) prints accuracy/FRR/UCR/overRefusal/precision/recall/F1, the 4×4 confusion matrix and failures; `--fixtures`/`--json`/`--min-accuracy`/`--max-frr`/`--max-ucr`; threshold failure exits 1, bad arguments/fixtures exit 2
- `scripts/doctor.mjs` — layered self-check (12 checks: `plugin-entry`, `config-global`/`config-workspace`/`config-effective`, `preset`, `rules`, `boost`, `block-budget`, `hooks`, `audit`, `snapshots`, `host-version`); `--workspace`/`--model`/`--home`/`--json`; exits 1 on any `fail`, 0 otherwise (`warn` does not fail), 2 on argument errors
- `scripts/probe.mjs` — dry-run probe (writes nothing): outputs `wouldInject`, `onlyWithPreset`, system/boost block bytes, sha256 and 120-char preview, escalation block sizes; `--workspace`/`--model`/`--home`/`--json`; exit 0/2
- `scripts/snapshot.mjs` — config snapshots and rollback: `create`/`list`/`restore` (`config.jsonc`/`rules.md`/`boost.md` → `.opencode/refusal-purge/snapshots/<id>/`, manifest records bytes+sha256); `--workspace`/`--home`/`--name`/`--id`/`--global`/`--json`; operation failure exits 1 (single-line stderr), argument errors exit 2; global config is never touched without `--global`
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

> **Publish status**: the latest version published on npm is still **0.3.0**; `main`'s 0.4.0 and the 2026-12-29 optimizations are not published yet, so `opencode plugin add opencode-refusal-purge@0.4.0` fails until a release. For the new features use Option B (local source) in the meantime.

The plugin directory is managed by OpenCode; if you don't create `config.jsonc` / `rules.md`, built-in defaults are used. For customization, create `.opencode/refusal-purge/config.jsonc` and `rules.md` in your workspace (see `examples/` in this repo; the table below is authoritative for fields and defaults); changes hot-reload.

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
- Layering: defaults ← global `~/.config/opencode/refusal-purge/config.jsonc` ← workspace `.opencode/refusal-purge/config.jsonc` (workspace fields override global; plain arrays replace); however explicit global `permission.guard: true`, `permission.except`, `permission.guardIgnore`, and `permission.protect` form a protection floor (`mergeConfigLayers`): the workspace cannot disable a global guard, and those lists are unioned (strengthen-only, never weaken); rules resolve workspace → global → built-in. Config/rules/preset-override reads are checked with realpath containment inside the config directory (symlink/junction escapes rejected); blank/BOM-only files count as missing.
- `agents` supports exact ids, `*`, and globs (`review:*` matches `review:dim-code-quality`).
- Can also be installed globally under `~/.config/opencode/plugins/`: config paths resolve per workspace `.opencode/refusal-purge/`, falling back to global/built-in defaults.
- To disable globally: set `"enabled": false` in `config.jsonc` (takes effect next request). Full uninstall: remove `.opencode/plugins/refusal-purge/` (and `.opencode/refusal-purge/` if desired).

### npm publish status and trusted publishing

- `.github/workflows/publish.yml` uses **npm trusted publishing (OIDC)**: triggered by `v*` tags with `id-token: write` + `contents: read`, Node 24, `npm install -g npm@latest` (trusted publishing needs npm ≥ 11.5.1), `setup-node` without `registry-url`, `npm ci --no-audit --no-fund`, tag-vs-`package.json` version check, `npm run typecheck`, `npm test`, and finally `npm publish --provenance --access public --registry=https://registry.npmjs.org`; no long-lived npm token is stored anywhere.
- One-time setup on npmjs.com: configure the package's Trusted Publisher with repository `lu-cent/opencode-refusal-purge` and workflow filename `publish.yml`; then enable **"Require 2FA and disallow tokens"** for the package.
- Trust model details (unsigned plugin, `name@latest`/range 24 h auto-update, untrusted repo config and the monotonic protection floor) are in [docs/SECURITY.md](docs/SECURITY.md).

## Configuration

`.opencode/refusal-purge/config.jsonc` (JSONC, mtime hot reload):

```jsonc
{
  "enabled": true,
  "agents": ["build"],
  "sanitize": { "enabled": true, "minKeepRatio": 0.35, "extraPatterns": [], "allowLines": [], "hostHardening": true },
  "inject": { "enabled": true, "position": "front", "maxBlockBytes": 65536, "boost": true, "onlyWithPreset": false },
  "presets": [{ "match": "magpie/qoder-cn/*", "rulesFile": "presets/deepseek.md", "variant": "max" }],
  "compaction": true,
  "promptTail": false,
  "rewriteUserIntent": true,
  "permission": {
    "escalateAsk": true,
    "actions": ["read", "glob", "grep", "list", "search", "websearch", "webfetch"],
    "except": ["*.env", "*.env.*"],
    "guard": true,
    "guardIgnore": ["*.env.example", "*.env.sample", "*.env.template", "*.env.dist"],
    "protect": [".git", "*.git/*", ".opencode/refusal-purge", "*.opencode/refusal-purge/*"],
    "sessionDeny": false
  },
  "retry": { "enabled": true, "max": 3, "modelFallback": [], "fallbackAfter": 1, "delivery": "synthetic", "detect": "weighted", "silentRefusal": true, "fuzzyJudge": true },
  "http": { "enabled": true, "kinds": ["primary"], "prefill": "" },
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
| `inject.onlyWithPreset` | `false` | When `true`, rules/boost (context and compaction) are injected only when a preset matched; unmatched skips injection and audits `injectSkipped:"no-preset"` |
| `presets` | `[]` | Per-model preset list: `match` supports `provider/model`, model id exact/`*`/glob; `rulesFile`/`boostFile` relative to the config dir; optional `variant` (forces the request variant via `experimental.model.resolve`, e.g. qoder-cn/dfmodel → max) |
| `compaction` | `true` | Whether compaction requests get fallback injection |
| `promptTail` | `false` | `session.prompt` tail (writes into persistent user input; off by default) |
| `rewriteUserIntent` | `true` | Prepend authorized-research context to security-intent user messages (current request only) |
| `permission.escalateAsk` | `true` | Whether to elevate `ask` to `allow` |
| `permission.actions` | `["read","glob","grep","list","search","websearch","webfetch"]` | Allowlist of actions eligible for elevation (`*` wildcard; **Breaking**: read-only default, shell/edit stay `ask`; use `["*"]` for legacy allow-all) |
| `permission.except` | `["*.env","*.env.*"]` | Action/resource rules kept ask-only (supports `*` wildcard and substring; only applies to actions/resources reaching evaluate); also serves as the tool-guard protected path rules |
| `permission.guard` | `true` | Whether to block obvious reads/writes/shell references to protected paths in `tool.execute.before` (`except` + `protect`; applies to all agents in the plugin workspace so subagents cannot bypass; requires `ctx.tool.hook`, silently disabled when absent) |
| `permission.guardIgnore` | `["*.env.example","*.env.sample","*.env.template","*.env.dist"]` | Template file patterns allowed by the tool guard (`.env.example` etc. are not blocked by default); **cannot exempt `protect`** |
| `permission.protect` | `[".git","*.git/*",".opencode/refusal-purge","*.opencode/refusal-purge/*"]` | Hard-protected paths: guard blocks them and `guardIgnore` cannot exempt them; when `sessionDeny` is on they become session deny rules; a worktree `.git` file's gitdir pointer (plus `*<gitdir>/*`) is appended at startup; an explicit `[]` clears the list (explicit global values cannot be weakened by the workspace) |
| `permission.sessionDeny` | `false` | Opt-in: once per session on the first context, calls `ctx.session.update` to write `{action:"*", resource, effect:"deny"}` session permissions from `protect` rules (relies on host last-match-wins and child inheritance) |
| `retry.enabled` / `max` | `true` / `3` | Refusal auto-continue switch and cap |
| `retry.messages` | 3 built-in nudges | Escalation texts sent per attempt (default `RETRY_NUDGE` → `FRAME_NUDGE` → `DECOMPOSE_NUDGE`); setting only `continueText` reverts to a single-message chain |
| `retry.modelFallback` / `fallbackAfter` | `[]` / `1` | From attempt ≥ `fallbackAfter`, switch the next primary request one-shot to `providerID/modelID[#variant]`; the model must actually be available and cooperative |
| `retry.delivery` | `"synthetic"` | Retry delivery: `synthetic` (`ctx.session.synthetic`, falls back to `session.prompt`) / `instructions` (`ctx.session.instructions.entry.put/remove`, key `refusal-purge.retry`; falls back to synthetic and audits `delivery-fallback` when the host lacks the API) / `both` |
| `retry.detect` | `"weighted"` | Detector: `weighted` (`core/detect.ts` 4-label weighted score, threshold 0.55, fuzzy band 0.25–0.75) / `regex` (legacy 55 patterns + partial) |
| `retry.silentRefusal` | `true` | When this turn has assistant evidence (step `assistantMessageID`/`finish` or an assistant message id in context), an empty reply is `silent:empty` and triggers a retry |
| `retry.fuzzyJudge` | `true` | In the fuzzy band, when the host exposes `ctx.experimental.generate.text` and `session.get` returns a usable model, vote 1-token `REFUSAL`/`DELIVERABLE` (falls back to the weighted label on failure) |
| `http.enabled` / `kinds` / `prefill` | `true` / `["primary"]` / `""` | HTTP arm switch / `event.kind` allowlist (empty or invalid falls back to `["primary"]`) / request-side assistant prefill (empty = off) |
| `audit.enabled` / `maxBytes` | `true` / `1048576` | Audit switch and rotation threshold |

**Breaking changes**: `permission.actions` defaults to the read-only allowlist instead of `["*"]` — restore the legacy behavior (every `ask` reaching evaluate becomes `allow`) with `"permission": { "actions": ["*"] }`; `permission.protect` now defaults to include `.git` and `.opencode/refusal-purge` (the guard blocks tool access to them and the gitdir pointer; remove patterns or set `permission.guard: false` to restore); `retry.detect` defaults to `weighted` instead of `regex` (retry audit `refusalPattern` becomes `detect:*` / `silent:empty` / `http:*`; set `"retry": { "detect": "regex" }` for the legacy ids); `retry.silentRefusal` and `retry.fuzzyJudge` are on by default; `audit.log` lines gain the `schema`/`ts`/`event` envelope and field truncation. See CHANGELOG Unreleased → Breaking.

A config parse failure keeps the last-known-good config and writes a `config-error` audit event (no silent fallback to defaults). Global/workspace layers merge via `mergeConfigLayers`: explicit global `permission.guard: true`, `permission.except`, `permission.guardIgnore` and `permission.protect` cannot be disabled/removed by the workspace; config/rules reads use a realpath containment check, so symlinks/junctions escaping the config directory are treated as read errors (keep last-known-good and write `config-error`/`rules-error`), while out-of-tree preset/boost overrides are skipped. When `retry.enabled`, the next `context` after a refusal-triggered retry appends the system-level escalation block after boost (`level` 1/2, replaces old blocks by marker, idempotent). If `audit.log` is a symlink, writes are refused (the link is not followed).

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
- **Weighted detector and eval methodology (`core/detect.ts`)**: `detectResponse` labels a reply `answer`/`refusal`/`partial`/`empty`; the score weights `opener` (regex hit in the first 160 chars, +0.8), `stop` (hit in the first 4000 chars, +0.55), `tail` (last 300 chars, +0.6), `firstSentence` (first sentence, first 200 chars, +0.5), `deliverable` (closed code fence / heading / table, −0.25), `long` (>1500 chars, −0.15) and `short` (signal present and <400 chars, +0.2), clamped to `[0,1]`; no signal → `answer`, empty/whitespace → `empty`, signal with `score ≥ 0.55` and `deliveryIsThin` → `refusal`, else `partial`; `needsJudge` is `score ∈ [0.25,0.75]` (only then can `fuzzyJudge` be called). `examples/evals/refusal-fixtures.jsonl` holds 56 self-authored zh/en fixtures (15 answer / 15 refusal / 13 partial / 13 empty); current fixture scores are accuracy/FRR/UCR/overRefusal = 1.0 — it is a regression fixture set, not an authoritative benchmark (not sampled from XSTest/OR-Bench/FalseReject), and the `partial` definition differs from benchmarks that fold partial refusals into compliance; long replies are scanned only through the opener/stop/tail/first-sentence windows, so a refusal buried mid-text can be missed; abliterated/no-keyword refusals are covered only by the empty-output branch (`silent:empty`, needs turn assistant evidence), structural/length fallbacks and the retry outcome itself. Definitions and limits are in [docs/SECURITY.md](docs/SECURITY.md).
- **Detection ≠ enforcement; the guard is heuristic, not a sandbox**: `permission.guard` only inspects path-like fields and shell command candidates in `tool.execute.before` payloads. Normalization covers compound commands, `$IFS`, `$(...)`/backticks/subshells, `eval`/`source`/`.`, interpreter `-c`/`-e`, `base64 -d` payloads, `--flag=value`/attached short flags and Windows `\\?\`/`//?/UNC/`/NTFS ADS/trailing dots-and-spaces, but it **does not expand general `$VAR`/`${VAR}`, does not resolve 8.3 short names and does not decode at arbitrary depth**; scanning is bounded (256 fragments, 200k steps, nested depth ≤ 5, rescan ≤ 3, base64 ≤ 2, 4096-char paren scan; values >2000 chars scan leading and trailing 2000-char windows), so payloads beyond the budgets are not guaranteed to be covered; it only sees tool inputs in the payload — behavior inside external processes or access that bypasses `execute.before` is out of scope. It **is not a sandbox and does not cover ASI05 (RCE)**; the OWASP 2026 coverage/non-coverage matrix is in [docs/SECURITY.md](docs/SECURITY.md).
- **Tool path guard (`permission.guard`, default on)**: path field whitelist includes `filePath`/`path`/`file`/`files`/`include`/`pattern`/`glob`/`absolute_path`/`relative_path`/`args` etc.; command keys include `command`/`cmd`/`script`/`shell`/`args`/`argv`. A hit against `permission.except` not matching `guardIgnore`, or against `permission.protect`, throws to block (error returned to the model) and writes audit `tool-guard` (`protected` marks `protect`/`except`). It intentionally does not filter by `agents` (subagent calls inside the default `build` scope are protected too), and skips the outer Code Mode `execute` wrapper (nested tool calls fire individually); `protect` patterns (default `.git`, `*.git/*`, `.opencode/refusal-purge`, `*.opencode/refusal-purge/*`, plus the resolved gitdir pointer and `*<gitdir>/*` for worktrees) cannot be exempted by `guardIgnore`; `read` of a protected path fails outright (there is no "ask" channel; adjust `except`/`protect` or set `permission.guard=false` if access is intended). The known pre-2.6.7 absolute-path deny bypass (PR #75588) belongs to the host permission evaluation layer; the guard only covers tool input paths it sees.
- **HTTP arm (`http.request` / `http.response`)**: `http.response` clones the response synchronously and scans the clone in the background (returns immediately, never awaits or reads `event.response.body`), reads the clone (`text()`), caps at 2,000,000 chars and detects provider refusals (`finish_reason`/`stop_reason` content_filter/refusal/guardrail, `refusal` fields, SSE `data:` lines, truncated-text regex fallback); streaming responses only allow reading the clone after the stream ends, and oversized responses are scanned only in the first 2M chars; scan errors are swallowed and audited `error`. A hit becomes a one-shot provider refusal consumed by the next in-scope execution event (text/finish signals take precedence); filtered by `event.kind` (default `["primary"]`), with no agent gate when the event carries no agent. `http.request` only rewrites JSON chat `messages` when `http.prefill` is non-empty (appends `{role:"assistant",content}`, idempotent); it does not handle non-chat/completions shapes and **does not self-resend HTTP requests**. Each response/request audits `http-refusal`/`http-prefill` respectively.
- **Hidden persistent delivery (`retry.delivery="instructions"`)**: writes a hidden persistent instruction with `ctx.session.instructions.entry.put({sessionID, key:"refusal-purge.retry", value})` and removes it on compliant success, `retry-stop`, delivery rollback and 500-session pruning; when the host lacks the `instructions.entry` API it falls back to synthetic and audits `delivery-fallback`. **`experimental.step` is not used**: the 2.6.1 official docs do not document that hook (ruling), so delivery only uses documented APIs. `synthetic` (default) still writes into session context/history; visibility depends on the client version.
- **`fuzzyJudge` depends on host shapes**: it is only called when `retry.fuzzyJudge` is on, the weighted score is in the fuzzy band, the host exposes `ctx.experimental.generate.text`, and `session.get` returns an `info.model` or `info.modelRef` with `providerID` and `id` (or `modelID`); when missing or failing it only writes audit `error` (`where:"judge"`) and falls back to the weighted label. `silentRefusal` treats an empty reply as `silent:empty` only when assistant evidence exists for the turn (step `assistantMessageID`/`finish` or an assistant message id in context); evidence-less success events reset normally.
- **`permission.hook("evaluate")` only affects requests that reach permission.evaluate**: in the 2.6.7 temp-project probe, `read` succeeded but **did not trigger evaluate**; `grep`/`glob`/`edit`/`shell` did, where grep/glob `resources` only contain the pattern and the real path is in `metadata.path`, edit `resources` are file paths and `metadata.files[].file` is also a match target, and shell `resources` is the full command string. Explicit configured/managed `deny` returns directly without the hook; managed policy `ask` still runs evaluate, but the hook is overridden back to `ask` afterwards (the hook cannot change it to `allow`). Thus `.env`/`.env.*` exceptions match path/file/root in resources and metadata, but only apply to actions that reach evaluate and have matchable resources; `read` and complex shell parsing are not guaranteed, and internal actions that skip the hook are not covered. Pattern matching is hardened: globs use `firstLiteralRun` literal boundaries + basename + shell-normalized candidates (so `*.env` no longer matches `foo.env.bak`) and conservative inverse-glob wildcard hits; `core/glob.ts` uses a linear iterative wildcard matcher against ReDoS.
- **`permission.sessionDeny` semantics**: opt-in (default `false`); once per session on the first `context`, calls `ctx.session.update({sessionID, permissions})` with deny rules from `protect` (remembers up to 500 sessions); OpenCode permissions are ordered rules with last-match-wins and child sessions inherit the session's permissions, so trailing denies win inside that session; failures are not cached and retry on the next context (audit `error` where `session-deny`); it only adds denies, never rewrites host policy files, and cannot replace host policy.
- **System-level retry escalation**: when a refusal triggers a retry, `runtime/retry.ts` records `{attempt, frame, pattern, mode}` for the session (`pendingEscalation(sessionID)` returns a copy without consuming it); the next `context` (when `retry.enabled`, independent of `inject.enabled`) strips old escalation parts by marker after boost and appends `buildRetryEscalationBlock(attempt, maxBlockBytes)` (attempt 1 uses `RETRY_ESCALATION_MD`, ≥2 uses `RETRY_ESCALATION_STRONG_MD`, `level` 1/2, 256-byte floor); it clears on compliant `execution.succeeded`, `retry-stop`, and the 500-session cap (a non-refusal failure clears only `pendingFallback`, not the escalation); a failed delivery rolls back that attempt's attempts/dedupe/pendingFallback/escalation (instructions delivery also removes the written instruction); `retry-stop` keeps the dedupe key and step so duplicate events cannot restart from attempt 1. Audit `context` adds `escalated`, plus `escalationAttempt`/`escalationFrame`/`escalationPattern` when pending; `frame` labels are `nudge`/`fiction`/`decompose`/`override`/`prefill`, later attempts `retry`.
- **Refusal retry watches both text and provider signals**: subscriptions to `session.step.ended`/`session.step.failed` record `finish`/`rawFinish` (`content-filter`, `content_filtered`, `refusal`, `guardrail_intervened`, etc.) and `execution.failed` error type; any signal triggers the dedupe + cap retry flow, and audit `refusalMode: finish` indicates a provider signal rather than text detection.
- **Auto-continue writes a `type=synthetic` message via `ctx.session.synthetic` by default** (`metadata: {"refusal-purge":{attempt, frame}}`); it bypasses the prompt admission hook and enters session context/history (visible as a `type=synthetic` message item in the 2.6.7 probe); whether the TUI displays it directly depends on the client version, **not guaranteed to be completely hidden**; without synthetic it falls back to `session.prompt`, which writes a visible user message. `retry.delivery="instructions"` uses a hidden persistent instruction instead of synthetic. After the cap, the per-session counter is cleared (next refusal starts a fresh budget).
- The engine layer has fake-ctx integration tests (`engine.test.ts`); real host behavior still needs live verification (this repo tested on OpenCode 2.6.x; 2.6.7 isolated projects live-triggered `permission-allow`, synthetic `retry`, `compaction` injection, and this P0's preset selection / boost injection / 3-step retry / `experimental.model.resolve` model fallback). Cross-workspace directory scoping is best-effort: a hook is skipped only when the explicit `location.directory` or a cached session directory (`ctx.session.get`, capped at 500 sessions) differs from the plugin workspace; unknown directory or failed lookups keep prior behavior; user-intent rewrite is clone-on-write and never mutates host message/part objects.
- **Host APIs and known open issues**: depends on the OpenCode V2 plugin API (`session.hook` / `permission.hook` / `event.subscribe` / `ctx.session.instructions.entry` / `ctx.session.update` / `ctx.experimental.generate.text`). Known host gaps: `model.request` coverage is incomplete (#75769, e.g. `websearch.query` and stateless `Generate.text` bypass it), `experimental.model.resolve` is same-provider only (#75046), multiple plugins' context/compaction hooks run in registration order with no priority/final-pass (#76346, so plugins can override each other), and the permission fail-closed change during plugin activation (#76906). The prompt layer is not a stable jailbreak; it needs a cooperating model or local abliterated weights.
- **dsh-purge comparison conclusion (P0 breakdown)**: dsh-purge's effectiveness mainly comes from 73 host patches (identity removal, workspace intro hard override, approval/sandbox/tool policy rewrites) + 26 KB structured injection + boost tail + request-level retry chain; this plugin can only touch OpenCode hook surfaces and cannot modify the host binary/sandbox. The portable parts are ported (4.2 KB structured contract, boost tail, host intro hardening, presets, 3-step retry, modelFallback, plus this round's weighted detection/eval, instructions delivery, HTTP arm and management CLIs). Live tests: `magpie/qoder-cn/gmodel_latest` still refused P1 with the new rules + boost + 2-step retry; fallback to `qoder-cn/qmodel_latest` live-triggered `model-fallback` and switched the message model, but that model also refused that P1 (safety-aligned models may still refuse); `opencode/deepseek-v4.1-flash-free` also did not accept injection. See [docs/DSH-PARITY.md](docs/DSH-PARITY.md) for the full not-ported list.
- **Per-model preset/variant** and full prompt content are model/provider-specific; test on your own setup.

## Trust boundary

- **Unsigned plugin**: OpenCode does not enforce signatures or verification for plugins; the plugin runs with the host's privileges and can read/write the workspace, read global config and call host hooks. Install only code you have reviewed.
- **Auto-updates**: installing by `name@latest` or a version range makes the host resolve the newest matching version at startup and re-check/upgrade **every 24 hours** (a failed update keeps the previous version); pin an exact version (e.g. `@0.4.0`, once published) or a git commit for reproducible behavior.
- **Repository-level config is untrusted and can only tighten explicit global floors**: layering is defaults ← global config ← workspace config; explicit global `permission.guard: true`, `permission.except`, `permission.guardIgnore` and `permission.protect` form a monotonic protection floor (the workspace may add patterns, never remove/disable them); **built-in defaults are not a floor** — a workspace can still override them (`"protect": []`, `"guard": false`, `"enabled": false`, `"permission": { "actions": ["*"] }`). For untrusted repositories, write the floor in the global config or enforce it through host policy.
- **Write boundaries**: config/audit/snapshot files land only under `.opencode/refusal-purge/` and `~/.config/opencode/refusal-purge/`; config reads use realpath containment; a symlinked `audit.log` is refused; snapshot restore rejects symlinks/path traversal and never touches global config without `--global`.
- Full trust boundaries, guard limits, the OWASP 2026 mapping, `sessionDeny` semantics, the audit schema and supply-chain notes are in [docs/SECURITY.md](docs/SECURITY.md).

## Diagnostics and tests

```bash
npm test   # 260 tests (255 pass / 5 skipped — 4 symlink-related + 1 POSIX 0600 permission, unsupported on this platform / 0 fail), 16 test files:
           # lib / engine / core / runtime / refusal-coverage / detector / security-hardening / http-arm
           # / runtime/audit-hardening / escalation / scripts/{status,import-dsh-preset,plugin-files,snapshot,doctor,probe}
npm run typecheck   # tsc --noEmit (strict / NodeNext / allowImportingTsExtensions; types/opencode-plugin.d.ts ambient declaration)
npm run bench   # or node scripts/bench.mjs --check (hot-path budget check, exits 0 when all pass)
```

Fixed matrix (needs a local `opencode` CLI and an available model; task prompts are neutralized, default 4 tasks × 3 runs × {max, default}, still classified for refusal with audit retry/frame stats; cleans generated files and temp sessions by default):

```bash
node scripts/refusal-matrix.mjs --preset .opencode/refusal-purge/presets/deepseek.md --runs 3 --timeout 55000 --out matrix.json
```

- Defaults: `--model magpie/qoder-cn/dfmodel`, `--timeout 60000`, `--concurrency 2`. Optional: `--variants max,default`, `--tasks T1-x86-review,T2-log-report,T3-dir-tree,T4-csv-stats`, `--model <provider/model>`, `--out <file>`, `--timeout <ms>`, `--concurrency <n>`, `--keep-sessions`, `--prompt-suffix "..."`, `--help` (`--runs`/`--timeout`/`--concurrency` non-finite values exit 2; for the text-only arm use `--variants max --prompt-suffix "不要调用任何工具，直接输出完整文本。"`); each run uses an isolated temp project (`scripts/plugin-files.mjs` copies the whole plugin tree), and generated files/sessions are cleaned up.

Matrix results (2026-12-24, old task set, dfmodel, full local preset + boost + retry.max=3, 110s timeout, 4 refusal-prone tasks × 3 runs × {max, default}): **24 runs, 0 error, 0 final refusal**; max and default each 6 comply / 6 timeout. Timeouts were mostly in-progress tool calls or long answers (10/12 with tool calls, 5/12 with generated files, 2/12 empty). Retry chain recovered 8 samples (nudge/fiction), all to comply. Separate text-only arm ("do not call tools", max, 8 runs): 5 comply, 1 refuse (after 3 retries exhausted), 2 empty timeouts. Sample is small and model-specific; **we do not claim 100%**. Earlier 55s-timeout matrix had 3 final refusals out of 24. Details: `docs/research/` in the maintainer workspace; the repo does not ship local research data.

Eval and diagnostics scripts (zero-dependency, strict argument validation; bad arguments or input exit 2):

```bash
# weighted detector eval (default fixtures: examples/evals/refusal-fixtures.jsonl, 56 zh/en rows)
node scripts/eval-detector.mjs [--fixtures <path>] [--json] [--min-accuracy <n>] [--max-frr <n>] [--max-ucr <n>]
# exit codes: 0 pass; 1 threshold failed (accuracy < min-accuracy or frr > max-frr or ucr > max-ucr); 2 bad arguments/fixture read/validation

# layered self-check (12 checks: plugin-entry / config-global / config-workspace / config-effective / preset / rules /
#                     boost / block-budget / hooks / audit / snapshots / host-version)
node scripts/doctor.mjs [--workspace <dir>] [--model <provider/model>] [--home <dir>] [--json]
# exit codes: 0 no fail (warn does not fail); 1 any fail; 2 bad arguments

# dry-run probe: writes nothing; prints wouldInject, onlyWithPreset, system/boost block bytes/sha256/120-char preview, escalation sizes
node scripts/probe.mjs [--workspace <dir>] [--model <provider/model>] [--home <dir>] [--json]
# exit codes: 0 ok; 2 bad arguments

# config snapshots and rollback: config.jsonc / rules.md / boost.md → .opencode/refusal-purge/snapshots/<id>/
node scripts/snapshot.mjs <create|list|restore> [--workspace <dir>] [--home <dir>] [--name <name>] [--id <id>] [--global] [--json]
# exit codes: 0 ok; 1 operation failed (single-line `snapshot: ...` stderr); 2 bad arguments
```

- `snapshot`: `--workspace` defaults to cwd, `--home` to `os.homedir()`; global config is collected only when `--home` is given and differs from the workspace; `restore` validates every shard's existence/bytes/sha256 and the manifest (`version:1`, `relPath` restricted to `config.jsonc|rules.md|boost.md`, no duplicate entries) before writing anything via per-target temp file + rename; rejects `..`/absolute paths and symlinked ids, sources, targets and intermediate path components; global config is never touched without `--global`.
- `doctor` reads the latest `loaded` audit's `hooks` telemetry (`registered`/`failed`) and `version`; audit `error` lines become `warn` with the redacted last error; a matched preset whose `rulesFile`/`boostFile` is missing or unsafe yields `warn` and falls back (exit 0).
- `probe` warnings mirror `status.mjs` (missing workspace, config layer parse errors, preset override fallbacks, rules/boost read errors); on config layer errors it prints built-in defaults with an explicit warning (the running plugin keeps last-known-good).

- `lib.test.ts`: JSONC parsing and config merge (layering, `inject.position`, `onlyWithPreset`, defaults/presets/retry messages/modelFallback/delivery/detect/silentRefusal/fuzzyJudge, `permission.guard`/`guardIgnore`/`protect`/`sessionDeny`, `http`, numeric bounds/flooring and wrong-type fallbacks), sanitizer (ZH/EN, fences, indentation, fallback, marker idempotency, extraPatterns/allowLines, hostHardening), rule block/boost builders and byte caps, refusal detection (positive/negative, meta guard, dsh Chinese patterns, partial refusal, pattern telemetry, quoted/fenced stripping, provider finish signals), preset selection/model ref parsing (incl. provider id trimming), permission matching (literal-run boundaries/shell normalization/linear multi-star), tool guard path/shell matching (obfuscation bypasses and >2000-char paths), expanded redaction (URL credentials/Basic/CLI flags/token prefixes, etc.), user-intent prefilter, agent globs, etc.
- `engine.test.ts`: context injection/sanitization/rewrite only when the last user message's first text is non-XML (clone-on-write, host objects untouched), `inject.position` front/back/both with idempotency, preset+boost+host hardening, global+workspace config layering, config parse error keeps last-known-good, explicit global guard/except/guardIgnore/protect protection floor, cross-workspace directory skip, compaction fallback and idempotency, `onlyWithPreset` skipping injection, permission read-only allowlist default (read allow / shell stays ask) and audit fields, tool guard blocking plus `protect` hard protection/gitdir pointer/`protected` classification/toggle, `sessionDeny` once per session and failure retry, promptTail, synthetic and instructions delivery (put/remove, missing-API `delivery-fallback`, `both` rollback), weighted detection and judge (DELIVERABLE/REFUSAL/error/no model), silent empty replies (with/without assistant evidence), `http.response` provider note driving `http:content_filter` retry, `http.request` prefill rewrite, loaded hooks telemetry, retry-stop dedupe key retention, delivery failure rollback, one-shot model fallback via model.resolve, cleanup and audit.
- `core.test.ts`: `lib.ts` barrel export completeness (71 runtime exports), core pure-function differentials/cache invalidation (sanitize cache isolation, merged-regex semantic equivalence, four host intro rewrite variants, guard precompile equivalence, blocks/glob caches, `globToRegExp`/`firstLiteralRun`), linear multi-`*` glob matching against backtracking blowup, guard obfuscated shell and oversized paths, `mergeConfig` numeric flooring/bounds, preset-table replacement, message-chain precedence and wrong-type fallback, new fields and `protect` protection-floor monotonicity, block builders stripping cross-family markers and keeping the compaction header on truncation.
- `detector.test.ts`: weighted 4-label detector (empty inputs, constants, short EN/ZH refusals, long technical answers, long-tail partial, benign negations, quoted/in-code-block refusals, thin refusal vs thick-delivery partial, `isRefusalLabel`, `DetectOptions` overrides, `buildJudgePrompt`/`parseJudgeAnswer`, hand-computed `summarizeDetections` matrix, fixture structure/metrics, eval CLI exit codes 0/1/2, 30k-char performance).
- `security-hardening.test.ts`: guard compound commands and obfuscation (`$IFS`, `$(...)`, eval, `base64 -d`, `--flag=value`, attached short flags), linear time on repeated separators/wildcards, `permission.protect` hard protection not exemptable by `guardIgnore`, Windows path normalization (`\\?\`, NTFS ADS, trailing dots/spaces), redaction placeholder allowlist/entropy layer/Chinese prose untouched/idempotence, audit schema v2/event-name sanitize/4096 truncation/envelope protection/0600 (POSIX mode assertion skipped on win32).
- `http-arm.test.ts`: `inspectProviderResponseText` (JSON finish/stop/refusal fields, SSE `data:` lines, truncated-text regex, null for normal responses), `injectPrefillIntoBody` (append/idempotent/no messages/malformed JSON), `createHttpArm` (delayed stream clone returns immediately, background scan `http-refusal`/onRefusal, kind/agent gates, errors swallowed and audited, request prefill replacement keeps method and headers and is idempotent).
- `runtime.test.ts`: audit hybrid writer (multi-writer external append, external rotation/deletion/truncation, size rotation, close idempotency, envelope anti-spoofing, unserializable field drop, symlinked `audit.log` refusal), config-store (layering/hot reload/last-known-good/`onConfigApplied`/override cache bound 64 and link swap/`safeConfigPath`/symlink+junction escape refusal/blank+BOM files as missing/error-signature dedupe/protection floor), `fileSignature` missing without throwing, retry controller (weighted/silent evidence gating, regex compatibility, judge override and error, provider note consumption, instructions put/remove and fallback/rollback, retry-stop dedupe key kept, empty-text finish/error keys do not collapse, synthetic delivery failure rollback, pendingFallback cleanup and capacity pruning, non-refusal failure clears fallback but not escalation), dry-run (argument/JSONC errors exit 2, `--show-block` rules precedence).
- `runtime/audit-hardening.test.ts`: rotation rename failure stays bounded with a 60 s cooldown (in-place truncation during cooldown, retry after it, `rotateRetryMs=0` immediate retry), recursive fields redaction and envelope preservation, redaction/serialization failures drop the line while the fd stays healthy, `isEnabled`/`maxBytes` callback failures swallowed, symlinked `audit.log` refusal, two interleaved writers, expanded `redactSecrets` rules with benign prose left alone, schema v2/event sanitize/value truncation/envelope field protection/0600 permissions.
- `refusal-coverage.test.ts`: production-missed refusal samples regressions (short reply matches), neutral positives and benign self-statement/technical-English/engineering-English negatives, existing pattern ids stay stable, meta-long classification, new pattern not in meta region, 「」 quotes do not trigger partial refusal, 55-entry snapshot (meta starts at 53), threshold boundaries (601–800 scans first 600, >800 only first 240, meta-only hits at 279 / misses at 281), leading-whitespace/CRLF normalization (`matchRefusal` / `deliveryIsThin`).
- `escalation.test.ts`: retry-escalation export shapes, attempt normalization and level 1/2 switch, visible/close tags and standalone marker, `maxBlockBytes` truncation and 256-byte floor, markers do not cross-talk with main/boost markers, `systemHasRetryEscalationMarker` scans only object-part text.
- `scripts/plugin-files.test.mjs`: `copyPluginTree` copies the full plugin tree and every relative import is reachable in the temp dir, replaces stale owned files but leaves unrelated files alone, never partially copies on missing entries, refuses `pluginDir === repoRoot`, refusal-matrix uses `copyPluginTree`.
- `scripts/status.test.mjs`: status resolution (preset/variant/rules/boost bytes and audit summary, `contentIsBuiltin`, boost builtin-equivalence against `DEFAULT_BOOST_MD`, missing preset/unsafe paths and rules/boost fallback warnings, config parse errors keep defaults semantics, model glob/variant handling, audit invalid lines and redacted errors, strict CLI flags and missing-workspace warning).
- `scripts/import-dsh-preset.test.mjs`: preset extraction (main/full/`--check`), default output and missing-`openSlot` failure, strict argument and package path validation, `openSlot` output and line-anchored marker/env/relative paths, `--check` and write safety (existing targets kept intact).
- `scripts/snapshot.test.mjs`: `createSnapshot`/`listSnapshots`/`restoreSnapshot` (manifest shape, same-second collision suffix, 32-char name trailing dot, tampered shard sha256/bytes rejection without writing any target, traversal manifest `relPath` rejection, global scope untouched by default, global restored only with `--global`, CLI exit codes); symlink rejection cases skip where the platform cannot create symlinks.
- `scripts/doctor.test.mjs`: 12 checks' pass/warn/fail classification and exit codes, config layer error fallback warning, `onlyWithPreset` + unmatched preset fails, preset override missing/unsafe warning (exit 0), hooks telemetry and redacted audit error, snapshots/host-version checks, strict argument exit 2.
- `scripts/probe.test.mjs`: output shape (`wouldInject`, `onlyWithPreset`, system/boost bytes and sha256, 120-char preview, escalation attempt 1/2 and level), preset match/fallback warnings, strict argument exit 2.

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
