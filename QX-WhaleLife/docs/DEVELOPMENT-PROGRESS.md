# QX-WhaleLife Development Progress

## Current Goal

Consolidated into `main` (single active branch). Long-running continuous chat stability (P0-L01..L04), daily-life P1/P2 defects, deep security/reliability audit fixes (`7e675fb`), multi-phase subtraction refactors, real-data context ceiling guard, and OneBot QQ auto-connect hardening are complete and merged. Ongoing work focuses on the classified backlog below.

## Pinned Baselines

- Public product branch (single branch retained): `main`
- Previous baseline SHA: `34c5d60768e63e1d24e7c87ab9f2f99e35e86cd6`
- Paired WhaleLife host upstream base: `1e68207c3e7322013bb1d575ffbcf9e8471091aa`
- Previous paired host SHA / tree: `11691643c4245ccbd449306a20c36e118c5aed28` / `60a7ccfae8d0cd01670b4344277965c0481b6b56`
- Current paired host SHA / tree: `87bb70bd38fae55991f2c57177ac2293dbcc8f8d` / `639a864419dd2d4c8296125643b457a1951ef66c`

## Completed Milestones

1. **Preserved Gemini round-3 uncommitted refactor (`f57316a`)**:
   - Retired automatic letter body preview and `qx_letter_selection` pinning; exposed metadata-only shelf inventory with explicit refusal and inventory-only gating.
   - Removed implicit `recentDiaries` leakage from `life`/`assets`/`world` owner views when recall is paused.
   - Added bounded single-turn clipping for oversized QQ private history turns.
2. **Resolved P0 long-chat blockers (`600decf`, refactored in `ea5da6f`, host `7e7f11a3`)**:
   - **P0-L01**: Unified `commitDiary` source validation through `this.contextRows(id, rawRows)` (respecting rewound rows and QX facade retired/hidden rows) and shared `activeDiaries` non-overlapping resolution between `diaryContext` and `commitDiary`.
   - **P0-L02 & P0-L03**: Applied remaining daily consolidation allowance in diary prefix selection, enabled single-pass backlog drainage for substantial prefixes, and added `fitBoundedDiaryContext` bounded active-window projection so ordinary chat continues cleanly under exhausted budgets, window downgrades, or paused consolidation without mutating permanent archives.
   - **P0-L04**: Distinguished `fault` vs `manual` diary pauses in `DiaryFailure`/`retryDiary`, kept already-paused sessions immediately usable via bounded active-window projection, and verified explicit recovery + restart persistence without restoring retracted facts.
   - Extracted diary consolidation & bounded-window orchestration (`prepareDiaryAndWindow`, `selectDiaryPrefix`, `skipNotice`) out of `core/session.ts` into `core/memory-diary.ts` (`core/session.ts` net `-50` lines), removed unused host re-exports and thin wrapper closures.
3. **Resolved P1/P2 daily-life defects (`73aad7a`, `46475d7`)**:
   - **P1-D01 / P1-Q01**: Verified clean under real desktop and QQ hosts.
   - **P1-D02**: Removed ambiguous prose verbs (`记住`/`记下`/`记一下`/`我有个安排`) from direct `chat-appointments.mjs` scheduling without adding exception-keyword lists.
   - **P1-Q03**: Unified owner appointment cancellation across private QQ commands and `qx_organize_memory` commitment cancellations with World SQLite state.
   - **P1-M01**: Triggered `selfKnowledge.invalidate()` immediately on memory import (`private-api.mjs`) and asset/notebook mutations (`assets-native.ts`).
   - **P1-M02**: Added `offset`/`limit`/`kind`/`q` pagination, full-world `read.json` lookup, `pagination` metadata, expanded default wiki page to 64 in `starmap-native.ts`, and added incremental load-more in `starmap.js`.
   - **P2-Q02**: Fixed `qq-tide.mjs` boundary detection so mid-sentence spaces around parenthetical words stay intact.
   - **P2 QQ Budget**: Aligned `qq-turn.mjs` turn clipping with `estimatedReferenceTokens` (`3275 <= 3276` on 8K window).
4. **Semantic rule retirement & inheritance JSONL fixes (`8a9b25b`)**:
   - **MEM-17..19 (`continuity/inheritance.mjs`)**: Passed structured JSONL objects directly into `suggest()` (no semicolon flattening/truncation), prevented `archived`/`superseded` preferences from turning `current`, validated calendar dates, and routed invalid dates to `needs_confirmation` (`0` writes).
   - **MEM-13 (`continuity/hippocampus-model.mjs`)**: Prevented regex reclassification from overriding structured real facts into `'language'`.
   - **LIFE-01/02 (`native-life/qq-tide.mjs`)**: Excluded explicit joke disclaimers from mutating tide state.
   - **Recall & letter rule unification (`migration/letter-access.mjs`, `migration/recall.mjs`)**: Shared `quotePattern`, replaced duplicate `optOut` natural-language regex in `choose()` with `isNoRecallTurn()` so quoted refusals stay unblocked.
