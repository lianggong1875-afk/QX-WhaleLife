# QX-WhaleLife Development Progress

## Current Goal

Restore long-running continuous chat stability (P0-L01..L04), resolve daily-life P1/P2 defects, retire redundant natural-language rules (`d07e2f5` plan), and reduce structural complexity & technical debt on `refactor/gemini-architecture-consolidation` so the candidate is maintainable and ready for owner-authorized isolated real-model / real-QQ validation.

## Pinned Baselines

- Public product branch: `refactor/gemini-architecture-consolidation` (Draft PR #2 targeting `codex/dot-rebuild`)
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
6. **Deep security/reliability audit verification & fixes (against `7e675fb` audit report)**:
   - **P0**: Fixed `Promise.race` unhandled rejection crash paths in `planner/index.mjs` and `memory/auto-recall.mjs`; settled in-flight `novel-art.mjs` runs cleanly on `close()`; checked `.changes` in `world-v06.mjs:changeByTitle()` before inserting reschedule/cancel events.
   - **P1**: Fixed `desktop/DesktopInstall.cs` stop deadlock via stdin EOF fallback and guarded `MainWindow.cs` `async void` shutdown handlers (`dotnet build` 0 errors); enabled single-row revocation for null-`rowId` imported lines (`continuity/extract-store.mjs`) and bounded/mtime-validated `createLifeContextRows` caches (`continuity/extract.mjs`); allowed Windows `ino === 0n` & non-blocking `decision`/`experiences` reads in `services/dsh-adapter/index.mjs`; rolled omitted-year dates forward across year-end in `native-life/chat-appointments.mjs`.
   - **P2/P3**: Cancelled failed provider response streams and allowed `[::1]` in `memory/hybrid/providers.mjs`; tightened `starmap-native.ts` `Sec-Fetch-Site` check to `same-origin`/`none`; fixed `novel-library.mjs` `styleId === null` & empty prompt trailing comma; added symlink/hardlink guard in `home/ledger.mjs`; added persona/session/Origin guards on `life-routes.ts` `/data` & `/world`; eliminated idle read-path write locks in `thoughts.mjs` and `registry/store.mjs`; guarded `noteSources()` `JSON.parse` and cleared `turns` on `onebot.mjs:rejectBinding()`; tightened `auto-recall.mjs` `\bexception\b` marker.
   - Confirmed 3 report items (`novel-art.mjs` SSE blank-line dispatch, `semantic-memory.mjs` targetless `conflict`, `cache.mjs` `prior.delete`) are intentional, test-enforced protocol invariants, and 3 items (`NO_RECALL`, `starmap read.json` offset, `qx-memory-authority.mjs`) were already resolved prior to this pass.

## Verification Evidence (Synthetic / Isolated Loopback Only)

- **300-turn seven-day real-host test (`seven-day-host.mjs`)**: `300/300` user messages, `300/300` completed replies, `0` empty turns, `0` findings, `12` tool continuations, `12` compressions, `3` starts / `3` stops (2 restarts), `persistedUsers: 300`, `persistedAssistants: 300`, `missingPriorObserved: 0`, `personaMissing: 0`, `relationshipMissing: 0`, preference retired (`蓝莓藤图案` `superseded` → `青鸟羽纹` `current`).
- **Desktop regressions (`desktop-regressions.mjs`)**: `25` loopback requests, `0` failures, exit `0`.
- **Inheritance flow (`inheritance.mjs`)**: `33` turns, `56` requests, `0` defects, exit `0` (41/41 wiki listed and readable, immediate `view:self` refresh after import).
- **QQ cross-channel (`qq-semantic-wire.mjs --daily-pair`)**: `13/13` passed, `allProductExpectationsMet: true`, `54` provider requests, `26` OneBot frames, exit `0`.
- **QQ owner-read wire (`qq-semantic-wire.mjs --owner-read`)**: `ok: true`, `92` provider calls, `34` OneBot frames, exit `0`.
- **Existing real-host flows**: `real-host-memory-flow`, `real-host-letter-flow`, `real-host-failed-retry` all `ok: true`, exit `0`.
- **Product unit & runtime suites (all 97 `*.test.mjs`, including `verify-v11/study`, `verify-v12/cache-growth`, `verify-v12/matrix`, `gateway`, `idle-worker`, `plugin-deploy`, `host-release`, `host-anchors`)**: `635/635` passed (`0` failures; `24` skipped optional legacy-baseline tests).
- **Host full suite (`npm test` with `NO_PROXY=127.0.0.1,localhost`)**: `1387/1387` passed (`0` failures, `0` skipped); `tsc --noEmit` exit `0`.
- **Independent host patch rebuild**: applying `host/whalelife.patch` onto `1e68207c` reproduces exact `whaleLifeTree` (`52961ea9...`) and `whaleLifeCommit` (`7e7f11a3...`).
- **Docs link check (`tools/check-docs.mjs`)**: `378` relative Markdown links across `110` files, `0` broken.
- **Maintainability incremental audit (`53cd7a1`, `34c5d60..20923f7` & `3890f66..7e7f11a3`)**:
  - Product: `>120 lines` `62 → 60 (-2)`, `>240 lines` `16 → 15 (-1)`, cyclomatic sum `26168 → 26144 (-24)`, duplicate evidence groups `157 → 151 (-6)`, unreferenced exports `63 → 42 (-21)`, empty catches `42 → 40 (-2)`, static cycles `0`.
  - Host: `core/session.ts` net `-50` lines (diary orchestration cleanly separated into `core/memory-diary.ts`), unreferenced exports `47 → 45 (-2)`, forwarders `80 → 78 (-2)`.

## Remaining / Unverified Scope

- Real cloud LLM naturalness, live tool choice quality, and paid API soak testing (requires explicit owner authorization).
- Real QQ account connection and production desktop installer replacement / persona data migration (deferred pending owner decision).
- Browser Edge/Playwright GUI E2E check for visual desktop panels (not run in this round; backend routes and static assets verified via HTTP/unit suites).
- Remaining architectural opportunities for future rounds: shared SQLite transaction helper (coordinated with `plugin-deploy.mjs`), further retiring `qq-tide` / `chat-appointments` prose matching once real-model tool proposals are validated on live cloud models, and host `core/memory-diary.ts` budget tuning under real-world multi-week logs.
