# Changelog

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
  last-known-good config on parse errors; fail-open hooks.
- 23 unit tests (`node --test lib.test.ts`).
