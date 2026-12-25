import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = 'D:\\0QX-WhaleLife-Trial\\native-life';
const OUT_DIR = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\research\\gemini-independent-wl-audit\\results';

const db = new DatabaseSync(path.join(DATA_DIR, 'qx-memory.sqlite'), { readOnly: true });
const rawRows = db.prepare('SELECT id, stamp, session, activity, turn, round, model, plugins, data, turn_ms, turn_ok FROM qx_cache_metrics ORDER BY id ASC').all();
const hipRuns = db.prepare('SELECT seq, at, body FROM qx_hip_runs ORDER BY seq ASC').all();
const hipReviews = db.prepare('SELECT at, status, body FROM qx_hip_review ORDER BY at ASC').all();
const cacheConfig = db.prepare('SELECT revision, policy, alias_seq, writes FROM qx_cache_config').all();
db.close();

const parsed = rawRows.map((r) => {
  const b = JSON.parse(r.data);
  return {
    id: r.id,
    at: new Date(r.stamp).toISOString(),
    day: new Date(r.stamp + 8 * 3600000).toISOString().slice(0, 10),
    sessionAlias: r.session,
    modelAlias: r.model,
    activity: r.activity,
    round: r.round,
    turn_ms: r.turn_ms,
    turn_ok: r.turn_ok,
    ok: b.ok,
    optimized: b.optimized,
    compression: b.compression ?? null,
    prompt_tokens: b.prompt_tokens,
    hit_tokens: b.prompt_cache_hit_tokens,
    miss_tokens: b.prompt_cache_miss_tokens,
    cache_hit_ratio: b.cache_hit_ratio,
    cache_basis: b.cache_basis,
    completion_tokens: b.completion_tokens,
    reasoning_tokens: b.reasoning_tokens,
    ttft_ms: b.ttft_ms,
    first_visible_ms: b.first_visible_ms,
    total_ms: b.total_ms,
    message_count: b.message_count,
    tool_count: b.tool_count,
    serializedBytes: b.serializedBytes,
    prefix_bytes: b.prefix_bytes,
    common_prefix_bytes: b.common_prefix_bytes,
    first_changed_message: b.first_changed_message,
    change_kind: b.change_kind,
    tools_changed: b.tools_changed,
    qx_tail_affected: b.qx_tail_affected,
    local_token_estimate: b.local_token_estimate,
    context: b.context ?? null,
    diagnostics: b.diagnostics ?? null
  };
});

function stats(arr) {
  const nums = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const sum = nums.reduce((a, b) => a + b, 0);
  const pct = (p) => nums[Math.min(nums.length - 1, Math.floor(p * (nums.length - 1)))];
  return {
    n: nums.length,
    min: Number(nums[0].toFixed(3)),
    p50: Number(pct(0.5).toFixed(3)),
    p90: Number(pct(0.9).toFixed(3)),
    max: Number(nums[nums.length - 1].toFixed(3)),
    mean: Number((sum / nums.length).toFixed(3))
  };
}

function countBy(arr, fn) {
  const map = {};
  for (const x of arr) {
    const k = String(fn(x));
    map[k] = (map[k] || 0) + 1;
  }
  return map;
}

const desktopRows = parsed.filter((r) => r.activity === 'desktop');
const desktopRound1 = desktopRows.filter((r) => r.round === 1);
const desktopToolCont = desktopRows.filter((r) => r.round > 1);
const memoryRows = parsed.filter((r) => r.activity === 'memory');
const compared = desktopRows.filter((r) => r.common_prefix_bytes != null && r.prefix_bytes > 0);
const comparedR1 = desktopRound1.filter((r) => r.common_prefix_bytes != null && r.prefix_bytes > 0);
const withDiag = parsed.filter((r) => r.diagnostics?.evidence);

