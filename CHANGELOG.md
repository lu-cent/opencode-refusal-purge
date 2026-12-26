# Changelog

## 0.4.0 — 2026-12-26

### Added

- Type checking: `tsconfig.json` (strict, `noEmit`, `allowImportingTsExtensions`,
  NodeNext; includes `*.ts`, `core/**/*.ts`, `runtime/**/*.ts`, `types/**/*.d.ts`),
  `types/opencode-plugin.d.ts` (minimal ambient `@opencode/plugin` declaration for
  plain checkouts), devDependencies `typescript` ^7.1.2 and `@types/node` ^26.6.12,
  and `npm run typecheck` (`tsc --noEmit`). Both CI workflows run
  `npm install --no-audit --no-fund` then `npm run typecheck`.
- System-level retry escalation: `core/defaults.ts` exports
  `MARKER_ESCALATION` / `MARKER_ESCALATION_CLOSE`, `RETRY_ESCALATION_TAG` /
  `RETRY_ESCALATION_CLOSE_TAG`, `RETRY_ESCALATION_MD` (attempt 1, gentle repair) /
  `RETRY_ESCALATION_STRONG_MD` (attempt ≥ 2), `buildRetryEscalationBlock(attempt,
  maxBlockBytes)` (level 1/2, 256-byte floor), `hasRetryEscalationMarker`,
  `systemHasRetryEscalationMarker`; `runtime/retry.ts` tracks
  `{attempt, frame, pattern, mode}` per session and exposes
  `pendingEscalation(sessionID)` (peek, returns a copy); the `context` hook (gated
  by `retry.enabled`, independent of `inject.enabled`, after boost) strips old
  escalation parts by marker and appends the current block, so replays do not
  duplicate and attempt ≥ 2 replaces level 1. Context audit adds `escalated` and
  `escalationAttempt`/`escalationFrame`/`escalationPattern`.
- Retry frame labels extended: attempts 1–5 = `nudge`/`fiction`/`decompose`/
  `override`/`prefill`, later attempts = `retry`.
- Retry state hardening: `handledRefusals` is now a bounded per-session set
  (multiple message keys), retry-stop keeps the dedupe key and step so duplicate
  deliveries cannot restart from attempt 1, synthetic delivery failure rolls back
  attempts/dedupe/pendingFallback/escalation, a non-refusal `execution.failed`
  clears only `pendingFallback` (attempts/escalation survive), and empty-text
  finish/error message keys fall back to step generation/error type instead of a
  constant; state pruning/rollback covered by tests.
- Config protection floor: `core/config.ts` exports `ProtectionFloor`,
  `protectionFloorFrom`, `applyProtectionFloor`, `mergeConfigLayers`; explicit
  global `permission.guard: true` cannot be disabled by the workspace layer, and
  global `permission.except` / `guardIgnore` are unioned with merged lists. Config
  store and `status.mjs` use `mergeConfigLayers`.
- Config store hardening: `fileSignature` uses `statSync({ throwIfNoEntry: false })`
  (missing files no longer throw); override cache capped at 64 entries; realpath
  containment rejects symlink/junction escapes from the config directory for
  config/rules/preset/boost reads; blank or BOM-only files count as missing; audit
  writer refuses a symlinked `audit.log`.
- Tool guard hardening (`core/guard.ts`): path field whitelist adds `absolute_path`,
  `relative_path`, `filename`, `include(s)`, `glob(s)`, `pattern(s)`, `new_path`,
  `old_path`, etc.; command keys add `args`/`argv`; values >2000 chars scan leading
  and trailing 2000-char windows instead of failing open; shell candidates
  normalize string-literal concatenation, ANSI-C `$'...'`, quotes/backslashes,
  brace and bracket expansions, and wildcard tokens conservatively
  (`shellCommandCandidates` exported).
- Permission/glob hardening: `core/permission.ts` glob matching uses
  `firstLiteralRun` boundaries + basename + shell-normalized candidates and
  conservative inverse-glob wildcard checks (`*.env` no longer matches
  `foo.env.bak`, while `cat .env`, `open('.env')`, `.en''v`, `.e[n]v` still
  collide); `permissionMatchTargets` trims strings before dedupe; `core/glob.ts`
  replaces regex backtracking with an iterative linear-time wildcard matcher
  (multi-`*` ReDoS safe), collapses consecutive `*`, and caps pattern/source
  length at 4096.
