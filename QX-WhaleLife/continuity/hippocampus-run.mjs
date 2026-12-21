/** Hippocampus background consolidation cycles (daily/weekly/monthly)
 * and budgeted semantic review planning. */
import { digest } from '../migration/format.mjs';
import { batchDecisions, meaningBatch } from './semantic-memory.mjs';
import {
  DAY, ZONE, cycles, int, fail, day, when, newest, classify, heat, independent,
  topics, infer, externalSources, conflictsOf, calendar,
} from './hippocampus-model.mjs';

function organizeWeekly(h, rows, at, result) {
  const topicsSeen = new Map();
  for (const row of rows.slice().sort(newest).reverse()) {
    if (!independent(row)) continue;
    for (const term of topics(row).slice(0, 3)) {
      const earlier = topicsSeen.get(term);
      if (earlier) {
        h.edge(earlier.id, row.id, 'related');
        if (when(row) > when(earlier)) h.edge(earlier.id, row.id, 'followed-by');
      }
      topicsSeen.set(term, row);
    }
  }
  const candidates = infer(rows, h.owner);
  const existing = new Map(h.all(h.latest).map(v => [v.id, v]));
  for (const candidate of candidates) {
    const old = existing.get(candidate.id);
    if (old?.actor === 'owner' || old?.refs === JSON.stringify(candidate.refs)) continue;
    h.append({ ...candidate, version: old?.version ?? 0, reason: '至少三份独立原始记录，覆盖一周以上。' }, at);
    if (old) result.updated++;
    else result.created++;
  }
}

function runMonthlyArchive(h, cold, current, at, out) {
  const archived = new Set(h.all('SELECT id FROM qx_hip_archive WHERE owner=?').map(x => x.id));
  for (const x of cold) {
    if (!archived.delete(x.id)) {
      h.put('INSERT INTO qx_hip_archive VALUES(?,?,?)', x.id, at);
      out.archived++;
    }
  }
  // This table is a rebuildable projection, not an evidence store.
  for (const id of archived) {
    h.put('DELETE FROM qx_hip_archive WHERE owner=? AND id=?', id);
    if (current.has(id)) out.reactivated++;
  }
}

function runConsolidation(h, { manual = false, world, diary } = {}) {
  const at = h.now();
  const out = { status: 'not-due', cycles: [], created: 0, updated: 0, archived: 0, reactivated: 0, activities: 0, diaries: 0, conflicts: 0, calls: 0 };
  if (world?.state === 'paused' || (world?.state === 'quiet' && !manual)) return { ...out, status: 'paused' };
  return h.tx(() => {
    const config = h.currentConfig();
    if (!config.enabled) return { ...out, status: 'disabled' };
    const { last, dueAt } = calendar(h.db, h.owner, config);
    const due = cycles.filter(cycle => manual || at >= dueAt(cycle));
    if (!due.length) return out;
    const rows = h.memory.records().sort(newest);
    const refs = externalSources(world, diary, h.owner);
    const signals = h.heats();
    const current = new Set(rows.map(x => x.id));
    const cold = rows.filter(x => !['identity', 'relationship'].includes(x.kind) &&
      heat(x, classify(x), signals.get(x.id), config, at) < 0.08);
    const signature = digest(rows.map(x => x.id));
    const delta = {
      daily: digest([signature, refs, ...signals.values()]),
      weekly: signature,
      monthly: digest([signature, cold.map(x => x.id)]),
    };
    const empty = !rows.length && !refs.activities.length && !refs.diaries.length;
    out.status = 'unchanged';
    for (const cycle of due) {
      const old = last.get(cycle);
      // A changed input stays pending for each cadence independently.
      // Claim + schedule + projection + run receipt commit together.
      if (!old || old.signature !== delta[cycle] || (!manual && day(old.stamp) !== day(at))) {
        h.put('INSERT OR REPLACE INTO qx_hip_schedule VALUES(?,?,?,?)', cycle, at, delta[cycle]);
      }
      if (old?.signature === delta[cycle] || (!old && empty)) continue;
      out.cycles.push(cycle);
      out.status = 'ok';
      if (cycle === 'daily') {
        out.activities = refs.activities.length;
        out.diaries = refs.diaries.length;
        const { conflicts } = conflictsOf(rows.filter(r => !r.claim));
        out.conflicts = conflicts.length;
        for (const c of conflicts) {
          for (const ref of c.evidence.slice(1, 7)) {
            h.edge(ref, c.id, c.kind === 'temporary' ? 'temp-exception' : 'contradicts');
          }
        }
      }
      if (cycle === 'weekly') organizeWeekly(h, rows, at, out);
      if (cycle === 'monthly') runMonthlyArchive(h, cold, current, at, out);
    }
    if (out.status === 'ok') h.put('INSERT INTO qx_hip_runs(owner,at,body) VALUES(?,?,?)', at, JSON.stringify(out));
    return out;
  });
}

