/** 缓存看板的策略参数校验、上下文限额计算、单轮诊断与多周期聚合纯函数；不读写数据库或发起网络请求，依赖 cache.mjs。 */
// Pure metrics validation, sanitization, diagnosis, and rollup helpers for the cache dashboard.
import {publicCacheModel} from './cache.mjs';

const ZONE = 8*3_600_000;
export const DAY = 86_400_000, MAX_ROWS = 16_384;
export const dayOf = ms => Math.floor((ms+ZONE)/DAY)*DAY-ZONE;
export const count = x => Number.isSafeInteger(x) && x >= 0 ? x : null;
export const positive = x => count(x)>0;
export const numeric = x => Number.isFinite(x) && x >= 0 ? x : null;
export const bool = x => typeof x === 'boolean' ? x : null;
export const supportedCurrencies = new Set(Intl.supportedValuesOf('currency'));
export const activities = ['desktop', 'qq-dm', 'qq-group', 'world', 'memory', 'compression', 'art', 'video', 'engineering'];
export const periods = ['turn', 'session', 'today', '7d', '30d'];

const modes = {
  balanced: [32768, 320, 2, 80, 24, 2, 'demand'],
  quality: [65536, 720, 4, 90, 12, 4, 'demand'],
  saving: [16384, 150, 1, 70, 48, 1, 'demand'],
};
const ranges = {contextTokens: [1024, 1_048_576], quoteChars: [0, 2048], recallCount: [0, 16],
  compressionPercent: [50, 95], consolidationHours: [1, 168], backgroundPerDay: [0, 24]};
const keys = [...Object.keys(ranges), 'tools'];
export const invalid = () => {throw Error('缓存配置或筛选条件无效。');};

export function profile(input) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || count(input.revision) === null ||
    ![...Object.keys(modes), 'custom'].includes(input.mode) ||
    Object.keys(input).some(k => !['mode', 'revision', ...keys].includes(k))) invalid();
  const {revision, mode} = input;
  if (mode !== 'custom')return {revision, mode, ...Object.fromEntries(keys.map((k, i) => [k, modes[mode][i]]))};
  for (const [key, [lo, hi]] of Object.entries(ranges)) {
    if (!Number.isSafeInteger(input[key]) || input[key]<lo || input[key]>hi)invalid();
  }
  if (!['resident', 'demand'].includes(input.tools))invalid();
  return {revision, mode, ...Object.fromEntries(keys.map(k => [k, input[k]]))};
}

/** Limits apply to *optional new material*, never permissions, system rules,
 * immutable source history, or the actual provider/model window. Compression
 * is a threshold hint for a scheduler, not permission to send a paid request. */
export function cacheLimits(policy, {requestBudget, usedTokens} = {}) {
  const p = profile(policy);
  const cap = requestBudget === undefined ? p.contextTokens : Math.min(p.contextTokens, count(requestBudget) ?? 0);
  const used = count(usedTokens), left = Math.max(0, cap-(used ?? 0));
  return {...p, contextTokens: cap, remainingTokens: used === null ? null : left,
    quoteChars: Math.min(p.quoteChars, Math.floor(left/2)), recallCount: left<64 ? 0 : p.recallCount,
    compressionDue: cap && used !== null ? used*100 >= p.compressionPercent*cap : null};
}