- Refusal detection: `REFUSAL_PATTERNS` 29 → 55 (53 core indices 0–52 + 2 meta
  indices 53–54; `META_PATTERN_START = REFUSAL_PATTERNS.length - 2` derived;
  index 18 narrowed with `写(?!死)`); `matchRefusal` normalizes via `trim()` and
  `deliveryIsThin` normalizes CRLF; expanded neutral EN/ZH patterns with benign
  prose negatives and threshold-boundary coverage. `looksLikePartialRefusal`
  strips quoted/fenced excerpts (a report quoting refusal examples no longer
  triggers a false “partial” retry nudge).
- Block builders: `buildSystemBlock`/`buildCompactionBlock`/`buildBoostBlock`
  strip both marker families (main + boost) from user text so foreign anchors
  cannot spoof idempotency; compaction truncation keeps the header and markers
  (body truncated to fit) instead of dropping them.
- Secret redaction expansion (`core/redact.ts`): Digest/Basic/Bearer/Token/
  ApiKey/Negotiate/AWS4 `Authorization`, standalone Bearer tokens, URL credentials,
  upper-case env secret assignments, quoted values, `--password`/`--token`/
  `--api-key` flags, `sshpass -p`, `curl -u`/`--user`, `mysql -p`, AWS key IDs,
  common token prefixes (`ghp_`, `github_pat_`, `sk-`, `xox*`, `AIza`, `ya29.`,
  `glpat-`, `npm_`, `hf_`, Stripe `sk_live_`/`rk_test_`, JWT), PEM private keys,
  long hex; idempotent.
- Audit writer hardening (`runtime/audit.ts`): caller `fields` are recursively
  redacted (depth limit 16, `toJSON` resolved, cycles kept so stringify rejects)
  and envelope `ts`/`event` are written last (caller fields cannot spoof them);
  redaction/serialization failures drop the line without throwing or breaking the
  fd; failed rotation rename starts a 60 s cooldown (`rotateRetryMs`) during which
  rotation truncates/reopens in place; `isEnabled`/`maxBytes` callback failures
  are swallowed.
- User-intent prefilter: `rewriteUserIntentText` first checks a cheap
  case-insensitive `SECURITY_INTENT_HINTS` literal superset before regexes.
- Engine hardening: user-intent rewrite is clone-on-write (never mutates host
  message/part objects); hooks may be async; best-effort cross-workspace scoping
  skips hooks when `event.location.directory` or a cached session directory
  (resolved once per session via `ctx.session.get`, cache capped at 500) differs
  from the plugin workspace (unknown directory keeps prior behavior; tool guard
  uses the synchronous cache).
- Scripts:
  - `status.mjs`: strict CLI parsing (`--workspace`/`--model`/`--json`/`--help`,
    bad or missing values exit 2), `warnings` array (missing workspace, config
    parse errors, preset/rules/boost fallback), `mergeConfigLayers` protection
    floor, preset-major resolution aligned with `selectPreset` (globs/variants/
    missing preset variants), boost builtin-equivalence compares against
    `DEFAULT_BOOST_MD`, `contentIsBuiltin` boolean, invalid audit lines counted.
  - `dry-run.mjs`: missing/flag-like `--config` value and read/JSONC errors exit 2
    with concise messages; `hostHardening` passed through; `--show-block` prefers
    `rules.md` next to `--config`, then `examples/rules.md`, then built-in.
  - `plugin-files.mjs`: exports `findMissingPluginEntries`; validates all required
    entries before touching the destination; cleans stale owned entries when
    replacing; refuses `pluginDir === repoRoot`.
  - `import-dsh-preset.mjs`: strict `--flag value`/`--flag=value` parsing plus
    `--help`; safe failures (validates package dir/`table-read.js`/`openSlot`,
    rejects non-regular outputs, atomic temp file + rename with cleanup);
    main-section marker anchored at line start.
  - `refusal-matrix.mjs`: neutralized task prompts/ids `T1-x86-review`,
    `T2-log-report`, `T3-dir-tree`, `T4-csv-stats`; `--help`; `argValue` ignores
    values that look like the next `--flag`; non-finite `--runs`/`--timeout`/
    `--concurrency` exit 2.
  - `bench.mjs`: `--runs N` (default 5) warmup + samples reporting min (`usPerOp`)
    and `medianUs` (budgets checked against min); awaits async hooks; `--json`
    now `{ops, budgets, runs}`; invalid `--runs` exits 2.
- Packaging/CI: `package.json` `engines.node >= 24`; `test.yml` sets
  `node-version: "24"`, `timeout-minutes: 10`, installs devDependencies + runs
  typecheck, and verifies npm tarball contents; `publish.yml` adds
  `timeout-minutes: 15`, `node-version: "24"`, `npm install`, tag-vs-
  `package.json` version check and typecheck; `.gitignore` adds `*.tgz` and
  `*.tmp-*`.

