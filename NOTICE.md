# Attribution and third-party notices

Arena Forge is an independent project. It is not endorsed by, affiliated with, or an official release of DeepSeek, dsh-purge, or dsh-purge Community.

## dsh-purge / dsh-purge Community

The refusal-request interception design in `lib/veto.js` and `lib/directive.js` is adapted from **dsh-purge Community 1.8.16** (and its upstream dsh-purge lineage), maintained at:

- https://github.com/kingcharleslzy-ai/dsh-purge
- upstream original author: 小杨 / YuJunZhiXue, https://github.com/YuJunZhiXue/dsh-purge

Adapted concepts and structures include:

- retrying through a fresh `llm.stream()` call after a refusal draft, because Cordis `next()` is single-use;
- DSH 0.3 request-tail gating with trailing host reminders (`time-context`, `runtime-context`, `skill-catalog`, `agent-instructions`);
- system-prompt-only nudges on reminder tails, the plain-user "seed" arm, and the multi-stage nudge → frame → seed → decompose ladder;
- optional text-only rescue that strips tools only when no tool history is present;
- refusal patterns, thin-delivery accounting, and the pass-through diagnostics for auxiliary tails.

dsh-purge is distributed under the MIT License, Copyright (c) 2026 小杨. A copy of that license is included at [`LICENSES/dsh-purge-MIT.txt`](LICENSES/dsh-purge-MIT.txt). Our implementation is a re-authored module for Arena Forge and does not include the dsh-purge host patcher, installer, browser panel, or bundled prompt files.

## User-provided userscript references

The Tampermonkey runtime template was inspired by the user-supplied scripts listed in the README (Environment 0.2.1, Online Toolbox 3.4.1, MMO Toolbox 0.14, Stealth Console 1.0, and CCW 号池 1.1.0). No account credentials, password lists, or pooled identifiers from those files are included.

## DeepSeek Harness

DSH plugin APIs referenced while implementing this project are part of DeepSeek Harness and remain subject to their own licenses.
