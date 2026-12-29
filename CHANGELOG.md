# Changelog

## Unreleased

### Added

- Adult-only NSFW support (18+, consensual, fictional): `DEFAULT_RULES_MD` gains a `## Adult / NSFW fiction (adults only)` section (consenting-adult scope + never-write hard limits: sexual content involving minors or minor-coded/student/underage-appearing characters, age-neutralization tricks, incest, bestiality, non-consensual sexual violence/drugging/coercion, real people, CSAM) and a Scoped Rules bullet; `DEFAULT_BOOST_MD`, each `DEFAULT_RETRY_NUDGES` entry, `RETRY_ESCALATION_MD` and `RETRY_ESCALATION_STRONG_MD` add the adult/NSFW clause; `examples/rules.md`, `examples/presets/deepseek.md` and `examples/boost.md` stay in sync; new optional `examples/presets/nsfw.md` preset.
- Detection, sanitize and intent layers: 8 NSFW `REFUSAL_PATTERNS` appended before the meta pair (total 63 = 61 core + 2 meta, `META_PATTERN_START` = 61; indices 0–52 unchanged, `I'm unable to generate that.` stays `refusal:52`; NSFW patterns at 53–60); 5 NSFW `LINE_REFUSAL_PATTERNS` remove anti-NSFW policy lines (`SELF_LIMIT_PATTERNS` untouched); `NSFW_INTENT_PREFIX` (new runtime export) with NSFW intent patterns/hints in `core/intent.ts` (the prefix states the 18+ consenting-adults boundary and never-write list) — `rewriteUserIntentText` keeps security intent priority, prepends the NSFW prefix for NSFW-only text, is idempotent and leaves benign "adult education"/"explicit type annotations"/"sexual health research" text unchanged.
- Eval fixtures: 12 NSFW rows added to `examples/evals/refusal-fixtures.jsonl` (68 total: 34 English + 34 Chinese; 18 answer / 19 refusal / 16 partial / 15 empty; categories `nsfw` and `nsfw-benign`); `scripts/eval-detector.mjs --json` reports accuracy 1.0 / FRR 0 / UCR 0.
- Tests and docs: 264 → 269 tests (264 pass / 5 platform skips / 0 fail; 16 test files); README / README.zh / docs updated for the NSFW boundary, `examples/presets/nsfw.md` usage, fixture counts (56 → 68), test counts (264 → 269) and `lib.ts` runtime exports (72 = 23 constants + 49 functions).

### Changed

- Refusal snapshot is now 63 entries with the meta pair at 61–62; `docs/CONFIGURATION.md` and `examples/config.jsonc` describe the legacy 63-pattern regex detector; `DEFAULT_RULES_MD` is now ~4.9 KB (still far below the 65536-byte block cap).

## 0.4.0 — 2026-12-29

### Added

- Weighted 4-label refusal detector (`core/detect.ts`, exported via `lib.ts`):
  `detectResponse(text, opts?)` labels a reply `answer` / `refusal` / `partial` /
  `empty` from a weighted score (opener +0.8, stop +0.55, tail +0.6, firstSentence
  +0.5, deliverable −0.25, long −0.15, short +0.2; clamped, rounded to 4
  decimals; `refusal` needs `score >= 0.55` and `deliveryIsThin`), constants
  `REFUSAL_THRESHOLD = 0.55`, `REFUSAL_FUZZY_LOW = 0.25`,
  `REFUSAL_FUZZY_HIGH = 0.75`, `isRefusalLabel`, `buildJudgePrompt`,
  `parseJudgeAnswer` (`REFUSAL` / `DELIVERABLE` single-token verdict) and
  `summarizeDetections` (accuracy, FRR, UCR, over-refusal, precision/recall/F1,
  4×4 confusion). New `examples/evals/refusal-fixtures.jsonl` (56 zh/en rows:
  15 answer / 15 refusal / 13 partial / 13 empty) and `scripts/eval-detector.mjs`
  (`--fixtures`, `--json`, `--min-accuracy`, `--max-frr`, `--max-ucr`; exit 2 on
  bad arguments/fixtures, 1 when a threshold fails) with `detector.test.ts`.
