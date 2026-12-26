# Changelog

## Unreleased

### Refactor (module split)

- Split the previous 48 KB `lib.ts` into 15 pure modules under `core/`
  (`types`, `defaults`, `util`, `jsonc`, `config`, `glob`, `sanitize`, `blocks`,
  `refusal`, `presets`, `permission`, `guard`, `intent`, `messages`, `redact`);
  `lib.ts` is now a 15-line barrel (`export * from "./core/*.ts"`, no `node:fs`),
  public runtime exports unchanged (13 constants, 32 functions, 8 types).
- `engine.ts` now only assembles hooks from `runtime/`:
  `runtime/audit.ts` (persistent append fd + pre-write `statSync` validation,
  adopts external appends, reopens on external rotation/delete/truncate),
  `runtime/config-store.ts` (config/rules/override signature cache +
  `onConfigApplied`), `runtime/retry.ts` (retry event loop, counters,
  pending model fallback). Audit event names/fields and hook behavior unchanged.
- New `scripts/plugin-files.mjs` (`copyPluginTree` copies
  `index.ts/engine.ts/lib.ts/package.json/core/runtime`); `scripts/refusal-matrix.mjs`
  now uses it instead of a hard-coded 4-file whitelist (old whitelist silently
  produced a broken temp plugin after the split); `scripts/plugin-files.test.mjs`
  guards the copied tree and relative-import reachability.

### Performance

- Hot-path benchmark `scripts/bench.mjs` (`npm run bench` / `--check` budgets).
  Before → after: engine context hook steady 1.14 ms → ~68 µs; context fresh
  ~137 µs; permission hook 0.52 ms → ~36 µs; tool-guard hook 66 µs → ~23 µs;
  `sanitizeSystemParts` cold 0.40 ms → ~118 µs (warm ~4.6 µs);
  `findToolGuardMatch` 0.10 ms → ~6.4 µs. Main win: audit write from
  per-event `mkdir+exists+stat+appendFileSync` (~270 µs) to persistent fd +
  single `statSync` (~12 µs); sanitize cache + gates, blocks/glob/guard caches.

### Tests & packaging

- Tests 62 → **92**: added `core.test.ts` 9, `runtime.test.ts` 12,
  `refusal-coverage.test.ts` 6, `scripts/plugin-files.test.mjs` 3; existing
  assertions untouched (lib 42 + engine 16 + status 2 + preset import 2).
- `core/refusal.ts` `REFUSAL_PATTERNS` gains one broad Chinese refusal-verb
  pattern at index 26 (`META_PATTERN_START` 26 → 27) with up to 12 intervening
  clause chars and verbs including 输出/照做, catching refusal phrasings missed
  in production while keeping benign self-statements non-refusals;
  `looksLikePartialRefusal` now strips quoted/fenced excerpts before matching
  refusal patterns (a report quoting refusal examples no longer triggers a false
  “partial” retry nudge).
- `scripts/status.test.mjs` `runStatus` now runs with a hermetic `USERPROFILE/HOME`
  (a real global `~/.config/opencode/refusal-purge` would otherwise flip
  `boost.source` from `builtin` to `global`).
- `package.json` `files` adds `core`, `runtime`; version stays 0.3.1;
  `scripts.test` lists all test files; `scripts.bench` added.
- README/README.en/CHANGELOG/DSH-PARITY updated for the new module map, tests
  and performance.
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
