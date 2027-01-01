/** 私聊提示词前缀缓存计费估算、请求稳定性规整与时钟冻结插件；不信任模型消息内的身份标签，作用域由 turn-scope.mjs 的宿主门禁认证。 */
// Scope is authenticated by the pinned host, never by labels in model messages.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { currentPrivateTurn, installPrivateTurnGate } from './turn-scope.mjs';

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const number = v => Number.isFinite(v) && v >= 0 ? v : null;
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const tokenPrices = new Map([
  ['deepseek-flash', [0.02, 1, 4]],
  ['deepseek-v4-flash', [0.02, 1, 4]],
  ['deepseek-v4-flash-vision-exp', [0.02, 1, 4]],
  ['deepseek-v4-pro', [0.15, 4.5, 13.5]],
]);
const currencies = new Set(Intl.supportedValuesOf('currency'));

function endpoint(provider) {
  if ((provider?.protocol ?? 'openai-compatible') !== 'openai-compatible') return;
  try {
    const uri = new URL(provider.base_url);
    if (uri.username || uri.password || uri.search || uri.hash) return;
    if (uri.origin === 'https://api.deepseek.com' && /^\/(?:v1\/?)?$/u.test(uri.pathname)) return 'official';
    if (uri.hostname === '127.0.0.1' && uri.protocol === 'http:') return 'loopback';
  } catch { /* An invalid provider must never be assigned reference prices. */ }
}
// Never turn an arbitrary provider alias, URL or user-chosen model into a label.
export const publicCacheModel = provider => endpoint(provider) === 'official' && tokenPrices.has(provider.model)
  ? provider.model : null;
export const cacheModelKey = (provider, name = provider?.model) => typeof name === 'string' ? createHash('sha256')
  .update(JSON.stringify([provider?.id ?? null, name, provider?.model_id ?? null, provider?.base_url ?? null])).digest('hex') : null;

// Local price ranges are not provider charges. Beijing weekday peak intervals
// can be statutory holidays. Do not silently assume a holiday calendar.
function referenceCost(raw, provider, at) {
  if (endpoint(provider) !== 'official') return null;
  const rates = tokenPrices.get(provider.model);
  const time = at instanceof Date ? at.getTime() : at;
  if (!rates || !Number.isFinite(time)) return null;
  const beijing = new Date(time + 8 * 3600000);
  if (!Number.isFinite(beijing.getTime())) return null;
  const day = beijing.getUTCDay(), hour = beijing.getUTCHours();
  const peak = day >= 1 && day <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
  const [hit, miss, output] = rates;
  const range = (lo, hi = lo) => ({min: lo / 1e6, max: hi * (peak ? 2 : 1) / 1e6});
  if (raw.prompt_tokens === null && raw.completion_tokens === null) return null;
  const input = raw.prompt_tokens === null ? null : raw.prompt_cache_hit_tokens === null
    ? range(raw.prompt_tokens * hit, raw.prompt_tokens * miss)
    : range(raw.prompt_cache_hit_tokens * hit + raw.prompt_cache_miss_tokens * miss);
  const generated = raw.completion_tokens === null ? null : range(raw.completion_tokens * output);
  // Counterfactual against the same input charged at the miss rate. This is
  // not a discount credited by the provider or a comparison to a prior run.
  const saved = raw.prompt_cache_hit_tokens === null ? null : range(raw.prompt_cache_hit_tokens * (miss-hit));
  return {basis: 'published-estimate', currency: 'CNY', price_date: '2026-12-15',
    period: peak ? 'peak_or_holiday' : 'off_peak', input, output: generated, saved,
    total: input && generated ? {min: input.min + generated.min, max: input.max + generated.max} : null};
}

// No inferred currency. Reject incomplete/malformed or mutually contradictory
// breakdowns. The official DeepSeek schema documents token counts, not fees.
function charges(usage) {
  const codes = [usage.cost_currency, usage.currency].filter(x => x !== undefined);
  const currency = codes[0];
  if (!currencies.has(currency) || !codes.every(x => x === currency)) return null;
  const input = number(usage.input_cost), output = number(usage.output_cost), total = number(usage.cost);
  if ([input, output, total].every(x => x === null)) return null;
  if (input !== null && output !== null && total !== null &&
      Math.abs(input + output - total) > 1e-10 * Math.max(1, total)) return null;
  return {basis: 'provider-reported', currency, input, output, total};
}

/** Inspect numeric usage and monotonic clocks only. Missing counts stay null;
 * an arithmetically derived complement is explicitly marked, never a cache hit
 * inferred from textual similarity. Ratios are in [0,1]. */
