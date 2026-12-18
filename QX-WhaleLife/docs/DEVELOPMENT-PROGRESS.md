# QX-WhaleLife Development Progress

## Current Goal

Restore long-running continuous chat stability (P0-L01..L04) and resolve daily-life P1/P2 defects on `refactor/gemini-architecture-consolidation` so the candidate is ready for owner-authorized isolated real-model / real-QQ validation.

## Pinned Baselines

- Public product branch: `refactor/gemini-architecture-consolidation` (Draft PR #2 targeting `codex/dot-rebuild`)
- Previous baseline SHA: `34c5d60768e63e1d24e7c87ab9f2f99e35e86cd6`
- Paired WhaleLife host upstream base: `1e68207c3e7322013bb1d575ffbcf9e8471091aa`
- Previous paired host SHA / tree: `3890f66f76cb9a0f76ccecf00fef7288cfbf6ad4` / `5f314672c1e17ea0334c94aa35041ca9e746a9b1`
- Current paired host SHA / tree: `bfd1101c49fc9e124687da1dbe0e66803d46984f` / `7472e85cc08c6be4cc07c22deec5b8a63d99d454`

## Completed Milestones

1. **Preserved Gemini round-3 uncommitted refactor (`f57316a`)**:
   - Retired automatic letter body preview and `qx_letter_selection` pinning; exposed metadata-only shelf inventory with explicit refusal and inventory-only gating.
   - Removed implicit `recentDiaries` leakage from `life`/`assets`/`world` owner views when recall is paused.
   - Added bounded single-turn clipping for oversized QQ private history turns.
2. **Resolved P0 long-chat blockers (`600decf`, host `bfd1101c`)**:
   - **P0-L01**: Unified `commitDiary` source validation through `this.contextRows(id, rawRows)` (respecting rewound rows and QX facade retired/hidden rows) and shared `activeDiaries` non-overlapping resolution between `diaryContext` and `commitDiary`.
   - **P0-L02 & P0-L03**: Applied remaining daily consolidation allowance in diary prefix selection, enabled single-pass backlog drainage for substantial prefixes, and added `fitBoundedDiaryContext` bounded active-window projection so ordinary chat continues cleanly under exhausted budgets, window downgrades, or paused consolidation without mutating permanent archives.
   - **P0-L04**: Distinguished `fault` vs `manual` diary pauses in `DiaryFailure`/`retryDiary`, kept already-paused sessions immediately usable via bounded active-window projection, and verified explicit recovery + restart persistence without restoring retracted facts.
3. **Resolved P1/P2 daily-life defects (`73aad7a`, `46475d7`)**:
   - **P1-D01 / P1-Q01**: Verified clean under real desktop and QQ hosts.
   - **P1-D02**: Removed ambiguous prose verbs (`记住`/`记下`/`记一下`/`我有个安排`) from direct `chat-appointments.mjs` scheduling without adding exception-keyword lists.
   - **P1-Q03**: Unified owner appointment cancellation across private QQ commands and `qx_organize_memory` commitment cancellations with World SQLite state.
   - **P1-M01**: Triggered `selfKnowledge.invalidate()` immediately on memory import (`private-api.mjs`) and asset/notebook mutations (`assets-native.ts`).
   - **P1-M02**: Added `offset`/`limit`/`kind`/`q` pagination, full-world `read.json` lookup, `pagination` metadata, expanded default wiki page to 64 in `starmap-native.ts`, and added incremental load-more in `starmap.js`.
   - **P2-Q02**: Fixed `qq-tide.mjs` boundary detection so mid-sentence spaces around parenthetical words stay intact.
   - **P2 QQ Budget**: Aligned `qq-turn.mjs` turn clipping with `estimatedReferenceTokens` (`3275 <= 3276` on 8K window).

## Verification Evidence (Synthetic / Isolated Loopback Only)

- **300-turn seven-day real-host test (`seven-day-host.mjs`)**: `300/300` user messages, `300/300` completed replies, `0` empty turns, `0` findings, `12` tool continuations, `12` compressions, `missingPriorObserved: 0`, `personaMissing: 0`, `relationshipMissing: 0`.
- **Desktop regressions (`desktop-regressions.mjs`)**: `25` loopback requests, `0` failures, exit `0`.
- **Inheritance flow (`inheritance.mjs`)**: `33` turns, `56` requests, `0` defects, exit `0` (41/41 wiki listed and readable, immediate `view:self` refresh after import).
- **QQ cross-channel (`qq-semantic-wire.mjs --daily-pair`)**: `13/13` passed, `allProductExpectationsMet: true`, exit `0`.
- **Existing real-host flows**: `real-host-memory-flow`, `real-host-letter-flow`, `real-host-failed-retry` all `ok: true`, exit `0`.
- **Product unit & runtime suites**: 630/630 passed (0 failures; 29 skipped optional/fixture tests).
- **Host TypeScript check (`tsc --noEmit`) & deterministic patch rebuild**: pass (`whaleLifeTree` and `whaleLifeCommit` verified).
- **Maintainability incremental audit (`53cd7a1`, `34c5d60..46475d7`)**: product complexity `-17`, functions `-5`, duplicate evidence groups `-1`, unreferenced exports `-2`, static cycles `0`.

## Remaining / Unverified Scope

- Real cloud LLM naturalness, live tool choice quality, and paid API soak testing (requires explicit owner authorization).
- Real QQ account connection and production desktop installer replacement / persona data migration (deferred pending owner decision).
- Browser Playwright E2E UI check for `native-assets-ui.py` (not run in this round).
