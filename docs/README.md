# Documentation

Reference documentation for `opencode-refusal-purge`. Start with the project README: [English](../README.md) | [中文](../README.zh.md).

> These docs are written in English. The Chinese mirror [`../README.zh.md`](../README.zh.md) covers the overview, install, quick configuration, trust boundary and links to each document.

| Document | Contents |
| --- | --- |
| [SECURITY.md](SECURITY.md) | Trust boundaries, detection-vs-enforcement limits, OWASP 2026 mapping, permission default policy and rollback, `sessionDeny` semantics, audit log schema, snapshot/restore safety, supply chain and release, detection evaluation methodology |
| [CONFIGURATION.md](CONFIGURATION.md) | Feature table (capabilities, hooks, behaviour), full configuration reference (JSONC example and all field defaults), breaking changes, config layering and protection floor, rules/boost/presets, QoderCN DeepSeek measurements and full-preset boundary, install and publish notes |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Module layout (`index.ts`, `engine.ts`, `lib.ts`, `core/`, `runtime/`, `scripts/`), the 8 OpenCode V2 hooks, file layout |
| [DIAGNOSTICS.md](DIAGNOSTICS.md) | Performance benchmarks and budgets, tests, diagnostics CLI commands and exit codes, refusal matrix results, test file map |
| [LIMITATIONS.md](LIMITATIONS.md) | Design trade-offs, known limitations, host API and open issues, trust boundary summary |
| [DSH-PARITY.md](DSH-PARITY.md) | Ported / not ported parity map vs dsh-purge v1.8.23, local full-preset import instructions |
| [../CHANGELOG.md](../CHANGELOG.md) | Release history and breaking changes |
| [../examples/](../examples/) | Example config, rules, boost, preset and detector eval fixtures |

Back to: [README (English)](../README.md) · [README (中文)](../README.zh.md)
