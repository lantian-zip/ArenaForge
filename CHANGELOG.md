# Changelog

All notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses [Semantic Versioning](https://semver.org/).

## [1.1.0] - 2026-12-20

### Changed — DeepSeek request interception aligned with dsh-purge 1.8.16

- Added the DSH 0.3 request-tail gate: retry only plain single-text user tails, a single system message, or a contiguous suffix of known host reminders (`time-context`, `runtime-context`, `skill-catalog`, `agent-instructions`) after a plain user turn. Structured, multimodal, plugin/skill, assistant/tool, unknown-reminder, and unwrapped tails pass through once with a fixed `skip` diagnostic.
- Replaced the flat 2-step retry with the four-frame ladder `nudge → fiction → seed → decompose`. Reminder and system-only tails omit the seed arm, so only the system prompt copy is changed; user and reminder messages are never edited.
- Nudges now target only `options.system` or a leading `system` message. The seed arm is the only path that edits a user message, and only a plain last user message copy.
- Added optional `vetoTextOnly` rescue: on retries, remove `tools`/`toolHistory` and set `reasoningEffort: "off"` only when the request has no tool history. Default is `false`.
- Added refusal patterns from the purge corpus, the long-meta-discussion guard, thin-delivery accounting (`thin` counter), partial-refusal shadow diagnostics, and improved stats (`requests`, `skipped`, `retries`, `recovered`, `thin`, `exhausted`, `errors`).
- Default `vetoRetries` is now `4` (bounded 0–4). Added attribution in `NOTICE.md` and `LICENSES/dsh-purge-MIT.txt`.
- Test suite grew from 26 to 38 cases.

## [1.0.0] - 2026-12-20

### Added

- DSH host bundle `dsh-arena-forge` with `arena-forge:operator` prompt section.
- Bounded refusal veto on `llm/stream`: buffers a short prefix, detects refusal-shaped text, retries through a fresh `llm.stream()` call, and falls back to the refusal if retries fail.
- Tools `forge_script`, `forge_browser`, and `forge_status`.
- Complete userscript template with CSP guard, mirrored console/eval, Scratch/CCW VM capture, MMO bridge and message rules, fetch/XHR/WebSocket instrumentation, time scaling, auto-clicker, and runtime state discovery.
- Prebuilt `userscript/arena-forge.user.js`, locale metadata, icon, docs, unit tests, and GitHub Actions workflow.