5. **Maintainability & technical debt reduction (`20923f7`)**:
   - Decomposed highest-CC handlers along real business boundaries (`native-life/continuity-native.ts`, `native-life/connections-v07.ts`, `native-life/private-context.mjs`, `native-life/qq-turn.mjs`, `native-life/starmap-native.ts`, `continuity/extract.mjs`).
   - Deduplicated atomic config persistence (`migration/workspace-notes.mjs`), offline fault handling (`native-life/onebot.mjs`), view reset (`room/src/room.mjs`), and blank-span regex (`native-life/qq-tide.mjs`).
   - Deleted dead `settingsInput` (`native-life/qq-settings.mjs`), un-exported 21 genuinely internal symbols, and replaced silent empty catches in refactored context/cancel paths with explicit warnings.
6. **Deep security/reliability audit verification & fixes (`3b9b7c0`, against `7e675fb` audit report)**:
   - **P0**: Fixed `Promise.race` unhandled rejection crash paths in `planner/index.mjs` and `memory/auto-recall.mjs`; settled in-flight `novel-art.mjs` runs cleanly on `close()`; checked `.changes` in `world-v06.mjs:changeByTitle()` before inserting reschedule/cancel events.
   - **P1**: Fixed `desktop/DesktopInstall.cs` stop deadlock via stdin EOF fallback and guarded `MainWindow.cs` `async void` shutdown handlers (`dotnet build` 0 errors); enabled single-row revocation for null-`rowId` imported lines (`continuity/extract-store.mjs`) and bounded/mtime-validated `createLifeContextRows` caches (`continuity/extract.mjs`); allowed Windows `ino === 0n` & non-blocking `decision`/`experiences` reads in `services/dsh-adapter/index.mjs`; rolled omitted-year dates forward across year-end in `native-life/chat-appointments.mjs`.
   - **P2/P3**: Cancelled failed provider response streams and allowed `[::1]` in `memory/hybrid/providers.mjs`; tightened `starmap-native.ts` `Sec-Fetch-Site` check to `same-origin`/`none`; fixed `novel-library.mjs` `styleId === null` & empty prompt trailing comma; added symlink/hardlink guard in `home/ledger.mjs`; added persona/session/Origin guards on `life-routes.ts` `/data` & `/world`; eliminated idle read-path write locks in `thoughts.mjs` and `registry/store.mjs`; guarded `noteSources()` `JSON.parse` and cleared `turns` on `onebot.mjs:rejectBinding()`; tightened `auto-recall.mjs` `\bexception\b` marker.
   - Confirmed 3 report items (`novel-art.mjs` SSE blank-line dispatch, `semantic-memory.mjs` targetless `conflict`, `cache.mjs` `prior.delete`) are intentional, test-enforced protocol invariants, and 3 items (`NO_RECALL`, `starmap read.json` offset, `qx-memory-authority.mjs`) were already resolved prior to this pass.
7. **Subtraction refactor, legacy store retirement, tool/harness integration & branch cleanup (`2cf02de`, `e8e87c3`, `1e12c83`)**:
   - Unified 10 duplicated SQLite `BEGIN IMMEDIATE / COMMIT / ROLLBACK` wrappers onto shared `assets/private-store.mjs:transaction` (`home/ledger`, `memory/cloud`, `memory/core/store`, `memory/hybrid`, `migration`, `move/ledger`, `planner`, `registry/store`, `runtime-tools`, `services/tasks/task-exchange`), keeping `verify-v12/matrix.mjs` `--permission` allowlist aligned.
   - Unified 8 duplicated HTTP JSON/Origin/ownerSession helper copies onto `native-life/life-routes.ts` (`sendJson`, `sameOrigin`, `readBoundedJson`, `ownerSession`).
   - Retired legacy v0.5 `qx-life.sqlite` + `/plugins/qx-life/data` route and removed `world.mjs` from `managedProgramFiles` (`ProfileBackup.ps1` continues preserving historical user files); made legacy `qx-reviewed-memory.sqlite` lazy-open only when pre-existing on disk or in isolated move mode (`native-life/index.ts`, `continuity/native-bridge.mjs`).
   - Integrated the `53cd7a1` maintainability audit suite (`tools/arch-audit*.mjs` + 24 tests) and `6b280aa` daily-life 300-turn acceptance harness (`verify-v13/daily-life/` + `daily-qq-cases.mjs` + `--daily-pair` in `qq-semantic-wire.mjs`), and redacted a legacy local path from `audit/architecture-after.json`.
   - Retargeted PR #2 to `main`, closed superseded PR #1, and deleted all 5 obsolete remote branches (`codex/dot-rebuild`, `fix/qx-native-history-review`, `research/qx-semantic-rule-retirement`, `test/qx-daily-life-readiness`, `tools/qx-maintainability-audit`) plus stale local `codex/dot-refactor-base`, leaving only `main` and `refactor/gemini-architecture-consolidation`.

