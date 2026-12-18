# QX-WhaleLife Repository Agent Instructions

All AI coding agents and human contributors working in this repository MUST read and follow:

1. [QX-WhaleLife/docs/CODING-STANDARDS.md](QX-WhaleLife/docs/CODING-STANDARDS.md) — Mandatory coding taste, formatting, anti-over-engineering, and Staff Code Review checklist.
2. [QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md](QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md) — Architectural principles and subtraction discipline.
3. [QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md](QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md) — Build, test layering, and paired host workflow.

## Hard Non-Negotiables

- **Readable human code only**: Standard 2-space indentation, spaces around operators/keywords, lines `<= 120` chars, meaningful names, flat early returns, no 3+ level nested ternaries, no code-golf compression. Clean up functions you touch in legacy files instead of matching ugly style.
- **No defensive bloat**: Validate external inputs once at the entry boundary; never repeat identical type/control-char/session checks inside internal helpers; never write silent empty `catch {}`.
- **Single source of truth**: Keep persistent state within the core 4 stores (`qx-memory`, `qx-assets`, `qx-world`, `qx-qq-receipts`). Never import `verify-*` or test fixtures from production code.
- **Model understands semantics; code executes deterministically**: Do not expand Chinese keyword blacklists to guess natural language intent; use existing model structured tools with `quote` provenance.
- **Mechanical proof & privacy**: Run typecheck (`npm run check` in paired host), full tests, doc link checks, and privacy scan before pushing. Never touch the user's live desktop profile or send real QQ messages during development tests.