export function cacheMetrics(usage, {
  provider, startMs, firstMs, firstVisibleMs, endMs, at = Date.now(),
} = {}) {
  const raw = isObject(usage) ? usage : {};
  const prompt = count(raw.prompt_tokens), completion = count(raw.completion_tokens);
  const hits = [raw.prompt_cache_hit_tokens, raw.prompt_tokens_details?.cached_tokens].filter(x => x !== undefined);
  const misses = raw.prompt_cache_miss_tokens;
  let hit = null, miss = null, basis = 'unavailable';
  if (prompt !== null && (hits.length || misses !== undefined)) {
    if (hits.some(x => count(x) === null || x > prompt || x !== hits[0]) ||
        (misses !== undefined && (count(misses) === null || misses > prompt)) ||
        (hits.length && misses !== undefined && hits[0] !== prompt - misses)) {
      basis = 'inconsistent';
    } else {
      hit = hits[0] ?? prompt - misses;
      miss = misses ?? prompt - hit;
      basis = hits.length && misses !== undefined ? 'reported' : hits.length ? 'derived-miss' : 'derived-hit';
    }
  }
  const duration = (a, b) => number(a) !== null && number(b) !== null && b >= a ? b - a : null;
  const total = duration(startMs, endMs);
  const first = total !== null && firstMs <= endMs ? duration(startMs, firstMs) : null;
  const visible = total !== null && firstVisibleMs <= endMs ? duration(startMs, firstVisibleMs) : null;
  const tokens = {prompt_tokens: prompt, prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: miss, completion_tokens: completion};
  const reasoning = count(raw.completion_tokens_details?.reasoning_tokens);
  return {...tokens, reasoning_tokens: completion !== null && reasoning>completion ? null : reasoning,
    cache_hit_ratio: prompt && hit !== null ? hit / prompt : null, cache_basis: basis,
    ttft_ms: first, first_visible_ms: visible, total_ms: total,
    // SSE chunks can carry multiple tokens. This is an observation, not a GPU speed.
    generated_tokens_per_second: completion > 1 && first !== null && total > first
      ? number((completion - 1) * 1000 / (total - first)) : null,
    effective_tokens_per_second: completion !== null && total > 0 ? number(completion * 1000 / total) : null,
    reported_cost: charges(raw), reference_cost: referenceCost(tokens, provider, at)};
}

/** Bounded, ephemeral, per-scope prefix estimates. The projection orders tool
 * definitions first, then messages. It is NOT the provider tokenizer/template.
 * The last overlapping 0..127 bytes are not guessed. Never publish hashes. */
export function createPrefixMeter() {
  const key = randomBytes(32), prior = new Map(), block = 128;
  const mac = input => createHmac('sha256', key).update(input).digest();
  return (body, scope, {messageDiff = false, tailMessage, tailPosition} = {}) => {
    const unavailable = {common_prefix_bytes: null, compared: false, block_bytes: block,
      prefix_bytes: null, prefix_basis: 'local-tools-messages-utf8-lower-bound'};
    if (typeof scope !== 'string' || !scope || scope.length > 4096) return unavailable;
    const id = mac(scope).toString('hex'), previous = prior.get(id);
    prior.delete(id);
    if (typeof body !== 'string' || Buffer.byteLength(body) > 1024 * 1024) return unavailable;
    let request;
    try { request = JSON.parse(body); } catch { return unavailable; }
    if (!Array.isArray(request?.messages) || (request.tools != null && !Array.isArray(request.tools))) return unavailable;
    const projection = Buffer.from(JSON.stringify({tools: request.tools ?? [], messages: request.messages}));
    // Optional per-message attribution. Store only ephemeral keyed tags, bounded
    // separately from byte chunks. Same-length edits still invalidate a tag.
    let details, diff = {};
    if (messageDiff && request.messages.length <= 4096) {
      // Pinned memory-engine.ts ratio on our tools+messages projection, not a
      // provider tokenizer. Never use a local estimate for actual usage.
      let ascii = 0, other = 0;
      for (const char of projection.toString('utf8'))char.charCodeAt(0)<128 ? ascii++ : other++;
      diff.local_token_estimate = Math.ceil(ascii/3+other*1.5);
      const messages = request.messages.map(row => mac(JSON.stringify(row)).subarray(0, 16));
      const tools = mac(JSON.stringify(request.tools ?? []));
      // Attribute only a host-confirmed, unique QX insertion at the same
      // one-based wire position, never a claimed plugin name in user text.
      const isTail = m => m?.role === 'user' && m.content === tailMessage?.content;
      const tail = tailMessage?.role === 'user' && typeof tailMessage.content === 'string' &&
        Number.isSafeInteger(tailPosition) && tailPosition>0 && isTail(request.messages[tailPosition-1]) &&
        request.messages.filter(isTail).length === 1 ? tailPosition : null;
      details = {messages, tools, tail};
      if (previous?.details) {
        const last = previous.details.messages;
        let n = 0;
        while (n<last.length && n<messages.length && last[n].equals(messages[n]))n++;
        const changed = n<last.length || n<messages.length;
        diff = {...diff, first_changed_message: changed ? n+1 : null,
          qx_tail_affected: changed && (n + 1 === tail || n + 1 === previous.details.tail),
          change_kind: (() => {
            if (!changed) return 'same';
            if (n === last.length) return 'append';
            if (n === messages.length) return 'truncate';
            return 'replace';
          })(),
          tools_changed: !previous.details.tools.equals(tools)};
      }
    }
    // Keep only keyed tags and lengths. Never retain chat/media bytes across turns.
    const tags = Buffer.alloc(Math.ceil(projection.length / block) * 16);
    let common = 0;
    for (let i = 0, off = 0; i < projection.length; i += block, off += 16) {
      const chunk = projection.subarray(i, i + block);
      mac(chunk).copy(tags, off, 0, 16);
      if (previous && common === i && previous.tags.length >= off + 16 &&
          previous.tags.subarray(off, off + 16).equals(tags.subarray(off, off + 16))) common += chunk.length;
    }
    prior.set(id, {tags, details});
    if (prior.size > 8) prior.delete(prior.keys().next().value);
    return {...unavailable, ...diff, prefix_bytes: projection.length, compared: Boolean(previous),
      common_prefix_bytes: previous ? common : null};
  };
}

