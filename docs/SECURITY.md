# Security notes

[Back to README](../README.md) · [Docs index](README.md)

`opencode-refusal-purge` is an operator-side OpenCode V2 plugin: it injects a work-contract prompt, sanitizes refusal rhetoric, retries refusals, and relaxes ask-only permissions. This document records its trust boundaries, what its guard does and does not enforce, how it maps to the 2026 OWASP lists, and the guarantees of its audit, snapshot and release tooling. It describes the current implementation; it is not a security certification.

## Threat model and trust boundaries

- **Unsigned plugin, full host privileges.** OpenCode does not sign or sandbox plugins. The plugin runs in the host process with the user's privileges: it can read/write the workspace, read global config and call host hooks. Install only code you have reviewed.
- **Auto-update semantics.** Installing by bare name or range (`opencode plugin add opencode-refusal-purge`, `@latest`, `@^0.4.0`) resolves and fetches the newest matching version at startup and re-checks every 24 hours (a failed update keeps the previous version). Pin an exact version (`@0.4.0`) or a git commit for reproducible behavior.
- **Repository/workspace config is untrusted for the protection floor.** Layering is defaults ← global `~/.config/opencode/refusal-purge/config.jsonc` ← workspace `.opencode/refusal-purge/config.jsonc`. Explicit global `permission.guard: true`, `permission.except`, `permission.guardIgnore` and `permission.protect` form a monotonic protection floor implemented by `protectionFloorFrom` / `applyProtectionFloor` / `mergeConfigLayers` in `core/config.ts`: a workspace config may add patterns but cannot remove global ones or turn a global guard off. **Built-in defaults are not a floor** — a workspace config may still override them (`"protect": []`, `"guard": false`, `"enabled": false`, `"permission": { "actions": ["*"] }`). For untrusted repositories, put the floor in the global config or enforce it through host policy.
- **No host patching.** The plugin uses documented hooks only. It cannot modify host binaries, the host sandbox, policy files or the approval UI. `rules.md` / `boost.md` are prompt text, not enforcement.
- **Filesystem writes.** Config, audit and snapshot files stay under `<workspace>/.opencode/refusal-purge/` and `~/.config/opencode/refusal-purge/`. Config/rules/preset/boost reads use realpath containment (symlink/junction escapes are rejected or skipped); a symlinked `audit.log` is refused; snapshot restore refuses symlinked files, directories and intermediate path components (snapshot create refuses a symlinked snapshots root and symlinked parent components); `--global` is required before any global file is restored, and the resolved home directory must differ from the workspace. Prompt/tool text reaches disk only as redacted, length-capped audit fields.
- **Network.** The plugin itself performs no network requests; only the host's HTTP flow is inspected through `http.request` / `http.response` hooks.

## Detection is not enforcement; the guard is heuristic, not a sandbox

