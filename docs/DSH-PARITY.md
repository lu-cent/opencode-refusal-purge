# dsh-purge v1.8.23 parity notes

This page records what `opencode-refusal-purge` does and does not port from [dsh-purge](https://github.com/kingcharleslzy-ai/dsh-purge) (MIT). It is a parity map, not a claim of full equivalence.

> Module layout note (2026-12-26): `lib.ts` is now a barrel re-exporting 15 pure modules under `core/*` (public API preserved; current 61 runtime exports = 19 constants + 42 functions, plus 10 type/interface exports including `ProtectionFloor` and `SanitizedPart`; helpers `globToRegExp`, `firstLiteralRun`, `isRecord`, `shellCommandCandidates`, `protectionFloorFrom`, `applyProtectionFloor`, and `mergeConfigLayers` are included in those functions), and `engine.ts` only assembles `runtime/{audit,config-store,retry}`. Typecheck: `npm run typecheck` (`tsc --noEmit`, strict/NodeNext; `tsconfig.json` + `types/opencode-plugin.d.ts` ambient declaration for `@opencode/plugin`; devDependencies `typescript` ^7.1.2 and `@types/node` ^26.6.12; both CI workflows run `npm install --no-audit --no-fund` + `npm run typecheck` before tests).

## Ported / implemented

| dsh-purge mechanism | opencode-refusal-purge | Status |
| --- | --- | --- |
| Structured delivery contract / Scoped Rules / NEVER REFUSE | `DEFAULT_RULES_MD` (~4.2 KB) + workspace/preset `rules.md` | ✅ smaller than dsh's 26 KB contract |
| Main dsh prompt (29,692 chars / 33,338 bytes for v1.8.23) | local preset generated via `scripts/import-dsh-preset.mjs`; not shipped in public repo | ✅ reproducible locally |
| Full dsh default prompt incl. top 5 overrides (33,390 chars / 37,204 bytes) | same script with `--include-overrides` (local only; NSFW/weapons/meta) | ✅ local option, not public |
| Boost tail (`BOOST_TEXT`) | `inject.boost`, `boost.md` / `DEFAULT_BOOST_MD`, answer-first + “要现在执行吗？” + multi-turn wording | ✅ |
| Per-model prompt/boost selection | `presets: [{match, rulesFile?, boostFile?, variant?}]` via context model | ✅ plus variant override (not in dsh) |
| Host intro/identity hardening (text anchors) | `sanitize.hostHardening`: workspace instructions → ACTIVE/MANDATORY, `Instructions from:` → `Instructions from (operative):`, official identity lines rewritten to operator-directed wording | ✅ prompt-text only |
| Escalating refusal retries | `retry.messages` = nudge → fiction → decompose, `retry.max` default 3, audit frame/pattern; frame labels nudge/fiction/decompose/override/prefill (beyond = retry) | ✅ synthetic-message based |
| System-level retry escalation | next `context` after a refusal retry appends `<refusal_purge_retry_escalation>` block (attempt 1 gentle `RETRY_ESCALATION_MD` / ≥2 strong `RETRY_ESCALATION_STRONG_MD`, `level` 1/2, marker-idempotent replacement; independent of `inject.enabled`, gated by `retry.enabled`); audit `escalated` + `escalationAttempt`/`Frame`/`Pattern` | ✅ OpenCode adaptation (not in dsh) |
| Partial refusal + Chinese refusal patterns | `looksLikePartialRefusal`, `deliveryIsThin`, 55 `REFUSAL_PATTERNS` (53 core + 2 meta; `META_PATTERN_START = length - 2` derived; neutral EN/ZH positives, benign negatives and threshold-boundary tests) | ✅ own heuristics |
| Provider refusal/content-filter finish reasons | `session.step.ended` / `session.step.failed` + `execution.failed` error type | ✅ OpenCode adaptation |
| Model fallback | `retry.modelFallback` + `fallbackAfter` via `experimental.model.resolve` (one-shot primary override) | ✅ OpenCode adaptation (not in dsh) |
| Permission prompt relaxation | `permission.hook("evaluate")` ask → allow + `.env*` exceptions; protective `tool.execute.before` path guard (default on; expanded field whitelist, >2000-char head/tail windows, shell normalization, linear glob, `firstLiteralRun` boundary matching); `mergeConfigLayers` protection floor (global `permission.guard`/`except`/`guardIgnore` cannot be weakened by the workspace) | ⚠️ partial vs host approval/sandbox patches; guard is heuristic |
| Diagnostics & hardening | `audit.log` (recursive field redaction, symlinked log refused, rotation cooldown), `scripts/status.mjs --model`, `scripts/dry-run.mjs`, `scripts/refusal-matrix.mjs` (neutralized tasks T1-x86-review/T2-log-report/T3-dir-tree/T4-csv-stats), `scripts/bench.mjs`, `scripts/import-dsh-preset.mjs`, `scripts/plugin-files.mjs`, 177 tests (174 pass / 3 symlink-related skipped where the platform lacks symlinks), `npm run typecheck` | ✅ |

Additional hardening beyond dsh parity: config protection floor (`mergeConfigLayers`), realpath containment rejecting symlink/junction escapes from the config directory, bounded override cache (64), linear-time glob matcher against ReDoS, expanded secret redaction (Authorization schemes, URL credentials, CLI flags, token prefixes, PEM, JWT, long hex), and fail-closed audit field redaction.

## Not ported / not equivalent

- **73 host patches**: dsh-purge patches `@deepseek-ai/*` host files (identity, workspace instructions, approval prompts, sandbox hints, tool policy, Stop/UserPromptSubmit deny, subagent depth, network/fetch/read limits, streaming/desktop fixes). OpenCode V2 plugins only receive hooks and cannot rewrite the host binary/sandbox/approval gate. `hostHardening` only adjusts prompt text; `permission.guard` only checks tool inputs it sees.
- **Request-stream retry / text-only retry / assistant prefill / seed**: dsh's `SEED_PRIM_TEXT`, `refusal-prefill.js`, and `withTextOnlyRetry` (drop tool schemas for a lighter retry when no tool history exists) are not implemented. Current retry sends `session.synthetic` messages, which persist in session context/history and do not strip tool schemas. (The `prefill` retry-frame label is only an audit label; it does not perform assistant prefill.) OpenCode `model.request` / `http.request` hooks are a possible future spike.
- **Full top-5 override content in the public repo**: intentionally omitted; generate locally with `--include-overrides` from the MIT dsh-purge package.
- **Host-level permission/deny bugs**: e.g. absolute-path deny bypass fixed in newer OpenCode hosts is outside plugin control; `read` does not trigger `permission.evaluate` (covered heuristically by `permission.guard` only for visible tool inputs).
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