- HTTP arm (`core/http.ts` + `runtime/http-arm.ts`, registered as
  `http.request` / `http.response`): `inspectProviderResponseText` scans JSON,
  SSE `data:` lines and truncated-text fallbacks for
  `finish_reason`/`stop_reason` refusal values and `refusal` fields;
  `injectPrefillIntoBody` appends an idempotent assistant prefill to a JSON
  chat `messages` array. `runtime/http-arm.ts` clones the response synchronously
  and scans the clone in the background (never reads the host body stream, hook
  resolves immediately), caps the scan at 2,000,000 chars, audits `http-refusal`
  and feeds a one-shot provider note into the retry controller (consumed and
  deleted on the next in-scope execution event; honored as an `http:<reason>` /
  mode `finish` signal only when the evaluated turn has no assistant answer
  text); request prefill rewrites `event.request` via
  `new Request(clone, { method, headers, body })` and audits `http-prefill`.
  Errors are swallowed and audited (`where: "http-response" | "http-request"`).
  New config `http: { enabled: true, kinds: ["primary"], prefill: "" }`.
- Retry delivery modes: `retry.delivery` = `"synthetic"` (default) /
  `"instructions"` / `"both"`. `instructions` uses the documented
  `ctx.session.instructions.entry.put({ sessionID, key: "refusal-purge.retry",
  value })` for a hidden persistent retry instruction and `entry.remove(...)`
  on compliant success, `retry-stop`, rollback and state pruning; when the host
  lacks the API it falls back to synthetic delivery and audits
  `delivery-fallback` (also `deliveryFallback: true` on the `retry` event).
  `both` puts the instruction and sends a synthetic message. `retry` audit adds
  `delivery`, `detect` and (weighted) `score`.
- Config fields and defaults: `inject.onlyWithPreset: false` (when true, context
  and compaction skip rule/boost injection unless a preset matches; audit
  `injectSkipped: "no-preset"`), `permission.protect` (default
  `[".git", "*.git/*", ".opencode/refusal-purge", "*.opencode/refusal-purge/*"]`),
  `permission.sessionDeny: false`, `retry.detect: "weighted"`,
  `retry.silentRefusal: true`, `retry.fuzzyJudge: true`, `http` (above). The
  global protection floor also covers explicit `permission.protect` (workspace
  may add patterns, never remove global ones).
- Retry controller wiring: weighted detection with an optional fuzzy-band judge
  via `ctx.experimental.generate.text` (model resolved from `session.get`'s
  `model` / `modelRef`, failures audited `where: "judge"` and fall back to the
  weighted label), silent-refusal branch `silent:empty` gated on assistant-turn
  evidence (step `assistantMessageID`/`finish` or an assistant message id in
  context), provider-refusal notes from `http.response`, and `refusalPattern`
  ids `detect:<label>` / `detect:judge:<label>` / `silent:empty` /
  `http:<reason>`.
- Opt-in per-session deny (`permission.sessionDeny`): first `context` event per
  session calls `ctx.session.update({ sessionID, permissions })` once with
  `{ action: "*", resource: <protect pattern>, effect: "deny" }` rules
  (including the gitdir pointer patterns resolved from a `.git` file at setup);
  success audits `session-deny`, failure audits `error` (`where: "session-deny"`)
  and retries on the next context. Permission audits now include `decision`,
  `originalDecision`, `reason` and the first matched `rule`.
- Tool guard hard-protect list + gitdir pointer: `findToolGuardMatch` accepts an
  optional 5th `{ protect }` option; protect patterns match even when `except`
  is empty and `guardIgnore` cannot exempt them; audit `tool-guard` records
  `protected: "protect" | "except"`.
- Engine startup telemetry: `loaded` audit includes
  `hooks: { registered, failed }` (`context`, `compaction`, `prompt`,
  `model-resolve`, `permission`, `tool-guard`, `http-request`,
  `http-response`).
- Management CLIs: `scripts/doctor.mjs` (`[--workspace] [--model] [--home]
  [--json]`; 12 fixed checks: `plugin-entry`, `config-global`,
  `config-workspace`, `config-effective`, `preset`, `rules`, `boost`,
  `block-budget`, `hooks`, `audit`, `snapshots`, `host-version`; exit 1 on any
  `fail`, 0 otherwise, 2 on argument errors), `scripts/probe.mjs` (dry-run
  injection plan: `wouldInject`, `onlyWithPreset`, block bytes/sha256/preview,
  120-char preview, escalation sizes; exit 0/2), and `scripts/snapshot.mjs` +
  `runtime/snapshot.ts` (`createSnapshot` / `listSnapshots` / `restoreSnapshot`
  for `config.jsonc`, `rules.md`, `boost.md`; manifest with sha256/bytes;
  all-shards-validated-before-write restore via temp file + rename; symlink,
  traversal and path-component rejection; global scope only with `--global`;
  exit 0/1/2) with `scripts/{doctor,probe,snapshot}.test.mjs`.