// A second allowlist at the storage boundary. Neither a vendor with extra
// usage fields nor a debug build attaching the whole request may persist it.
export function cleanMetrics(m) {
  const prompt = count(m.prompt_tokens), completion = count(m.completion_tokens), reasoning = count(m.reasoning_tokens);
  const hit = count(m.prompt_cache_hit_tokens), miss = count(m.prompt_cache_miss_tokens);
  const valid = prompt !== null && hit !== null && miss !== null && hit === prompt-miss &&
    ['reported', 'derived-hit', 'derived-miss'].includes(m.cache_basis);
  const part = v => numeric(v?.min) !== null && numeric(v?.max) !== null && v.min <= v.max ? {min: v.min, max: v.max} : null;
  const c = m.reported_cost, r = m.reference_cost;
  const input = numeric(c?.input), output = numeric(c?.output), total = numeric(c?.total);
  const consistent = input === null || output === null || total === null || Math.abs(input+output-total) <= 1e-10*Math.max(1, total);
  const reported = c?.basis === 'provider-reported' && supportedCurrencies.has(c.currency) && consistent &&
    [input, output, total].some(x => x !== null) ? {basis: 'provider-reported', currency: c.currency, input, output, total} : null;
  const reference = r?.basis === 'published-estimate' && r.currency === 'CNY' && r.price_date === '2026-12-15' &&
    ['peak_or_holiday', 'off_peak'].includes(r.period) ?
    {basis: r.basis, currency: 'CNY', price_date: r.price_date, period: r.period,
      input: part(r.input), output: part(r.output), total: part(r.total), saved: valid ? part(r.saved) : null} : null;
  return {prompt_tokens: prompt, completion_tokens: completion, prompt_cache_hit_tokens: valid ? hit : null,
    prompt_cache_miss_tokens: valid ? miss : null, reasoning_tokens: completion !== null && reasoning>completion ? null : reasoning,
    cache_hit_ratio: prompt && valid ? hit/prompt : null, cache_basis: valid ? m.cache_basis :
      m.cache_basis === 'inconsistent' || hit !== null || miss !== null ? 'inconsistent' : 'unavailable',
    ttft_ms: numeric(m.ttft_ms), first_visible_ms: numeric(m.first_visible_ms), total_ms: numeric(m.total_ms),
    generated_tokens_per_second: numeric(m.generated_tokens_per_second), effective_tokens_per_second: numeric(m.effective_tokens_per_second),
    reported_cost: reported, reference_cost: reference};
}

const contextBuckets = ["system", "pluginReference", "history", "longTermMemory", "summary", "input",
  "toolMessages", "toolDefinitions", "hostTime", "unattributed"];
export function cleanContext(raw) {
  if (raw?.version !== 1 || !raw.tokens || typeof raw.tokens !== "object")return null;
  const scores = Object.fromEntries(contextBuckets.map(k => [k, count(raw.tokens[k])]));
  if (Object.values(scores).some(v => v === null || v>32_000_000))return null;
  const values = {images: count(raw.images), messageCount: count(raw.messageCount), toolCount: count(raw.toolCount)};
  if (Object.values(values).some(v => v === null || v>1_000_000))return null;
  return {version: 1, tokens: scores, ...values};
}

export function cleanWire(w) {
  const n = count(w?.attempts);
  // Multiple POSTs inside one binding cannot safely be treated as many billed
  // completions. Only the final usage object is known, not its retry identity.
  const wire = n === 1 ? w : null;
  const kind = ['same', 'append', 'truncate', 'replace'].includes(wire?.change_kind) ? wire.change_kind : null;
  return {wire_attempts: n, message_count: count(wire?.messageCount), tool_count: count(wire?.toolCount),
    serializedBytes: count(wire?.serializedBytes), qx_tail_affected: bool(wire?.qx_tail_affected),
    prefix_bytes: count(wire?.prefix_bytes), common_prefix_bytes: count(wire?.common_prefix_bytes),
    local_token_estimate: wire?.images === 0 ? count(wire.local_token_estimate) : null,
    first_changed_message: kind && kind !== 'same' && positive(wire.first_changed_message) ? wire.first_changed_message : null,
    change_kind: kind, tools_changed: bool(wire?.tools_changed)};
}

export function readMetrics(raw) {
  // Revalidate on read too: a restored older database or a hand-edited row
  // cannot introduce arbitrary fields in the API.
  return {...cleanMetrics(raw), ...cleanWire({attempts: raw.wire_attempts,
    messageCount: raw.message_count, toolCount: raw.tool_count, prefix_bytes: raw.prefix_bytes,
    serializedBytes: raw.serializedBytes, qx_tail_affected: raw.qx_tail_affected,
    common_prefix_bytes: raw.common_prefix_bytes, images: 0, local_token_estimate: raw.local_token_estimate,
    first_changed_message: raw.first_changed_message, change_kind: raw.change_kind, tools_changed: raw.tools_changed}),
    ok: raw.ok === true, optimized: bool(raw.optimized), compression: bool(raw.compression),
    request_budget: count(raw.request_budget), model_changed: bool(raw.model_changed),
    plugins_changed: bool(raw.plugins_changed), optimization_changed: bool(raw.optimization_changed),
    ratio_drop: bool(raw.ratio_drop)};
}

