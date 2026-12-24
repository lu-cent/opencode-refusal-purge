# Changelog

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
