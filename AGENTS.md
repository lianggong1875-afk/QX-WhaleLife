# QX-WhaleLife Repository Agent Instructions

All AI coding agents and human contributors working in this repository MUST read and follow:

1. [QX-WhaleLife/docs/AI-COLLABORATION.md](QX-WhaleLife/docs/AI-COLLABORATION.md) — Mandatory AI collaboration contract: roles, independent review, evidence and merge gate.
2. [QX-WhaleLife/docs/CODING-STANDARDS.md](QX-WhaleLife/docs/CODING-STANDARDS.md) — Mandatory coding taste, formatting, anti-over-engineering, and Staff Code Review checklist.
3. [QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md](QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md) — Architectural principles and subtraction discipline.
4. [QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md](QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md) — Build, test layering, and paired host workflow.

## AI 协作与合并强制（没有例外）

- 参与本仓库的任何 AI（不论模型、厂商、IDE、代理框架或自动化）、人类贡献者与审查者，都必须遵守上述四项规范及更具体的局部 `AGENTS.md`。工具自带的入口文件只是路由，不能另定一套更宽松的规则；模型默认习惯、任务紧急或改动很小都不构成豁免。
- 所有进入 `main` 的 PR 必须填写 [PR 模板](.github/pull_request_template.md) 的全部字段与自检，由与主执行者不同的人或不同 AI 运行独立审查，并明确给出覆盖当前 Head SHA 的 Standards 与 Spec 结论。任何新推送都会使旧审查与旧检查过期。
- **未遵守规范、缺证据、自审冒充独立审查、伪造测试或审查结果、或仍有未解决的规范问题，一律判定 PR 不过关、禁止合并。** 自动门禁 `verify-pair` 必须绿；它只能核对可机读的契约形式，不能代替真实审查，也不能把绿灯当作绕过规范的理由。仓库主人也不能以“特批”豁免；规则本身需要变更时另走治理 PR。
- 修改规范、模板、门禁脚本或工作流属于治理改动：必须有仓库主人明确指示，保留 `governance-owner` 自检，并由独立 AI 审查确认没有为当前 PR 放宽检查，最终由仓库主人合并。AI 不得擅自修改分支保护、必检项或削弱门禁来换取通过。

## Hard Non-Negotiables vs Review Signals

- **Hard blockers (never compromise)**: Data integrity, rollback compatibility, privacy/secret boundaries (zero personal paths/keys/raw logs in public repo), and reproducible release pairing (`node host/prepare.mjs` from a clean checkout must match `desktop-release.json` + `verify-pair` CI). Every release record binds one exact `(product SHA, host SHA)` pair — never substitute an older commit's green light.
- **Readability review signals (not mechanical splitting)**: Standard 2-space indentation, spaces around operators/keywords, meaningful names, flat early returns, no code-golf compression. Line width (`<= 120` chars) and function length (`<= 100` lines) are review signals to catch tangled logic — never mechanically shred cohesive code just to chase a metric. Keep formatting cleanups separate from behavior commits.
- **No defensive bloat**: Validate external inputs once at the entry boundary; never repeat identical type/control-char/session checks inside internal helpers; never write silent empty `catch {}`.
- **Single source of truth & plugin-first**: Keep persistent state within the core 4 stores (`qx-memory`, `qx-assets`, `qx-world`, `qx-qq-receipts`). Build new independent features as isolated WhaleLife plugins (`host/plugins/<id>/`) rather than coupling them into monolithic `native-life/index.ts`. Never import `verify-*` or test fixtures from production code.
- **Model understands semantics; code executes deterministically**: Do not expand Chinese keyword blacklists to guess natural language intent; use existing model structured tools with `quote` provenance.
- **Layered verification & privacy**: Default PR CI (`verify-pair`) stays strictly offline (clean `host/prepare.mjs` rebuild, `host-anchors`, host `tsc` + regression, QX regression, docs + whitespace hygiene). Windows `upgrade → write new data → rollback` runs pre-release, not on every PR. Real paid-model verification runs only when touching prompt/tool/budget/thinking/channel paths **and** with explicit owner authorization; full raw wire payloads stay strictly on isolated local machines and only redacted evidence enters public repos or PRs. Browser UI `.js`/`.html` edits must pass `acceptance/ui-undeclared-globals.test.mjs` and headless Edge checks (`0` exceptions). Never clamp large-window thinking models to a low default `max_tokens`, never silently drop replies on tool validation errors, and always sync `host/patches`, `desktop-release.json`, and `dialogue-study/native-frames.mjs` on host releases. Verify managed plugin changes against the immediately preceding successful installation; do not add release fingerprint catalogs.

## 实机验收硬门槛

千星（QX-WhaleLife）发布硬门槛：日用修复和发布必须在用户的真实 Windows 电脑上，针对本次候选的精确产品版本和配对宿主，通过用户实际使用的入口验收受影响流程。涉及聊天、QQ、模型请求或工具续轮，必须验证真实 DeepSeek WB 返回的正文及实际呈现；涉及 QQ 送达，隔离桥不能替代真实 QQ 送达验收，发真实测试消息仅限用户已授权的账号和会话。模拟测试、Linux 测试和 CI 绿灯均不得冒充实机通过。任何必验项未通过或没跑，注明未验与原因，不得标记完成、批准合并、发布或更新日用版。