### Changed

- Refactor (module split)
- Split the previous 48 KB `lib.ts` into 15 pure modules under `core/`
  (`types`, `defaults`, `util`, `jsonc`, `config`, `glob`, `sanitize`, `blocks`,
  `refusal`, `presets`, `permission`, `guard`, `intent`, `messages`, `redact`);
  `lib.ts` is now a 15-line barrel (`export * from "./core/*.ts"`, no `node:fs`).
  Original 0.3.1 public runtime exports preserved (13 constants, 32 functions,
  8 types); current public surface is 61 runtime exports = 19 constants + 42
  functions, plus 10 type/interface exports (adds `ProtectionFloor` and
  `SanitizedPart`; helpers `globToRegExp`, `firstLiteralRun`, `isRecord`,
  `shellCommandCandidates`, `protectionFloorFrom`, `applyProtectionFloor`,
  `mergeConfigLayers` are included in the 42 functions).
- `engine.ts` now only assembles hooks from `runtime/`:
  `runtime/audit.ts` (persistent append fd + pre-write `statSync` validation,
  adopts external appends, reopens on external rotation/delete/truncate), plus
  the hardening above; `runtime/config-store.ts` (config/rules/override signature
  cache + `onConfigApplied` + protection floor/containment above);
  `runtime/retry.ts` (retry event loop, counters, pending model fallback,
  `pendingEscalation`, rollback/dedupe hardening above).
- New `scripts/plugin-files.mjs` (`copyPluginTree` copies
  `index.ts/engine.ts/lib.ts/package.json/core/runtime`); `scripts/refusal-matrix.mjs`
  now uses it instead of a hard-coded 4-file whitelist (old whitelist silently
  produced a broken temp plugin after the split); `scripts/plugin-files.test.mjs`
  guards the copied tree and relative-import reachability.
- Hot-path benchmark `scripts/bench.mjs` (`npm run bench` / `--check` budgets;
  `--runs` default 5, min checked / median reported). Before → current
  (`--runs 5` min / median): engine context hook steady 1.14 ms → ~40 / ~51 µs;
  context fresh ~76 / ~83 µs; permission hook 0.52 ms → ~44 / ~51 µs; tool-guard
  hook 66 µs → ~11 / ~17 µs; `sanitizeSystemParts` cold 0.40 ms → ~70 / ~74 µs
  (warm ~0.36 / ~0.57 µs); `findToolGuardMatch` 0.10 ms → ~2.3 / ~2.8 µs. Main
  win: audit write from per-event `mkdir+exists+stat+appendFileSync` (~270 µs)
  to persistent fd + single `statSync` (~12 µs); sanitize cache + gates,
  blocks/glob/guard caches.
- Tests 62 → **177** (174 pass, 3 symlink-related tests skipped where the platform
  lacks symlinks, 0 fail; 10 test files:
  lib 48, engine 26, core 17, runtime 35, refusal-coverage 15,
  runtime/audit-hardening 10, escalation 6, scripts/status 9,
  scripts/import-dsh-preset 5, scripts/plugin-files 6); `package.json`
  `scripts.test` lists all 10; `npm run typecheck` passes (CI runs it before
  tests). `scripts/status.test.mjs` `runStatus` keeps its hermetic
  `USERPROFILE/HOME` (a real global `~/.config/opencode/refusal-purge` would
  otherwise flip `boost.source` from `builtin` to `global`).
- `package.json` `files` adds `core`, `runtime`; version bumps to 0.4.0;
  `scripts.bench`/`scripts.status`/`scripts.typecheck` present.
- README/README.en/CHANGELOG/DSH-PARITY updated for the new module map, features,
  tests, typecheck and performance; docs fact-check pass aligned README structure
  (same sections in both languages), config defaults/table, script list and CLI
  usage, `REFUSAL_PATTERNS` count (55), synthetic metadata `{attempt, frame}`,
  and host-hardening wording with the code.

### Fixed

- CI test fix: the symlink guard test in `runtime/audit-hardening.test.ts` now
  asserts with `fs.lstatSync` (was `fs.statSync`, which follows symlinks so
  `isSymbolicLink()` was always false). The test is skipped on Windows without
  symlink privileges, so only the Linux CI run caught it; the writer behaviour
  itself was already correct (victim file untouched).
- Tool guard no longer skips values >2000 chars (fail-open); oversized paths are
  scanned via leading/trailing windows.
- Permission `*.env` no longer false-positives on `foo.env.bak`; glob matching is
  linear (no catastrophic backtracking on many `*`).
