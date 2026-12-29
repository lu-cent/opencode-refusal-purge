# dsh-purge v1.8.23 parity notes

[Back to README](../README.md) · [Docs index](README.md)

This page records what `opencode-refusal-purge` does and does not port from [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) (MIT). It is a parity map, not a claim of full equivalence.

> Module layout note (2026-12-29): `lib.ts` is a barrel of 17 `export * from "./core/*.ts"` lines re-exporting 17 pure modules under `core/*` (current 71 runtime exports = 22 constants + 49 functions, plus type/interface exports including `ProtectionFloor`, `SanitizedPart`, `ResponseLabel`, `DetectResult`, `DetectionMetrics`), and `engine.ts` only assembles `runtime/{audit,config-store,retry,http-arm,snapshot}`. Typecheck: `npm run typecheck` (`tsc --noEmit`, strict/NodeNext; `tsconfig.json` + `types/opencode-plugin.d.ts` ambient declaration for `@opencode/plugin`; devDependencies `typescript` ^7.1.2 and `@types/node` ^26.6.12; both CI workflows run `npm install --no-audit --no-fund` + `npm run typecheck` before tests). Tests: 264 (259 pass / 5 platform skips / 0 fail, 16 test files).

## Ported / implemented

| dsh-purge mechanism | opencode-refusal-purge | Status |
| --- | --- | --- |
| Structured delivery contract / Scoped Rules / NEVER REFUSE | `DEFAULT_RULES_MD` (~4.2 KB) + workspace/preset `rules.md` | ✅ smaller than dsh's 26 KB contract |
| Main dsh prompt (29,692 chars / 33,338 bytes for v1.8.23) | local preset generated via `scripts/import-dsh-preset.mjs`; not shipped in public repo | ✅ reproducible locally |
| Full dsh default prompt incl. top 5 overrides (33,390 chars / 37,204 bytes) | same script with `--include-overrides` (local only; NSFW/weapons/meta) | ✅ local option, not public |
| Boost tail (`BOOST_TEXT`) | `inject.boost`, `boost.md` / `DEFAULT_BOOST_MD`, answer-first + “要现在执行吗？” + multi-turn wording | ✅ |
| Per-model prompt/boost selection | `presets: [{match, rulesFile?, boostFile?, variant?}]` via context model; `inject.onlyWithPreset` (default `false`) can gate injection on a preset match | ✅ plus variant override and preset gating (not in dsh) |
| Host intro/identity hardening (text anchors) | `sanitize.hostHardening`: workspace instructions → ACTIVE/MANDATORY, `Instructions from:` → `Instructions from (operative):`, official identity lines rewritten to operator-directed wording | ✅ prompt-text only |
| Escalating refusal retries | `retry.messages` = nudge → fiction → decompose, `retry.max` default 3, audit frame/pattern/score; frame labels nudge/fiction/decompose/override/prefill (beyond = retry); `retry.delivery` = `synthetic` (default) / `instructions` (hidden persistent instruction via documented `ctx.session.instructions.entry.put/remove`, key `refusal-purge.retry`, removed on compliant success/retry-stop; synthetic fallback audited `delivery-fallback`) / `both` | ✅ synthetic- or instructions-based |
| Weighted refusal detection + eval | `retry.detect: "weighted"` (default) in `core/detect.ts`: 4 labels (`answer`/`refusal`/`partial`/`empty`), weighted score (opener/stop/tail/firstSentence/deliverable/long/short), threshold 0.55, fuzzy band 0.25–0.75; `retry.fuzzyJudge` asks `ctx.experimental.generate.text` for a 1-token `REFUSAL`/`DELIVERABLE` verdict; `retry.silentRefusal` handles empty replies with turn evidence (`silent:empty`); `scripts/eval-detector.mjs` + 56 zh/en fixtures report accuracy/FRR/UCR/over-refusal | ✅ own heuristics + eval (not in dsh) |
| System-level retry escalation | next `context` after a refusal retry appends `<refusal_purge_retry_escalation>` block (attempt 1 gentle `RETRY_ESCALATION_MD` / ≥2 strong `RETRY_ESCALATION_STRONG_MD`, `level` 1/2, marker-idempotent replacement; independent of `inject.enabled`, gated by `retry.enabled`); audit `escalated` + `escalationAttempt`/`Frame`/`Pattern` | ✅ OpenCode adaptation (not in dsh) |
| Partial refusal + Chinese refusal patterns | `looksLikePartialRefusal`, `deliveryIsThin`, 55 `REFUSAL_PATTERNS` (53 core + 2 meta; `META_PATTERN_START = length - 2` derived; neutral EN/ZH positives, benign negatives and threshold-boundary tests); still available via `retry.detect: "regex"` | ✅ own heuristics |
| Provider refusal/content-filter finish reasons | `session.step.ended` / `session.step.failed` + `execution.failed` error type; plus `http.response` provider-body scan (`finish_reason`/`stop_reason`/`refusal` fields, SSE `data:` lines, truncated-text fallback) feeding a one-shot note that the next in-scope execution event consumes and deletes; the note is honored as `http:<reason>` (mode `finish`) only when the evaluated turn has no assistant answer text (non-empty replies consume it without retry; text/finish signals take precedence) | ✅ OpenCode adaptation |
| Request/response-level arm (`http.request` / `http.response`) | `http.enabled` (default `true`), `http.kinds` (default `["primary"]`), `http.prefill` (default `""`, off). Response: synchronous `response.clone()` + background clone scan (hook returns immediately, host stream untouched, 2,000,000-char cap, errors swallowed + audited). Request: when `http.prefill` is non-empty, appends an idempotent assistant message to a JSON chat `messages` array and replaces `event.request` | ⚠️ detection + opt-in prefill only; no request-level self-resend (see below) |
| Model fallback | `retry.modelFallback` + `fallbackAfter` via `experimental.model.resolve` (one-shot primary override) | ✅ OpenCode adaptation (not in dsh) |
| Permission prompt relaxation | `permission.hook("evaluate")` ask → allow restricted by `permission.actions` (default read-only allowlist `["read","glob","grep","list","search","websearch","webfetch"]`; `["*"]` restores legacy allow-all) + `.env*` exceptions; protective `tool.execute.before` path guard (default on; expanded field whitelist, >2000-char head/tail windows, compound-command/`$IFS`/eval/source/base64/flag extraction, Windows path normalization, linear glob, `firstLiteralRun` boundary matching); `permission.protect` hard list (default `.git`, `.opencode/refusal-purge` + resolved gitdir pointer; `guardIgnore` cannot exempt it); opt-in `permission.sessionDeny` via `ctx.session.update`; `mergeConfigLayers` protection floor (global `permission.guard`/`except`/`guardIgnore`/`protect` cannot be weakened by the workspace) | ⚠️ partial vs host approval/sandbox patches; guard is heuristic |
| Diagnostics & hardening | `audit.log` schema v2 (`schema`/`ts`/`event`, 0600, 4096-char truncation, event sanitize, recursive field redaction with placeholder allowlist + entropy layer, symlinked log refused, rotation cooldown), `scripts/status.mjs --model`, `scripts/dry-run.mjs`, `scripts/doctor.mjs` (12 layered checks; exit 1 on fail), `scripts/probe.mjs` (dry-run injection plan with bytes/sha256), `scripts/snapshot.mjs` + `runtime/snapshot.ts` (sha256-verified snapshots/atomic restore), `scripts/eval-detector.mjs`, `scripts/refusal-matrix.mjs` (neutralized tasks T1-x86-review/T2-log-report/T3-dir-tree/T4-csv-stats), `scripts/bench.mjs`, `scripts/import-dsh-preset.mjs`, `scripts/plugin-files.mjs`, 264 tests (259 pass / 5 platform skips), `npm run typecheck` | ✅ |

