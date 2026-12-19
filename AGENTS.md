# QX-WhaleLife Repository Agent Instructions

All AI coding agents and human contributors working in this repository MUST read and follow:

1. [QX-WhaleLife/docs/CODING-STANDARDS.md](QX-WhaleLife/docs/CODING-STANDARDS.md) — Mandatory coding taste, formatting, anti-over-engineering, and Staff Code Review checklist.
2. [QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md](QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md) — Architectural principles and subtraction discipline.
3. [QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md](QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md) — Build, test layering, and paired host workflow.

## Hard Non-Negotiables

- **Readable human code only**: Standard 2-space indentation, spaces around operators/keywords, lines `<= 120` chars, meaningful names, flat early returns, no 3+ level nested ternaries, no code-golf compression. Clean up functions you touch in legacy files instead of matching ugly style.
- **No defensive bloat**: Validate external inputs once at the entry boundary; never repeat identical type/control-char/session checks inside internal helpers; never write silent empty `catch {}`.
- **Single source of truth & plugin-first**: Keep persistent state within the core 4 stores (`qx-memory`, `qx-assets`, `qx-world`, `qx-qq-receipts`). Build new independent features as isolated WhaleLife plugins (`host/plugins/<id>/`) rather than coupling them into monolithic `native-life/index.ts`. Never import `verify-*` or test fixtures from production code.
- **Model understands semantics; code executes deterministically**: Do not expand Chinese keyword blacklists to guess natural language intent; use existing model structured tools with `quote` provenance.
- **Real-LLM proof, mechanical checks & privacy**: Synthetic loopback tests prove protocol plumbing only; prompt/tool/budget/QQ changes MUST also be verified with real LLMs (inspecting exact wire `messages`/`tools` and actual replies against isolated snapshots of live config/data) before declaring production-ready. Any browser UI `.js`/`.html` edit MUST pass `verify-v13/ui-undeclared-globals.test.mjs` and real headless Edge page+tab checks (`0` exceptions). Never clamp large-window thinking models to a low default `max_tokens` (e.g. `2048`), never silently drop replies on tool validation errors, and always sync `host/whalelife.patch`, `desktop-release.json`, `verify-v11/native-frames.mjs`, and `qx-life-v01310-main-baselines.json` on host/plugin releases. Always run host `tsc --noEmit`, tests, doc link checks, and privacy scan before pushing. Never touch live desktop data or send real QQ messages without explicit owner authorization.