8. **Phase 5–6 subtraction refactors (`9358622`, `74b2e44`, `f0fea07`, `b66b17c`)**:
   - Deleted dead `native-life/inheritance-format.mjs` + test; centralized duplicate regex groups (`HISTORY_INTENT_RE`, `PRIVATE_SECRET_RE`, `UNSAFE_TEXT_RE`, `TASK_SENSITIVE_RE`); aligned 6 active docs to host `7e7f11a3`.
   - Reduced complexity and redundant checks across `continuity/handoff.mjs`, `continuity/hippocampus-model.mjs`, `migration/recall.mjs`, `memory/auto-recall.mjs` (`raceWithSignal`, `WeakMap` precompiled aliases, `WeakSet` configured fast-path), `native-life/private-tools.mjs` (`VIEW_HANDLERS`, `PLAN_MUTATORS`, `isTrustedPrivateSession`), `native-life/private-context.mjs` (`OWNER_VIEWS`, `toOwnerResult`, single-pass pause reset), `native-life/onebot.mjs` (`RECOVER_SQL`, `failPending`, `isLiveSocket`, decomposed `onMessage`/`admitMessage`/`enqueueTurn`, `turns.clear()` on close), `native-life/qq-turn.mjs` (`parseArgs`, `toolGuard`, `finishToolReply`, `buildTurnMessages`), and `native-life/qq-tide.mjs` (`classifyMatch`, `CHANGE_OPS`, `SET_OPS`, pre-parsed `snapshot()` timestamps).
9. **Real-data context ceiling & OneBot QQ auto-connect hardening (`a56f433`, `6152ebd`)**:
   - Caught and fixed real-data host warning `超出本轮插件资料总量` by adding `fitsHostReference` (1024-char & `estimatedReferenceTokens <= 1024` tail-trimming) in `native-life/private-context.mjs:makeReprojector`.
   - Hardened `native-life/onebot.mjs` auto-reconnect (`5s` backoff cap; cold-boot empty `get_login_info` treated as retryable `"status-unverified"` while preserving immediate `"account-mismatch"` revocation on genuine mismatched accounts).
10. **85-Point Rectification, P0-RB / P1-CANCEL, Giant-Function Zeroing & Real Slimming (`7914002`, `613f7c6`, `b175e97`)**:
    - **P0-RB**: Moved `origin_ref` into dedicated side table `life6_origin (activity_id TEXT PRIMARY KEY, origin_ref TEXT NOT NULL) STRICT`, keeping `life6_activity` strictly 9 columns so upgrades and rollbacks across `2b5b63e ↔ current` work natively (verified via Windows dual-host upgrade + rollback E2E).
    - **P1-CANCEL**: Deleted dangerous time-only `record.dueAt === cue.dueAt` cancellation fallback in `chat-appointments.mjs`; strict fail-closed when explicit `activityId`/`originRef` is missing.
    - **Zero `>= 240`-line production functions (`17 → 0`)**: Unwrapped `starmap/starmap.js` ES5 IIFE via `<script type="module">` and decomposed all remaining giant production functions; slimmed core modules net `-3,359` lines JS/TS (`> 120`-line functions `51 → 34`, unreferenced exports `49 → 12`, `staticCycles: 0`, zero production `verify-*` imports); retired `install-v05/v06` and `verify-v05/v08`; fixed `Recovery.ps1` `upstream-previous\node_modules` junction cleanup and `Common.ps1` UTF-8 console output.