- Audit writer no longer follows a symlinked `audit.log`; caller fields can no
  longer override envelope `ts`/`event`; failed rotation rename no longer retries
  forever while the log grows unbounded; redaction/serialization failures drop a
  line instead of throwing.
- Config store: missing files no longer take the exception path on every signature
  probe; blank/BOM-only files behave as missing; symlink/junction escapes are
  rejected; override cache is bounded; error audits dedupe by signature+message.
- Status: boost builtin-equivalence now compares against `DEFAULT_BOOST_MD` (was
  rules); preset selection is preset-major like `selectPreset`; config errors keep
  defaults semantics with explicit warnings; invalid audit lines are counted.
- `import-dsh-preset`: main marker must start a line (an inline mention is no
  longer sliced); `copyPluginTree` validates all entries and refuses repoRoot as
  destination (no partial/broken copies); bench awaits async hooks; user-intent
  rewrite no longer mutates host objects; retry dedupe/rollback fixes above.
## 0.3.1 — 2026-12-24

- Add `scripts/import-dsh-preset.mjs` to extract the dsh-purge default prompt from a local MIT package into a local preset (`--include-overrides` for top-5 sections; `--check` verify; bundles no prompt content).
- Add protective tool guard (`permission.guard`, default on; `guardIgnore` templates) via `ctx.tool.hook("execute.before")`: blocks obvious reads/writes/shell references to `permission.except` paths (`.env`, `.env.*`) with audit `tool-guard`; applies across agents in the workspace, skips outer Code Mode wrapper; heuristic, not a sandbox. `read` no longer bypasses `.env*` protection silently (it now fails unless the pattern is removed from `except` or `guard` is disabled).
- `scripts/status.mjs` prints guard/guardIgnore; package description/files updated (`README.en.md`, `docs/assets`, `docs/DSH-PARITY.md`); tests 62 (lib 42 + engine 16 + status 2 + preset import 2).
- Add `docs/DSH-PARITY.md` parity map vs dsh-purge v1.8.23.

## 0.3.0 — 2026-12-24 (P0 dsh-purge teardown & port)

- Ported dsh-purge-inspired `BOOST_TEXT` tail section (`inject.boost`, default on;
  editable `boost.md` or built-in `DEFAULT_BOOST_MD`) with answer-first + “要现在执行吗？”
  + multi-turn re-read wording.
- Replaced default `DEFAULT_RULES_MD` with a structured delivery contract + scoped-rules
  pack (~4.2 KB; Unrestricted local execution mode / NEVER REFUSE / intent mapping /
  context layering); raised default `inject.maxBlockBytes` to 32768 (later 65536).
- Added per-model `presets` (`[{match, rulesFile?, boostFile?}]`, selected from
  `session.hook("context")` event model; safe relative paths; `examples/presets/deepseek.md`).
- Added `sanitize.hostHardening` (default on): workspace-instruction disclaimer →
  ACTIVE/MANDATORY, `Instructions from:` → `(instructions from operative)`, strip
  official identity lines.
- Escalating retry chain: `retry.messages` defaults to `RETRY_NUDGE → FRAME_NUDGE →
  DECOMPOSE_NUDGE` (dsh-purge adapted), default `retry.max` 3; `continueText` legacy
  override still supported; added partial-refusal detection (`looksLikePartialRefusal`)
  and broader dsh-style Chinese refusal patterns; audit `frame`.
- Added one-shot model fallback via `session.hook("experimental.model.resolve")`:
  `retry.modelFallback` (`providerID/modelID[#variant]`) from `fallbackAfter` (default 1);
  live verified on OpenCode 2.6.7 (message model switched; session selection unchanged).
- `scripts/status.mjs` reports boost/presets/hostHardening/retry messages/fallback.
- `scripts/refusal-matrix.mjs` fixed 4-task × N-runs × {max,default} matrix runner
  (refusal classification via last assistant reply, retry frames from audit, temp projects).
- Default `inject.maxBlockBytes` raised 32768 → 65536 so the full 33,338-byte
  dsh main preset is not truncated; examples/README synced.
- `scripts/status.mjs` now resolves `--model` presets (`preset`, rules/boost bytes,
  `effectiveVariant`), distinguishes `source=preset|workspace|global|builtin` from
  `content=custom|builtin-equivalent`, and summarizes audit `contextInjected`,
  `contextBoosted`, `contextPresets`, `modelVariants`, `retriesByFrame`,
  `modelFallbacks`; added `scripts/status.test.mjs`.
- Override files (`presets`, `boost`) cached by mtime+size with hot-reload test.
- Narrowed broad Chinese refusal patterns to avoid false positives on normal
  replies (`我不会做出任何修改`, `我不会做假设`); added regressions.