async function invokeSemanticProvider(provider, rows, targets, maxTokens, stop) {
  let reply;
  let decisions;
  let cancel;
  let failure = null;
  try {
    const interrupted = new Promise((_, reject) => {
      cancel = () => reject(Error('整理已中止'));
      stop.addEventListener('abort', cancel, { once: true });
    });
    stop.throwIfAborted();
    reply = await Promise.race([interrupted, provider({ max_tokens: maxTokens, signal: stop, messages: meaningBatch(rows, targets) })]);
    stop.throwIfAborted();
    if (reply?.toolCalls?.length || reply?.tool_calls?.length) failure = 'unexpected_tool_call';
    else if (reply?.finish_reason === 'length') failure = 'output_budget_exhausted';
    else if (reply?.finish_reason && reply.finish_reason !== 'stop') failure = 'provider_stopped';
    else if (typeof reply?.text !== 'string' || !reply.text.trim()) {
      const used = Number(reply?.usage?.completion_tokens);
      failure = Number.isFinite(used) && used >= maxTokens ? 'output_budget_exhausted' : 'empty_reply';
    } else if (reply.text.length > 8192) failure = 'reply_too_long';
    if (!failure) {
      try { JSON.parse(reply.text); } catch { failure = 'invalid_json'; }
    }
    if (!failure) {
      decisions = batchDecisions(reply.text, rows, targets);
      if (!decisions) failure = 'schema_rejected';
    }
  } catch (error) {
    const status = Number(error?.status);
    failure = stop.aborted ? 'cancelled' : status === 429 ? 'rate_limited' :
      status === 408 || status === 504 ? 'timeout' : status >= 500 ? 'provider_error' :
        status >= 400 ? 'request_rejected' : 'request_failed';
    decisions = null;
  } finally {
    stop.removeEventListener('abort', cancel);
  }
  return { reply, decisions, failure };
}

function commitSemanticBatch(h, { config, rows, targets, sourceIds, signature, eligibleCount, decisions, current, reply, stage, failure, calls }) {
  const appliedBatches = [];
  const out = h.tx(() => {
    const result = { status: 'uncertain', stage, calls, applied: 0, conflicts: 0, pending: eligibleCount, changed: false };
    if (decisions && h.currentConfig().revision === config.revision) {
      result.status = 'applied';
      result.stage = 'adjudication';
      for (const { slot, operations } of decisions) {
        const source = rows[slot];
        if (current.get(source.id) !== source.signature) continue;
        const done = h.applySemantics(source, targets, { operations });
        if (done.status === 'applied' || done.status === 'conflict') {
          result.pending--;
          result.applied++;
          if (done.status === 'conflict') result.conflicts++;
          if (done.changed) {
            result.changed = true;
            appliedBatches.push({ source, targets, args: { operations } });
          }
        }
      }
      if (!result.applied) result.status = 'pending';
    }
    if (failure) result.failure = failure;
    h.stmt('UPDATE qx_hip_review SET status=?,body=? WHERE owner=? AND signature=?')
      .run(result.status, JSON.stringify({ ...result, sources: sourceIds, chargeUnknown: !reply || stage === 'settlement' }), h.owner, signature);
    return result;
  });
  if (h.onSemanticsApplied && appliedBatches.length) {
    for (const batch of appliedBatches) h.onSemanticsApplied(batch);
  }
  return out;
}

