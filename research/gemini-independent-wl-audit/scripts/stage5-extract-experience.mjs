/**
 * Stage 5 Read-Only Real User Experience Extractor.
 * - Strictly READ-ONLY against native-life SQLite & JSONL files.
 * - Writes raw private evidence ONLY to process.env.QX_AUDIT_PRIVATE_DIR (outside Git)
 * - Writes sanitized statistical/structural metrics ONLY to research/gemini-independent-wl-audit/results/stage5-experience-stats.json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = 'D:\\0QX-WhaleLife-Trial\\native-life';
const PRIV_DIR = process.env.QX_AUDIT_PRIVATE_DIR ?? path.join(os.tmpdir(), 'qx-audit-private');
const OUT_STATS = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\research\\gemini-independent-wl-audit\\results\\stage5-experience-stats.json';

fs.mkdirSync(PRIV_DIR, { recursive: true });

const cstStr = (ms) => {
  if (!Number.isFinite(ms)) return 'N/A';
  return new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19) + ' CST';
};

// 1. Inspect qx-qq-receipts.sqlite
const qqDb = new DatabaseSync(path.join(DATA_DIR, 'qx-qq-receipts.sqlite'), { readOnly: true });
const qqSchemas = qqDb.prepare("SELECT name, sql FROM sqlite_master WHERE type='table'").all();
const qqReceipts = qqDb.prepare('SELECT rowid, * FROM qq_receipts ORDER BY updated ASC, rowid ASC').all();
const qqBodies = qqDb.prepare('SELECT rowid, * FROM qq_bodies ORDER BY at ASC, rowid ASC').all();
qqDb.close();

// Read current active semantic claim revisions to reproduce recallRefsValid()
const memDbCheck = new DatabaseSync(path.join(DATA_DIR, 'qx-memory.sqlite'), { readOnly: true });
const memRevs = new Map(
  memDbCheck.prepare(`
    SELECT m.id, m.status, b.withdrawnAt,
           (SELECT max(c.seq) FROM qx_memory_changes c WHERE c.owner=m.owner AND c.id=m.id) AS version,
           r.state AS claimState
    FROM qx_memories m
    JOIN qx_batches b USING(owner, batchId)
    LEFT JOIN qx_semantic_claims sc ON sc.owner=m.owner AND sc.id=m.id
    LEFT JOIN qx_semantic_receipts r ON r.owner=sc.owner AND r.id=sc.source
  `).all().map((r) => [r.id, r])
);
memDbCheck.close();

const checkRefsValid = (refs) => {
  if (!Array.isArray(refs) || refs.length === 0) return { valid: true, broken: 0 };
  let broken = 0;
  for (const ref of refs) {
    const id = typeof ref === 'string' ? ref : ref?.id;
    const row = id ? memRevs.get(id) : null;
    const evicted = row?.claimState && String(row.claimState).startsWith('evicted') ? true : null;
    const ok = !!row && row.withdrawnAt == null &&
      row.status === ref.status &&
      row.version === ref.version &&
      evicted === (ref.sourceEvicted ?? null);
    if (!ok) broken++;
  }
  return { valid: broken === 0, broken };
};

const receiptById = new Map(qqReceipts.map((r) => [`${r.kind}:${r.id}`, r]));
const qqTurns = qqBodies.map((b, idx) => {
  const rec = receiptById.get(`${b.kind}:${b.id}`);
  const rawRev = b.revision ?? b.context;
  let ctxObj = null;
  if (typeof rawRev === 'string' && rawRev.startsWith('{')) {
    try { ctxObj = JSON.parse(rawRev); } catch {}
  }
  const atMs = Number(b.at);
  const cst = cstStr(atMs);
  const inFocusWindow = cst >= '2026-12-21 19:30:00' && cst <= '2026-12-21 20:00:00';
  const userText = String(b.text ?? '');
  const ansText = String(b.answer ?? '');
  const refCheck = checkRefsValid(ctxObj?.refs);
  return {
    idx: idx + 1,
    kind: b.kind,
    idPrefix: String(b.id).startsWith('life:') ? 'life' : 'msg',
    atMs,
    cst,
    inFocusWindow,
    status: rec?.status ?? b.status ?? null,
    userChars: [...userText].length,
    answerChars: [...ansText].length,
    answerLines: ansText ? ansText.split(/\r?\n/).filter((x) => x.trim()).length : 0,
    hasContext: !!rawRev,
    contextV: ctxObj?.v ?? (rawRev ? 1 : null),
    contextScopePrefix: ctxObj?.scope ? ctxObj.scope.slice(0, 16) : null,
    contextReplay: ctxObj?.replay ?? null,
    contextRefsCount: ctxObj?.refs?.length ?? 0,
    recallRefsValidNow: refCheck.valid,
    brokenRefsNow: refCheck.broken,
    receiptRequested: ctxObj?.receipt?.requested ?? null,
    receiptReported: ctxObj?.receipt?.reported ?? null,
    receiptReceiverPrefix: ctxObj?.receipt?.receiver ? ctxObj.receipt.receiver.slice(0, 12) : null,
    receiptAt: ctxObj?.receipt?.at ? cstStr(ctxObj.receipt.at) : null,
    latencySec: ctxObj?.receipt?.at && Number.isFinite(atMs) ? Number(((ctxObj.receipt.at - atMs) / 1000).toFixed(1)) : null,
    _rawUser: userText,
    _rawAnswer: ansText,
    _rawId: b.id,
    _rawDisplay: b.display ?? null,
  };
});

// 2. Inspect qx-memory.sqlite (diaries, automatic memories, semantic receipts)
const memDb = new DatabaseSync(path.join(DATA_DIR, 'qx-memory.sqlite'), { readOnly: true });
const diaries = memDb.prepare('SELECT day, state, body, attempted_at FROM qx_private_diary ORDER BY day ASC').all();
const autoMems = memDb.prepare(`
  SELECT m.id, m.kind, m.text, m.status, m.source, m.observedAt, m.expiresAt, m.createdAt,
         b.origin, sc.body AS claimBody
  FROM qx_memories m
  JOIN qx_batches b USING(owner, batchId)
  LEFT JOIN qx_semantic_claims sc ON sc.owner=m.owner AND sc.id=m.id
  WHERE b.origin = 'automatic'
  ORDER BY m.createdAt ASC
`).all();
const qqSemReceipts = memDb.prepare("SELECT id, nativeId, state, observedAt FROM qx_semantic_receipts WHERE channel='qq' ORDER BY observedAt ASC").all();
const webSemReceipts = memDb.prepare("SELECT id, nativeId, state, observedAt FROM qx_semantic_receipts WHERE channel='web' ORDER BY observedAt ASC").all();
memDb.close();

// 3. Inspect desktop main session (web_225bd5c900b04b9688884b0cb6f7dc64)
const sessPath = path.join(DATA_DIR, 'host', 'memory', 'sessions', 'web_225bd5c900b04b9688884b0cb6f7dc64', 'episodes', '2026-12.jsonl');
const deskRows = fs.readFileSync(sessPath, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
const deskTurns = [];
let curTurn = null;
for (const r of deskRows) {
  if (r.type === 'message' && r.role === 'user') {
    curTurn = {
      turnIdx: deskTurns.length + 1,
      ts: cstStr(Date.parse(r.ts)),
      userChars: [...String(r.text ?? '')].length,
      tools: [],
      assistantChars: 0,
      assistantLines: 0,
      model: null,
      reported: null,
      inputTokens: null,
      outputTokens: null,
      _rawUser: String(r.text ?? ''),
      _rawAssistant: '',
    };
    deskTurns.push(curTurn);
  } else if (r.type === 'tool' && curTurn) {
    curTurn.tools.push({ name: r.name, ok: r.ok });
  } else if (r.type === 'message' && r.role === 'assistant' && curTurn) {
    const txt = String(r.text ?? '');
    curTurn.assistantChars = [...txt].length;
    curTurn.assistantLines = txt ? txt.split(/\r?\n/).filter((x) => x.trim()).length : 0;
    curTurn.model = r.qx_dialogue_model?.requested ?? r.request_usage?.model ?? null;
    curTurn.reported = r.qx_dialogue_model?.reported ?? null;
    curTurn.inputTokens = r.request_usage?.input_tokens ?? null;
    curTurn.outputTokens = r.request_usage?.output_tokens ?? null;
    curTurn._rawAssistant = txt;
  }
}

// 4. Write PRIVATE raw evidence ONLY to PRIV_DIR (outside Git)
let privMd = `# Stage 5 私有原始证据摘录（严禁提交 Git）\n\n生成时间: ${new Date().toISOString()}\n\n`;
privMd += `## 一、QQ 全部记录（共 ${qqTurns.length} 条，标 ★ 为 2026-12-21 19:31–19:56 重点时段）\n\n`;
for (const t of qqTurns) {
  const star = t.inFocusWindow ? ' ★FOCUS' : '';
  const sem = qqSemReceipts.find((s) => s.nativeId === t._rawId);
  privMd += `### QQ #${t.idx} [${t.cst}]${star} (status=${t.status}, model=${t.receiptRequested}/${t.receiptReported}, replay=${t.contextReplay}, refs=${t.contextRefsCount}, lat=${t.latencySec}s, sem=${sem?.state ?? 'none'})\n`;
  privMd += `- **用户 (${t.userChars}字)**: ${t._rawUser}\n`;
  privMd += `- **千星 (${t.answerChars}字, ${t.answerLines}段)**: ${t._rawAnswer}\n\n`;
}

privMd += `## 二、每日日记（qx_private_diary）\n\n`;
for (const d of diaries) {
  privMd += `### ${d.day} (state=${d.state}, attempted=${cstStr(d.attempted_at)})\n${d.body ?? '(空)'}\n\n`;
}

privMd += `## 三、自动形成记忆（qx_memories, origin='automatic', 共 ${autoMems.length} 条）\n\n`;
for (const m of autoMems) {
  privMd += `- [${m.status}] (${m.kind}) ${cstStr(m.observedAt)} | claim=${m.claimBody ?? 'none'} | ${m.text}\n`;
}

privMd += `\n## 四、桌面主会话（web_225bd5..., 共 ${deskTurns.length} 轮）\n\n`;
for (const d of deskTurns) {
  privMd += `### Desk #${d.turnIdx} [${d.ts}] (tools=${d.tools.map((x) => `${x.name}:${x.ok}`).join(',') || 'none'}, in=${d.inputTokens}, out=${d.outputTokens})\n`;
  privMd += `- **用户 (${d.userChars}字)**: ${d._rawUser.slice(0, 400)}\n`;
  privMd += `- **千星 (${d.assistantChars}字, ${d.assistantLines}段)**: ${d._rawAssistant.slice(0, 600)}\n\n`;
}
fs.writeFileSync(path.join(PRIV_DIR, 'stage5-private-evidence.md'), privMd, 'utf8');

// 5. Write SANITIZED stats ONLY to Git results dir (ZERO raw text!)
const sanitized = {
  generatedAt: new Date().toISOString(),
  qqOverview: {
    totalReceipts: qqReceipts.length,
    totalBodies: qqBodies.length,
    focusWindowCount: qqTurns.filter((t) => t.inFocusWindow).length,
    byStatus: qqReceipts.reduce((acc, r) => ((acc[r.status] = (acc[r.status] || 0) + 1), acc), {}),
    distinctContextScopes: [...new Set(qqTurns.map((t) => t.contextScopePrefix).filter(Boolean))],
    distinctModelsRequested: [...new Set(qqTurns.map((t) => t.receiptRequested).filter(Boolean))],
    distinctModelsReported: [...new Set(qqTurns.map((t) => t.receiptReported).filter(Boolean))],
    turnsMeta: qqTurns.map(({ _rawUser, _rawAnswer, _rawId, _rawDisplay, ...rest }) => rest),
  },
  qqSemanticReceiptStates: qqSemReceipts.reduce((acc, r) => ((acc[r.state] = (acc[r.state] || 0) + 1), acc), {}),
  webSemanticReceiptStates: webSemReceipts.reduce((acc, r) => ((acc[r.state] = (acc[r.state] || 0) + 1), acc), {}),
  desktopMainSessionOverview: {
    totalTurns: deskTurns.length,
    turnsWithTools: deskTurns.filter((d) => d.tools.length > 0).length,
    totalToolCalls: deskTurns.reduce((s, d) => s + d.tools.length, 0),
    turnsMeta: deskTurns.map(({ _rawUser, _rawAssistant, ...rest }) => rest),
  },
  diariesMeta: diaries.map((d) => ({ day: d.day, state: d.state, chars: d.body ? [...d.body].length : 0, attemptedAt: cstStr(d.attempted_at) })),
  automaticMemoriesCount: autoMems.length,
};
fs.writeFileSync(OUT_STATS, JSON.stringify(sanitized, null, 2), 'utf8');

console.log('=== SANITIZED OVERVIEW ===');
console.log('QQ total bodies:', qqTurns.length, '| focus window (12-21 19:30-20:00):', sanitized.qqOverview.focusWindowCount);
console.log('QQ scopes:', sanitized.qqOverview.distinctContextScopes);
console.log('QQ models requested/reported:', sanitized.qqOverview.distinctModelsRequested, sanitized.qqOverview.distinctModelsReported);
console.log('QQ semantic receipt states:', sanitized.qqSemanticReceiptStates);
console.log('Desktop main session turns:', deskTurns.length, '| withTools:', sanitized.desktopMainSessionOverview.turnsWithTools);
console.log('Private evidence written to:', path.join(PRIV_DIR, 'stage5-private-evidence.md'));
