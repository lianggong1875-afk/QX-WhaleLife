/**
 * Stage 7 Independent Offline Recomputation of Prior Studies.
 * Strictly READ-ONLY; ZERO API calls; outputs SANITIZED aggregate metrics only (NO raw chat text).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const STUDY_3000_DIR = 'D:\\0QX-WhaleLife-Trial\\audit\\language-inertia-3000-20261221';
const BLIND_MAP_PATH = 'D:\\0QX-WhaleLife-Trial\\audit\\language-inertia-3000-blind-private-20261221\\mapping.json';
const BLIND_RUN_DIR = 'D:\\0QX-WhaleLife-Trial\\audit\\language-blind-review-1221';
const ABLATION_PUB_DIR = 'D:\\0QX-WhaleLife-Trial\\language-inertia-ablation-20261221\\deliverables';
const ABLATION_PRIV_DIR = 'D:\\0QX-WhaleLife-Trial\\audit\\language-inertia-ablation-private-20261221';
const OUT_PATH = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\research\\gemini-independent-wl-audit\\results\\stage7-recomputed.json';

function inspectWireBody(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const roles = {};
  let hasQuotedHistory = false;
  let sysChars = 0;
  for (const m of msgs) {
    const r = m?.role || 'unknown';
    roles[r] = (roles[r] || 0) + 1;
    const text = typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '');
    if (r === 'system') sysChars += text.length;
    if (r === 'user' && (text.includes('以下是之前的对话记录') || text.includes('"role":"assistant"') || text.includes('```json\n[') || text.includes('对话历史'))) {
      hasQuotedHistory = true;
    }
  }
  return {
    model: body?.model ?? null,
    reasoningEffort: body?.reasoning_effort ?? null,
    maxTokens: body?.max_tokens ?? null,
    temperature: body?.temperature ?? null,
    stream: body?.stream ?? null,
    toolsCount: Array.isArray(body?.tools) ? body.tools.length : 0,
    msgCount: msgs.length,
    roles,
    sysChars,
    hasQuotedHistory,
  };
}

// 1. Audit 3,000-turn Language Inertia Study
function auditStudy3000() {
  const sessionsDir = path.join(STUDY_3000_DIR, 'sessions');
  const sessionNames = fs.readdirSync(sessionsDir).sort();
  const byArm = {};
  const wireSamplesByArm = {};

  for (const sess of sessionNames) {
    const arm = sess.split('-')[0];
    if (!byArm[arm]) {
      byArm[arm] = {
        sessions: 0,
        turns: 0,
        normal: 0,
        failed: 0,
        quiet: 0,
        otherStatus: {},
        httpRequests: 0,
        models: new Set(),
        efforts: new Set(),
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        cacheHitTokens: 0,
        cacheMissTokens: 0,
        credits: 0,
        wireSampled: 0,
        quotedHistoryCount: 0,
        assistantMsgGt0Count: 0,
        maxMsgCount: 0,
        toolsCounts: new Set(),
        temperatures: new Set(),
        maxTokensValues: new Set(),
      };
    }
    const bucket = byArm[arm];
    bucket.sessions++;
    const turnsPath = path.join(sessionsDir, sess, 'turns.jsonl');
    const lines = fs.readFileSync(turnsPath, 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      const row = JSON.parse(line);
      bucket.turns++;
      if (row.status === 'ok' || row.status === 'normal' || row.visible === true) {
        if (row.failed) bucket.failed++;
        else if (row.quiet || row.status === 'quiet' || row.status === 'silent') bucket.quiet++;
        else bucket.normal++;
      } else {
        if (row.failed || row.status === 'failed' || row.status === 'error') bucket.failed++;
        else if (row.quiet || row.status === 'quiet' || row.status === 'silent') bucket.quiet++;
        else bucket.otherStatus[String(row.status)] = (bucket.otherStatus[String(row.status)] || 0) + 1;
      }
      const reqs = Array.isArray(row.requests) ? row.requests : [];
      bucket.httpRequests += reqs.length;
      for (const req of reqs) {
        if (req.model) bucket.models.add(req.model);
        if (req.reasoningEffort || req.reasoning_effort) bucket.efforts.add(req.reasoningEffort || req.reasoning_effort);
        const u = req.usage || req;
        bucket.promptTokens += Number(u.prompt_tokens ?? u.promptTokens ?? 0);
        bucket.completionTokens += Number(u.completion_tokens ?? u.completionTokens ?? 0);
        bucket.reasoningTokens += Number(u.reasoning_tokens ?? u.reasoningTokens ?? 0);
        bucket.cacheHitTokens += Number(u.prompt_cache_hit_tokens ?? u.cacheHit ?? 0);
        bucket.cacheMissTokens += Number(u.prompt_cache_miss_tokens ?? u.cacheMiss ?? 0);
        bucket.credits += Number(u.credit ?? req.credit ?? 0);
      }
    }

    // Sample raw wire requests (turn 1, mid, late) in each session
    const rawDir = path.join(sessionsDir, sess, 'raw');
    if (fs.existsSync(rawDir)) {
      const rawFiles = fs.readdirSync(rawDir).filter((f) => f.endsWith('.json')).sort();
      const picks = [0, Math.floor(rawFiles.length / 2), rawFiles.length - 1]
        .filter((i, idx, arr) => i >= 0 && i < rawFiles.length && arr.indexOf(i) === idx);
      for (const idx of picks) {
        const raw = JSON.parse(fs.readFileSync(path.join(rawDir, rawFiles[idx]), 'utf8'));
        const body = raw.body ?? raw.requestBody ?? raw.request ?? raw;
        const info = inspectWireBody(body);
        bucket.wireSampled++;
        if (info.hasQuotedHistory) bucket.quotedHistoryCount++;
        if ((info.roles.assistant || 0) > 0) bucket.assistantMsgGt0Count++;
        if (info.msgCount > bucket.maxMsgCount) bucket.maxMsgCount = info.msgCount;
        bucket.toolsCounts.add(info.toolsCount);
        bucket.temperatures.add(info.temperature);
        bucket.maxTokensValues.add(info.maxTokens);
        if (!wireSamplesByArm[arm]) wireSamplesByArm[arm] = [];
        if (wireSamplesByArm[arm].length < 4 && idx > 0) {
          wireSamplesByArm[arm].push({ session: sess, file: rawFiles[idx], ...info });
        }
      }
    }
  }

  // Convert sets to arrays and compute cache hit ratio
  const summaryByArm = {};
  for (const [arm, b] of Object.entries(byArm)) {
    summaryByArm[arm] = {
      ...b,
      models: [...b.models],
      efforts: [...b.efforts],
      toolsCounts: [...b.toolsCounts],
      temperatures: [...b.temperatures],
      maxTokensValues: [...b.maxTokensValues],
      cacheHitRatio: b.promptTokens > 0 ? Number((b.cacheHitTokens / b.promptTokens).toFixed(4)) : null,
      reasoningShareOfCompletion: b.completionTokens > 0 ? Number((b.reasoningTokens / b.completionTokens).toFixed(4)) : null,
      credits: Number(b.credits.toFixed(2)),
    };
  }
  return { sessionCount: sessionNames.length, summaryByArm, wireSamplesByArm };
}

// 2. Audit Anonymous Semantic Blind Review 1221 (SQLite + Mapping)
function auditBlindReview() {
  const db = new DatabaseSync(path.join(BLIND_RUN_DIR, 'run_state.sqlite3'), { readOnly: true });
  const reqSummary = db.prepare(`
    SELECT stage, status, response_model, count(*) as cnt,
           sum(prompt_tokens) as prompt_tokens, sum(completion_tokens) as comp_tokens,
           sum(reasoning_tokens) as reason_tokens, sum(credit) as credit
    FROM requests
    GROUP BY stage, status, response_model
  `).all();
  const failedReqs = db.prepare(`SELECT request_id, stage, status, attempts, response_model, error FROM requests WHERE status != 'done'`).all();
  const orphanFailedAttempts = db.prepare(`
    SELECT a.request_id, a.attempt, a.http_status, a.response_model, a.error
    FROM attempt_log a
    LEFT JOIN requests r ON r.request_id = a.request_id
    WHERE r.request_id IS NULL OR r.status != 'done' OR a.error IS NOT NULL
  `).all();
  const absRows = db.prepare(`SELECT * FROM abs_scores`).all();
  const pairCount = db.prepare(`SELECT stage, count(*) as cnt FROM pair_judgments GROUP BY stage`).all();
  const attemptModels = db.prepare(`SELECT response_model, http_status, count(*) as cnt FROM attempt_log GROUP BY response_model, http_status`).all();
  db.close();

  const plan = JSON.parse(fs.readFileSync(path.join(BLIND_RUN_DIR, 'plan.json'), 'utf8'));
  const rawMap = JSON.parse(fs.readFileSync(BLIND_MAP_PATH, 'utf8'));
  // mapping.json can be array or object keyed by card id
  const mapById = new Map();
  if (Array.isArray(rawMap)) {
    for (const item of rawMap) mapById.set(item.id ?? item.card_id, item);
  } else if (rawMap?.cards && Array.isArray(rawMap.cards)) {
    for (const item of rawMap.cards) mapById.set(item.id ?? item.card_id, item);
  } else if (rawMap?.mapping && typeof rawMap.mapping === 'object') {
    for (const [k, v] of Object.entries(rawMap.mapping)) mapById.set(k, v);
  } else {
    for (const [k, v] of Object.entries(rawMap)) {
      if (v && typeof v === 'object') mapById.set(k, v);
    }
  }

  // Aggregate abs_scores by arm and by arm+split
  const agg = {};
  const initBucket = () => ({
    n: 0,
    naturalness: [], specificity: [], local_continuity: [], constraint_retention: [], substance: [], overall: [],
    flags: { template_like: 0, mechanical_followup: 0, forced_closure: 0, perfunctory: 0 },
    question_use: {},
    overallDist: {},
  });
  const pushRow = (b, r) => {
    b.n++;
    for (const k of ['naturalness', 'specificity', 'local_continuity', 'constraint_retention', 'substance', 'overall']) {
      if (Number.isFinite(r[k])) b[k].push(r[k]);
    }
    const ovKey = r.overall == null ? 'UNK' : String(r.overall);
    b.overallDist[ovKey] = (b.overallDist[ovKey] || 0) + 1;
    b.question_use[r.question_use] = (b.question_use[r.question_use] || 0) + 1;
    try {
      const f = JSON.parse(r.flags_json);
      for (const fk of Object.keys(b.flags)) if (f?.[fk]) b.flags[fk]++;
    } catch {}
  };

  let unmapped = 0;
  for (const r of absRows) {
    const m = mapById.get(r.card_id);
    if (!m) { unmapped++; continue; }
    const arm = m.arm ?? (m.sessionId ? String(m.sessionId).split('-')[0] : 'UNKNOWN');
    const sc = String(m.scriptId ?? m.sessionId ?? '');
    const split = sc.includes('hold') ? 'hold' : sc.includes('stress') ? 'stress' : 'dev';
    if (!agg[arm]) agg[arm] = initBucket();
    pushRow(agg[arm], r);
    const armSplit = `${arm}:${split}`;
    if (!agg[armSplit]) agg[armSplit] = initBucket();
    pushRow(agg[armSplit], r);
  }

  const mean = (arr) => arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3)) : null;
  const finalized = {};
  for (const [k, b] of Object.entries(agg)) {
    finalized[k] = {
      n: b.n,
      naturalness: mean(b.naturalness),
      specificity: mean(b.specificity),
      local_continuity: mean(b.local_continuity),
      constraint_retention: mean(b.constraint_retention),
      constraint_n: b.constraint_retention.length,
      substance: mean(b.substance),
      overall: mean(b.overall),
      flagRates: Object.fromEntries(Object.entries(b.flags).map(([fk, v]) => [fk, Number((v / b.n).toFixed(4))])),
      questionUseRates: Object.fromEntries(Object.entries(b.question_use).map(([qk, v]) => [qk, Number((v / b.n).toFixed(4))])),
      overallDist: b.overallDist,
    };
  }

  return {
    planMeta: {
      keys: Object.keys(plan),
      model: plan.model ?? plan.config?.model ?? null,
      absBatches: plan.abs_batches?.length ?? plan.batches?.abs?.length ?? null,
      pairBatches: plan.pair_batches?.length ?? plan.batches?.pair?.length ?? null,
      flipBatches: plan.flip_batches?.length ?? plan.batches?.flip?.length ?? null,
    },
    reqSummary,
    failedReqs,
    failedAttemptsCount: orphanFailedAttempts.length,
    failedAttemptsSample: orphanFailedAttempts.slice(0, 10),
    attemptModels,
    absScoredCount: absRows.length,
    unmappedCount: unmapped,
    pairCount,
    scoresByArmAndSplit: finalized,
  };
}

// 3. Audit 900-turn Ablation Study (E / F / EF)
function auditAblation() {
  const det = JSON.parse(fs.readFileSync(path.join(ABLATION_PUB_DIR, 'deterministic-results.json'), 'utf8'));
  const sem = JSON.parse(fs.readFileSync(path.join(ABLATION_PUB_DIR, 'semantic-review-summary.json'), 'utf8'));
  const wireByArm = {};
  for (const arm of ['E', 'F', 'EF']) {
    const runDir = path.join(ABLATION_PRIV_DIR, 'runs', arm, 'sessions');
    const sessList = fs.readdirSync(runDir).sort();
    wireByArm[arm] = [];
    for (const s of sessList) {
      const rawDir = path.join(runDir, s, 'raw');
      if (!fs.existsSync(rawDir)) continue;
      const files = fs.readdirSync(rawDir).filter((f) => f.endsWith('.json')).sort();
      const picks = [0, files.length - 1].filter((i, idx, arr) => i >= 0 && i < files.length && arr.indexOf(i) === idx);
      for (const idx of picks) {
        const raw = JSON.parse(fs.readFileSync(path.join(rawDir, files[idx]), 'utf8'));
        const body = raw.body ?? raw.requestBody ?? raw.request ?? raw;
        const info = inspectWireBody(body);
        wireByArm[arm].push({ session: s, file: files[idx], ...info });
      }
    }
  }
  return {
    detArms: Object.keys(det.byArm ?? det.arms ?? det),
    semSummary: sem,
    wireByArm,
  };
}

const out = {
  generatedAt: new Date().toISOString(),
  study3000: auditStudy3000(),
  blindReview1221: auditBlindReview(),
  ablation900: auditAblation(),
};
fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2), 'utf8');

console.log('=== STUDY 3000 WIRE CHECK ===');
for (const [arm, s] of Object.entries(out.study3000.summaryByArm)) {
  console.log(arm, 'turns:', s.turns, 'reqs:', s.httpRequests, 'quoted:', `${s.quotedHistoryCount}/${s.wireSampled}`, 'asst>0:', `${s.assistantMsgGt0Count}/${s.wireSampled}`, 'maxMsgs:', s.maxMsgCount, 'tools:', s.toolsCounts, 'cacheHit:', s.cacheHitRatio);
}
console.log('=== BLIND REVIEW 1221 ===');
console.log('reqSummary:', JSON.stringify(out.blindReview1221.reqSummary));
console.log('absScored:', out.blindReview1221.absScoredCount, 'unmapped:', out.blindReview1221.unmappedCount, 'pairs:', JSON.stringify(out.blindReview1221.pairCount));
for (const arm of ['A','B','C','D','E','F','G','H']) {
  const r = out.blindReview1221.scoresByArmAndSplit[arm];
  if (r) console.log(`Arm ${arm}: n=${r.n} nat=${r.naturalness} spec=${r.specificity} cont=${r.local_continuity} constr=${r.constraint_retention}(n=${r.constraint_n}) sub=${r.substance} ov=${r.overall} tpl=${r.flagRates.template_like} mechQ=${r.flagRates.mechanical_followup} perf=${r.flagRates.perfunctory}`);
}
console.log('=== ABLATION 900 WIRE CHECK ===');
for (const [arm, list] of Object.entries(out.ablation900.wireByArm)) {
  console.log(arm, list.map((x) => `${x.session}/${x.file}: msgs=${x.msgCount} roles=${JSON.stringify(x.roles)} quoted=${x.hasQuotedHistory} tools=${x.toolsCount}`).join(' | '));
}