// Inspect host/logs/executions recursively (metadata only!)
const execRoot = path.join(DATA_DIR, 'host', 'logs', 'executions');
const execSummary = {
  sessionDirs: 0, fileCount: 0, events: {}, byModel: {}, byStatus: {},
  toolCounts: {}, blockedReasons: {}, errorCategories: {},
  roundsPerExecution: {}, round1MessageCounts: {}
};
if (fs.existsSync(execRoot)) {
  for (const dirEntry of fs.readdirSync(execRoot, { withFileTypes: true })) {
    if (!dirEntry.isDirectory()) continue;
    execSummary.sessionDirs++;
    const sub = path.join(execRoot, dirEntry.name);
    for (const f of fs.readdirSync(sub).filter((x) => x.endsWith('.jsonl')).sort()) {
      execSummary.fileCount++;
      const lines = fs.readFileSync(path.join(sub, f), 'utf8').split(/\r?\n/).filter(Boolean);
      let maxRound = 0;
      for (const line of lines) {
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        const kind = ev.kind ?? ev.type ?? 'unknown';
        execSummary.events[kind] = (execSummary.events[kind] || 0) + 1;
        if (ev.round > maxRound) maxRound = ev.round;
        if (kind === 'context' && ev.model) execSummary.byModel[ev.model] = (execSummary.byModel[ev.model] || 0) + 1;
        if (kind === 'end' && ev.status) execSummary.byStatus[ev.status] = (execSummary.byStatus[ev.status] || 0) + 1;
        if (['tool_start', 'tool_end', 'tool_rejected', 'tool_skipped'].includes(kind)) {
          const tn = ev.tool ?? ev.name ?? 'unknown';
          const k = `${tn}:${kind}`;
          execSummary.toolCounts[k] = (execSummary.toolCounts[k] || 0) + 1;
        }
        if (kind === 'blocked') {
          const reason = ev.reason ?? 'unknown';
          execSummary.blockedReasons[reason] = (execSummary.blockedReasons[reason] || 0) + 1;
        }
        if (kind === 'error') {
          const msg = typeof ev.error === 'string' ? ev.error.slice(0, 80) : (ev.error?.message ? String(ev.error.message).slice(0, 80) : 'unknown');
          execSummary.errorCategories[msg] = (execSummary.errorCategories[msg] || 0) + 1;
        }
      }
      execSummary.roundsPerExecution[String(maxRound)] = (execSummary.roundsPerExecution[String(maxRound)] || 0) + 1;
    }
  }
}

