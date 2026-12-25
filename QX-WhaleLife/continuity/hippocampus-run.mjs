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

function semanticReplyFailure(reply, maxTokens) {
  if (reply?.toolCalls?.length || reply?.tool_calls?.length) return 'unexpected_tool_call';
  if (reply?.finish_reason === 'length') return 'output_budget_exhausted';
  if (reply?.finish_reason && reply.finish_reason !== 'stop') return 'provider_stopped';
  if (typeof reply?.text !== 'string' || !reply.text.trim()) {
    const used = Number(reply?.usage?.completion_tokens);
    return Number.isFinite(used) && used >= maxTokens ? 'output_budget_exhausted' : 'empty_reply';
  }
  if (reply.text.length > 8192) return 'reply_too_long';
  return null;
}

async function invokeSemanticProvider(provider, rows, targets, maxTokens, stop) {
  let reply = null;
  let decisions = null;
  let cancel = null;
  let failure = null;
  try {
    const interrupted = new Promise((_, reject) => {
      cancel = () => reject(Error('整理已中止'));
      stop.addEventListener('abort', cancel, { once: true });
    });
    // Suppress unhandledRejection on the losing Promise.race arm; the winning arm is awaited below.
    interrupted.catch(() => {});
    stop.throwIfAborted();
    const pending = Promise.resolve(provider({
      max_tokens: maxTokens,
      signal: stop,
      messages: meaningBatch(rows, targets),
    }));
    pending.catch(() => {});
    reply = await Promise.race([interrupted, pending]);
    stop.throwIfAborted();
    failure = semanticReplyFailure(reply, maxTokens);
    if (!failure) {
      try {
        JSON.parse(reply.text);
      } catch {
        failure = 'invalid_json';
      }
    }
    if (!failure) {
      decisions = batchDecisions(reply.text, rows, targets);
      if (!decisions) failure = 'schema_rejected';
    }
  } catch (error) {
    const status = Number(error?.status);
    if (stop.aborted) failure = 'cancelled';
    else if (status === 429) failure = 'rate_limited';
    else if (status === 408 || status === 504) failure = 'timeout';
    else if (status >= 500) failure = 'provider_error';
    else if (status >= 400) failure = 'request_rejected';
    else failure = 'request_failed';
    decisions = null;
  } finally {
    stop.removeEventListener('abort', cancel);
  }
  return { reply, decisions, failure };
}

function commitSemanticBatch(h, {
  config,
  rows,
  targets,
  sourceIds,
  signature,
  eligibleCount,
  decisions,
  current,
  reply,
  stage,
  failure,
  calls,
}) {
  const appliedBatches = [];
  const out = h.tx(() => {
    const result = {
      status: 'uncertain',
      stage,
      calls,
      applied: 0,
      conflicts: 0,
      pending: eligibleCount,
      changed: false,
    };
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
    const body = {
      ...result,
      sources: sourceIds,
      chargeUnknown: !reply || stage === 'settlement',
    };
    h.stmt('UPDATE qx_hip_review SET status=?,body=? WHERE owner=? AND signature=?')
      .run(result.status, JSON.stringify(body), h.owner, signature);
    return result;
  });
  if (h.onSemanticsApplied && appliedBatches.length) {
    for (const batch of appliedBatches) h.onSemanticsApplied(batch);
  }
  return out;
}