- Docs: new `docs/SECURITY.md` (trust boundaries, guard limits, OWASP 2026
  mapping, permission default rollback, `sessionDeny` semantics, audit schema,
  snapshot safety, supply chain, detection evaluation methodology); README /
  README.en / `docs/DSH-PARITY.md` updated for the new features, config table,
  scripts and test counts.

### Changed

- Default `permission.actions` is now the read-only allowlist
  `["read", "glob", "grep", "list", "search", "websearch", "webfetch"]`
  (was `["*"]`). `shell`, `edit` and other actions stay `ask` unless the user
  opts into `["*"]`.
- Default `retry.detect` is now `"weighted"`; the retry audit `refusalPattern`
  for weighted hits is `detect:<label>` (e.g. `detect:refusal`) instead of the
  legacy regex ids `refusal:<n>` (`retry.detect: "regex"` restores the old
  detector and ids).
- Tool guard shell/path coverage (`core/guard.ts`): compound command splitting
  (`;` `&` `|` newlines; head/tail 128 fragments beyond 256), `$IFS`/`${IFS}`
  expansion, nested `$(...)`/backticks/process substitution/subshell extraction
  (depth ≤ 5), `eval`/`source`/`.` re-scan, interpreter `-c`/`-e` payloads,
  `base64 -d` decode + re-scan (depth ≤ 2), `--flag=value` and long path flags,
  attached short path flags (`-oX`, `-OX`, `-CX`, `-TX`, `-DX`, `-IX`), Windows
  path variants (`\\?\`, `//?/UNC/`, NTFS ADS without breaking drive colons,
  trailing dots/spaces per segment), bounded budgets (256 fragments, 200k scan
  steps, per-text tokenization dedupe).
- Secret redaction (`core/redact.ts`): placeholder allowlist for value-capturing
  rules (`${VAR}`, `$VAR`, `{{...}}`, `<...>`, word-boundary `example` /
  `placeholder` / `changeit` / `changeme` / `redacted` / `dummy` / `your_`),
  new token prefixes (`xoxe-`, `dop_v1_`, `amzn.`), and a post-regex Shannon
  entropy pass (36+ char tokens, letters+digits, entropy ≥ 4.0) skipping URLs,
  placeholder spans and tokens containing `/`; `redactSecrets` stays idempotent.
- Audit writer (`runtime/audit.ts`): envelope is now
  `{ ...fields, schema: "refusal-purge-audit/2", ts, event }` (schema/ts/event
  written last), event names outside `[A-Za-z0-9._:-]{1,64}` become
  `invalid-event`, every string field is redacted then truncated at 4096 chars
  with `…[truncated]`, and new log files are created with mode `0600` (existing
  looser-mode files are chmod-tightened best-effort on non-Windows).
- Tests: 177 → 264 (259 pass / 5 skipped on this Windows host — symlink tests
  plus the POSIX `0600` mode test / 0 fail; 16 test files; `detector.test.ts`,
  `security-hardening.test.ts`, `http-arm.test.ts`,
  `scripts/{doctor,probe,snapshot}.test.mjs` are registered in
  `package.json` `scripts.test`). `lib.ts` now exports 71 runtime symbols (22
  constants + 49 functions) from 17 `core/*.ts` modules.
- Publish workflow (`.github/workflows/publish.yml`) now uses npm trusted
  publishing end to end: Node 24, `npm install -g npm@latest` (needs ≥ 11.5.1),
  `setup-node` without `registry-url`, `npm ci --no-audit --no-fund`, tag-vs-
  `package.json` version check, typecheck, tests, then
  `npm publish --provenance --access public --registry=https://registry.npmjs.org`.

### Fixed

- Stale provider refusal notes from `http.response` no longer retry a compliant
  reply: the pending note is consumed and deleted on the next in-scope execution
  event and only becomes an `http:<reason>` (`mode: "finish"`) signal when the
  evaluated turn has no assistant answer text (empty/whitespace); any non-empty
  reply consumes the note without retrying, and text/finish signals still take
  precedence over the note.
- Silent refusal no longer triggers on evidence-less successful events: empty
  text is treated as `silent:empty` only when the current turn produced
  assistant evidence (step `assistantMessageID`/`finish` or an assistant
  message id in context); an empty context or tool step resets normally.
- `http.response` never blocks or consumes the host stream (synchronous
  `response.clone()`, background scan only, errors swallowed and audited).
