# QX-WhaleLife Development Progress

## Current Goal

Restore long-running continuous chat stability (P0-L01..L04), resolve daily-life P1/P2 defects, retire redundant natural-language rules (`d07e2f5` plan), and reduce structural complexity & technical debt on `refactor/gemini-architecture-consolidation` so the candidate is maintainable and ready for owner-authorized isolated real-model / real-QQ validation.

## Pinned Baselines

- Public product branches (only 2 kept): `main` (`7e675fb`) and `refactor/gemini-architecture-consolidation` (Draft PR #2 targeting `main`; obsolete Draft PR #1 closed and all 5 stale remote branches deleted)
- Previous baseline SHA: `34c5d60768e63e1d24e7c87ab9f2f99e35e86cd6`
- Paired WhaleLife host upstream base: `1e68207c3e7322013bb1d575ffbcf9e8471091aa`
- Previous paired host SHA / tree: `3890f66f76cb9a0f76ccecf00fef7288cfbf6ad4` / `5f314672c1e17ea0334c94aa35041ca9e746a9b1`
- Current paired host SHA / tree: `7e7f11a3d3f442ccf66c3fab46a5ec1983839561` / `52961ea9d83622d6cc47690fcfe7ffae475c627c`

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

## Verification Evidence (Synthetic / Isolated Loopback Only, Verified on `1e12c83`)

- **Integrated 7-suite real-host runner (`verify-v13/daily-life/run.mjs`)**: **7/7 `expectations-met`**, exit `0`:
  - `existing-memory`, `existing-letters`, `existing-retry`: all exit `0`.
  - `desktop` (`desktop-regressions.mjs`): `passed: true`, `25` loopback requests, exit `0`.
  - `inheritance` (`inheritance.mjs`): `status: "ran"`, `0` defects, exit `0`.
  - `channels` (`qq-semantic-wire.mjs --daily-pair`): `13/13` passed, `allProductExpectationsMet: true`, `54` provider requests, `26` OneBot frames, exit `0`.
  - `seven-day` (`seven-day-host.mjs`, 300 turns): `300/300` completed replies, `0` empty turns, `0` turn errors, `0` missing prior/persona/relationship observations, `324` total requests (`300` chat + `12` tool continuations + `12` compressions), `complete: true`, `cleanTransport: true`, exit `0`.
- **Product unit & runtime suites (all 103 `*.test.mjs`, including integrated 24 `tools/arch-audit*.test.mjs`, `verify-v12/matrix`, `gateway`, `idle-worker`, `plugin-deploy`, `native-runtime`, `verify-v13/independent`, `audit-7e675fb-fixes`)**: `664/664` passed (`0` failures; `24` skipped optional legacy-baseline tests).
- **Host full suite (`npm test` with `NO_PROXY=127.0.0.1,localhost`, SHA `7e7f11a3`)**: `1387/1387` passed (`0` failures, `0` skipped); `tsc --noEmit` exit `0`.
- **Docs link check (`tools/check-docs.mjs`)**: `378` relative Markdown links across `111` files, `0` broken; `tools/host-anchors.mjs`: `match true`, `missing none`.
- **Maintainability incremental audit (`tools/arch-audit.mjs`, `34c5d60..e8e87c3` & host `3890f66..7e7f11a3`)**:
  - Product production JS/TS: `>120 lines` `51 → 50 (-1)`, `>240 lines` `12 → 11 (-1)`, cyclomatic sum `21086 → 21062 (-24)`, duplicate evidence groups `79 → 72 (-7)` (with `duplicate-block` `8 → 3`, `-62.5%`), unreferenced exports `49 → 30 (-19)`, empty catches `25 → 23 (-2)`, static cycles `0`, privacy-path scan `0` leaks.
  - Host: `core/session.ts` net `-50` lines (diary orchestration separated into `core/memory-diary.ts`), unreferenced exports `47 → 45 (-2)`.

## Remaining / Unverified Scope

- Real cloud LLM naturalness, live tool choice quality, and paid API soak testing (requires explicit owner authorization).
- Real QQ account connection and production desktop installer replacement / persona data migration (deferred pending owner decision).
- Browser Edge/Playwright GUI E2E check for visual desktop panels (backend routes and static assets verified via HTTP/unit suites).
- Next-round subtraction targets: progressively retiring `qq-tide` / `chat-appointments` prose regexes once real-model tool proposals are validated on live cloud models, and retiring remaining historical v0.6–v1.0 SQLite stores once live user data migration is complete.