// One existing review budget. Raw source IDs are re-read before adopting a reply.
async function planSemanticReview(h, {
  provider, signal, authorize = false, budget, maxCost = 0, maxCalls = 1, maxTokens = 8192, readSources,
} = {}) {
  const invalidArgs = authorize !== true || typeof provider !== 'function' || typeof readSources !== 'function' ||
    typeof budget?.reserve !== 'function' || typeof budget?.settle !== 'function' ||
    !Number.isFinite(maxCost) || maxCost <= 0 || !int(maxCalls, 1, 100) || !int(maxTokens, 32, 32768);
  if (invalidArgs) return { status: 'disabled', calls: 0 };
  signal?.throwIfAborted();
  const at = h.now();
  const config = h.currentConfig();
  if (!config.enabled) return { status: 'disabled', calls: 0 };
  // A charge of unknown outcome must not send the same sources again.
  // It must also not leave the next unrelated experience behind that batch.
  const held = new Set(h.all("SELECT DISTINCT s.value AS id FROM qx_hip_review r,json_each(r.body,'$.sources') s " +
    "WHERE r.owner=? AND (r.status='attempted' OR json_extract(r.body,'$.chargeUnknown')=1)").map(r => r.id));
  const eligible = (await readSources(undefined, [...held])).filter(r => !held.has(r.id));
  const rows = eligible.slice(0, 6);
  if (!rows.length) return { status: 'no-evidence', calls: 0 };
  const seen = new Map();
  for (const source of rows) {
    for (const row of h.semanticTargets(source.text, source.recent ?? [])) {
      if (seen.size < 12) seen.set(row.id, row);
    }
  }
  const targets = [...seen.values()];
  const sourceIds = rows.map(r => r.id);
  const signature = digest([day(at), rows.map(x => [x.id, x.signature])]);
  const reserved = h.tx(() => {
    if (h.get('SELECT 1 FROM qx_hip_review WHERE owner=? AND signature=?', signature)) return 'already-tried';
    if (h.get('SELECT count(*) AS n FROM qx_hip_review WHERE owner=? AND at>=?', day(at) * DAY - ZONE).n >= maxCalls) return 'daily-limit';
    h.put("INSERT INTO qx_hip_review VALUES(?,?,?,'attempted',?)", signature, at, JSON.stringify({ sources: sourceIds }));
    return true;
  });
  if (reserved !== true) return { status: 'cached-or-limited', reason: reserved, calls: 0, eligible: eligible.length };
  // Use the signal supplied by the host. The provider owns its configured
  // timeout; a second short deadline here kills thinking models mid-reply.
  const stop = signal ?? new AbortController().signal;
  const started = Date.now();
  let stage = 'model';
  let reply, decisions, failure, calls = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    let ticket;
    try {
      ticket = budget.reserve({ maxCost });
    } finally {
      if (!ticket && !calls) h.put("DELETE FROM qx_hip_review WHERE owner=? AND signature=? AND status='attempted'", signature);
    }
    if (!ticket) {
      if (!calls) return { status: 'budget', calls: 0 };
      break;
    }
    calls++;
    ({ reply, decisions, failure } = await invokeSemanticProvider(provider, rows, targets, maxTokens, stop));
    if (decisions) failure = null;
    try {
      if (budget.settle(ticket, { usage: reply?.usage, provider: 'memory', ok: !!decisions, totalMs: Date.now() - started }) === false) {
        fail('费用结算未确认');
      }
    } catch {
      decisions = null;
      stage = 'settlement';
      failure = 'settlement_failed';
    }
    // A billed reply that was empty or malformed may be corrected once.
    // Unknown transport outcomes, budget exhaustion and settlement failures
    // are never resent: they need a later review or an explicit user action.
    const correctable = ['empty_reply', 'invalid_json', 'schema_rejected'].includes(failure);
    if (decisions || !reply || !correctable || stage === 'settlement' || stop.aborted) break;
  }
  let current;
  if (decisions) {
    try {
      current = new Map((await readSources(rows)).map(source => [source.id, source.signature]));
      if (stop.aborted) { decisions = null; failure = 'cancelled'; }
    } catch {
      decisions = null;
      stage = 'source';
      failure = 'source_failed';
    }
  }
  return commitSemanticBatch(h, {
    config, rows, targets, sourceIds, signature,
    eligibleCount: eligible.length, decisions, current, reply, stage, failure, calls,
  });
}

export function createHipRunner(h) {
  return {
    run: opts => runConsolidation(h, opts),
    plan: opts => planSemanticReview(h, opts),
  };
}