export function diagnosis(row) {
  const d = [];
  if (!row.ok)d.push('调用未完成，不能据此推断免费。');
  if (row.wire_attempts>1)d.push('同一调用内存在多次提交，只记录最终返回的用量。');
  if (row.cache_basis === 'inconsistent')d.push('接口用量字段冲突，未计入命中率。');
  if (row.ratio_drop)d.push('较同会话上一次下降至少 20 个百分点。');
  if (row.model_changed)d.push('模型或供应商配置切换。');
  if (row.optimization_changed)d.push('优化开关发生变化。');
  if (row.compression)d.push('宿主记录到交接压缩变化。');
  if (row.plugins_changed)d.push('启用插件集合发生变化，无法仅凭时间关联归因到插件。');
  if (row.tools_changed)d.push('工具定义或顺序改变。');
  if (row.qx_tail_affected)d.push('首处差异涉及已核对的 qx-life 动态参考区，未证明它导致命中变化。');
  if (row.first_changed_message) {
    const cause = {append: '追加', replace: '内容或结构改变', truncate: '截断'}[row.change_kind];
    d.push('第 '+row.first_changed_message+' 条消息起'+cause+'。');
  }
  if (row.ratio_drop && !row.model_changed && !row.optimization_changed && !row.plugins_changed && !row.compression &&
      row.tools_changed === false && ['same', 'append'].includes(row.change_kind)) {
    d.push('本地前缀未见改写；可能与服务端构建、调度或清退有关，无法证实。');
  }
  return d;
}

const sum = xs => xs.length ? numeric(xs.reduce((a, b) => a+b, 0)) : null;
const known = (rows, k) => rows.map(x => x[k]).filter(x => numeric(x) !== null);
export const all = (rows, k) => rows.length && rows.every(x => numeric(x[k]) !== null) ? sum(known(rows, k)) : null;
export const group = (rows, key) => {
  const groups = new Map();
  for (const row of rows) {
    const k = key(row);
    if (!groups.has(k))groups.set(k, []);
    groups.get(k).push(row);
  }
  return [...groups];
};

function reportedCosts(charges) {
  return group(charges, item => item.currency).map(([currency, items]) => ({
    currency, requests: items.length,
    input: all(items, 'input'), output: all(items, 'output'), total: all(items, 'total'),
  }));
}

function estimateRange(estimates, key) {
  const amounts = estimates.map(item => item[key]);
  if (!amounts.every(Boolean)) return null;
  return { min: all(amounts, 'min'), max: all(amounts, 'max') };
}

export function rollup(rows) {
  const s = {requests: rows.length, failures: rows.filter(x => !x.ok).length, coverage: {},
    model: rows[0]?.model ?? null, context_tokens: rows[0]?.prompt_tokens ?? null, turn_ms: rows[0]?.turn_ms ?? null};
  for (const k of ['prompt_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens', 'completion_tokens', 'reasoning_tokens',
    'local_token_estimate', 'ttft_ms', 'generated_tokens_per_second', 'total_ms', 'first_visible_ms',
    'serializedBytes', 'common_prefix_bytes']) {
    const values = known(rows, k);
    const total = sum(values);
    s.coverage[k] = values.length;
    s[k] = total !== null && (k.endsWith('_ms') || k.endsWith('_per_second')) ? total/values.length : total;
  }
  const covered = rows.filter(row => count(row.prompt_cache_hit_tokens) !== null);
  s.cache_requests = covered.length;
  s.cache_input_tokens = all(covered, 'prompt_tokens');
  s.cache_hit_ratio = s.cache_input_tokens ? s.prompt_cache_hit_tokens/s.cache_input_tokens : null;
  s.cache_derived = covered.filter(x => x.cache_basis !== 'reported').length;
  s.reported_cost = reportedCosts(rows.map(row => row.reported_cost).filter(Boolean));
  const estimates = rows.map(x => x.reference_cost).filter(Boolean);
  s.reference_cost = null;
  if (estimates.length) {
    const ref = {currency: 'CNY', basis: 'published-estimate', requests: estimates.length};
    for (const key of ['input', 'output', 'total', 'saved']) ref[key] = estimateRange(estimates, key);
    s.reference_cost = ref;
  }
  s.cache_savings = s.reference_cost?.saved ? {...s.reference_cost.saved, currency: 'CNY', basis: 'published-estimate'} : null;
  return s;
}

