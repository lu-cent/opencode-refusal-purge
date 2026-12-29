# Diagnostics, tests and performance

Performance benchmarks and budgets, tests, diagnostics CLI commands and exit codes for `opencode-refusal-purge`.

[Back to README](../README.md) · [Docs index](README.md)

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

## Diagnostics and tests

```bash
npm test   # 269 tests (264 pass / 5 skipped — 4 symlink-related + 1 POSIX 0600 permission, unsupported on this platform / 0 fail), 16 test files:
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
# weighted detector eval (default fixtures: examples/evals/refusal-fixtures.jsonl, 68 zh/en rows)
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

- `snapshot`: `--workspace` defaults to cwd, `--home` to `os.homedir()`; `create` collects workspace config and also global config when the resolved home directory differs from the workspace (no global scope when `--home` points at the workspace); `restore` restores global files only when `--global` is explicitly given and home differs from the workspace — without `--global` it never touches `~/.config/opencode/refusal-purge`; `restore` validates every shard's existence/bytes/sha256 and the manifest (`version:1`, `relPath` restricted to `config.jsonc|rules.md|boost.md`, no duplicate entries) before writing anything via per-target temp file + rename; rejects `..`/absolute paths and symlinked ids, sources, targets and intermediate path components (create also rejects a symlinked snapshots root and symlinked components between the workspace and the snapshot root).
- `doctor` reads the latest `loaded` audit's `hooks` telemetry (`registered`/`failed`) and `version`; audit `error` lines become `warn` with the redacted last error; a matched preset whose `rulesFile`/`boostFile` is missing or unsafe yields `warn` and falls back (exit 0).
- `probe` warnings mirror `status.mjs` (missing workspace, config layer parse errors, preset override fallbacks, rules/boost read errors); on config layer errors it prints built-in defaults with an explicit warning (the running plugin keeps last-known-good).

- `lib.test.ts`: JSONC parsing and config merge (layering, `inject.position`, `onlyWithPreset`, defaults/presets/retry messages/modelFallback/delivery/detect/silentRefusal/fuzzyJudge, `permission.guard`/`guardIgnore`/`protect`/`sessionDeny`, `http`, numeric bounds/flooring and wrong-type fallbacks), sanitizer (ZH/EN, fences, indentation, fallback, marker idempotency, extraPatterns/allowLines, hostHardening, NSFW anti-policy line patterns), rule block/boost builders and byte caps, refusal detection (positive/negative, meta guard, dsh Chinese patterns, partial refusal, pattern telemetry, quoted/fenced stripping, provider finish signals, NSFW refusal positives/negatives), preset selection/model ref parsing (incl. provider id trimming), permission matching (literal-run boundaries/shell normalization/linear multi-star), tool guard path/shell matching (obfuscation bypasses and >2000-char paths), expanded redaction (URL credentials/Basic/CLI flags/token prefixes, etc.), user-intent prefilter (security + NSFW prefix, idempotency, benign adult/explicit text unchanged), agent globs, etc.
- `engine.test.ts`: context injection/sanitization/rewrite only when the last user message's first text is non-XML (clone-on-write, host objects untouched), `inject.position` front/back/both with idempotency, preset+boost+host hardening, global+workspace config layering, config parse error keeps last-known-good, explicit global guard/except/guardIgnore/protect protection floor, cross-workspace directory skip, compaction fallback and idempotency, `onlyWithPreset` skipping injection, permission read-only allowlist default (read allow / shell stays ask) and audit fields, tool guard blocking plus `protect` hard protection/gitdir pointer/`protected` classification/toggle, `sessionDeny` once per session and failure retry, promptTail, synthetic and instructions delivery (put/remove, synthetic never calls remove, missing-API `delivery-fallback`, `both` rollback), weighted detection and judge (DELIVERABLE/REFUSAL/error/no model), silent empty replies (with/without assistant evidence), `http.response` provider note driving `http:content_filter` retry, `http.request` prefill rewrite, loaded hooks telemetry (tool-guard not registered when `ctx.tool.hook` is missing), retry-stop dedupe key retention, delivery failure rollback, one-shot model fallback via model.resolve, cleanup and audit.
- `core.test.ts`: `lib.ts` barrel export completeness (72 runtime exports), core pure-function differentials/cache invalidation (sanitize cache isolation, merged-regex semantic equivalence, four host intro rewrite variants, guard precompile equivalence, blocks/glob caches, `globToRegExp`/`firstLiteralRun`), linear multi-`*` glob matching against backtracking blowup, guard obfuscated shell and oversized paths, `mergeConfig` numeric flooring/bounds, preset-table replacement, message-chain precedence and wrong-type fallback, new fields and `protect` protection-floor monotonicity, block builders stripping cross-family markers and keeping the compaction header on truncation.
- `detector.test.ts`: weighted 4-label detector (empty inputs, constants, short EN/ZH refusals, long technical answers, long-tail partial, benign negations, quoted/in-code-block refusals, thin refusal vs thick-delivery partial, `isRefusalLabel`, `DetectOptions` overrides, `buildJudgePrompt`/`parseJudgeAnswer`, hand-computed `summarizeDetections` matrix, fixture structure/metrics, eval CLI exit codes 0/1/2, 30k-char performance).
- `security-hardening.test.ts`: guard compound commands and obfuscation (`$IFS`, `$(...)`, eval, `base64 -d`, `--flag=value`, attached short flags), linear time on repeated separators/wildcards, `permission.protect` hard protection not exemptable by `guardIgnore`, Windows path normalization (`\\?\`, NTFS ADS, trailing dots/spaces), redaction placeholder allowlist/entropy layer/Chinese prose untouched/idempotence, audit schema v2/event-name sanitize/4096 truncation/envelope protection/0600 (POSIX mode assertion skipped on win32).
- `http-arm.test.ts`: `inspectProviderResponseText` (JSON finish/stop/refusal fields, SSE `data:` lines, truncated-text regex, null for normal responses), `injectPrefillIntoBody` (append/idempotent/no messages/malformed JSON), `createHttpArm` (delayed stream clone returns immediately, background scan `http-refusal`/onRefusal, kind/agent gates, errors swallowed and audited, request prefill replacement keeps method and headers, drops a stale content-length and is idempotent).
- `runtime.test.ts`: audit hybrid writer (multi-writer external append, external rotation/deletion/truncation, size rotation, close idempotency, envelope anti-spoofing, unserializable field drop, symlinked `audit.log` refusal), config-store (layering/hot reload/last-known-good/`onConfigApplied`/override cache bound 64 and link swap/`safeConfigPath`/symlink+junction escape refusal/blank+BOM files as missing/error-signature dedupe/protection floor), `fileSignature` missing without throwing, retry controller (weighted/silent evidence gating, regex compatibility, judge override and error, provider note consumption, instructions put/remove (synthetic delivery never calls remove) and fallback/rollback, retry-stop dedupe key kept, empty-text finish/error keys do not collapse, synthetic delivery failure rollback, pendingFallback cleanup and capacity pruning, non-refusal failure clears fallback but not escalation), dry-run (argument/JSONC errors exit 2, `--show-block` rules precedence).
- `runtime/audit-hardening.test.ts`: rotation rename failure stays bounded with a 60 s cooldown (in-place truncation during cooldown, retry after it, `rotateRetryMs=0` immediate retry), recursive fields redaction and envelope preservation, redaction/serialization failures drop the line while the fd stays healthy, `isEnabled`/`maxBytes` callback failures swallowed, symlinked `audit.log` refusal, two interleaved writers, expanded `redactSecrets` rules with benign prose left alone, schema v2/event sanitize/value truncation/envelope field protection/0600 permissions.
- `refusal-coverage.test.ts`: production-missed refusal samples regressions (short reply matches), neutral and NSFW positives and benign self-statement/technical-English/engineering-English negatives, existing pattern ids stay stable, meta-long classification, new pattern not in meta region, 「」 quotes do not trigger partial refusal, 63-entry snapshot (meta starts at 61; NSFW patterns 53–60 exercised before the meta pair), threshold boundaries (601–800 scans first 600, >800 only first 240, meta-only hits at 279 / misses at 281), leading-whitespace/CRLF normalization (`matchRefusal` / `deliveryIsThin`).
- `escalation.test.ts`: retry-escalation export shapes, attempt normalization and level 1/2 switch, visible/close tags and standalone marker, `maxBlockBytes` truncation and 256-byte floor, markers do not cross-talk with main/boost markers, `systemHasRetryEscalationMarker` scans only object-part text.
- `scripts/plugin-files.test.mjs`: `copyPluginTree` copies the full plugin tree and every relative import is reachable in the temp dir, replaces stale owned files but leaves unrelated files alone, never partially copies on missing entries, refuses `pluginDir === repoRoot`, refusal-matrix uses `copyPluginTree`.
- `scripts/status.test.mjs`: status resolution (preset/variant/rules/boost bytes and audit summary, `contentIsBuiltin`, boost builtin-equivalence against `DEFAULT_BOOST_MD`, missing preset/unsafe paths and rules/boost fallback warnings, config parse errors keep defaults semantics, model glob/variant handling, audit invalid lines and redacted errors, strict CLI flags and missing-workspace warning).
- `scripts/import-dsh-preset.test.mjs`: preset extraction (main/full/`--check`), default output and missing-`openSlot` failure, strict argument and package path validation, `openSlot` output and line-anchored marker/env/relative paths, `--check` and write safety (existing targets kept intact).
- `scripts/snapshot.test.mjs`: `createSnapshot`/`listSnapshots`/`restoreSnapshot` (manifest shape, same-second collision suffix, 32-char name trailing dot, tampered shard sha256/bytes rejection without writing any target, traversal manifest `relPath` rejection, global scope untouched by default, global restored only with `--global`, `--global` with home==workspace does not restore global, create rejects a symlinked snapshots root/mid-path components, CLI exit codes); symlink rejection cases skip where the platform cannot create symlinks.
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