// 一次整理只使用现有回顾预算额度；采用回复前重新读取原始凭据。
async function planSemanticReview(h, {
  provider,
  signal,
  authorize = false,
  budget,
  maxCost = 0,
  maxCalls = 1,
  maxTokens = 8192,
  readSources,
} = {}) {
  const invalidArgs =
    authorize !== true ||
    typeof provider !== 'function' ||
    typeof readSources !== 'function' ||
    typeof budget?.reserve !== 'function' ||
    typeof budget?.settle !== 'function' ||
    !Number.isFinite(maxCost) ||
    maxCost <= 0 ||
    !int(maxCalls, 1, 100) ||
    !int(maxTokens, 32, 32768);
  if (invalidArgs) return { status: 'disabled', calls: 0 };
  signal?.throwIfAborted();
  const at = h.now();
  const config = h.currentConfig();
  if (!config.enabled) return { status: 'disabled', calls: 0 };
  // 费用结果未知时不能重发同批原话，也不能让后面的新经历一直排在这批之后。
  const heldRows = h.all(
    "SELECT DISTINCT s.value AS id FROM qx_hip_review r,json_each(r.body,'$.sources') s " +
    'WHERE r.owner=? AND (r.status=\'attempted\' OR json_extract(r.body,\'$.chargeUnknown\')=1)',
  );
  const held = new Set(heldRows.map(row => row.id));
  const eligible = (await readSources(undefined, [...held])).filter(row => !held.has(row.id));
  const rows = eligible.slice(0, 6);
  if (!rows.length) return { status: 'no-evidence', calls: 0 };
  const seen = new Map();
  for (const source of rows) {
    for (const row of h.semanticTargets(source.text, source.recent ?? [])) {
      if (seen.size < 12) seen.set(row.id, row);
    }
  }
  const targets = [...seen.values()];
  const sourceIds = rows.map(row => row.id);
  const signature = digest([day(at), rows.map(row => [row.id, row.signature])]);
  const reserved = h.tx(() => {
    const existing = h.get(
      'SELECT 1 FROM qx_hip_review WHERE owner=? AND signature=?',
      signature,
    );
    if (existing) return 'already-tried';
    const daily = h.get(
      'SELECT count(*) AS n FROM qx_hip_review WHERE owner=? AND at>=?',
      day(at) * DAY - ZONE,
    );
    if (daily.n >= maxCalls) return 'daily-limit';
    h.put(
      "INSERT INTO qx_hip_review VALUES(?,?,?,'attempted',?)",
      signature,
      at,
      JSON.stringify({ sources: sourceIds }),
    );
    return true;
  });
  if (reserved !== true) {
    return {
      status: 'cached-or-limited',
      reason: reserved,
      calls: 0,
      eligible: eligible.length,
    };
  }
  // 使用宿主传入的信号。供应商负责已配置的超时；这里另设短期限
  // 会在思考模型回答途中把请求杀掉。
  const stop = signal ?? new AbortController().signal;
  const started = Date.now();
  let stage = 'model';
  let reply = null;
  let decisions = null;
  let failure = null;
  let calls = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    let ticket;
    try {
      ticket = budget.reserve({ maxCost });
    } finally {
      if (!ticket && !calls) {
        h.put(
          "DELETE FROM qx_hip_review WHERE owner=? AND signature=? AND status='attempted'",
          signature,
        );
      }
    }
    if (!ticket) {
      if (!calls) return { status: 'budget', calls: 0 };
      break;
    }
    calls++;
    const result = await invokeSemanticProvider(provider, rows, targets, maxTokens, stop);
    reply = result.reply;
    decisions = result.decisions;
    failure = result.failure;
    if (decisions) failure = null;
    try {
      const settled = budget.settle(ticket, {
        usage: reply?.usage,
        provider: 'memory',
        ok: !!decisions,
        totalMs: Date.now() - started,
      });
      if (settled === false) fail('费用结算未确认');
    } catch {
      decisions = null;
      stage = 'settlement';
      failure = 'settlement_failed';
    }
    // 已计费但空回或格式错误的回答可以修正一次。
    // 传输结果未知、预算耗尽和结算失败绝不重发：
    // 留待以后回顾或用户明确操作。
    const correctable = ['empty_reply', 'invalid_json', 'schema_rejected'].includes(failure);
    if (decisions || !reply || !correctable || stage === 'settlement' || stop.aborted) break;
  }
  let current = null;
  if (decisions) {
    try {
      const sources = await readSources(rows);
      current = new Map(sources.map(source => [source.id, source.signature]));
      if (stop.aborted) {
        decisions = null;
        failure = 'cancelled';
      }
    } catch {
      decisions = null;
      stage = 'source';
      failure = 'source_failed';
    }
  }
  return commitSemanticBatch(h, {
    config,
    rows,
    targets,
    sourceIds,
    signature,
    eligibleCount: eligible.length,
    decisions,
    current,
    reply,
    stage,
    failure,
    calls,
  });
}

export function createHipRunner(h) {
  return {
    run: opts => runConsolidation(h, opts),
    plan: opts => planSemanticReview(h, opts),
  };
}