// Only canonicalize protocol JSON. Do not touch the order of arrays, free text,
// opaque arguments strings, tool replies, strict schemas, or provider extensions.
function canonical(value, depth = 0) {
  if (depth > 64) throw Error('schema nesting');
  if (Array.isArray(value)) return value.map(x => canonical(x, depth + 1));
  if (!isObject(value)) {
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') throw Error('non-json schema');
    return value;
  }
  if (![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw Error('non-json schema');
  return Object.fromEntries(Object.keys(value).sort().map(key => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !('value' in property)) throw Error('schema accessor');
    return [key, canonical(property.value, depth + 1)];
  }));
}
const functionList = tools => Array.isArray(tools) &&
  tools.every(t => t?.type === 'function' && typeof t.function?.name === 'string' && t.function.name) &&
  new Set(tools.map(t => t.function.name)).size === tools.length;
const plainText = m => ['user', 'assistant', 'system'].includes(m?.role) && typeof m.content === 'string' &&
  Object.keys(m).every(k => ['role', 'name', 'content'].includes(k));

/** A clean input is required on every invocation; no reuse of stale material.
 * tailIndex is a trusted assembler index, never discovered from message content.
 * C4 affects synthetic/lab demand only, not tool execution authorization. */
export function stableRequest(request, {mode = 'C2', tailIndex, allowedTools, preserveToolOrder = false} = {}) {
  if (!['C1', 'C2', 'C3', 'C4'].includes(mode)) throw Error('unknown cache mode');
  if (mode === 'C1' || !Array.isArray(request?.messages)) return request;
  const out = {...request};
  const ordinary = request.messages.every(plainText);
  const messages = ordinary ? request.messages.map(m => ({role: m.role,
    ...(Object.hasOwn(m, 'name') ? {name: m.name} : {}), content: m.content})) : request.messages;
  // Keep the initial privileged frame in place. Never cross another system
  // frame, reorder an assistant/tool pair, or split provider metadata.
  if (ordinary && ['C3', 'C4'].includes(mode) && Number.isSafeInteger(tailIndex) && tailIndex > 0 &&
      messages[0]?.role === 'system' && messages[tailIndex]?.role === 'system' &&
      messages.at(-1)?.role === 'user' && tailIndex < messages.length - 2 &&
      !messages.slice(tailIndex + 1).some(m => m.role === 'system')) {
    const [dynamic] = messages.splice(tailIndex, 1);
    messages.splice(messages.length - 1, 0, dynamic);
  }
  out.messages = messages;
  if (functionList(request.tools)) {
    let tools;
    try { tools = request.tools.map(t => t.function.strict ? t : canonical(t)); }
    catch { return request; }
    if (!preserveToolOrder) tools.sort((a, b) => cmp(a.function.name, b.function.name));
    const choice = request.tool_choice ?? request.provider?.parameters?.tool_choice;
    if (mode === 'C4' && ordinary && Array.isArray(allowedTools) &&
        allowedTools.every(x => typeof x === 'string') && (choice == null || choice === 'auto' || choice === 'none')) {
      const allow = new Set(allowedTools);
      tools = tools.filter(t => allow.has(t.function.name));
    }
    if (tools.length || !request.tools.length) out.tools = tools;
    else {
      delete out.tools;
      if (out.tool_choice === 'auto' || out.tool_choice === 'none') delete out.tool_choice;
    }
  }
  return out;
}

/** Host already postpositions volatile clock/reference frames for DeepSeek.
 * Keep it that way. Canonicalize only verified function schemas on opt-in,
 * retaining the host's own persisted tool order and dispatch permissions. */
export function useStablePrivateClock(provider) {
  return currentPrivateTurn()?.stableClock === true && !!endpoint(provider) && /^deepseek[-/]/iu.test(provider?.model ?? '');
}

export function installPrivateCache(runtime, options = {}) {
  return installPrivateTurnGate(runtime, { ...options, optimize(req) {
    if (!endpoint(req?.provider)) return req;
    return stableRequest(req, {mode: 'C3', preserveToolOrder: true});
  }});
}