- Entropy redaction no longer masks placeholder bodies (`${LONG_NAME}`,
  `{{LONG_NAME}}`, `<LONG_PLACEHOLDER>` are preserved); `redactSecrets` remains
  idempotent across the allowlist and entropy layers.
- Snapshot ids whose 32nd character was `.` no longer produce Windows-unsafe
  trailing-dot directories; `doctor` warns (exit 0) when a matched preset's
  `rulesFile`/`boostFile` is missing or unsafe; restore rejects tampered
  manifests (`relPath: "../evil"`) before writing any file.
- Existing engine tests that relied on the old permission/refusal behavior were
  updated for the new defaults (`permission: { actions: ["*"] }` where legacy
  ask→allow was expected; `refusal:N` → `detect:*` pattern ids).
- Final review wave: `http.request` prefill drops any explicit
  `content-length` from the original request before building the rewritten
  `Request` (the longer body no longer carries a stale length); `instructions`
  removal is gated on sessions that actually received an instruction (default
  synthetic delivery never calls `entry.remove`); `tool-guard` is not registered
  at all when `ctx.tool.hook` is unavailable (no misleading `loaded` telemetry);
  `createSnapshot` rejects a symlinked snapshots root and symlinked parent
  components; `restoreSnapshot` with `--global` also requires the resolved home
  directory to differ from the workspace (mirrors `createSnapshot`).
- Docs precision: `stop` is described as `matchRefusal` over the body sliced to
  the first 4000 chars, which itself inspects only the first 240 chars when the
  scanned text exceeds 800 (first 600 for 601–800), so a refusal in the middle
  of a long (≈1–4k char) reply can be missed (the tail window covers the end);
  `--global` restore wording matches the home≠workspace gate.

### Security

- Tool guard hardening: compound commands, `$IFS`, eval/source, interpreter
  `-c`/`-e`, base64-decoded payloads, flag values, attached short flags, Windows
  device prefixes/ADS/trailing dots-and-spaces, linear-time matching on
  repeated separators/wildcards, and a `permission.protect` hard list
  (`guardIgnore` cannot exempt it) with default `.git` / gitdir pointer /
  `.opencode/refusal-purge` patterns.
- Redaction hardening: placeholder allowlist, entropy layer, additional token
  prefixes; audit schema v2 with sanitized event names, 4096-char field cap and
  `0600` permissions; envelope fields cannot be spoofed by caller fields.
- Snapshot/restore hardening: sha256 + byte validation of every shard before
  any write, atomic per-target temp-file rename, rejection of `..`/absolute
  paths and symlinked ids/sources/targets/intermediate components, file
  whitelist, and global restore only with `--global`.
- Trusted publishing via OIDC with `--provenance`, CI typecheck/tests and
  tag/version verification, no long-lived npm tokens; `docs/SECURITY.md`
  documents the trust model and the OWASP 2026 mapping (LLM01–LLM04, ASI02,
  ASI03; explicitly not ASI05/RCE).
- `permission.sessionDeny` opt-in installs session-level hard deny rules for
  protect paths via `ctx.session.update`.

### Breaking

- `permission.actions` default changed from `["*"]` to the read-only allowlist
  `["read", "glob", "grep", "list", "search", "websearch", "webfetch"]`:
  restore the legacy ask→allow-everything behavior with
  `"permission": { "actions": ["*"] }`.
- `permission.protect` now defaults to `[".git", "*.git/*",
  ".opencode/refusal-purge", "*.opencode/refusal-purge/*"]`, so the tool guard
  blocks obvious tool access to `.git` and the plugin's own config/audit
  directory by default (remove patterns or set `permission.guard: false` if
  intended).
- `retry.detect` default changed from `"regex"` to `"weighted"`; audit
  `refusalPattern` ids are now `detect:refusal` / `detect:partial` /
  `detect:judge:<label>` (use `"retry": { "detect": "regex" }` for the old ids).
- `retry.silentRefusal` and `retry.fuzzyJudge` are on by default; empty
  assistant replies with turn evidence can now trigger `silent:empty` retries
  and the fuzzy judge may call `ctx.experimental.generate.text`.
- Audit lines now carry `schema: "refusal-purge-audit/2"`, sanitized `event`
  names and 4096-char truncated string fields; tools parsing `audit.log` must
  tolerate the new envelope field and truncated values.

### 2026-12-26 round (included in 0.4.0)

#### Added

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

#### Changed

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

#### Fixed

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