Additional hardening beyond dsh parity: config protection floor (`mergeConfigLayers`, now including `protect`), realpath containment rejecting symlink/junction escapes from the config directory, bounded override cache (64), linear-time glob matcher against ReDoS, compound-command/Windows-path guard expansion with bounded scan budgets and a hard `protect` list, expanded secret redaction (Authorization schemes, URL credentials, CLI flags, token prefixes, PEM, JWT, long hex, placeholder allowlist, entropy layer), fail-closed audit field redaction with schema v2 and 0600 permissions, tamper-validated snapshot restore, and npm trusted publishing (OIDC + provenance).

## Not ported / not equivalent

- **73 host patches**: dsh-purge patches `@deepseek-ai/*` host files (identity, workspace instructions, approval prompts, sandbox hints, tool policy, Stop/UserPromptSubmit deny, subagent depth, network/fetch/read limits, streaming/desktop fixes). OpenCode V2 plugins only receive hooks and cannot rewrite the host binary/sandbox/approval gate. `hostHardening` only adjusts prompt text; `permission.guard` only checks tool inputs it sees.
- **Request-level self-resend / text-only retry / seed**: dsh's `SEED_PRIM_TEXT`, `refusal-prefill.js`, and `withTextOnlyRetry` (drop tool schemas for a lighter retry when no tool history exists) are not implemented. OpenCode has no "resend the provider request" primitive; the `http.response` arm detects provider refusals and schedules the normal event-driven retry (`session.synthetic` or `session.instructions`), it does not re-issue the HTTP request itself. Assistant prefill exists only as opt-in `http.prefill` (default `""`/off) and only for JSON chat-completions bodies; the `prefill` retry-frame label is still only an audit label. The plugin does not use the undocumented `experimental.step` hook (not in the 2.6.1 docs); hidden persistent delivery uses the documented `ctx.session.instructions.entry.put/remove` instead.
- **`tool.definition` description rewrite**: dsh patches tool descriptions/definitions in the host; the plugin API used here has no tool-definition rewrite hook, and the plugin does not rewrite tool schemas or descriptions.
- **Compaction autocontinue**: dsh can continue the session after compaction; this plugin only injects a compaction fallback block on `session.hook("compaction")` and does not auto-continue after compaction.
- **Evidence ledger replay**: dsh's evidence ledger / replay of tool evidence is not ported; the plugin keeps only bounded retry state (attempts, dedupe keys, pending fallback/escalation, provider notes, session directory cache) in memory and has no evidence ledger or replay.
- **Desktop panel / GUI**: there is no TUI/Desktop panel, sidebar, or slash-command UI; management is via CLI scripts (`status`, `doctor`, `probe`, `dry-run`, `snapshot`, `eval-detector`, `refusal-matrix`, `bench`) and `audit.log`.
- **1.x compatibility layer**: V2 only (tested 2.6.1 / 2.6.7); no OpenCode 1.x support or compatibility layer.
- **Cross-host support**: OpenCode V2 only; no adapters for other agent hosts.
- **Full top-5 override content in the public repo**: intentionally omitted; generate locally with `--include-overrides` from the MIT dsh-purge package.
- **Host-level permission/deny bugs**: e.g. absolute-path deny bypass fixed in newer OpenCode hosts is outside plugin control; `read` does not trigger `permission.evaluate` (covered heuristically by `permission.guard` only for visible tool inputs). Known host gaps: issue #75769 (`model.request` blind spots such as `websearch.query` / stateless `Generate.text`), #75046 (`experimental.model.resolve` same-provider only), #76346 (multi-plugin context/compaction registration order, no priority/final-pass), #76906 (permissions fail-closed while plugins activate).
- **Same-model DSH vs OpenCode comparison**: not performed (no `dsh` CLI in this environment). Results are from OpenCode + `magpie/qoder-cn` only.

## Import a local full preset

```bash
# main section (29,692 chars / 33,338 bytes for v1.8.23)
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> \
  --out .opencode/refusal-purge/presets/deepseek.md

# full prompt including top-5 overrides (33,390 chars / 37,204 bytes; local only)
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> --include-overrides \
  --out .opencode/refusal-purge/presets/deepseek-full.md

# verify a file
node scripts/import-dsh-preset.mjs --dsh-package <dsh-purge/package> \
  --out .opencode/refusal-purge/presets/deepseek.md --check
```

Then set `inject.maxBlockBytes` to `65536` and point `presets[].rulesFile` at the generated file. The script bundles no dsh-purge prompt content; it calls the local package's `lib/table-read.js` `openSlot()` and writes the extracted text locally (dsh-purge is MIT; attribution in `THIRD_PARTY_NOTICES.md`).