export const preset = () => profile({revision: 0, mode: 'balanced'});
export const modelLabel = name => publicCacheModel({model: name, base_url: 'https://api.deepseek.com'});
export const requestModel = (alias, raw) => modelLabel(raw?.publicModel) ?? (alias == null ? null : '模型 '+alias);
export function parseRow(json) {
  try {
    const r = JSON.parse(json);
    return typeof r?.ok === 'boolean' ? r : null;
  } catch {return null;}
}

function cstParts(ms) {
  const shifted = new Date(ms + ZONE);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const date = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const weekday = shifted.getUTCDay();
  const pad = n => String(n).padStart(2, '0');
  const day = `${year}-${pad(month)}-${pad(date)}`;
  return { day, label: `${pad(month)}-${pad(date)}`, month, hour, weekday };
}

// Prefer a reported total on each request, including zero. Never combine sources or currencies.
function costGroups(rows) {
  const charged = [];
  const estimated = [];
  for (const row of rows) {
    if (row.reported_cost?.total != null) charged.push(row.reported_cost);
    else if (row.reference_cost?.total) estimated.push(row.reference_cost);
  }
  const costs = reportedCosts(charged).map(({ currency, requests, total }) => ({
    currency, basis: 'reported', requests, min: total, max: total,
  }));
  for (const [currency, items] of group(estimated, item => item.currency)) {
    costs.push({ currency, basis: 'reference', requests: items.length, ...estimateRange(items, 'total') });
  }
  return costs.filter(cost => cost.min !== null && cost.max !== null);
}

function bucketCosts(rows) {
  const costs = costGroups(rows);
  const only = costs.length === 1 ? costs[0] : null;
  return {
    costs,
    cost: only ? (only.min + only.max) / 2 : null,
    costBasis: only?.basis ?? null,
    costCurrency: only?.currency ?? null,
  };
}

const TOKEN_CATEGORY_LABELS = [
  ['system', '系统提示词与人格'],
  ['toolDefinitions', '工具定义'],
  ['input', '用户消息'],
  ['history', '历史对话'],
  ['longTermMemory', '长期记忆'],
  ['summary', '对话摘要'],
  ['pluginReference', '插件参考与背景'],
  ['toolMessages', '工具调用结果'],
  ['unattributed', '未归类输入'],
  ['outputUnknown', '未拆分输出'],
  ['reasoning', '模型思考'],
  ['reply', '模型回复'],
];

function collectInsightUsage(rows) {
  const uniqueSessions = new Set();
  const uniqueTurns = new Set();
  const turnStats = new Map();
  const contextSums = Object.fromEntries(TOKEN_CATEGORY_LABELS.map(([key]) => [key, 0]));
  const totals = {
    toolRequests: 0,
    toolCoverage: 0,
    toolDefinitionsSum: 0,
    totalRequestMs: 0,
    waitingMs: 0,
    waitingCount: 0,
    generatingMs: 0,
    generatingCount: 0,
    unsplitMs: 0,
    unsplitCount: 0,
    hasContextBreakdown: rows.length > 0 && rows.every(row => row.context?.tokens),
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
  };
  for (const row of rows) {
    uniqueSessions.add(row.session);
    const turnKey = row.turnKey ?? `${row.session}:${row.at}`;
    uniqueTurns.add(turnKey);
    let turnEntry = turnStats.get(turnKey);
    if (!turnEntry) {
      turnEntry = { rounds: 0, expected: row.turnSize, turnMs: null, reqMs: 0, missing: false };
      turnStats.set(turnKey, turnEntry);
    }
    turnEntry.rounds += 1;
    if (numeric(row.turn_ms) !== null) turnEntry.turnMs = Math.max(turnEntry.turnMs ?? 0, row.turn_ms);
    if (numeric(row.total_ms) !== null) {
      turnEntry.reqMs += row.total_ms;
      totals.totalRequestMs += row.total_ms;
    } else turnEntry.missing = true;
    const tools = count(row.tool_count) ?? count(row.context?.toolCount);
    if (tools !== null) totals.toolCoverage++;
    if (tools > 0) {
      totals.toolRequests += 1;
      totals.toolDefinitionsSum += tools;
    }
    accumulateRowTokens(row, totals, contextSums);
    accumulateRowTiming(row, totals);
  }
  return { uniqueSessions, uniqueTurns, turnStats, contextSums, ...totals };
}

