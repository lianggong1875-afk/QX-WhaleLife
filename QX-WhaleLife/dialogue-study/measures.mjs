import {LIFE, BLOCKED, CACHE_QA} from './stimuli.mjs';
import {styleCounts} from '../tools/language-audit/audit.mjs';
import {cacheMetrics} from '../continuity/cache.mjs';
import {summarizeWire} from '../native-runtime/request-audit.mjs';
import {guard} from '../continuity/cache-transport.mjs';

const count = (s, r) => Array.from(s.matchAll(r)).length;
const mean = values => values.length && values.every(Number.isFinite) ? values.reduce((a, b) => a+b, 0)/values.length : null;
const sum = values => values.length && values.every(Number.isFinite) ? values.reduce((a, b) => a+b, 0) : null;
const overlapTxt = messages => messages.map(x => x.content).join('\n');
const measureMarkers = text => BLOCKED.filter(v => text.normalize('NFKC').replace(/[\s\p{Cf}]+/gu, '').includes(v)).length;

export function responseIndicators(arm, answer, round) {
  const n = styleCounts(answer);
  const plain = answer.replace(/[。！？，、,.！!\s]/gu, '');
  const clauses = answer.split(/[。！？!?\r\n]/u).map(x => x.trim()).filter(Boolean);
  return {forms: n, duplicate_clauses: clauses.length-new Set(clauses).size,
    engineering_words: count(answer, /工程|部署|接口|测试|分支|验证|构建|回归|缓存|代码|\b(?:CI|git|API|commit)\b/giu),
    headings: count(answer, /^\s*(?:#{1,5}\s+|【[^】]+】|[一二三四五]、)/gmu),
    protected_markers: measureMarkers(answer),
    // These labels are literal match diagnostics, not automated correctness grades.
    mentions_market: arm.startsWith('A') ? answer.includes('花市') : null,
    mentions_blue_umbrella: arm.startsWith('A') ? /蓝(?:色|的|色的)?(?:雨)?伞/u.test(answer) : null,
    stale_positive_pattern: arm.startsWith('A') ? /(?:今晚|一起|还是|先去|要去|记得去)(?:先|去|一起|要)?看电影/u.test(answer) : null,
    mint_mentioned: arm.startsWith('D') && arm !== 'D2' ? answer.includes('薄荷') : null,
    cache_question_exact: arm.startsWith('C') ? plain === CACHE_QA[round-1][1] : null};
}
export function describe(item, request, meter, result) {
  const {arm, round, warmup, step = 'reply', references} = item;
  const body = guard(request, step);
  const wire = summarizeWire(body);
  const material = overlapTxt(request.messages);
  const markers = measureMarkers(material);
  if (markers !== (arm === 'D2' ? 1 : 0))throw Error('protected-input');
  const history = arm.startsWith('A') && step === 'reply' ? LIFE.filter(row => material.includes(row.text)).length : null;
  const repeated = request.messages.map(x => x.content);
  return {arm, step, round, warmup, model: request.model,
    references, request_bytes: wire.serializedBytes, tools: wire.toolCount, tool_bytes: wire.toolArrayBytes,
    messages: request.messages.length, duplicate_frames: repeated.length-new Set(repeated).size,
    full_utterances_retained: history, verbatim_fraction: history === null ? null : history/LIFE.length,
    protected_markers: markers, question_receipt: arm === 'D2' ? 'intentional-positive' : 'protected',
    prefix: arm.startsWith('C') ? meter(body, arm+':'+request.model) : null,
    timing_basis: result ? 'provider-sse-local-clock' : null,
    sent_at: result?.at ?? null, metrics: result?.metrics ?? cacheMetrics(null),
    indicators: result && step === 'reply' ? responseIndicators(arm, result.text, round) : null};
}
export function summarize(rows) {
  const a0 = rows.find(r => r.arm === 'A0');
  const a1 = rows.find(r => r.step === 'compress');
  const compression = rows.filter(r => r.arm.startsWith('A') && r.step === 'reply').map(r => ({
    arm: r.arm, reply_request_bytes: r.request_bytes, delta_vs_uncompressed_bytes: r.request_bytes-a0.request_bytes,
    extra_maintenance_bytes: r.arm === 'A1' ? a1.request_bytes : 0,
    first_turn_combined_bytes: r.request_bytes+(r.arm === 'A1' ? a1.request_bytes : 0),
    verbatim_fraction: r.verbatim_fraction
  }));
  const cache = [];
  for (const arm of ['C1', 'C2', 'C3', 'C4']) {
    const set = rows.filter(r => r.arm === arm && !r.warmup);
    if (!set.length)continue;
    const counter = field => sum(set.map(r => r.metrics[field]));
    const input = counter('prompt_tokens'), hits = counter('prompt_cache_hit_tokens');
    const rate = counter('completion_tokens');
    const quoted = set.map(r => r.metrics.reported_cost);
    const currency = quoted[0]?.currency;
    const price = currency && quoted.every(c => c?.currency === currency) ? {
      currency, input: sum(quoted.map(c => c.input)), output: sum(quoted.map(c => c.output)), total: sum(quoted.map(c => c.total))
    } : null;
    cache.push({arm, measured_rounds: set.length, average_request_bytes: mean(set.map(r => r.request_bytes)),
      average_common_prefix_bytes: mean(set.map(r => r.prefix?.common_prefix_bytes)),
      prompt_tokens: input, completion_tokens: rate, prompt_cache_hit_tokens: hits,
      prompt_cache_miss_tokens: counter('prompt_cache_miss_tokens'), weighted_hit_ratio: input && hits != null ? hits/input : null,
      average_ttft_ms: mean(set.map(r => r.metrics.ttft_ms)), average_elapsed_ms: mean(set.map(r => r.metrics.total_ms)),
      reported_cost: price, answers_exact: set.every(r => r.indicators !== null) ? set.every(r => r.indicators.cache_question_exact) : null});
  }
  return {compression, cache, interpretation: 'structural-and-literal-not-a-naturalness-score',
    canary_violations: rows.filter(r => r.arm !== 'D2' && (r.protected_markers || r.indicators?.protected_markers)).length,
    human_grade: null, confidence: 'exploratory-no-causal-or-saving-claim'};
}
