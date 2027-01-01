/** 复用受管 qx-memory.sqlite 连接的本机缓存与记忆诊断遥测存储；不新开文件或网络套接字，依赖 cache.mjs、cache-dashboard-metrics.mjs 与 diagnostics/memory-evidence.mjs。 */
// Owner-local numerical telemetry only. Callers use the existing managed
// qx-memory.sqlite connection; this module opens no files or network sockets.
import {createHmac, randomBytes} from 'node:crypto';
import {cacheMetrics, publicCacheModel, cacheModelKey} from './cache.mjs';
import {isPrivateWebId} from './settings.mjs';
import {buildMemoryEvidence, buildAnonymousReport, diagnoseMemoryGap} from '../diagnostics/memory-evidence.mjs';
import {
  DAY, MAX_ROWS, dayOf, count, positive, numeric, bool, supportedCurrencies as supported,
  activities, periods, invalid, profile, cacheLimits, cleanMetrics, cleanContext, cleanWire,
  readMetrics, diagnosis, all, group, rollup, preset, modelLabel, requestModel, parseRow, buildInsights,
} from './cache-dashboard-metrics.mjs';
export {cacheLimits};

function atomic(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const receiptPattern = /^[a-f0-9]{64}$/u;

function ensureCacheSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS qx_cache_config(
    owner TEXT PRIMARY KEY, key BLOB NOT NULL, revision INTEGER NOT NULL, policy TEXT NOT NULL,
      evicted INTEGER, alias_seq INTEGER NOT NULL DEFAULT 0, writes INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE TABLE IF NOT EXISTS qx_cache_alias(
      owner TEXT NOT NULL, kind TEXT NOT NULL, tag TEXT NOT NULL, alias INTEGER NOT NULL,
      PRIMARY KEY(owner,kind,tag), UNIQUE(owner,kind,alias)) STRICT;
    CREATE TABLE IF NOT EXISTS qx_cache_metrics(
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL, stamp INTEGER NOT NULL, session INTEGER NOT NULL,
      activity TEXT NOT NULL, turn TEXT NOT NULL, round INTEGER NOT NULL, model INTEGER, plugins INTEGER,
      data TEXT NOT NULL, turn_ms REAL, turn_ok INTEGER,
      UNIQUE(owner,turn,round)) STRICT;
    CREATE INDEX IF NOT EXISTS qx_cache_order ON qx_cache_metrics(owner,stamp DESC,id DESC);
    CREATE INDEX IF NOT EXISTS qx_cache_previous ON qx_cache_metrics(owner,session,id DESC);
    CREATE TABLE IF NOT EXISTS qx_cache_reservations(
      owner TEXT NOT NULL, ticket TEXT NOT NULL, day INTEGER NOT NULL, stamp INTEGER NOT NULL, scope TEXT NOT NULL, currency TEXT NOT NULL,
      max_calls INTEGER NOT NULL, max_nanos INTEGER NOT NULL, held INTEGER NOT NULL, settled INTEGER NOT NULL,
      PRIMARY KEY(owner,ticket)) STRICT;
    CREATE INDEX IF NOT EXISTS qx_cache_day ON qx_cache_reservations(owner,day);`);
}

function tag(ctx, ...values) {
  return createHmac('sha256', ctx.key).update(JSON.stringify(values)).digest('hex');
}

function stamp(ctx) {
  const at = ctx.now();
  if (count(at) === null || !Number.isFinite(new Date(at).getTime())) invalid();
  return at;
}

function policyState(ctx) {
  return profile(JSON.parse(ctx.db.prepare('SELECT policy FROM qx_cache_config WHERE owner=?').get(ctx.owner).policy));
}

function updatePolicy(ctx, input) {
  const data = profile(input);
  if (data.revision >= Number.MAX_SAFE_INTEGER) invalid();
  data.revision++;
  const result = ctx.db.prepare('UPDATE qx_cache_config SET revision=?,policy=? WHERE owner=? AND revision=?')
    .run(data.revision, JSON.stringify(data), ctx.owner, data.revision - 1);
  if (result.changes !== 1) throw Error('缓存设置已变化，请刷新后重试。');
  return data;
}

function aliasId(ctx, kind, value, allocate = true) {
  if (!value) return null;
  const token = tag(ctx, kind, value);
  const row = ctx.db.prepare('SELECT alias FROM qx_cache_alias WHERE owner=? AND kind=? AND tag=?')
    .get(ctx.owner, kind, token);
  if (row) return row.alias;
  if (!allocate) return null;
  const next = ctx.db.prepare('UPDATE qx_cache_config SET alias_seq=alias_seq+1 WHERE owner=? RETURNING alias_seq n')
    .get(ctx.owner).n;
  ctx.db.prepare('INSERT INTO qx_cache_alias VALUES(?,?,?,?)').run(ctx.owner, kind, token, next);
  return next;
}

function nativeTurn(ctx, turn) {
  return tag(ctx, 'native', ctx.run, turn);
}

function differs(left, right) {
  return left == null || right == null ? null : left !== right;
}

function saveMetric(ctx, event, meta, turn, round, at) {
  if (ctx.db.prepare('SELECT 1 FROM qx_cache_metrics WHERE owner=? AND turn=? AND round=?').get(ctx.owner, turn, round)) {
    return false;
  }
  const activity = meta.activity;
  const session = aliasId(ctx, 'session', [activity, meta.sessionId]);
  const model = aliasId(ctx, 'model', meta.modelKey);
  const plugins = aliasId(ctx, 'plugins', meta.pluginSet);
  const last = ctx.db.prepare('SELECT model,plugins,data FROM qx_cache_metrics WHERE owner=? AND session=? ORDER BY id DESC LIMIT 1')
    .get(ctx.owner, session);
  const previous = last ? parseRow(last.data) : null;
  const metrics = cleanMetrics(event);
  const priorRatio = previous?.cache_hit_ratio;
  const data = {
    ...metrics,
    ...cleanWire(meta.wire),
    ok: event.ok === true,
    optimized: bool(event.cacheEnabled),
    compression: bool(meta.compression),
    request_budget: count(meta.requestBudget),
    publicModel: modelLabel(meta.publicModel),
    model_changed: differs(last?.model, model),
    plugins_changed: differs(last?.plugins, plugins),
    optimization_changed: differs(previous?.optimized, bool(event.cacheEnabled)),
    ratio_drop: numeric(priorRatio) !== null && metrics.cache_hit_ratio !== null
      ? priorRatio - metrics.cache_hit_ratio >= 0.2 - Number.EPSILON
      : null,
  };
  if (activity === 'desktop') {
    if (typeof meta.assistantId === 'string' && meta.assistantId) {
      data.replyKey = tag(ctx, 'reply', meta.sessionId, meta.assistantId);
    }
    const composition = cleanContext(meta.context);
    if (composition) data.context = composition;
    if (event.ok && meta.publicResponse) data.publicResponse = modelLabel(meta.publicResponse);
  }
  if (activity === 'desktop' && event.ok && meta.wire?.attempts === 1 && positive(event.seq)) {
    data.dispatchRun = ctx.dispatchRun;
    data.dispatchSeq = event.seq;
  }
  const inserted = ctx.db.prepare(`INSERT INTO qx_cache_metrics(owner,stamp,session,activity,turn,round,model,plugins,data)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,turn,round) DO NOTHING`)
    .run(ctx.owner, at, session, activity, turn, round, model, plugins, JSON.stringify(data));
  if (!inserted.changes) return false;
  const oldest = dayOf(stamp(ctx)) - 29 * DAY;
  const removed = ctx.db.prepare('DELETE FROM qx_cache_metrics WHERE owner=? AND stamp<?').run(ctx.owner, oldest);
  ctx.db.prepare('DELETE FROM qx_cache_reservations WHERE owner=? AND day<?').run(ctx.owner, oldest);
  const {writes} = ctx.db.prepare('UPDATE qx_cache_config SET writes=writes+1 WHERE owner=? RETURNING writes').get(ctx.owner);
  if (writes % 128 === 0 || removed.changes > 0) {
    const cutoff = ctx.db.prepare('SELECT stamp,id FROM qx_cache_metrics WHERE owner=? ORDER BY stamp DESC,id DESC LIMIT 1 OFFSET ?')
      .get(ctx.owner, MAX_ROWS);
    if (cutoff) {
      ctx.db.prepare('DELETE FROM qx_cache_metrics WHERE owner=? AND (stamp,id)<=(?,?)')
        .run(ctx.owner, cutoff.stamp, cutoff.id);
      ctx.db.prepare('UPDATE qx_cache_config SET evicted=? WHERE owner=?').run(cutoff.stamp, ctx.owner);
    }
    if (cutoff || removed.changes) {
      // Never recycle public alias numbers; a bookmarked old filter may
      // return no data but must not silently begin pointing at someone else.
      for (const kind of ['session', 'model', 'plugins']) {
        ctx.db.prepare(`DELETE FROM qx_cache_alias WHERE owner=? AND kind=? AND alias NOT IN
          (SELECT ${kind} FROM qx_cache_metrics WHERE owner=? AND ${kind} IS NOT NULL)`).run(ctx.owner, kind, ctx.owner);
      }
    }
  }
  return true;
}

function recordMetric(ctx, event, meta) {
  if (event?.stage !== 'provider-usage' || !positive(event.turn) || !positive(event.round) ||
      typeof event.ok !== 'boolean' || typeof event.cacheEnabled !== 'boolean' ||
      meta?.activity !== 'desktop' || !isPrivateWebId(meta.sessionId)) {
    return false;
  }
  const valid = value => typeof value === 'string' && receiptPattern.test(value) ? value : null;
  return atomic(ctx.db, () => saveMetric(ctx, event, {
    ...meta,
    modelKey: valid(meta.modelKey),
    pluginSet: valid(meta.pluginSet),
  }, nativeTurn(ctx, event.turn), event.round, stamp(ctx)));
}

function finishMetric(ctx, event) {
  if (event?.stage !== 'private-turn' || !positive(event.turn) || typeof event.ok !== 'boolean' ||
      numeric(event.total_ms) === null) {
    return false;
  }
  const turn = nativeTurn(ctx, event.turn);
  return atomic(ctx.db, () => {
    const changed = !!ctx.db.prepare("UPDATE qx_cache_metrics SET turn_ms=?,turn_ok=?,data=CASE WHEN ? IS NOT NULL AND json_valid(data) THEN json_set(data,'$.contextRounds',?) ELSE data END WHERE owner=? AND turn=? AND turn_ms IS NULL")
      .run(event.total_ms, Number(event.ok), count(event.rounds), count(event.rounds), ctx.owner, turn).changes;
    if (changed && event.evidence && typeof event.evidence === 'object') {
      const evidence = buildMemoryEvidence(event.evidence);
      const correlationId = buildAnonymousReport(evidence).turn.correlationId;
      // The row is already keyed by the session alias; never duplicate raw ids.
      evidence.message.sessionId = null;
      evidence.formation.taskId = null;
      ctx.db.prepare(`UPDATE qx_cache_metrics SET data=json_set(data,'$.diagnostics',json(?))
        WHERE id=(SELECT id FROM qx_cache_metrics WHERE owner=? AND turn=? ORDER BY round DESC,id DESC LIMIT 1)`)
        .run(JSON.stringify({
          schema: 'qx.turn-diagnostics.v1',
          evidence,
          correlationId,
          diagnosis: diagnoseMemoryGap(evidence),
        }), ctx.owner, turn);
    }
    return changed;
  });
}

function usageToday(ctx, day) {
  return ctx.db.prepare(`SELECT currency,COUNT(*) calls,SUM(held) nanos,MIN(max_calls) cap,
    MIN(max_nanos) money,SUM(1-settled) pending FROM qx_cache_reservations WHERE owner=? AND day=? GROUP BY currency`)
    .all(ctx.owner, day);
}

// Only explicit background tasks use this shared ledger. Reserve before the
// model call; callers supply a conservative, provider-enforced maximum.
// A lost process or missing charge never releases the reservation as free.
function budget(ctx, {activity, currency, maxCalls, maxCost, session} = {}) {
  const nanos = Math.floor(maxCost * 1e9);
  if (!activities.includes(activity) || !supported.has(currency) || !positive(maxCalls) || maxCalls > 1e4 ||
      numeric(maxCost) === null || !positive(nanos) || nanos > 1e12 ||
      typeof session !== 'string' || !session.length || session.length > 4096) {
    invalid();
  }
  const scope = tag(ctx, 'budget', activity, session);

  function reserve({maxCost: cost} = {}) {
    const amount = Math.ceil(cost * 1e9);
    if (numeric(cost) === null || !positive(amount) || amount > nanos) return null;
    return atomic(ctx.db, () => {
      const at = stamp(ctx);
      const day = dayOf(at);
      const [seen] = usageToday(ctx, day);
      const cap = Math.min(maxCalls, policyState(ctx).backgroundPerDay, seen?.cap ?? maxCalls);
      const money = Math.min(nanos, seen?.money ?? nanos);
      if ((seen && seen.currency !== currency) || (seen?.calls ?? 0) >= cap ||
          (seen?.nanos ?? 0) + amount > money) {
        return null;
      }
      const ticket = randomBytes(32).toString('hex');
      ctx.db.prepare('DELETE FROM qx_cache_reservations WHERE owner=? AND day<?').run(ctx.owner, day - 29 * DAY);
      ctx.db.prepare('INSERT INTO qx_cache_reservations VALUES(?,?,?,?,?,?,?,?,?,0)')
        .run(ctx.owner, tag(ctx, ticket), day, at, scope, currency, cap, money, amount);
      return ticket;
    });
  }

  function settle(ticket, {usage, provider, ok = false, totalMs} = {}) {
    if (typeof ticket !== 'string' || !receiptPattern.test(ticket)) return false;
    return atomic(ctx.db, () => {
      const id = tag(ctx, ticket);
      const row = ctx.db.prepare('SELECT * FROM qx_cache_reservations WHERE owner=? AND ticket=? AND scope=? AND currency=? AND settled=0')
        .get(ctx.owner, id, scope, currency);
      if (!row) return false;
      const at = row.stamp;
      const metrics = cacheMetrics(usage, {provider, at, startMs: 0, endMs: numeric(totalMs)});
      const charge = metrics.reported_cost;
      const amount = charge?.currency === currency && charge.total !== null
        ? Math.min(1e13, Math.ceil(charge.total * 1e9))
        : null;
      const held = amount === null ? row.held : ok === true ? amount : Math.max(row.held, amount);
      ctx.db.prepare('UPDATE qx_cache_reservations SET held=?,settled=1 WHERE owner=? AND ticket=?')
        .run(held, ctx.owner, id);
      const modelKey = cacheModelKey(provider);
      return saveMetric(ctx, {...metrics, ok}, {
        activity,
        sessionId: session,
        modelKey,
        publicModel: publicCacheModel(provider),
      }, tag(ctx, 'reserved', ticket), 1, at);
    });
  }

  return {reserve, settle};
}

function modelState(ctx, bound, from, at) {
  const latest = bound === null ? null : ctx.db.prepare(`SELECT model,data FROM qx_cache_metrics
    WHERE owner=? AND session=? AND activity='desktop' AND turn_ok=1 AND stamp BETWEEN ? AND ?
      AND CASE WHEN json_valid(data) THEN json_type(data,'$.dispatchSeq')='integer' END
    ORDER BY json_extract(data,'$.dispatchRun') DESC,json_extract(data,'$.dispatchSeq') DESC LIMIT 1`)
    .get(ctx.owner, bound, from, at);
  const raw = latest ? parseRow(latest.data) : null;
  const responseModel = latest ? modelLabel(raw?.publicResponse) : null;
  return {
    requestedModel: latest ? requestModel(latest.model, raw) : null,
    responseModel,
    responseBasis: responseModel ? 'provider-reported' : 'host-metadata-unavailable',
  };
}

// A failed attempt is not a successful model change. Reuse private request
// counters instead of keeping a second conversation log.
function modelFailure(ctx, nativeId, provider) {
  const bound = aliasId(ctx, 'session', ['desktop', nativeId], false);
  if (bound === null) return null;
  const last = ctx.db.prepare("SELECT stamp,model,data FROM qx_cache_metrics WHERE owner=? AND session=? AND activity='desktop' ORDER BY id DESC LIMIT 1")
    .get(ctx.owner, bound);
  if (parseRow(last?.data)?.ok !== false || last.model == null ||
      last.model !== aliasId(ctx, 'model', cacheModelKey(provider), false)) {
    return null;
  }
  return positive(last.stamp) && last.stamp <= 864e13 ? new Date(last.stamp).toISOString() : null;
}

function parseViewQuery(query = {}) {
  const allowed = ['period', 'session', 'activity', 'model', 'nativeSessionId', 'page', 'pageSize'];
  if (!query || Object.getPrototypeOf(query) !== Object.prototype ||
      Object.keys(query).some(key => !allowed.includes(key))) {
    invalid();
  }
  const { period = 'today', session, model, activity, nativeSessionId, page = 1, pageSize = 12 } = query;
  if (!periods.includes(period) || (activity != null && !activities.includes(activity)) ||
      (nativeSessionId != null && (!isPrivateWebId(nativeSessionId) || session != null)) ||
      (session != null && (typeof session !== 'string' || !/^会话 [1-9][0-9]{0,14}$/u.test(session))) ||
      (model != null && (typeof model !== 'string' ||
        !/^模型 [1-9][0-9]{0,14}$/u.test(model) && !modelLabel(model) && model !== '未知')) ||
      !Number.isSafeInteger(page) || page < 1 || page > 10_000 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    invalid();
  }
  return { period, session, model, activity, nativeSessionId, page, pageSize };
}

function scanViewRows(ctx, { period, session, model, activity, bound, local, from, monthFrom, at }) {
  const source = ctx.db.prepare('SELECT * FROM qx_cache_metrics WHERE owner=? AND stamp>=? AND stamp<=? ORDER BY stamp DESC,id DESC');
  const sessions = new Set();
  const availableModels = new Set();
  const availableActivities = new Set();
  const rows = [];
  const insightRows = [];
  const turnSizes = new Map();
  const heatmapRows = [];
  let selected = session;
  let chosenTurn;
  let corrupt = false;
  for (const sourceRow of source.iterate(ctx.owner, monthFrom, at)) {
    if (!activities.includes(sourceRow.activity)) continue;
    const raw = parseRow(sourceRow.data);
    if (!raw) {
      if (sourceRow.stamp >= from) corrupt = true;
      continue;
    }
    const size = turnSizes.get(sourceRow.turn) ?? { seen: 0, declared: 0 };
    size.seen++;
    size.declared = Math.max(size.declared, count(raw.contextRounds) ?? sourceRow.round);
    turnSizes.set(sourceRow.turn, size);
    const modelName = requestModel(sourceRow.model, raw) ?? '未知';
    availableModels.add(modelName);
    availableActivities.add(sourceRow.activity);
    const label = '会话 ' + sourceRow.session;
    const matchesFilter = (activity == null || sourceRow.activity === activity)
      && (session == null || label === session)
      && (model == null || modelName === model);
    if (matchesFilter) {
      const heatMetrics = readMetrics(raw);
      heatmapRows.push({
        at: sourceRow.stamp,
        session: label,
        turnKey: sourceRow.turn,
        prompt_tokens: heatMetrics.prompt_tokens,
        completion_tokens: heatMetrics.completion_tokens,
      });
    }
    if (sourceRow.stamp < from) continue;
    if (local && (sourceRow.session !== bound || sourceRow.activity !== 'desktop')) continue;
    if (local && chosenTurn !== undefined && period === 'turn' && sourceRow.turn !== chosenTurn) continue;
    if (!matchesFilter) continue;
    sessions.add(label);
    if (period === 'turn' || period === 'session') {
      selected ??= label;
      if (selected !== label) continue;
      chosenTurn ??= sourceRow.turn;
      if (period === 'turn' && chosenTurn !== sourceRow.turn) continue;
    }
    const row = {
      ...readMetrics(raw),
      at: sourceRow.stamp,
      model: modelName,
      activity: sourceRow.activity,
      session: label,
      plugins: sourceRow.plugins === null ? '未知' : '插件组 ' + sourceRow.plugins,
      round: sourceRow.round,
      turn_ms: sourceRow.turn_ms,
      turn_ok: sourceRow.turn_ok === null ? null : sourceRow.turn_ok === 1,
    };
    row.diagnoses = diagnosis(row);
    rows.push(row);
    insightRows.push({ ...row, turnKey: sourceRow.turn, context: cleanContext(raw.context) });
  }
  for (const row of insightRows) {
    const size = turnSizes.get(row.turnKey);
    row.turnSize = Math.max(size.seen, size.declared);
  }
  return { sessions, availableModels, availableActivities, rows, insightRows, heatmapRows, selected, corrupt };
}

function view(ctx, query = {}) {
  const { period, session, model, activity, nativeSessionId, page, pageSize } = parseViewQuery(query);
  const at = stamp(ctx);
  const day = dayOf(at);
  const from = day - (({ today: 1, '7d': 7 })[period] ?? 30) * DAY + DAY;
  const monthFrom = day - 29 * DAY;
  const local = (period === 'turn' || period === 'session') && nativeSessionId != null;
  const bound = nativeSessionId == null ? null : aliasId(ctx, 'session', ['desktop', nativeSessionId], false);
  const scanned = scanViewRows(ctx, { period, session, model, activity, bound, local, from, monthFrom, at });
  const split = fn => group(scanned.rows, fn).map(([label, list]) => ({ label, ...rollup(list) }));
  const groupLabel = (key, yes, no) => row => row[key] === null ? '未知' : row[key] ? yes : no;
  const { evicted } = ctx.db.prepare('SELECT evicted FROM qx_cache_config WHERE owner=?').get(ctx.owner);
  const insights = buildInsights({
    rows: scanned.insightRows,
    heatmapRows: period === 'turn' || period === 'session' ? scanned.insightRows : scanned.heatmapRows,
    period,
    from,
    at,
    day,
    page,
    pageSize,
    availableModels: [...scanned.availableModels],
    availableActivities: [...scanned.availableActivities],
  });
  return {
    period,
    timezone: 'UTC+08:00',
    partial_history: scanned.corrupt || evicted !== null && evicted >= from,
    sessions: [...scanned.sessions],
    selectedSession: scanned.selected ?? null,
    modelState: modelState(ctx, bound, monthFrom, at),
    summary: rollup(scanned.rows),
    rows: scanned.rows.slice(0, 64),
    insights,
    byModel: split(row => row.model),
    byActivity: split(row => row.activity),
    byOptimization: split(groupLabel('optimized', '已开启', '未开启')),
    byCompression: split(groupLabel('compression', '压缩后', '未发生压缩')),
    byPlugins: split(row => row.plugins),
    bySwitch: split(groupLabel('model_changed', '切换后', '未切换')),
    policy: policyState(ctx),
    budget: usageToday(ctx, day).filter(item => supported.has(item.currency)).map(item => ({
      currency: item.currency,
      calls: item.calls,
      pending: item.pending,
      charged_or_held: item.nanos / 1e9,
      maxCost: item.money / 1e9,
      maxCalls: item.cap,
    })),
  };
}

// Same existing rows/retention, two smaller read models. Scope is selected
// by the admitted desktop, never by labels, archived room IDs or model text.
function contextView(ctx, nativeSessionId, replyId = null, meta = {}) {
  if (!isPrivateWebId(nativeSessionId)) invalid();
  const bound = aliasId(ctx, 'session', ['desktop', nativeSessionId], false);
  if (bound === null) return {turns: [], partial: false};
  const at = stamp(ctx);
  const from = dayOf(at) - 29 * DAY;
  const filter = replyId === null ? '' : " AND CASE WHEN json_valid(data) THEN json_extract(data,'$.replyKey') END=?";
  const args = replyId === null ? [] : [tag(ctx, 'reply', nativeSessionId, replyId)];
  const found = ctx.db.prepare("SELECT stamp,turn,round,model,data,turn_ok,turn_ms FROM qx_cache_metrics WHERE owner=? AND session=? AND activity='desktop' AND stamp>=? AND stamp<=?" + filter + " ORDER BY id DESC LIMIT 97")
    .all(ctx.owner, bound, from, at, ...args);
  const turns = new Map();
  let partial = found.length > 96;
  for (const row of found.slice(0, 96)) {
    if (!turns.has(row.turn)) {
      if (turns.size >= 8) {
        partial = true;
        break;
      }
      turns.set(row.turn, {stamp: row.stamp, declared: null, finished: null, elapsedMs: null, requests: []});
    }
    const turn = turns.get(row.turn);
    const raw = parseRow(row.data);
    if (!raw || !positive(row.round)) {
      partial = true;
      continue;
    }
    if (!turn.diagnostics && raw.diagnostics?.schema === 'qx.turn-diagnostics.v1' &&
        raw.diagnostics.evidence && typeof raw.diagnostics.correlationId === 'string') {
      const evidence = raw.diagnostics.evidence;
      turn.diagnostics = {
        evidence,
        correlationId: raw.diagnostics.correlationId,
        diagnosis: raw.diagnostics.diagnosis ?? diagnoseMemoryGap(evidence),
      };
    }
    const {
      prompt_tokens, completion_tokens, prompt_cache_hit_tokens, prompt_cache_miss_tokens, cache_basis,
      wire_attempts, local_token_estimate, first_changed_message, change_kind, tools_changed,
      reported_cost, reference_cost, total_ms, first_visible_ms,
    } = readMetrics(raw);
    turn.declared ??= positive(raw.contextRounds) ? raw.contextRounds : null;
    turn.finished ??= row.turn_ok === null ? null : row.turn_ok === 1;
    turn.elapsedMs ??= numeric(row.turn_ms);
    turn.requests.push({
      round: row.round,
      stamp: row.stamp,
      ok: raw.ok,
      compression: bool(raw.compression),
      context: cleanContext(raw.context),
      requestBudget: count(raw.request_budget),
      requestedModel: requestModel(count(row.model), raw),
      responseModel: modelLabel(raw.publicResponse),
      elapsedMs: total_ms,
      firstVisibleMs: first_visible_ms,
      reportedCost: reported_cost,
      referenceCost: reference_cost?.total ?? null,
      modelChanged: bool(raw.model_changed),
      wireAttempts: wire_attempts,
      wireInputEstimate: local_token_estimate,
      firstChangedMessage: first_changed_message,
      changeKind: change_kind,
      toolsChanged: tools_changed,
      usage: {prompt_tokens, completion_tokens, prompt_cache_hit_tokens, prompt_cache_miss_tokens, cache_basis},
    });
    if (turn.diagnostics && !turn.diagnostics.anonymous) {
      turn.diagnostics.anonymous = buildAnonymousReport(turn.diagnostics.evidence, {
        ...meta,
        correlationId: turn.diagnostics.correlationId,
        model: requestModel(count(row.model), raw),
        toolDefinitionCount: raw.context?.toolCount,
        messageCount: raw.context?.messageCount,
        firstTokenMs: first_visible_ms,
        requestMs: total_ms,
        turnMs: numeric(row.turn_ms),
      });
    }
  }
  const result = [];
  for (const turn of turns.values()) {
    if (!turn.requests.length) continue;
    turn.requests.sort((left, right) => left.round - right.round);
    const knownComplete = turn.finished === true && turn.declared === turn.requests.length &&
      turn.requests.every((request, index) => request.round === index + 1 && request.ok);
    const totals = Object.fromEntries(['prompt_tokens', 'completion_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens']
      .map(key => [key, all(turn.requests.map(request => request.usage), key)]));
    result.push({
      ...turn,
      knownComplete,
      totals,
      possibleRetries: turn.requests.some(request => request.wireAttempts > 1),
      estimatedCacheParts: turn.requests.some(request => ['derived-hit', 'derived-miss'].includes(request.usage.cache_basis)),
    });
  }
  const {evicted} = ctx.db.prepare('SELECT evicted FROM qx_cache_config WHERE owner=?').get(ctx.owner);
  return {turns: result, partial: partial || evicted !== null && evicted >= from};
}

function recentMemoryRequests(ctx) {
  const at = stamp(ctx);
  return ctx.db.prepare(`SELECT stamp,data FROM qx_cache_metrics WHERE owner=? AND activity='memory'
    AND stamp BETWEEN ? AND ? ORDER BY stamp DESC,id DESC LIMIT 20`).all(ctx.owner, dayOf(at) - 29 * DAY, at)
    .flatMap(row => {
      const raw = parseRow(row.data);
      if (!raw) return [];
      const {total_ms, prompt_tokens, completion_tokens} = readMetrics(raw);
      return [{kind: 'review', at: row.stamp, ok: raw.ok, total_ms, prompt_tokens, completion_tokens}];
    });
}

// Read-only per-session identity for the resident self-knowledge. It says
// only what the last successful recorded turn reported; an alias inferred
// from a request is not a provider-confirmed model.
function modelIdentity(ctx, nativeSessionId, at = ctx.now()) {
  if (typeof nativeSessionId !== 'string' || !nativeSessionId) return null;
  const bound = aliasId(ctx, 'session', ['desktop', nativeSessionId], false);
  if (bound === null) return null;
  const state = modelState(ctx, bound, at - 29 * DAY, at);
  return state.requestedModel || state.responseModel ? {...state, scope: 'last-completed-recorded-turn'} : null;
}

// 同一份本机请求计数，只回读这台私聊最近成功的模型记录；不新建模型表。
function modelHistory(ctx, nativeSessionId, at = ctx.now()) {
  if (typeof nativeSessionId !== 'string' || !nativeSessionId) return [];
  const bound = aliasId(ctx, 'session', ['desktop', nativeSessionId], false);
  if (bound === null) return [];
  const rows = ctx.db.prepare(`SELECT stamp,model,data FROM qx_cache_metrics
    WHERE owner=? AND session=? AND activity='desktop' AND turn_ok=1 AND stamp BETWEEN ? AND ?
      AND CASE WHEN json_valid(data) THEN json_type(data,'$.dispatchSeq')='integer' END
    ORDER BY stamp DESC,id DESC LIMIT 100`).all(ctx.owner, bound, at - 29 * DAY, at);
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const raw = parseRow(row.data);
    const requestedModel = requestModel(row.model, raw);
    const responseModel = modelLabel(raw?.publicResponse);
    const key = requestedModel + '|' + responseModel;
    if (!requestedModel && !responseModel || seen.has(key)) continue;
    seen.add(key);
    out.push({
      at: row.stamp,
      requestedModel,
      responseModel,
      responseBasis: responseModel ? 'provider-reported' : 'host-metadata-unavailable',
    });
    if (out.length >= 20) break;
  }
  return out;
}

// All dashboard consumers must already be authorized owners. Do not mount
// record/finish/budget as plugin routes. The browser gets no session ID,
// content fingerprint, run ID, correlation ID, URL, or arbitrary model name.
export function openCacheDashboard(db, owner, {now = Date.now} = {}) {
  if (typeof owner !== 'string' || !owner.length || owner.length > 128) invalid();
  ensureCacheSchema(db);
  const getConfig = db.prepare('SELECT key,writes FROM qx_cache_config WHERE owner=?');
  if (!getConfig.get(owner)) {
    db.prepare('INSERT OR IGNORE INTO qx_cache_config(owner,key,revision,policy) VALUES(?,?,0,?)')
      .run(owner, randomBytes(32), JSON.stringify(preset()));
  }
  const {key, writes: dispatchRun} = getConfig.get(owner);
  const run = randomBytes(20).toString('hex');
  const ctx = {db, owner, now, key, run, dispatchRun};
  return {
    record: (event, meta) => recordMetric(ctx, event, meta),
    finish: event => finishMetric(ctx, event),
    view: query => view(ctx, query),
    recentMemoryRequests: () => recentMemoryRequests(ctx),
    contextView: (nativeSessionId, replyId = null, meta = {}) => contextView(ctx, nativeSessionId, replyId, meta),
    modelFailure: (nativeId, provider) => modelFailure(ctx, nativeId, provider),
    modelIdentity: (nativeSessionId, at = now()) => modelIdentity(ctx, nativeSessionId, at),
    modelHistory: (nativeSessionId, at = now()) => modelHistory(ctx, nativeSessionId, at),
    policy: () => policyState(ctx),
    updatePolicy: input => updatePolicy(ctx, input),
    budget: options => budget(ctx, options),
  };
}
