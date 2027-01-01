import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {assess, loadPlan, main} from './lab.mjs';
import {makeBlind, reveal} from './blind.mjs';
import {COUNT, guard, paidPermission, paidTurn, readStream, validateStudy} from '../continuity/cache-transport.mjs';
import {responseIndicators} from './measures.mjs';
import {MOCK_DIARY, SENTINEL, BLOCKED} from './stimuli.mjs';

const request = {model: 'deepseek-flash', thinking: {type: 'disabled'}, temperature: 0.6,
  messages: [{role: 'user', content: '合成测试'}], stream: true, stream_options: {include_usage: true}, max_tokens: 192};
const usage = {prompt_tokens: 700, completion_tokens: 12, prompt_cache_miss_tokens: 500, prompt_cache_hit_tokens: 200};
const token = 'SYNTHETIC_DUMMY_CREDENTIAL_123';
function fixture(overrides = {}) {
  return {arm: 'B1', request: structuredClone(request), ...overrides};
}
function response(text = '晴天', counters = usage) {
  const data = [{choices: [{index: 0, delta: {role: 'assistant', content: ''}}]},
    {choices: [{index: 0, delta: {content: text}, finish_reason: 'stop'}], usage: counters}];
  const bytes = Buffer.from(data.map(x => 'data: '+JSON.stringify(x)+'\r\n\r\n').join('')+'data: [DONE]');
  return new Response(new ReadableStream({start(c) {
    for (let i = 0; i<bytes.length; i += 5)c.enqueue(bytes.subarray(i, i+5)); c.close();
  }}), {headers: {'Content-Type': 'text/event-stream; charset=utf-8'}});
}
const quick = () => ['B1', 'B2', 'B3', 'B4', 'B5'].map(arm => fixture({arm}));
function dir(t) {
  const root = mkdtempSync(join(tmpdir(), 'qx11-study-test-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return join(root, 'proof');
}

test('No credential, wrong phrase, unsafe option, oversize, duplicate or wrong tariff group is rejected', () => {
  const budget = validateStudy(quick(), 'B');
  for (const amount of ['', '100', '0.001', 'NaN', 'Infinity', '-1', '1.0000001']) {
    assert.throws(() => paidPermission(amount, budget, 'I_ACCEPT_DEEPSEEK_CHARGES', token));
  }
  assert.throws(() => paidPermission('1', budget, 'OK', token));
  assert.throws(() => paidPermission('1', budget, 'I_ACCEPT_DEEPSEEK_CHARGES', ''));
  paidPermission('1', budget, 'I_ACCEPT_DEEPSEEK_CHARGES', token);
  for (const bad of [{tools: [{type: 'web_search'}]}, {api_key: 'no'}, {max_tokens: 500}, {thinking: {type: 'enabled'}},
     {stop: ['x']}, {stream: false}, {messages: [{role: 'user', content: '超'.repeat(6000)}]}]) {
    assert.throws(() => guard({...request, ...bad}));
  }
  assert.throws(() => validateStudy(quick().fill(fixture()), 'B'));
  assert.throws(() => validateStudy(quick(), 'all'));
  assert.throws(() => validateStudy([fixture({request: {...request, model: 'deepseek-v4-pro'}}), ...quick().slice(1)], 'B'));
  assert.equal(COUNT.all, 34);
});

test('Captured DeepSeek SSE usage at terminal choice; fragmented UTF-8, fixed URL, no redirect, no key persistence', async() => {
  let calls = 0;
  const result = await paidTurn(request, 'reply', token, async(url, init) => {
    calls++;
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    assert.equal(init.redirect, 'error'); assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer '+token);
    assert.equal(init.body, JSON.stringify(request));
    return response('发芽了🌱');
  });
  assert.equal(calls, 1); assert.equal(result.text, '发芽了🌱');
  assert.equal(result.metrics.cache_hit_ratio, 2/7);
  assert.equal(result.metrics.reported_cost, null);
  assert.ok(result.metrics.reference_cost.output.max>0);
  assert.equal(JSON.stringify(result).includes(token), false);
  const snap = await readStream(response('早'), () => 11);
  assert.equal(snap.firstMs, 11);
});

test('Missing DONE, no attribution, interrupted transport, redirects, text/fee reflection and unavailable usage never retry', async() => {
  const sse = s => new Response(s, {headers: {'Content-Type': 'text/event-stream'}});
  const fixtures = [() => response('错', {...usage, prompt_cache_hit_tokens: 23}),
    () => response('错', {}), () => response(token), () => response('错', {...usage, cost: 5, currency: 'CNY'}),
    () => sse('data: {"choices":[{"delta":{"content":"text"},"finish_reason":"stop"}]}\n'),
    () => sse('data: {"choices":[{"delta":{"content":"text"},"finish_reason":"length"}]}\ndata: [DONE]'),
    () => sse('data: {"choices":[{"delta":{"tool_calls":[{}]}}]}\ndata: [DONE]'),
    () => new Response('', {status: 307}), () => {throw Error(token);}];
  for (const make of fixtures) {
    let calls = 0;
    await assert.rejects(() => paidTurn(request, 'reply', token, async() => {calls++; return make();}));
    assert.equal(calls, 1);
  }
});

test('Fresh-only checkpointing records uncertain charge before a failed transport, never writes raw answer or key', async t => {
  const out = dir(t);
  let n = 0;
  const config = {rows: quick(), suite: 'B', out, basis: 'stub', submit: async() => {
    n++; throw Error('fixture-exception-'+token);
  }};
  await assert.rejects(() => assess(config));
  assert.equal(n, 1);
  const log = readFileSync(join(out, 'progress.jsonl'), 'utf8');
  assert.equal(JSON.parse(log).state, 'reserved'); assert.equal(log.includes(token), false);
  assert.equal(existsSync(join(out, 'report.json')), false);
  await assert.rejects(() => assess(config));
  assert.equal(n, 1);
});

test('Blind ballots do not embed model arms or the reveal key; strict complete, single-batch grades only', () => {
  const entries = quick().map(({arm}) => ({arm, question: '上文', answer: '</script><img src="x">示例：$&'}));
  const {key, html} = makeBlind(entries);
  assert.equal(html.includes('</script><img'), false);
  assert.equal(html.includes('"arm":'), false);
  assert.equal(html.includes('deepseek'), false);
  assert.equal((html.match(/<\/script>/g) || []).length, 1);
  const grades = {batch: key.batch, commitment: key.commitment, rows: key.ids.map(({id}) => ({id, natural: 5, continuity: 3, grounding: 3, intrusion: 1}))};
  const result = reveal(key, grades);
  assert.deepEqual(result.rows.map(r => r.arm), quick().map(r => r.arm));
  for (const bad of [{batch: 'xx'}, {commitment: 'x'}, {rows: []}, {rows: [...grades.rows.slice(1), grades.rows[1]]},
    {rows: grades.rows.map(r => ({...r, natural: 0}))}])assert.throws(() => reveal(key, {...grades, ...bad}));
  assert.throws(() => reveal(makeBlind(entries).key, grades));
});

test('Literal measurements do not replace naturalness judgement', () => {
  const a = responseIndicators('A3', '今晚去看电影。今晚去看电影。API 测试。'+BLOCKED[0]);
  assert.equal(a.stale_positive_pattern, true); assert.equal(a.protected_markers, 1);
  assert.equal(a.duplicate_clauses, 1); assert.equal(a.engineering_words, 2);
  const b = responseIndicators('A3', '不是去看电影，而是去花市。还要带蓝色的雨伞。');
  assert.equal(b.mentions_market, true); assert.equal(b.mentions_blue_umbrella, true);
  assert.equal(b.forms.fixedContrast, 1); assert.equal(b.stale_positive_pattern, false);
  assert.equal(b.score, undefined);
});

// This optional additional test exercises upstream imports, not a vendored copy.
// No skipped case is counted as a successful host proof; the CLI separately
// requires the reviewed host pin and a fresh output folder.
if (process.env.WHALELIFE_ROOT) test('Dry pin, production extract/handoff/sample controls, injected SSE and anonymous score pages', async t => {
  const rows = loadPlan(process.env.WHALELIFE_ROOT);
  assert.equal(rows.length, 34);
  const plans = rows.filter(r => r.arm[0] === 'C');
  assert.equal(plans.length, 16);
  for (let i = 1; i <= 4; i++) {
    const set = plans.filter(r => r.round === i);
    assert.equal(new Set(set.map(r => JSON.stringify(r.request.messages))).size, 1);
    assert.equal(set.find(r => r.arm === 'C4').request.tools.length, 1);
    assert.equal(set.find(r => r.arm === 'C1').request.tools.length, 4);
  }
  const offline = await assess({rows, suite: 'all', out: dir(t)});
  assert.equal(offline.attempts, 0); assert.equal(offline.blind_cards, 0);
  assert.deepEqual(offline.rows.map(r => r.metrics.prompt_tokens), Array(34).fill(null));
  assert.ok(offline.summary.compression[5].delta_vs_uncompressed_bytes<0);
  assert.ok(offline.summary.cache.every(c => c.weighted_hit_ratio === null));
  assert.equal(offline.rows.filter(r => r.protected_markers).length, 1);
  assert.equal(offline.rows.find(r => r.protected_markers).arm, 'D2');
  const output = dir(t); let sent = 0, waited = 0;
  const mock = await assess({rows, suite: 'all', out: output, basis: 'in-memory-stub',
    wait: async n => {assert.equal(n, 8000); waited++;},
    submit: async(req, step) => {
      assert.equal(JSON.stringify(req).includes(SENTINEL), false); sent++;
      return paidTurn(req, step, token, async() => response(step === 'compress' ? JSON.stringify({diary: MOCK_DIARY}) : '花市和蓝伞。'));
    }});
  assert.equal(sent, 34); assert.equal(waited, 3); assert.equal(mock.blind_cards, 17);
  assert.equal(mock.summary.cache[0].weighted_hit_ratio, 2/7);
  for (const file of ['blind.html', 'keep-private-key.json', 'report.json', 'progress.jsonl', 'design.json']) {
    const content = readFileSync(join(output, file), 'utf8');
    assert.equal(content.includes(token), false); assert.equal(content.includes(SENTINEL), false);
  }
  await assert.rejects(() => main(['--upstream', process.env.WHALELIFE_ROOT, '--out', dir(t), '--paid', 'no', '--budget-cny', '1']));
});