function accumulateRowTokens(row, totals, contextSums) {
  const prompt = count(row.prompt_tokens) ?? 0;
  const completion = count(row.completion_tokens) ?? 0;
  const reasoning = count(row.reasoning_tokens) ?? 0;
  totals.promptTokens += prompt;
  totals.completionTokens += completion;
  totals.reasoningTokens += reasoning;
  if (count(row.completion_tokens) !== null) {
    if (count(row.reasoning_tokens) === null) contextSums.outputUnknown += completion;
    else {
      contextSums.reasoning += reasoning;
      contextSums.reply += completion - reasoning;
    }
  }
  if (!totals.hasContextBreakdown) return;
  const t = row.context.tokens;
  contextSums.system += t.system ?? 0;
  contextSums.toolDefinitions += t.toolDefinitions ?? 0;
  contextSums.input += t.input ?? 0;
  contextSums.history += t.history ?? 0;
  contextSums.longTermMemory += t.longTermMemory ?? 0;
  contextSums.summary += t.summary ?? 0;
  contextSums.pluginReference += (t.pluginReference ?? 0) + (t.hostTime ?? 0);
  contextSums.unattributed += t.unattributed ?? 0;
  contextSums.toolMessages += t.toolMessages ?? 0;
}

function accumulateRowTiming(row, totals) {
  const total = numeric(row.total_ms);
  if (total === null) return;
  const wait = numeric(row.ttft_ms);
  if (wait === null || wait > total) {
    totals.unsplitMs += total;
    totals.unsplitCount++;
    return;
  }
  totals.waitingMs += wait;
  totals.waitingCount++;
  totals.generatingMs += total - wait;
  totals.generatingCount++;
}

function summarizeTurnOverheads(turnStats) {
  let multiRoundTurns = 0;
  let turnOverheadMs = 0;
  let turnOverheadCount = 0;
  let unsplitMs = 0;
  let unsplitCount = 0;
  for (const entry of turnStats.values()) {
    if (entry.rounds > 1) multiRoundTurns += 1;
    // A filtered-out round must not reappear as tool overhead.
    if (entry.turnMs === null || entry.expected > entry.rounds) continue;
    const extra = Math.max(0, entry.turnMs - entry.reqMs);
    if (entry.missing && extra > 0) {
      unsplitMs += extra;
      unsplitCount++;
    } else if (extra > 0) {
      turnOverheadMs += extra;
      turnOverheadCount += 1;
    }
  }
  return { multiRoundTurns, turnOverheadMs, turnOverheadCount, unsplitMs, unsplitCount };
}

function knownTokenFields(row) {
  return Number(count(row.prompt_tokens) !== null) + Number(count(row.completion_tokens) !== null);
}

