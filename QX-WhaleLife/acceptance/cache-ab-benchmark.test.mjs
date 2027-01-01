import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeQ12, workload, WORKLOAD_SHA256 } from './cache-ab-benchmark.mjs';
import {cacheMetrics} from '../continuity/cache.mjs';

const response = (p, h, {outcome = 'completed', miss, derive = false} = {}) => ({
  outcome, ok: outcome === 'completed',
  ...cacheMetrics({prompt_tokens: p, completion_tokens: 10, ...(h === undefined ? {} : {
    prompt_cache_hit_tokens: h, ...(derive ? {} : {prompt_cache_miss_tokens: miss ?? p-h})
  })}, {startMs: 1, firstMs: 2, firstVisibleMs: 3, endMs: 6}),
});
const turn = (requests, {phase = 'warm', ok = true, expectedRequests = requests.length} = {}) =>
  ({phase, ok, expectedRequests, requests, turn_ms: 22});

test('Same immutable Q12 workload contains two distinct tool exchanges, an outage, a gap and a real restart boundary', () => {
  assert.match(WORKLOAD_SHA256, /^[a-f0-9]{64}$/u);
  assert.equal(workload.length, 10);
  assert.equal(new Set(workload.map(r => r.text)).size, 10);
  assert.ok(workload.every(Object.isFrozen));
  assert.equal(workload.filter(r => r.event === 'tool').length, 2);
  assert.equal(workload.find(r => r.phase === 'restart').turn, 7);
  assert.equal(workload.filter(r => r.event === 'missing-usage').length, 1);
  assert.equal(workload.reduce((n, r) => n+r.expectedRequests, 0), 12);
});

test('Q12 reports token-weighted rather than mean hit percentage, and partitions known cold attempts', () => {
  const rows = [turn([response(30000, 29900)]), turn([response(1000, 790)]),
    turn([response(10000, 0)], {phase: 'cold'}), turn([response(900, 0)], {phase: 'restart'})];
  const result = summarizeQ12(rows, 'provider-receipt');
  assert.equal(result.phases.warm.actual_weighted_hit_ratio, 0.99);
  assert.equal(result.phases.warm.passes_99_percent, true);
  assert.equal(result.phases.cold.actual_weighted_hit_ratio, 0);
  assert.equal(result.phases.restart.actual_weighted_hit_ratio, 0);
  assert.equal(result.all.attempted, 4);
  assert.ok(result.all.actual_weighted_hit_ratio<0.99);
  assert.equal(result.all.actual_total_cost, null);
  assert.equal(result.phases.warm.provider_reported_requests, 2);
});

test('An explicit usage gap, contradictory count, HTTP failure and incomplete rounds cannot pass a warm cohort', () => {
  const ok = turn([response(31000, 30990)], {expectedRequests: 1});
  const failed = turn([response(undefined, undefined, {outcome: 'failed-http'})], {phase: 'failure', ok: false});
  for (const bad of [
    turn([response(1500)]),
    turn([response(1500, 1499, {miss: 99})]),
    turn([response(2000, 1999)], {expectedRequests: 2}),
    turn([response(2000, 1999)], {ok: false}),
  ]) {
    const result = summarizeQ12([ok, bad, failed], 'provider-receipt');
    assert.equal(result.phases.warm.passes_99_percent, null);
    assert.equal(result.phases.warm.actual_weighted_hit_ratio, null);
    assert.equal(result.phases.failure.attempted, 1);
    assert.equal(result.phases.failure.usage_requests, 0);
    assert.equal(result.all.actual_total_cost, null);
    assert.equal(result.all.passes_99_percent, null);
  }
});

test('Explicit derived complements are tracked separately; a simulated perfect cache never certifies production', () => {
  const rows = [turn([response(2000, 2000, {derive: true})])];
  const real = summarizeQ12(rows, 'provider-receipt');
  assert.equal(real.phases.warm.derived_requests, 1);
  assert.equal(real.phases.warm.provider_reported_requests, 0);
  assert.equal(real.phases.warm.actual_weighted_hit_ratio, 1);
  const fake = summarizeQ12(rows);
  assert.equal(fake.phases.warm.injected_weighted_hit_ratio, 1);
  assert.equal(fake.phases.warm.actual_weighted_hit_ratio, null);
  assert.equal(fake.phases.warm.passes_99_percent, null);
  assert.equal(fake.all.actual_total_cost, null);
});

test('Extra receipts in one turn cannot mask missing ones in a different turn', () => {
  const duplicate = turn([response(1000, 999), response(1000, 999)], {expectedRequests: 1});
  const missing = turn([], {expectedRequests: 1});
  const result = summarizeQ12([duplicate, missing], 'provider-receipt');
  for (const group of [result.all, result.phases.warm]) {
    assert.equal(group.attempted, 2);
    assert.equal(group.coverage, 0.5);
    assert.equal(group.missing_cache_or_failure, 1);
    assert.equal(group.actual_weighted_hit_ratio, null);
    assert.equal(group.passes_99_percent, null);
  }
});

const upstream = process.env.QX_Q12_UPSTREAM;
if (upstream)test('Private clock keeps the pinned system prefix stable without discarding legacy summaries or diary contents', async t => {
  const {openHost} = await import('../dialogue-study/native-frames.mjs');
  const {join} = await import('node:path');
  const {pathToFileURL} = await import('node:url');
  process.env.QX_RUNTIME_ROOT ??= join(import.meta.dirname, '..');
  await openHost(upstream);
  const {contextFrame} = await import(pathToFileURL(join(upstream, 'core', 'context-material.ts')).href);
  const material = {persona: {prompt: '人物甲'}, facts: ['约定乙'], zone: 'Asia/Shanghai', origin: {channel: 'web'},
    overview: '旧摘要丙', short: '短摘丁', engine: false, snippets: [], diaries: [{id: 'test', text: '日记戊'}]};
  const row = {role: 'user', content: '历史己', origin: {channel: 'web'}};
  const make = (clock, enabled) => contextFrame(material, [row], true, clock, 'standard', enabled);
  const a = make('时刻一', true), b = make('时刻二', true);
  assert.equal(a.messages[0].role, 'system');
  assert.deepEqual(a.messages.slice(0, -1), b.messages.slice(0, -1));
  assert.ok(a.messages.at(-1).content.includes('时刻一'));
  assert.ok(b.messages.at(-1).content.includes('时刻二'));
  const body = JSON.stringify(b.messages);
  for (const marker of ['人物甲', '约定乙', '旧摘要丙', '短摘丁', '日记戊', '历史己'])
    assert.equal(body.split(marker).length, 2, marker);
  const raw = make('时刻一', false);
  assert.ok(raw.messages[0].content.includes('时刻一'));
});