11. **Real Paid-Model 7-Day Chaos Trial + 6 Production Bugfixes + Plugin Decoupling Proof (`7af2946`, host `87bb70b`)**:
    - Ran 4 rounds of isolated real-data snapshot + real `deepseek-v4.1-flash` + real `glm-5.3-flash` cross-model switching + real Desktop WS + real QQ OneBot WS chaos trials.
    - Fixed 6 real-LLM production bugs missed by synthetic loopback suites: (1) host `core/session.ts:fitRequest()` trimming prior history & capping oversized string/array tool results and stripping earlier-round `reasoning_content`; (2) host `core/session.ts` tolerating omitted `reasoning_content` under `reasoning_effort` on non-explicit-thinking proxies; (3) `private-tools.mjs` permitting owner-quoted `cancel`/`reschedule` on `source='owner'` appointments; (4) `private-tools.mjs:lifeWorld()` formatting local `当前时间` and `时间文本`; (5) `qq-turn.mjs` raising thinking-model `max_tokens` (2048 on large windows, 480 on 8K narrow windows) and stripping leaked DSML/tool protocol XML; (6) `qq-turn.mjs` executing 2–4 parallel tool calls cleanly and injecting current Beijing time + `qx_owner_appointment` guidance.
    - Verified real isolated WhaleLife plugin hot-drop (`host/plugins/qx-test-dice/`), real-LLM tool invocation, and zero-residue removal by deleting the plugin folder and restarting.

## 主干已知待修问题分类清单（Classified Remaining Issues in `main`）

以下问题已诚实分类记录，供后续接手者按优先级推进：

### 1. 存储碎片化（P1 · 架构债）
- **现状**：核心运行已围绕 4+1 主库（`qx-memory` / `qx-assets` / `qx-world-v06` / `qx-qq-receipts` / `qx-semantic`），但老数据目录中仍存在 11 个历史版本化遗留小 SQLite 库（`v06`/`v07`/`v10` 命名）。
- **后续方向**：确认迁移归档完备后，按域合并或退役历史小库并保留回退备份。

### 2. 遗留前端压行风格与模块头注释覆盖率（P1 · 可读性债）
- **现状**：全仓已清零 `≥ 240` 行巨型函数（`starmap.js` 已解 IIFE 且重构的 22 个核心后端文件均符合 `CODING-STANDARDS.md`），但仍有 **10 个历史 UI/辅助文件** 保留少量 GPT 压行分号风格（`172` 行，如 `qx-context-console.mjs`、`assets.js`、`life.js`、`wallpaper-ui.js`、`qq.js`、`room.mjs`），且生产文件顶部模块职责注释覆盖率为 `45.8%`（76/166）。
- **后续方向**：遵循“改到即理清”原则，逐步将剩余 10 个遗留文件改为标准多行格式并补齐顶部职责说明。

### 3. `qx-life` 内部单体装配与自然语言正则尾巴（P2 · 演进债）
- **现状**：外部新功能已证实可通过 WhaleLife 隔离插件 (`host/plugins/<id>/`) 零耦合热插拔，但 `qx-life` 内部 14 个老模块仍集中挂载于 `native-life/index.ts`；部分旧模块仍保留少量自然语言辅助正则。
- **后续方向**：新功能严格按独立插件开发；旧模块随日用反馈渐进拆出或简化。

### 4. 模块边界与历史目录包袱（P2 · 工程债）
- **现状**：生产模块 `continuity/cache-reconcile.mjs` 仍反向导入 `verify-v11/transport.mjs`；历史目录 `install-v05`/`install-v06` 与 `verify-v05..v12` 仍有部分脚本被 `package.json`、`installer/Invoke-QX-Acceptance.ps1` 与单测直接引用。
- **后续方向**：先将生产所需传输辅助模块迁入 `continuity/`，迁出 `verify-v05/resources.mjs` 入口，再将无引用的历史验收与安装目录成组归档。

### 5. 发版基线与更新渠道收口（P2 · 发布债）
- **现状**：`native-runtime/` 保留 21 份历史 hash 清单，而 `managedProgramFiles` 中约 56 个新拆分模块尚未固化到最新发版 hash 基线；`desktop-release.json` 中 `updateChannel` 仍记录旧分支名 `fix/qx-013-stability`（须与 `updater.mjs` / `upgrade-isolated.mjs` 测试同步改向 `main`）；自主宿主 `whalelife` 仍留有 1 处上游自带静态循环依赖。
- **后续方向**：发版前刷新受管文件 hash 基线、统一 `updateChannel` 至 `main`，并择机解开宿主遗留循环依赖。

### 6. 自动化 GUI 渲染验收缺口（P2 · 验收债）
- **现状**：本轮已完成后端 HTTP、单测、300 轮长聊、真模型实机与真 QQ 实机验证，但 Playwright / Edge 浏览器渲染自动化脚本（如 `native-assets-ui.py`、`test-native.py`）尚未在最新主干补跑。
- **后续方向**：补充最新版桌面 WebView2 / 浏览器面板自动化渲染回归。