function buildUsageSeries(rows, period, day) {
  const periodDays = period === 'today' ? 1 : period === '7d' ? 7 : 30;
  const dailyMap = new Map();
  for (let i = periodDays - 1; i >= 0; i--) {
    const parts = cstParts(day - i * DAY);
    dailyMap.set(parts.day, {
      day: parts.day,
      label: parts.label,
      requests: 0,
      turns: new Set(),
      sessions: new Set(),
      tokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      cacheHitTokens: 0,
      rows: [],
    });
  }
  const hourlyMap = period === 'today'
    ? new Map(Array.from({ length: 24 }, (_, hour) => [
      hour,
      { hour, label: String(hour).padStart(2, '0') + ':00', requests: 0, tokens: 0, rows: [] },
    ]))
    : null;
  for (const row of rows) {
    const parts = cstParts(row.at);
    const prompt = count(row.prompt_tokens) ?? 0;
    const completion = count(row.completion_tokens) ?? 0;
    const rowTokens = prompt + completion;
    const bucket = dailyMap.get(parts.day);
    if (bucket) {
      bucket.requests += 1;
      bucket.turns.add(row.turnKey ?? `${row.session}:${row.at}`);
      bucket.sessions.add(row.session);
      bucket.tokens += rowTokens;
      bucket.promptTokens += prompt;
      bucket.completionTokens += completion;
      bucket.cacheHitTokens += count(row.prompt_cache_hit_tokens) ?? 0;
      bucket.rows.push(row);
    }
    const hBucket = hourlyMap?.get(parts.hour);
    if (hBucket) {
      hBucket.requests += 1;
      hBucket.tokens += rowTokens;
      hBucket.rows.push(row);
    }
  }
  const daily = [...dailyMap.values()].map(item => ({
    day: item.day,
    label: item.label,
    requests: item.requests,
    turns: item.turns.size,
    sessions: item.sessions.size,
    tokens: item.tokens,
    tokenFields: item.rows.reduce((sum, row) => sum + knownTokenFields(row), 0),
    promptTokens: item.promptTokens,
    completionTokens: item.completionTokens,
    cacheHitTokens: item.cacheHitTokens,
    ...bucketCosts(item.rows),
  }));
  const hourly = hourlyMap
    ? [...hourlyMap.values()].map(item => ({
      hour: item.hour,
      label: item.label,
      requests: item.requests,
      tokens: item.tokens,
      tokenFields: item.rows.reduce((sum, row) => sum + knownTokenFields(row), 0),
      ...bucketCosts(item.rows),
    }))
    : [];
  return { daily, hourly };
}

function buildActivityHeatmap(heatmapRows, day) {
  const heatMap = new Map();
  for (let i = 29; i >= 0; i--) {
    const parts = cstParts(day - i * DAY);
    heatMap.set(parts.day, {
      day: parts.day,
      month: parts.month,
      tokenFields: 0,
      weekday: parts.weekday,
      requests: 0,
      turns: new Set(),
      sessions: new Set(),
      tokens: 0,
    });
  }
  for (const row of heatmapRows) {
    const cell = heatMap.get(cstParts(row.at).day);
    if (!cell) continue;
    cell.requests += 1;
    cell.tokenFields += knownTokenFields(row);
    cell.turns.add(row.turnKey ?? `${row.session}:${row.at}`);
    cell.sessions.add(row.session);
    cell.tokens += (count(row.prompt_tokens) ?? 0) + (count(row.completion_tokens) ?? 0);
  }
  return [...heatMap.values()].map(cell => ({
    day: cell.day,
    month: cell.month,
    weekday: cell.weekday,
    requests: cell.requests,
    turns: cell.turns.size,
    sessions: cell.sessions.size,
    tokens: cell.tokens,
    tokenFields: cell.tokenFields,
  }));
}

