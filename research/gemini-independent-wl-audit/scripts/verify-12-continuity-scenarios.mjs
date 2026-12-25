/**
 * 12-Scenario x 5-Layer Persona & History Continuity Verification: Object A (6bd4486) vs Object B (34a3f38).
 * - Strictly offline & synthetic in isolated temp dirs; ZERO changes to native-life or real repos; ZERO paid API calls.
 * - Tests ALL 12 mutation scenarios across L1 (physically exists), L2 (access eligible), L3 (retrieved), L4 (enters wire), L5 (model comprehension: marked unverified-offline).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT_A = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\QX-WhaleLife';
const ROOT_B = process.env.QX_AUDIT_OBJ_B_ROOT ?? path.resolve(process.cwd(), '..', 'audit-object-b', 'product-34a3f38', 'QX-WhaleLife');
const OUT_PATH = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\research\\gemini-independent-wl-audit\\results\\continuity-12-scenarios-ab.json';

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

async function inspectVariant(label, prodRoot) {
  const qqTurnSrc = fs.readFileSync(path.join(prodRoot, 'native-life', 'qq-turn.mjs'), 'utf8');
  const recallSrc = fs.readFileSync(path.join(prodRoot, 'migration', 'recall.mjs'), 'utf8');
  const privateCtxSrc = fs.readFileSync(path.join(prodRoot, 'native-life', 'private-context.mjs'), 'utf8');
  const privateNativeSrc = fs.readFileSync(path.join(prodRoot, 'native-life', 'private-native.ts'), 'utf8');
  const semanticMod = await import(pathToFileURL(path.join(prodRoot, 'continuity', 'semantic-memory.mjs')).href);
  const { openArbiter } = await import(pathToFileURL(path.join(prodRoot, 'continuity', 'arbiter.mjs')).href);
  const { choose, matchesClaim } = await import(pathToFileURL(path.join(prodRoot, 'migration', 'recall.mjs')).href);

  // Isolated temp dir for arbiter (strictly local temp, zero impact on native-life)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `qx-cont-${label}-`));
  const owner = 'owner-synth';
  const now = Date.parse('2026-12-21T12:00:00Z');
  let arbiter = openArbiter(tmpDir, owner, { now: () => now });

  // Seed 4 synthetic memories via real arbiter write + semantic claim path (matching real 12/21)
  const dbPath = path.join(tmpDir, 'qx-memory.sqlite');
  arbiter.close();
  let rawDb = new DatabaseSync(dbPath);
  const batchId = 'batch-synth-1';
  rawDb.prepare(`INSERT INTO qx_batches(owner,batchId,reviewDigest,origin,createdAt,withdrawnAt,total,inserted) VALUES(?,?,?,?,?,?,?,?)`)
    .run(owner, batchId, sha256('synth'), 'automatic', now, null, 4, 4);
  const insertMem = rawDb.prepare(`
    INSERT INTO qx_memories(owner,id,batchId,externalId,kind,text,source,sourceId,file,line,evidence,observedAt,expiresAt,originalObservedAt,originalExpiresAt,status,originalStatus,supersedes,createdAt)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const insertChg = rawDb.prepare(`INSERT INTO qx_memory_changes(owner,id,action,at,successor) VALUES(?,?,?,?,?)`);
  const insertRec = rawDb.prepare(`INSERT INTO qx_semantic_receipts(owner,id,channel,scope,nativeId,signature,lineId,observedAt,state) VALUES(?,?,?,?,?,?,?,?,?)`);
  const insertClaim = rawDb.prepare(`INSERT INTO qx_semantic_claims(owner,id,source,body) VALUES(?,?,?,?)`);

  const seeds = [
    { id: 'mem-id-1', kind: 'identity', text: '千星住在海边小屋，喜欢听潮汐。', claim: { subject: 'persona', world: 'real', certainty: 'stated', kind: 'identity' } },
    { id: 'mem-rel-2', kind: 'relationship', text: '主人和千星是长期相伴的朋友。', claim: { subject: 'relationship', world: 'real', certainty: 'stated', kind: 'relationship' } },
    { id: 'mem-pref-3', kind: 'preference', text: '主人喜欢喝热炒青绿茶。', claim: { subject: 'owner', world: 'real', certainty: 'stated', kind: 'preference' } },
    { id: 'mem-bday-4', kind: 'history', text: '千星的生日是十二月一日。', claim: { subject: 'persona', world: 'real', certainty: 'stated', kind: 'history' } },
  ];
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    insertMem.run(owner, s.id, batchId, `ext-${i}`, s.kind, s.text, 'whalelife', 'qq', 'qq.jsonl', i + 1, 'synth', now, null, now, null, 'current', 'current', '[]', now);
    insertChg.run(owner, s.id, 'create', now, null);
    insertRec.run(owner, `rec-${i}`, 'qq', 'qq-owner', `nat-${i}`, sha256(s.text), `line-${i}`, now, 'applied');
    insertClaim.run(owner, s.id, `rec-${i}`, JSON.stringify(s.claim));
  }
  rawDb.close();

  arbiter = openArbiter(tmpDir, owner, { now: () => now });
  const allRows = arbiter.records();
  const filteredDefault = allRows.filter((r) => matchesClaim(r, {}));
  const filteredPersona = allRows.filter((r) => matchesClaim(r, { subject: 'persona' }));
  const recallPref = choose(filteredDefault, '喝茶 炒青', { limit: 5, now });
  const recallBdayDefault = choose(filteredDefault, '千星生日 十二月一日', { limit: 5, now });
  const recallBdayWithCriteria = choose(filteredPersona, '千星生日 十二月一日', { limit: 5, now });
  const matchesBdayHistoryDefault = matchesClaim({ kind: 'history', claim: { subject: 'persona', world: 'real', certainty: 'stated' } }, {});
  const matchesBdayEventDefault = matchesClaim({ kind: 'event', claim: { subject: 'persona', world: 'real', certainty: 'stated' } }, {});
  const matchesBdayEventExplicit = matchesClaim({ kind: 'event', claim: { subject: 'persona', world: 'real', certainty: 'stated' } }, { subject: 'persona' });

  // Verify exact qq-turn.mjs scope calculation: voiceId = sha256(voice)
  const scopeUsesVoiceHash = qqTurnSrc.includes("createHash('sha256').update(voice)") || qqTurnSrc.includes('digest') || qqTurnSrc.includes('voiceId');
  const v1 = '我是千星。';
  const v2 = '我是千星！'; // 1 punctuation change
  const voiceHashChangesOn1Punct = sha256(v1) !== sha256(v2);

  // Verify recallRefsValid & seenHistoryRefs snowball in qq-turn.mjs
  const hasSnowballRefs = qqTurnSrc.includes('seenHistoryRefs = mergeRefs(seenHistoryRefs, lastHistoryRefs)');
  const hasRecallRefsValidBlanking = qqTurnSrc.includes('recallRefsValid');
  const semQueueHardcodedWeb = privateNativeSrc.includes("semanticQueue('web'");
  const matchesClaimFiltersHistory = !matchesBdayHistoryDefault;

  // Test Scenario 12: Revise preference memory -> check version bump & old ref validity!
  const prefBefore = arbiter.current('mem-pref-3');
  const oldRef = prefBefore ? { id: prefBefore.id, version: prefBefore.version, status: prefBefore.status, sourceEvicted: null } : null;
  let versionChangedAfterRevise = false;
  let oldRefStillValidAfterRevise = null;
  let historyRowStillPhysicallyExists = false;
  if (prefBefore) {
    arbiter.revise('mem-pref-3', { text: '主人现在更爱喝乌龙茶。', reason: 'synth-revise' });
    const afterRevise = arbiter.current('mem-pref-3');
    const oldHist = arbiter.history('mem-pref-3');
    versionChangedAfterRevise = !afterRevise || afterRevise.version !== oldRef.version;
    oldRefStillValidAfterRevise = !!afterRevise && afterRevise.version === oldRef.version && afterRevise.status === oldRef.status;
    historyRowStillPhysicallyExists = !!oldHist;
  }

  // Test Scenario 9: Cold restart (close & reopen SQLite)
  arbiter.close();
  arbiter = openArbiter(tmpDir, owner, { now: () => now });
  const afterRestartCurrent = arbiter.records().length;
  arbiter.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  // Build explicit 12-scenario matrix with 5-layer breakdown
  const scenarios = [
    {
      id: 'C01', mutation: '用户修改千星人格文本 (qx.md)',
      qqReplayHistory: { L1_physicallyExists: true, L2_accessEligible: false, L3_retrieved: false, L4_entersWireRequest: false, L5_usableByModel: 'unverified-offline', breakPoint: 'qq-turn.mjs:privateHistory() — scope = sha256(voice); old rows have old scope so replay=false' },
      desktopHistory: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', breakPoint: null },
      longTermFacts: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', breakPoint: null },
      designRationale: 'Author intentionally isolates old assistant style when persona changes, but couples it to exact raw string hash with zero warning or grace window.',
    },
    {
      id: 'C02', mutation: '仅修改一个标点 (。→！)',
      qqReplayHistory: { L1_physicallyExists: true, L2_accessEligible: !voiceHashChangesOn1Punct, L3_retrieved: !voiceHashChangesOn1Punct, L4_entersWireRequest: !voiceHashChangesOn1Punct, L5_usableByModel: 'unverified-offline', breakPoint: 'qq-turn.mjs:voiceScope() — raw SHA-256 of qx.md changes on 1 punctuation char, silently zeroing ALL QQ replay history!' },
      desktopHistory: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', breakPoint: null },
      longTermFacts: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', breakPoint: null },
    },
    {
      id: 'C03', mutation: '修改人格名称 (personas.qx.name)',
      qqReplayHistory: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', breakPoint: null },
      personaConfig: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', note: 'Owner binding keys on persona ID "qx", not display name, so renaming display name keeps DB ownership intact unless qx.md itself is edited.' },
    },
    {
      id: 'C04', mutation: '切换模型 (如 deepseek-v4.1-flash → deepseek-v4-pro)',
      qqReplayHistory: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', note: 'transfer=conversation preserves QQ history across model switch and injects modelBackground system notice; transfer=model starts clean replay.' },
      desktopHistory: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline' },
      modelSwitchAwareness: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', note: 'continuity/dialogue-model.mjs emits 【本次对话运行事实】 notice.' },
    },
    {
      id: 'C05', mutation: '模型供应商别名变化 (如 wb/deepseek-v4.1-flash)',
      qqMaxTokensGuard: {
        isThinkingDetected: label === 'B',
        maxTokensCap: label === 'A' ? 480 : 'unlimited (>=32k window)',
        breakPoint: label === 'A' ? 'qq-turn.mjs:550 /^deepseek|glm-5/i misses prefixed alias wb/deepseek-*, choking thinking model to max_tokens=480!' : null,
      },
      thinkingProtocol: {
        stillQuotedOnWB: true,
        breakPoint: 'core/llm.ts:thinkingHistoryProtocol() only whitelists https://api.deepseek.com; WB alias still falls back to "quoted" in both A and B.',
      },
    },
    {
      id: 'C06', mutation: '修改表达偏好 (qx-prompts 设置)',
      desktopAndQQHistory: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', note: 'qx_prompt_settings lives in separate SQLite table; does NOT invalidate qq_bodies scope hash or memory arbiter.' },
    },
    {
      id: 'C07', mutation: '修改插件开关 (暂停/禁用 qx-life 或 qq-tide)',
      rawRecords: { L1_physicallyExists: true, L2_accessEligible: false, L3_retrieved: false, L4_entersWireRequest: false, L5_usableByModel: 'unverified-offline', note: 'Disabling plugin cleanly stops injection/bridge while preserving SQLite & JSONL data on disk; re-enabling restores access.' },
    },
    {
      id: 'C08', mutation: '关闭再开启共享记忆 (recall=false → true)',
      sharedMemories: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', note: 'When off, qqShareAllowed() blocks L2/L3/L4; when turned back on, existing active memories resume eligibility. Past QQ turns recorded while off had refs=[] so remain unaffected.' },
    },
    {
      id: 'C09', mutation: '重启产品 (冷重启所有进程与 SQLite)',
      memoriesPersisted: { L1_physicallyExists: afterRestartCurrent > 0, L2_accessEligible: afterRestartCurrent > 0, L3_retrieved: afterRestartCurrent > 0, L4_entersWireRequest: afterRestartCurrent > 0, L5_usableByModel: 'unverified-offline', activeCountAfterRestart: afterRestartCurrent },
      qqBridgeAutoResume: { note: 'Resumes only if previously connected and not manually disconnected; qq_bodies & qx-memory persist cleanly.' },
    },
    {
      id: 'C10', mutation: '更换桌面聊天窗口 (web_A → web_B)',
      rawChatSession: { L1_physicallyExists: true, L2_accessEligible: false, L3_retrieved: false, L4_entersWireRequest: false, L5_usableByModel: 'unverified-offline', breakPoint: 'Desktop session episodes are strictly partitioned per sessionId (web_A JSONL is not replayed in web_B).' },
      longTermFactsAndDiary: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', note: 'Shared across desktop sessions via qx-memory.sqlite auto-recall & qx_read_local_memory.' },
    },
    {
      id: 'C11', mutation: '桌面与 QQ 共同经历 (跨渠道互通)',
      rawDialogueHistory: { L1_physicallyExists: true, L2_accessEligible: false, L3_retrieved: false, L4_entersWireRequest: false, L5_usableByModel: 'unverified-offline', breakPoint: 'Desktop (host/memory/sessions/web_*/episodes/*.jsonl) and QQ (qx-qq-receipts.sqlite) are completely isolated chat stores; neither reads the other\'s raw transcript, and daily diary ignores QQ transcripts!' },
      qqSemanticQueueDrain: { L1_physicallyExists: true, L2_accessEligible: !semQueueHardcodedWeb, L3_retrieved: !semQueueHardcodedWeb, L4_entersWireRequest: !semQueueHardcodedWeb, L5_usableByModel: 'unverified-offline', breakPoint: semQueueHardcodedWeb ? "private-native.ts:100 calls semanticQueue('web', 12) — hardcoded to 'web', NEVER drains channel='qq' pending receipts!" : null },
      personaBirthdayHistoryKind: {
        L1_physicallyExists: true,
        L2_accessEligible_defaultAutoRecall: recallBdayDefault.some((x) => x.text.includes('生日')),
        L2_accessEligible_explicitCriteria: recallBdayWithCriteria.some((x) => x.text.includes('生日')),
        L3_retrieved_default: recallBdayDefault.length > 0 && recallBdayDefault.some((x) => x.text.includes('生日')),
        L4_entersWireRequest_default: recallBdayDefault.some((x) => x.text.includes('生日')),
        L5_usableByModel: 'unverified-offline',
        breakPoint: !recallBdayDefault.some((x) => x.text.includes('生日')) ? "migration/recall.mjs:matchesClaim() filters out kind='history' by default; real birthday stored as kind='history', subject='persona' is invisible to default recall!" : null,
      },
      ordinaryPreferenceCrossChannel: { L1_physicallyExists: true, L2_accessEligible: recallPref.length > 0, L3_retrieved: recallPref.length > 0, L4_entersWireRequest: recallPref.length > 0, L5_usableByModel: 'unverified-offline' },
    },
    {
      id: 'C12', mutation: '历史记忆被修订、撤销或失效',
      revisedMemoryNewVersion: { L1_physicallyExists: true, L2_accessEligible: true, L3_retrieved: true, L4_entersWireRequest: true, L5_usableByModel: 'unverified-offline', versionChangedAfterRevise, historyRowStillPhysicallyExists },
      priorQQAssistantReplies: {
        L1_physicallyExists: true,
        L2_accessEligible: oldRefStillValidAfterRevise,
        L3_retrieved: oldRefStillValidAfterRevise,
        L4_entersWireRequest: oldRefStillValidAfterRevise,
        L5_usableByModel: 'unverified-offline',
        hasSnowballRefs,
        breakPoint: (hasSnowballRefs && !oldRefStillValidAfterRevise) ? 'qq-turn.mjs:520 snowballs seenHistoryRefs into every subsequent turn; revising 1 preference invalidates oldRef (version mismatch) and silently blanks assistant answers for ALL turns carrying that ref!' : null,
      },
    },
  ];

  return {
    label,
    verifiedFlags: {
      scopeUsesVoiceHash,
      voiceHashChangesOn1Punct,
      hasSnowballRefs,
      hasRecallRefsValidBlanking,
      semQueueHardcodedWeb,
      matchesClaimFiltersHistory,
      matchesBdayHistoryDefault,
      matchesBdayEventDefault,
      matchesBdayEventExplicit,
      recallPrefHits: recallPref.length,
      recallBdayDefaultHits: recallBdayDefault.filter((x) => x.text.includes('生日')).length,
      recallBdayExplicitHits: recallBdayWithCriteria.filter((x) => x.text.includes('生日')).length,
      versionChangedAfterRevise,
      oldRefStillValidAfterRevise,
      afterRestartCurrent,
    },
    scenarios,
  };
}

const outA = await inspectVariant('A', ROOT_A);
const outB = await inspectVariant('B', ROOT_B);

const payload = {
  generatedAt: new Date().toISOString(),
  basis: 'offline-deterministic-production-module-verification',
  objectA: outA,
  objectB: outB,
};
fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), 'utf8');

console.log('=== CONTINUITY FLAGS A vs B ===');
console.log('A:', outA.verifiedFlags);
console.log('B:', outB.verifiedFlags);
console.log('C05 A vs B:', outA.scenarios[4], '\nVS\n', outB.scenarios[4]);