// Inspect host/logs/whalelife-*.log for operational warnings/errors (counts ONLY, no private text!)
const logDir = path.join(DATA_DIR, 'host', 'logs');
const logSummary = { files: [], levelCounts: {}, warnErrorMessages: {} };
for (const f of fs.readdirSync(logDir).filter((x) => /^whalelife-.*\.log$/.test(x)).sort()) {
  const full = path.join(logDir, f);
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).filter(Boolean);
  logSummary.files.push({ file: f, lines: lines.length });
  for (const line of lines) {
    // Log format usually: [timestamp] [LEVEL] message ...
    const m = line.match(/\[(INFO|WARN|ERROR|DEBUG)\]\s+([^\{\n]+)/i);
    if (!m) continue;
    const lvl = m[1].toUpperCase();
    logSummary.levelCounts[lvl] = (logSummary.levelCounts[lvl] || 0) + 1;
    if (lvl === 'WARN' || lvl === 'ERROR') {
      const msg = m[2].trim().replace(/\d{4}-\d{2}-\d{2}T\S+/g, '<TS>').slice(0, 100);
      logSummary.warnErrorMessages[`${lvl}: ${msg}`] = (logSummary.warnErrorMessages[`${lvl}: ${msg}`] || 0) + 1;
    }
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  totals: {
    all: parsed.length,
    desktop: desktopRows.length,
    desktopRound1: desktopRound1.length,
    desktopToolContinuations: desktopToolCont.length,
    memoryBackground: memoryRows.length,
    failed: parsed.filter((r) => !r.ok).length
  },
  desktopWireStructure: {
    messageCountDist: countBy(desktopRows, (r) => r.message_count),
    round1MessageCountDist: countBy(desktopRound1, (r) => r.message_count),
    toolCountDist: countBy(desktopRows, (r) => r.tool_count),
    round1ChangeKind: countBy(comparedR1, (r) => r.change_kind),
    round1FirstChangedMsg: countBy(comparedR1, (r) => r.first_changed_message),
    round1ToolsChanged: countBy(comparedR1, (r) => r.tools_changed),
    round1QxTailAffected: countBy(comparedR1, (r) => r.qx_tail_affected),
    allChangeKind: countBy(compared, (r) => r.change_kind),
    allFirstChangedMsg: countBy(compared, (r) => r.first_changed_message),
    prefixMatchRatioR1: stats(comparedR1.map((r) => r.common_prefix_bytes / r.prefix_bytes)),
    prefixMatchRatioAll: stats(compared.map((r) => r.common_prefix_bytes / r.prefix_bytes)),
    cacheHitRatioDesktopR1: stats(desktopRound1.filter((r) => r.ok).map((r) => r.cache_hit_ratio)),
    cacheHitRatioDesktopToolCont: stats(desktopToolCont.filter((r) => r.ok).map((r) => r.cache_hit_ratio)),
    cacheHitRatioMemory: stats(memoryRows.filter((r) => r.ok).map((r) => r.cache_hit_ratio)),
    serializedBytesDesktop: stats(desktopRows.map((r) => r.serializedBytes))
  },
  contextBucketsAllDesktop: (() => {
    const keys = ['system', 'toolDefinitions', 'pluginReference', 'history', 'toolMessages', 'input', 'hostTime', 'longTermMemory', 'summary'];
    const out = {};
    for (const k of keys) out[k] = stats(desktopRows.map((r) => r.context?.tokens?.[k]));
    return out;
  })(),
  contextBucketsByDatePhase: {
    beforeDec20: stats(desktopRows.filter((r) => r.day < '2026-12-20').map((r) => r.context?.tokens?.system)),
    dec20AndAfter: stats(desktopRows.filter((r) => r.day >= '2026-12-20').map((r) => r.context?.tokens?.system)),
    toolDefsBeforeDec20: stats(desktopRows.filter((r) => r.day < '2026-12-20').map((r) => r.context?.tokens?.toolDefinitions)),
    toolDefsDec20AndAfter: stats(desktopRows.filter((r) => r.day >= '2026-12-20').map((r) => r.context?.tokens?.toolDefinitions)),
    toolCountBeforeDec20: countBy(desktopRows.filter((r) => r.day < '2026-12-20'), (r) => r.tool_count),
    toolCountDec20AndAfter: countBy(desktopRows.filter((r) => r.day >= '2026-12-20'), (r) => r.tool_count)
  },
  diagnosticsEvidenceCheck: {
    rowsWithDiagnostics: withDiag.length,
    recallExecutedNonNull: withDiag.filter((r) => r.diagnostics.evidence.recall?.executed !== null).length,
    recallSemanticNonNull: withDiag.filter((r) => r.diagnostics.evidence.recall?.semantic !== null).length,
    recallStageStates: countBy(withDiag, (r) => r.diagnostics.diagnosis?.stageStates?.recall),
    formationStageStates: countBy(withDiag, (r) => r.diagnostics.diagnosis?.stageStates?.formation),
    toolsRecordedInDiag: countBy(withDiag.flatMap((r) => r.diagnostics.evidence.tools ?? []), (t) => `${t.name}:${t.status}`)
  },
  memoryBackgroundRuns: memoryRows.map((r) => ({
    id: r.id, at: r.at, ok: r.ok, prompt: r.prompt_tokens, comp: r.completion_tokens,
    reas: r.reasoning_tokens, totalMs: r.total_ms ? Math.round(r.total_ms) : null
  })),
  hipRuns: hipRuns.map((r) => ({ seq: r.seq, at: new Date(r.at).toISOString(), ...JSON.parse(r.body) })),
  hipReviews: hipReviews.map((r) => {
    const b = JSON.parse(r.body);
    return { at: new Date(r.at).toISOString(), status: r.status, stage: b.stage, calls: b.calls, applied: b.applied, conflicts: b.conflicts, pending: b.pending, failure: b.failure ?? null, sourceCount: b.sources?.length ?? 0 };
  }),
  executionArchiveSummary: execSummary,
  hostLogSummary: logSummary
};

fs.writeFileSync(path.join(OUT_DIR, 'stage2-telemetry.json'), JSON.stringify(summary, null, 2), 'utf8');
console.log(JSON.stringify(summary, null, 2));