function buildInsightBreakdowns(usage, overhead) {
  const rawTokenSlices = usage.hasContextBreakdown
    ? TOKEN_CATEGORY_LABELS.map(([key, label]) => ({ key, label, tokens: usage.contextSums[key] }))
    : [
      { key: 'cacheHit', label: '缓存命中输入', tokens: usage.cacheHit },
      { key: 'cacheMiss', label: '非缓存输入', tokens: usage.cacheMiss },
      { key: 'cacheUnknown', label: '缓存状态未知的输入', tokens: usage.cacheUnknown },
      { key: 'outputUnknown', label: '未拆分输出', tokens: usage.contextSums.outputUnknown },
      { key: 'reasoning', label: '模型思考', tokens: usage.contextSums.reasoning },
      { key: 'reply', label: '模型回复', tokens: usage.contextSums.reply },
    ];
  const tokenSliceSum = rawTokenSlices.reduce((acc, item) => acc + item.tokens, 0);
  const tokenBreakdown = rawTokenSlices
    .filter(item => item.tokens > 0)
    .map(item => ({ ...item, share: tokenSliceSum > 0 ? item.tokens / tokenSliceSum : 0 }));

  const unsplitMs = usage.unsplitMs + overhead.unsplitMs;
  const timingTotalMs = usage.waitingMs + usage.generatingMs + overhead.turnOverheadMs + unsplitMs;
  const timingBreakdown = [
    { key: 'waiting', label: '首字与模型等待', ms: usage.waitingMs, count: usage.waitingCount },
    { key: 'generating', label: '模型生成输出', ms: usage.generatingMs, count: usage.generatingCount },
    { key: 'unsplit', label: '未拆分耗时', ms: unsplitMs, count: usage.unsplitCount + overhead.unsplitCount },
    { key: 'overhead', label: '轮次衔接', ms: overhead.turnOverheadMs, count: overhead.turnOverheadCount },
  ]
    .filter(item => item.ms > 0)
    .map(item => ({ ...item, share: timingTotalMs > 0 ? item.ms / timingTotalMs : 0 }));

  return {
    tokenBreakdown,
    tokenSliceSum,
    timingTotalMs,
    tokenBreakdownBasis: usage.hasContextBreakdown ? 'context+usage' : 'usage-only',
    timingBreakdown,
  };
}

export function buildInsights({
  rows,
  heatmapRows,
  period,
  from,
  at,
  day,
  page = 1,
  pageSize = 12,
  availableModels = [],
  availableActivities = [],
}) {
  const summary = rollup(rows);
  const usage = collectInsightUsage(rows);
  usage.cacheHit = summary.prompt_cache_hit_tokens ?? 0;
  usage.cacheMiss = summary.prompt_cache_miss_tokens ?? 0;
  usage.cacheUnknown = usage.promptTokens - (summary.cache_input_tokens ?? 0);
  const costs = costGroups(rows);
  const overhead = summarizeTurnOverheads(usage.turnStats);
  const { daily, hourly } = buildUsageSeries(rows, period, day);
  const heatmap = buildActivityHeatmap(heatmapRows, day);
  const breakdowns = buildInsightBreakdowns(usage, overhead);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize;

  return {
    range: { from, to: at, fromDay: cstParts(from).day, toDay: cstParts(at).day },
    totals: {
      sessions: usage.uniqueSessions.size,
      turns: usage.uniqueTurns.size,
      requests: rows.length,
      failures: summary.failures,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      reasoningTokens: usage.reasoningTokens,
      totalTokens: usage.promptTokens + usage.completionTokens,
      cacheHitTokens: usage.cacheHit,
      cacheMissTokens: usage.cacheMiss,
      cacheUnknownTokens: usage.cacheUnknown,
      cacheHitRatio: summary.cache_hit_ratio,
      cacheCoveredRequests: summary.cache_requests,
      toolRequests: usage.toolRequests,
      toolCoverage: usage.toolCoverage,
      avgToolDefinitions: usage.toolRequests > 0 ? Math.round(usage.toolDefinitionsSum / usage.toolRequests) : 0,
      multiRoundTurns: overhead.multiRoundTurns,
      totalMs: breakdowns.timingTotalMs,
      requestTotalMs: usage.totalRequestMs,
      ttftAvgMs: summary.ttft_ms,
      avgTps: summary.generated_tokens_per_second,
      reportedCost: summary.reported_cost,
      referenceCost: summary.reference_cost,
      cacheSavings: summary.cache_savings,
      costs,
      costCoveredRequests: costs.reduce((total, cost) => total + cost.requests, 0),
    },
    daily,
    hourly,
    heatmap,
    ...breakdowns,
    pagination: {
      page: safePage,
      pageSize,
      total: rows.length,
      totalPages,
      items: rows.slice(start, start + pageSize).map(({ turnKey, turnSize, context, ...rest }) => rest),
    },
    availableModels,
    availableActivities,
  };
}
