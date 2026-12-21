# QX-WhaleLife Repository Agent Instructions

先核对分支和已有改动，按[多 Agent 协作约定](QX-WhaleLife/docs/AI-COLLABORATION.md)分工、验证和交接。

All AI coding agents and human contributors working in this repository MUST read and follow:

1. [QX-WhaleLife/docs/CODING-STANDARDS.md](QX-WhaleLife/docs/CODING-STANDARDS.md) — Mandatory coding taste, formatting, anti-over-engineering, and Staff Code Review checklist.
2. [QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md](QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md) — Architectural principles and subtraction discipline.
3. [QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md](QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md) — Build, test layering, and paired host workflow.

## Hard Non-Negotiables vs Review Signals

- **Hard blockers (never compromise)**: Data integrity, rollback compatibility, privacy/secret boundaries (zero personal paths/keys/raw logs in public repo), and reproducible release pairing (`node host/prepare.mjs` from a clean checkout must match `desktop-release.json` + `verify-pair` CI). Every release record binds one exact `(product SHA, host SHA)` pair — never substitute an older commit's green light.
- **Readability review signals (not mechanical splitting)**: Standard 2-space indentation, spaces around operators/keywords, meaningful names, flat early returns, no code-golf compression. Line width (`<= 120` chars) and function length (`<= 100` lines) are review signals to catch tangled logic — never mechanically shred cohesive code just to chase a metric. Keep formatting cleanups separate from behavior commits.
- **No defensive bloat**: Validate external inputs once at the entry boundary; never repeat identical type/control-char/session checks inside internal helpers; never write silent empty `catch {}`.
- **Single source of truth & plugin-first**: Keep persistent state within the core 4 stores (`qx-memory`, `qx-assets`, `qx-world`, `qx-qq-receipts`). Build new independent features as isolated WhaleLife plugins (`host/plugins/<id>/`) rather than coupling them into monolithic `native-life/index.ts`. Never import `verify-*` or test fixtures from production code.
- **Model understands semantics; code executes deterministically**: Do not expand Chinese keyword blacklists to guess natural language intent; use existing model structured tools with `quote` provenance.
- **Layered verification & privacy**: Default PR CI (`verify-pair`) stays strictly offline (clean `host/prepare.mjs` rebuild, `host-anchors`, host `tsc` + regression, QX regression, docs + whitespace hygiene). Windows `upgrade → write new data → rollback` runs pre-release, not on every PR. Real paid-model verification runs only when touching prompt/tool/budget/thinking/channel paths **and** with explicit owner authorization; full raw wire payloads stay strictly on isolated local machines and only redacted evidence enters public repos or PRs. Browser UI `.js`/`.html` edits must pass `acceptance/ui-undeclared-globals.test.mjs` and headless Edge checks (`0` exceptions). Never clamp large-window thinking models to a low default `max_tokens`, never silently drop replies on tool validation errors, and always sync `host/patches`, `desktop-release.json`, and `dialogue-study/native-frames.mjs` on host releases. Verify managed plugin changes against the immediately preceding successful installation; do not add release fingerprint catalogs.

## 实机验收硬门槛

千星（QX-WhaleLife）发布硬门槛：日用修复和发布必须在用户的真实 Windows 电脑上，针对本次候选的精确产品版本和配对宿主，通过用户实际使用的入口验收受影响流程。涉及聊天、QQ、模型请求或工具续轮，必须验证真实 DeepSeek WB 返回的正文及实际呈现；涉及 QQ 送达，隔离桥不能替代真实 QQ 送达验收，发真实测试消息仅限用户已授权的账号和会话。模拟测试、Linux 测试和 CI 绿灯均不得冒充实机通过。任何必验项未通过或没跑，注明未验与原因，不得标记完成、批准合并、发布或更新日用版。