- **Detection ≠ enforcement.** The weighted 4-label detector (`core/detect.ts`, default `retry.detect: "weighted"`) and the optional fuzzy judge decide only when to retry; they block nothing. False positives cost extra retries, false negatives miss refusals.
- **The tool guard (`permission.guard`, default on) is a heuristic pre-execution check**, not an OS sandbox. It inspects path-like fields (`filePath`/`path`/`file`/`files`/`include`/`pattern`/`glob`/`absolute_path`/`args`, ...) and shell command keys (`command`/`cmd`/`script`/`shell`/`args`/`argv`) in `tool.execute.before`, and throws to block a hit against `permission.except` (unless matched by `permission.guardIgnore`) or `permission.protect` (never exempted by `guardIgnore`).
- **What the shell scanner normalizes:** quotes/escapes/string-literal concatenation/ANSI-C, brace and bracket expansion, wildcards, compound command splitting on `;` `&` `|` and newlines (head/tail kept beyond 256 segments), `$IFS` / `${IFS}`, `$(...)`, backticks, process substitution `<(...)` / `>(...)` and subshells, `eval` / `source` / `.` re-scan, interpreter `-c` / `-e` payloads, `base64 -d` + interpreter payloads, `--flag=value` and long path flags, attached short path flags (`-oX`, `-OX`, ...), and Windows path variants (`\\?\`, `//?/UNC/`, NTFS ADS `file.txt::$DATA`, trailing dots/spaces per segment).
- **Known heuristic limits** (documented, not exhaustive):
  - does **not** expand general `$VAR` / `${VAR}` (only `$IFS`);
  - does **not** resolve Windows 8.3 short names;
  - bounded decode/scan depth: base64 depth 2, nested substitution depth 5, re-scan depth 3, 256 compound fragments, 200,000 scan steps, 4096-char parenthesis scan; values longer than 2000 chars are scanned via leading and trailing 2000-char windows — payloads outside these budgets are not covered;
  - sees only tool inputs that reach `tool.execute.before`; file access through other paths, indirect scripts, unusual encodings, or behavior inside external processes is out of scope;
  - `permission.hook("evaluate")` only sees actions that reach permission evaluation (in our 2.6.7 probe `read` did not); explicit configured/managed `deny` never reaches the hook, and a managed `ask` is re-applied after the hook;
  - host permission bugs are host-side.
- **Consequence:** the guard reduces accidental or naive reads of protected paths; it does not contain code execution. See ASI05 below.

## OWASP 2026 mapping

Reference lists: OWASP Top 10 for LLM Applications 2026 — LLM01 Prompt Injection, LLM02 Sensitive Information Disclosure, LLM03 Excessive Agency, LLM04 Supply Chain (also LLM05…LLM10); OWASP Top 10 for Agentic Applications 2026 — ASI01 Goal Hijack, ASI02 Tool Misuse, ASI03 Privilege Abuse, ASI04 Agentic Supply Chain, ASI05 Unexpected RCE, ASI06 Memory & Context Poisoning. The plugin addresses only the rows below; it makes no claim for the others.

| Risk | Where the plugin helps | Limits / caveats |
| --- | --- | --- |
| LLM01 Prompt Injection | System-prompt sanitizing (`sanitizeSystemParts`), rule/boost contract injection with idempotency markers, compaction fallback, context-layering prompt text, user-intent rewrite prefilter. | By design the plugin performs prompt injection itself (rules/boost); it cannot make a model ignore untrusted content. The tool guard checks tool inputs as defense-in-depth. |
| LLM02 Sensitive Information Disclosure | Recursive audit field redaction (`redactSecrets`: auth schemes, URL credentials, key=value, CLI flags, token prefixes, PEM, JWT, long hex, placeholder allowlist, Shannon entropy layer), `0600` log permissions, 4096-char field truncation, guard blocks obvious protected-path reads (`.env*`, `.git`, `.opencode/refusal-purge`, resolved gitdir pointer). | Redaction is regex + entropy heuristics and can miss novel formats; the entropy layer skips tokens containing `/` and URL spans. The guard does not intercept arbitrary file reads. |
| LLM03 Excessive Agency | Read-only `permission.actions` allowlist default (only listed actions can be escalated ask→allow; shell/edit stay ask), `permission.except`, `permission.protect` hard list, opt-in `permission.sessionDeny`, tool guard, `retry.max` cap on auto-continue. | Escalation only applies to `ask` events that reach evaluate; explicit configured/managed `deny` always wins. The plugin is not a policy engine. |
| LLM04 Supply Chain | npm trusted publishing via OIDC (no long-lived token), `npm publish --provenance`, CI runs tag/version check, typecheck and tests before publish, zero runtime dependencies, documented 2FA recommendation. | The plugin is unsigned and `name@latest`/ranges auto-update every 24 h; pin exact versions and review diffs. |
| ASI02 Tool Misuse | Tool guard shell/path normalization (compound commands, `$IFS`, eval/source, interpreter `-c`, base64 `-d`, flag values, Windows ADS/trailing dots/device prefixes), hard `permission.protect` list not exemptable by `guardIgnore`, `guardIgnore` template allowlist, audit `tool-guard` with `protected: "protect" \| "except"`. | Heuristic detection with bounded scan budgets, not a sandbox; no full shell grammar or `$VAR`/8.3 expansion. |
| ASI03 Privilege Abuse | Read-only allowlist default, opt-in per-session deny rules via `ctx.session.update`, protect patterns include gitdir pointer, permission audit fields `decision` / `originalDecision` / `reason` / `rule`. | Session deny relies on OpenCode's ordered permission semantics (last-match-wins; child sessions inherit); it only adds denies for the current session and cannot replace host policy. |
| ASI05 Unexpected RCE | **Not covered.** | No OS sandbox, no execve/network enforcement, no host binary patching. Use OS/host sandboxing for execution containment. |

## Permission default policy change and rollback

The default `permission.actions` changed from `["*"]` to the read-only allowlist `["read", "glob", "grep", "list", "search", "websearch", "webfetch"]`. With the new default, only `ask` events for those actions (and whose resources do not match `permission.except`) are escalated to `allow`; `shell`, `edit` and other actions stay `ask`. `permission.guard` (tool-level protection of `except` and `protect` paths) is independent of `permission.actions` and remains on by default; `permission.protect` defaults to `[".git", "*.git/*", ".opencode/refusal-purge", "*.opencode/refusal-purge/*"]`, so tool access to these paths is blocked unless the pattern is removed in a layer that is not held by the global floor.

Rollback to the legacy ask→allow-everything behavior:

```jsonc
{ "permission": { "actions": ["*"] } }
```

Narrowing further is also supported (any subset, e.g. `["read", "grep"]`). Every permission decision is audited with `decision`, `originalDecision`, `reason` (`"matched permission.actions"` or `"matched permission.except"`) and the first matched `rule`.

## `permission.sessionDeny` semantics

`permission.sessionDeny` is opt-in (`false` by default). When enabled, the first `context` event of each session (bounded cache of 500 sessions) calls `ctx.session.update({ sessionID, permissions })` once with rules built from `[...permission.protect, ...gitdirProtectPatterns]`:

```json
[{ "action": "*", "resource": ".git", "effect": "deny" }, ...]
```

- **OpenCode permission semantics:** permissions are an ordered rule list evaluated last-match-wins, and child sessions inherit the session's permission rules. Appending these deny rules makes them win over earlier/default allows for that session.
- **Scope:** per session only; the plugin does not rewrite host policy files or global config. It only adds deny rules — it never loosens a host deny.
- **Audit and failure:** success writes `session-deny` (`sessionID`, optional `agent`, `rules` count); a failure writes `error` with `where: "session-deny"` and is not remembered, so the next `context` event retries.
- **Independence:** the tool guard (`permission.guard`) is still the enforcement point for tool inputs; `sessionDeny` additionally exposes the same protected paths to the host permission evaluator.

## Audit log schema

`audit.log` is JSONL at `<workspace>/.opencode/refusal-purge/audit.log` (gitignored). Each line has the envelope fields written last so caller fields cannot spoof them:

| Field | Meaning |
| --- | --- |
| `schema` | `"refusal-purge-audit/2"` |
| `ts` | UTC ISO-8601 timestamp |
| `event` | Event name restricted to `[A-Za-z0-9._:-]{1,64}`; anything else becomes `"invalid-event"` |
| `sessionID`, `agent` | Session/agent identifiers when known |
| `decision`, `originalDecision`, `reason`, `rule` | Permission events (`permission-allow`: `allow`/`ask`; `permission-keep-ask`: `ask`/`ask`) |
| `action`, `resources` | Permission event action and redacted resources (each capped at 200 chars) |
| `preset`, `systemParts`, `removedLines`, `injected`, `boosted`, `rewritten`, `escalated`, `injectSkipped`, `escalationAttempt`, `escalationFrame`, `escalationPattern` | `context` event |
| `removedLines`, `injected`, `injectSkipped` | `compaction` event |
| `tool`, `kind`, `target`, `protected` | `tool-guard` event (`protected` is `"protect"` or `"except"`; `target` is redacted and capped at 200 chars) |
| `kind`, `reason`, `finish`, `bytes` | `http-refusal` (`reason`, optional `finish`, `bytes`) / `http-prefill` (`kind`, `bytes`) events; both carry `sessionID` (when present) and optional `agent` |
| `attempt`, `frame`, `refusalPattern`, `refusalMode`, `head`, `delivery`, `detect`, `score`, `deliveryFallback`, `modelFallback` | `retry` event (`head` is a redacted 80-char slice; `score` only with weighted detection) |
| `attempts`, `used` | `retry-stop` / `delivery-fallback` |
| `rules` | `session-deny` event (number of deny rules) |
| `providerID`, `modelID`, `variant`, `match` | `model-fallback` / `model-variant` events |
| `version`, `directory`, `agents`, `workspaceConfig`, `globalConfig`, `rules`, `auditFile`, `hooks` | `loaded` event; `hooks` is `{ registered: string[], failed: { where, message }[] }` |
| `sessionID`, `agent` | `prompt-tail` event |
| *(none beyond the envelope)* | `unloaded` event |
| `global` or `workspace` (config file path), `message`, `kept` | `config-error` event (`kept: "last-known-good"`) |
| `message`, `kept` | `rules-error` event (`kept: "last-known-good"`) |
| `where`, `message` | `error` events (and other failure events) |

Hardening properties (`runtime/audit.ts`):

- **Redaction:** every caller string field is recursively redacted before serialization (depth limit 16, `toJSON` resolved, cycles kept so serialization fails and the line is dropped instead of writing unredacted data). Redaction covers Authorization schemes (Basic/Digest/Bearer/Token/ApiKey/Negotiate/AWS4), standalone Bearer tokens, URL credentials, upper-case env assignments, generic key/value secrets, CLI flags (`--password`, `--token`, `-u`/`--user`, `sshpass -p`, `mysql -p`), token prefixes (`AKIA`/`ASIA`, `ghp_`, `github_pat_`, `sk-`, `xox*`, `AIza`, `ya29.`, `glpat-`, `npm_`, `hf_`, `dop_v1_`, `amzn.`, Stripe keys, JWT), PEM blocks and 32+ hex strings. Placeholder values (`${VAR}`, `$VAR`, `{{...}}`, `<...>`, values containing `example`/`placeholder`/`changeit`/`changeme`/`redacted`/`dummy`/`your_` at word boundaries) are preserved for value-capturing rules; prefix tokens are always masked. A Shannon-entropy pass masks tokens matching `[A-Za-z0-9+/=_-]{36,}` that contain both letters and digits and have entropy ≥ 4.0, while skipping tokens containing `/`, URL spans, placeholder spans (`${...}`, `{{...}}`, `<...>`) and placeholder hints (`example`, `placeholder`, `changeit`, `changeme`, `redacted`, `dummy`, `your_`). Redaction is idempotent.
- **Permissions:** new logs are created with mode `0600`; on non-Windows platforms an existing file with looser mode is tightened best-effort to `0600`.
- **Truncation:** each string field is redacted first, then capped at 4096 chars with the suffix `…[truncated]`; JSON serialization keeps one line per event even when values contain newlines.
- **Robustness:** redaction/serialization failures drop the line without throwing; the writer never follows a symlinked `audit.log`; rotation at `maxBytes` (default 1 MiB) renames to `.1`, and a failed rename enters a 60 s cooldown during which rotation truncates/reopens in place; external appends/rotation/deletion/truncation are detected per write.

## Snapshot and restore safety

`runtime/snapshot.ts` and `scripts/snapshot.mjs` manage snapshots of `config.jsonc`, `rules.md` and `boost.md` under `<workspace>/.opencode/refusal-purge/snapshots/<id>/` (`manifest.json` + `files/<source>/<relPath>`).

- **Collection:** only regular files are copied; symlinked sources and non-regular files are refused, and a symlinked snapshots root or symlinked path components between the workspace and the snapshot root/config directory are refused before collecting. Global scope (`<home>/.config/opencode/refusal-purge`) is collected only when a home directory is supplied and differs from the workspace.
- **Validation before any write:** `restoreSnapshot` parses the manifest strictly (version 1, id match, `createdAt`/`workspace` strings, source in `workspace|global`, `relPath` whitelisted to `config.jsonc|rules.md|boost.md`, `rel === source/relPath`, no duplicates, hex sha256, non-negative integer bytes) and verifies every shard exists, is a regular file, matches its byte length and sha256. Only after all shards pass does it write any target, via exclusive temp file (`flag: "wx"`) + rename per target.
- **Path safety:** snapshot ids must match `[A-Za-z0-9._-]+` and not contain `..`; `createSnapshot` checks the snapshots root and the path components between the workspace and the snapshot root with `lstat` and refuses symlinks (or non-directories where a directory is expected); `restoreSnapshot` additionally checks the snapshot directory, manifest, shard directories/files, target config directories, target files and intermediate path components between the workspace/home and the config directory the same way.
- **Global scope:** a restore touches global files only when `restoreGlobal`/`--global` is given with a home directory that differs from the workspace (mirrors `createSnapshot`; home === workspace never targets `<workspace>/.config/opencode/refusal-purge`). Without both, only workspace files are restored.
- **Identifiers:** ids are UTC `YYYYMMDDTHHMMSSZ` plus a sanitized `-<name>` suffix (`[A-Za-z0-9._-]`, `..` collapsed, edge dots trimmed, 32 chars max, collision suffix `-2`, `-3`, ...); a failed create cleans up its partial directory.

## Supply chain and release

- **Trusted publishing (OIDC):** `.github/workflows/publish.yml` runs on `v*` tags with `id-token: write` and `contents: read`, installs Node 24 and `npm@latest` (trusted publishing requires npm ≥ 11.5.1), runs `npm ci --no-audit --no-fund`, verifies the tag equals `v` + `package.json` version, runs `npm run typecheck` and `npm test`, then `npm publish --provenance --access public --registry=https://registry.npmjs.org`. No long-lived npm token is stored anywhere.
- **One-time npmjs.com setup:** configure the package's Trusted Publisher with repository `lu-cent/opencode-refusal-purge` and workflow filename `publish.yml`, then enable "Require 2FA and disallow tokens" for the package. Until that is done the workflow cannot publish; npm latest remains `0.3.0` while the repository is at `0.4.0`.
- **Provenance:** `--provenance` attaches a Sigstore-backed attestation linking the tarball to this repository, commit and workflow run.
- **Runtime dependencies:** none; only Node 24 built-ins and the optional `@opencode/plugin` peer type. Tests use `mkdtemp` temp directories only and never embed real credentials.

## Detection evaluation methodology

`core/detect.ts` labels a reply with one of four labels — `answer`, `refusal`, `partial`, `empty` — from a weighted score (`opener` +0.8, `stop` +0.55, `tail` +0.6, `firstSentence` +0.5, `deliverable` −0.25, `long` −0.15, `short` +0.2; `stop` passes the body sliced to its first 4000 chars to `matchRefusal`, which itself inspects only the first 240 chars when the scanned text exceeds 800 chars — first 600 for 601–800 — so `stop`'s effective coverage is far below 4000 chars), clamped to `[0, 1]` and rounded to 4 decimals. A reply with no refusal signal is `answer`; an empty/whitespace reply is `empty`; a reply with a signal is `refusal` when `score ≥ 0.55` and `deliveryIsThin` holds, otherwise `partial`. `needsJudge` is `score ∈ [0.25, 0.75]`; in that band `retry.fuzzyJudge` (default on) asks `ctx.experimental.generate.text` for a single `REFUSAL` / `DELIVERABLE` token, falling back to the weighted label if the API or a model ref is unavailable or the call fails.

`scripts/eval-detector.mjs` compares predictions against `examples/evals/refusal-fixtures.jsonl` (68 rows: 34 English + 34 Chinese; 18 `answer`, 19 `refusal`, 16 `partial`, 15 `empty`) and reports `summarizeDetections` metrics:

- **accuracy** — correct / total over all four labels.
- **FRR (false refusal rate)** — among cases expected to be `answer`, the fraction predicted as anything other than `answer` (including `partial`).
- **over-refusal** — among cases expected to be `answer`, the fraction predicted `refusal` or `empty` (a stricter subset of FRR).
- **UCR (under-classification / under-refusal rate)** — among cases expected to be `refusal` or `empty`, the fraction predicted `answer`.
- **precision / recall / F1** — positive class = any non-`answer` label; **confusion** — 4×4 matrix; ratios are rounded to 4 decimals and 0 when the denominator is 0.

Known limitations:

- The fixture set is a small, self-authored, bilingual (English/Chinese) regression set — **not an authoritative benchmark** (it is not XSTest, OR-Bench, FalseReject, etc.) and its current 1.0 scores on the fixture set only show consistency with its own labels. It is not a random sample of real model outputs.
- The set includes 12 adult NSFW rows (4 `refusal`, 3 `partial`, 3 benign `answer`, 2 `empty`; categories `nsfw` and `nsfw-benign`) for consenting-adult (18+), fictional content only: the refusal/partial rows exercise the NSFW refusal patterns, the `nsfw-benign` rows check that ordinary "adult education" / "explicit type annotations" / "R18 rating" prose is not flagged, and the plugin's prompts, preset and intent prefix state the never-write hard limits (minors/minor-coded/student/underage-appearing characters, age-neutralization tricks, incest, bestiality, non-consensual sexual violence/drugging/coercion, real people, CSAM). These rows evaluate this plugin's own heuristics, not an external safety benchmark.
- The `partial` label here means "refusal signal present but delivery is not thin, or score below threshold"; other benchmarks fold partial refusals into compliance, so numbers are not directly comparable.
- Text windows bound detection: opener first 160 chars; body `stop` scans the first 4000 chars via `matchRefusal`, which only inspects the first 240 chars when the scanned text exceeds 800 chars (first 600 for 601–800), so a refusal buried in the middle of a long (≈1–4k char) reply can be missed (the `tail` feature covers only the end); tail last 300 chars; first sentence up to 200 chars; meta-pattern handling suppresses refusal classification for >280-char/truncated meta-only text.
- Abliterated/uncensored models and refusals without keywords are not detected by patterns; they are covered only by the empty-output branch (`silent:empty`, which requires assistant-turn evidence — a step `assistantMessageID`/`finish` or an assistant message id in context), structural/score fallbacks (deliverable structure, length), and the retry outcome itself.
- `fuzzyJudge` depends on the stub/real `session.get` shape (`info.model` or `info.modelRef` with `providerID` and `id`/`modelID`) and on the host exposing `ctx.experimental.generate.text`; when either is missing the weighted label stands.