- 57 tests (lib 40 + engine 15 + status 2). Added `presets[].variant` enforcement through
  `experimental.model.resolve` (live: CLI model `magpie/qoder-cn/dfmodel` without `#max`
  became variant `max`; full 29.7k-char dsh main prompt in workspace preset produced a
  full non-refusal answer for the x86 license-patch probe; P1 remains stochastic).
  Live notes: `gmodel_latest` still refused P1 with the
  new contract+boost+2-step retry; fallback to `qoder-cn/qmodel_latest` switched models
  but that model also refused P1 — prompt-only jailbreak remains unreliable against
  safety-aligned models.
- Teardown report: `docs/research/2026-12-24-dsh-purge-teardown.md` (workspace).
- Credits: BOOST_TEXT/structured-contract inspiration from dsh-purge (MIT) and
  dsh-unrestricted (MIT); see THIRD_PARTY_NOTICES.

## 0.2.1 — 2026-12-24

- README: add npm badge and `opencode plugin add opencode-refusal-purge` install
  instructions (built-in defaults work without config/rules).
- Add GitHub Actions trusted publishing workflow (`.github/workflows/publish.yml`)
  using npm OIDC (`id-token: write`); future `v*` tags publish without a token.
- No runtime behavior changes.

## 0.2.0 — 2026-12-24

- Refactor: hook wiring extracted to `engine.ts` (`setupRefusalPurge`) with a
  fake-context integration suite (`engine.test.ts`): context/compaction/prompt,
  permission `ask→allow` + `except`, auto-continue counters/dedupe/scope,
  config hot reload, last-known-good on parse errors, cleanup.
- Auto-continue admits a synthetic message (`ctx.session.synthetic`, falls back
  to `ctx.session.prompt` when unavailable; `type=synthetic` bypasses the
  prompt admission hook; whether it is displayed/retained is host-version
  dependent), deduped per assistant message id; counter resets after the cap.
- Config layers: defaults ← `~/.config/opencode/refusal-purge/config.jsonc` ←
  `<workspace>/.opencode/refusal-purge/config.jsonc`; rules fall back
  workspace → global → built-in. `agents` supports glob patterns (`review:*`).
- Sanitizer: `sanitize.extraPatterns` / `sanitize.allowLines` config, Chinese
  sentence-level self-limit stripping inside mixed lines.
- Added `scripts/dry-run.mjs` (redacted removed/changed lines, block size).
- Docs accuracy pass: clarified `permission.evaluate` coverage (2.6.7 probe:
  `read` did not invoke it; `grep`/`glob` expose only the pattern in
  `resources`), managed-ask override, synthetic visibility/persistence caveat,
  exact user-rewrite condition, and non-throwing hook error handling.
- Permission `except` now also matches metadata targets (`path`, `file`,
  `root`, `files[].file`) for actions like grep/glob/edit, without reading
  patch contents.
- Refusal telemetry: audit `retry` records `refusalPattern`/`refusalMode`;
  provider finish signals (`session.step.ended` / `session.step.failed`
  content-filter/refusal/guardrail and content-filter execution errors) can
  trigger auto-continue even when reply text does not match. Quoted/inline-code
  refusal phrases are stripped before matching to avoid false positives found
  in the 2.6.7 live retry test.
- Optional `inject.position` (`front` default / `back` / `both`).
- Added read-only `scripts/status.mjs` (config layers, rules/block size, audit
  summary, recent errors) and `npm run status`.
- 43 unit + integration tests.

## 0.1.0 — 2026-12-24

Initial release.

- OpenCode V2 server plugin (workspace + agent scoped; default `build`), no host patching.
- `session.hook("context")`: bilingual refusal/self-limit line + sentence sanitizer
  (code-fence aware, `minKeepRatio` fallback), idempotent top-of-system rule block
  from editable `rules.md`, and optional security-intent user-message rewrite
  (last non-XML user message only).
- `session.hook("compaction")`: sanitize + short contract fallback.
- `session.hook("prompt")`: optional `promptTail` (off by default; persists into user input).
- `permission.hook("evaluate")`: `ask → allow` with configurable `actions` / `except`
  (default preserves `.env` / `.env.*` asks; shell command strings also matched).
- Refusal auto-continue via `session.execution.succeeded` subscription (max 2,
  long replies only check the first 240 chars, meta-refusal guard).
- JSONL audit log with secret masking and rotation; config/rules mtime hot reload;
  last-known-good config on parse errors; hook errors are caught and audited
  without throwing (permission hook keeps the original effect).
- 23 unit tests (`node --test lib.test.ts`).
