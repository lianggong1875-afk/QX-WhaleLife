import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {cacheMetrics, createPrefixMeter, installPrivateCache, stableRequest} from '../cache.mjs';
import {currentPrivateDispatch, currentPrivateTurn, noteTurnEvidence} from '../turn-scope.mjs';
import {installRequestAudit} from '../../native-runtime/request-audit.mjs';

const provider = {base_url: 'https://api.deepseek.com/v1', model: 'deepseek-flash'};
const costs = {provider, at: new Date('2026-12-15T08:57:00+08:00')};
const usage = {prompt_tokens: 2000, prompt_cache_hit_tokens: 1500, prompt_cache_miss_tokens: 500, completion_tokens: 101};
const tool = name => ({type: 'function', function: {name, parameters: {type: 'object', properties: {b: {type: 'number'}, a: {type: 'string'}}, required: ['b', 'a']}}});
const m = (role, content) => ({role, content});
const messages = [m('system', '我是千星。'), m('system', '主干时间：下午三点'), m('user', '前一条'), m('assistant', '原话\r\n原样。'), m('user', '下一句')];

test('provider counts, authenticated reported currency, and first delta vs first visible time stay distinct', () => {
  const result = cacheMetrics({...usage, prompt_tokens_details: {cached_tokens: 1500},
    input_cost: 0.03, output_cost: 0.02, cost: 0.05, currency: 'USD', unsafe: 'PRIVATE'},
    {...costs, startMs: 100, firstMs: 200, firstVisibleMs: 450, endMs: 1200});
  assert.equal(result.ttft_ms, 100); assert.equal(result.first_visible_ms, 350);
  assert.equal(result.total_ms, 1100); assert.equal(result.generated_tokens_per_second, 100);
  assert.equal(result.effective_tokens_per_second, 101000/1100);
  assert.equal(result.cache_hit_ratio, .75); assert.equal(result.cache_basis, 'reported');
  assert.deepEqual(result.reported_cost, {basis: 'provider-reported', currency: 'USD', input: .03, output: .02, total: .05});
  assert.deepEqual(result.reference_cost.input, {min: 530/1e6, max: 530/1e6});
  assert.equal(result.reference_cost.output.min, 404/1e6);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|deepseek|https:/u);
});

test('unknown values and malformed partitions are never counted as zero cache or bill', () => {
  const blank = cacheMetrics(undefined);
  for (const item of ['prompt_tokens', 'completion_tokens', 'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens', 'cache_hit_ratio',
    'ttft_ms', 'generated_tokens_per_second', 'reported_cost', 'reference_cost', 'total_ms'])assert.equal(blank[item], null, item);
  for (const patch of [{prompt_cache_miss_tokens: 100}, {prompt_cache_hit_tokens: 1.1},
    {prompt_tokens_details: {cached_tokens: 2}}, {prompt_cache_hit_tokens: -1}, {prompt_cache_miss_tokens: null}]) {
    const r = cacheMetrics({...usage, ...patch}, costs);
    assert.equal(r.cache_basis, 'inconsistent'); assert.equal(r.cache_hit_ratio, null);
    assert.equal(r.prompt_cache_hit_tokens, null); assert.equal(r.prompt_cache_miss_tokens, null);
    assert.equal(r.reference_cost.input.min, 40/1e6); assert.equal(r.reference_cost.input.max, 2000/1e6);
  }
  const r = cacheMetrics({prompt_tokens: 1000, prompt_tokens_details: {cached_tokens: 0}});
  assert.equal(r.cache_basis, 'derived-miss'); assert.equal(r.prompt_cache_miss_tokens, 1000); assert.equal(r.cache_hit_ratio, 0);
  assert.equal(cacheMetrics({prompt_tokens: 1000, prompt_cache_miss_tokens: 0}).cache_hit_ratio, 1);
  assert.equal(cacheMetrics({prompt_tokens: 0, prompt_cache_miss_tokens: 0}).cache_hit_ratio, null);
  for (const u of [{cost: 1}, {cost: 1, currency: 'SECRET'}, {cost: 1, currency: 'CNY', cost_currency: 'USD'},
    {input_cost: .01, output_cost: .03, cost: 100, currency: 'CNY'}])assert.equal(cacheMetrics(u).reported_cost, null);
});

test('price references require official endpoint and model; weekday uncertainty is an interval not a bill', () => {
  for (const p of [{base_url: 'https://api.deepseek.com.example'}, {base_url: 'https://user:password@api.deepseek.com/'},
    {base_url: 'http://127.0.0.1:5000'}, {base_url: 'https://api.deepseek.com/v1/proxy'}, {model: 'alt'}, {protocol: 'custom'}]) {
    assert.equal(cacheMetrics(usage, {provider: {...provider, ...p}}).reference_cost, null);
  }
  const at = Date.parse('2026-12-15T09:00:00+08:00');
  const r = cacheMetrics(usage, {provider: {...provider, model: 'deepseek-v4-pro'}, at});
  assert.equal(r.reported_cost, null); assert.equal(r.reference_cost.period, 'peak_or_holiday');
  assert.equal(r.reference_cost.input.max, 2*(1500*.15+500*4.5)/1e6);
  assert.equal(r.reference_cost.output.min, 101*13.5/1e6);
  assert.equal(cacheMetrics(usage, {provider, at: at+3*3600000}).reference_cost.period, 'off_peak');
  assert.equal(cacheMetrics(usage, {provider, at: at+4*86400000}).reference_cost.period, 'off_peak');
});

test('C2 canonicalizes known function declarations without changing raw text, required arrays or registrations', () => {
  const a = {messages, tools: [tool('z'), tool('a')]};
  const b = structuredClone(a); b.tools.reverse();
  b.tools[1].function.parameters.properties = {a: {type: 'string'}, b: {type: 'number'}};
  assert.equal(stableRequest(a, {mode: 'C1'}), a);
  assert.equal(JSON.stringify(stableRequest(a)), JSON.stringify(stableRequest(b)));
  assert.deepEqual(stableRequest(a).tools[0].function.parameters.required, ['b', 'a']);
  assert.deepEqual(stableRequest(a, {preserveToolOrder: true}).tools.map(t => t.function.name), ['z', 'a']);
  assert.equal(a.tools[0].function.name, 'z');
  assert.equal(stableRequest(a).messages[3].content, '原话\r\n原样。');
  const strict = tool('ordered'); strict.function.strict = true;
  assert.equal(stableRequest({messages, tools: [strict]}).tools[0], strict);
});

test('C3 only moves an assembler-owned system frame and C4 intersects, never invents tools', () => {
  const r = {messages, tools: [tool('x'), tool('y')]};
  const opts = {tailIndex: 1, allowedTools: ['x', 'unknown']};
  const three = stableRequest(r, {...opts, mode: 'C3'});
  assert.equal(three.tools.length, 2);
  assert.deepEqual(three.messages, [messages[0], messages[2], messages[3], messages[1], messages[4]]);
  assert.deepEqual(stableRequest(r, {mode: 'C3'}).messages, messages);
  assert.deepEqual(stableRequest(r, {mode: 'C3', tailIndex: 2}).messages, messages);
  const c4 = stableRequest(r, {mode: 'C4', ...opts});
  assert.deepEqual(c4.tools.map(t => t.function.name), ['x']);
  assert.deepEqual(stableRequest({...r, tool_choice: 'required'}, {mode: 'C4', ...opts}).tools, r.tools);
  assert.deepEqual(r.messages, messages);
});

test('tool chains, opaque arguments, forced choices and provider-specific metadata are never split', () => {
  const seq = [...messages.slice(0, 4), {role: 'assistant', content: '', reasoning_content: 'must-retain',
    tool_calls: [{id: 'call', type: 'function', function: {name: 'old', arguments: '{  "b":2,"a": 4 }'}}]},
    {role: 'tool', tool_call_id: 'call', content: 'ok'}, messages.at(-1)];
  for (const input of [seq, [...messages.slice(0, -1), m('latest_reminder', 'metadata'), messages.at(-1)],
    [...messages.slice(0, -1), m('user', [{type: 'image_url', image_url: {url: 'PRIVATE'}}])]]) {
    const tools = [tool('old')];
    const output = stableRequest({messages: input, tools}, {mode: 'C4', tailIndex: 1, allowedTools: []});
    assert.deepEqual(output.messages, input); assert.deepEqual(output.tools, tools);
  }
  const vendor = {messages, tools: [tool('z'), {type: 'custom', name: 'x'}, tool('a')]};
  assert.equal(stableRequest(vendor).tools, vendor.tools);
});

test('prefix observation uses recent same-scope input, not a cross-room global comparison or token guess', () => {
  const meter = createPrefixMeter();
  const body = JSON.stringify({messages: [m('system', 'PREFIX'.repeat(100)), m('user', 'PRIVATE')]});
  assert.equal(meter(body, 'one').common_prefix_bytes, null);
  assert.equal(meter(body, 'two').common_prefix_bytes, null);
  const match = meter(body, 'one');
  assert.equal(match.common_prefix_bytes, match.prefix_bytes);
  const partial = meter(body.replace('PRIVATE', 'NEXT'), 'one');
  assert.ok(partial.common_prefix_bytes >= 512 && partial.common_prefix_bytes<match.prefix_bytes);
  assert.equal(meter(body, undefined).common_prefix_bytes, null);
  assert.equal(meter('x'.repeat(1024*1024+1), 'two').compared, false);
  assert.equal(meter(body, 'two').compared, false);
  assert.doesNotMatch(JSON.stringify(match), /one|PRIVATE|PREFIX/u);
});

const id = 'web_'+'a'.repeat(32);
const origin = {channel: 'web', platform: '控制台', plugin: 'core'};
const route = {channel: 'web', account: 'local', peer: id, persona: 'qx', origin};
function fixture(extra = {}, messagesFor = text => [m('user', text)]) {
  const saved = [], meta = {}, toolOrder = {}, controller = new AbortController();
  const llm = {async chat(req) {
    saved.push({req, dispatch: currentPrivateDispatch()});
    await sleep(1);
    return {text: 'ok', toolCalls: []};
  }};
  const sessions = {services: {memory: {async sessionMeta() {return meta;}}, llm, toolOrder}, identities: new Map(),
    config: {memory: {}}, async modelLimit() {return {tokens: 4000};}, replyCapacity() {return {input: 3488};},
    async runChat(session, text, chunk, signal, onContext, expected, incoming) {
      this.identities.set(session, {persona_id: incoming.persona});
      try {
        await this.modelLimit(provider);
        return await llm.chat({messages: messagesFor(text), provider, signal, tools: [tool('b'), tool('a')]}, toolOrder);
      } finally {this.identities.delete(session);}
    }
  };
  const runtime = {llm, sessions, toolOrder};
  const options = {enabled: () => true, cacheEnabled: () => true, contextPolicy: () => ({history_enabled: true}), ...extra};
  const invoke = (r = route, text = 'hello', transient = false) => sessions.runChat(r.peer, text, () => {}, controller.signal, undefined, undefined, r, transient, {}, undefined, undefined, undefined);
  return {saved, invoke, sessions, meta, llm, controller, runtime, install: () => installPrivateCache(runtime, options)};
}

test('post-admission finish receipts are attached before the single turn event is published', async t => {
  const order = [], published = [];
  const f = fixture({
    async finish(turn, {ok}) {
      assert.equal(ok, true);
      order.push('finish-start');
      await sleep(2);
      assert.equal(noteTurnEvidence({formation: {entered: true, pending: 2},
        writes: {failed: 1}, recall: {executed: true, hits: 3, injected: 1}}), true);
      order.push('finish-end');
    },
    publish: row => {
      published.push(row);
      if (row.stage === 'private-turn')order.push('publish');
    },
  });
  const restore = f.install(); t.after(restore);
  await f.invoke();
  assert.deepEqual(order, ['finish-start', 'finish-end', 'publish']);
  const receipt = published.find(row => row.stage === 'private-turn');
  assert.equal(receipt.evidence.formation.entered, true);
  assert.equal(receipt.evidence.formation.pending, 2);
  assert.equal(receipt.evidence.writes.failed, 1);
  assert.equal(receipt.evidence.recall.injected, 1);
  assert.equal(JSON.stringify(receipt).includes('formation'), false);
  assert.equal(JSON.stringify(receipt).includes('evidence'), false);
});

test('only native unbound core console input is admitted, preserving the model, cancel signal, permissions and tool order', async t => {
  const published = [];
  const f = fixture({
    async prepare(req, turn) {
      assert.equal(currentPrivateTurn(), turn);
      assert.equal(turn.requestBudget, 3488); assert.equal(turn.referenceAllowed, true);
      return {...req, provider: {}, signal: null, tools: [], messages: [...req.messages, m('user', 'ref')]};
    },
    publish: row => published.push(row),
  });
  const restore = f.install(); t.after(restore);
  await f.invoke();
  assert.equal(f.saved.length, 1);
  const {req, dispatch} = f.saved[0];
  assert.equal(req.provider, provider); assert.equal(req.signal, f.controller.signal);
  assert.deepEqual(req.tools.map(t => t.function.name), ['b', 'a']);
  assert.equal(req.messages[1].content, 'ref'); assert.equal(dispatch.round, 1);
  assert.equal(published[0].rounds, 1);
  assert.doesNotMatch(JSON.stringify(published), /web_|hello/);
  assert.equal(currentPrivateTurn(), undefined);
  assert.throws(f.install, /Unsupported/);
  const rejected = [{channel: 'plugin'}, {origin: {...origin, plugin: 'another'}}, {origin: {...origin, channel: 'qq'}}, {account: 'other'}, {sender: 'friend'}, {channel: 'qq', persona: 'other'}];
  for (const patch of rejected)await assert.rejects(f.invoke({...route, ...patch}), /私人交流/);
  await assert.rejects(f.invoke(route, 'secret', true), /私人交流/);
  f.meta.channel_bindings = {qq: {}}; await assert.rejects(f.invoke(), /私人交流/);
  assert.equal(f.saved.length, 1);
  restore(); await f.invoke({...route, channel: 'bridge'});
  assert.equal(f.saved.length, 2); assert.equal(f.saved[1].dispatch, undefined);
});

test('no opt-in, non-web target, and other-persona console do not inherit enrichment', async t => {
  let active = false;
  const f = fixture({enabled: () => active, prepare() {throw Error('not permitted');}});
  t.after(f.install());
  await f.invoke({...route, channel: 'plugin'});
  active = true;
  await f.invoke({...route, channel: 'qq', peer: 'room_A'});
  await f.invoke({...route, persona: 'other'});
  await f.llm.chat({messages, provider});
  assert.equal(f.saved.length, 4);
  assert.ok(f.saved.every(entry => !entry.dispatch));
});

test('passes the original persona frame without appending application instructions', async t => {
  const head = m('system', '原人格'), input = m('user', '当前内容');
  const messages = [head, input];
  const f = fixture({enabled: () => false, observe: () => true, contextPolicy: () => ({history_enabled: false})}, () => messages);
  t.after(f.install());
  await f.invoke();
  await f.invoke();
  for (const item of f.saved) {
    assert.equal(item.req.provider, provider);
    assert.equal(item.req.messages[0], head);
    assert.equal(item.req.messages[1], input);
    assert.deepEqual(item.req.tools.map(t => t.function.name), ['b', 'a']);
  }
  assert.equal(head.content, '原人格');
  await f.invoke({...route, channel: 'qq', peer: 'some_group'});
  await f.invoke({...route, channel: 'plugin'});
  await f.invoke({...route, persona: 'other'});
  await f.invoke(route, '临时工程任务', true);
  await f.llm.chat({messages, provider}, f.runtime.toolOrder);
  f.meta.channel_bindings = {qq: {}};
  await f.invoke();
  for (const item of f.saved.slice(2)) {
    assert.equal(item.req.messages, messages);
    assert.equal(item.dispatch, undefined);
  }
});

test('a failing privacy projection cannot fall back to the unfiltered transcript', async t => {
  const f = fixture({decorateSession() {throw Error('PRIVATE_STORAGE');}});
  t.after(f.install());
  await assert.rejects(f.invoke(), /授权/u);
  assert.equal(f.saved.length, 0);
});

test('concurrency and indirect LLM calls stay isolated; late observers cannot borrow a previous admission', async t => {
  let late;
  const f = fixture({async prepare(req, turn) {
    await f.llm.chat({messages: [m('user', 'plugin')], provider});
    assert.equal(turn.sessionId, currentPrivateTurn().sessionId);
    late = sleep(25).then(() => currentPrivateTurn());
    return req;
  }});
  t.after(f.install());
  await Promise.all([f.invoke(route, 'A'), f.invoke({...route, peer: 'web_'+'b'.repeat(32)}, 'B')]);
  assert.equal(f.saved.filter(r => r.dispatch).length, 2);
  assert.ok(f.saved.filter(r => r.req.messages[0].content === 'plugin').every(r => !r.dispatch));
  const scoped = f.saved.filter(r => r.dispatch).map(r => r.dispatch.sessionId[4]+r.req.messages[0].content).sort();
  assert.deepEqual(scoped, ['aA', 'bB']);
  assert.equal(await late, undefined);
});

test('a binding change or a revoked opt-in during async preparation aborts before dispatch, without retries', async t => {
  let active = true, rebinding = true;
  const f = fixture({enabled: () => active, async prepare(req) {
    await sleep(1);
    if (rebinding)f.meta.channel_bindings = {group: {}};
    else active = false;
    return req;
  }});
  t.after(f.install());
  await assert.rejects(f.invoke(), /私人交流/);
  f.meta.channel_bindings = {}; rebinding = false;
  await assert.rejects(f.invoke(), /授权/);
  assert.equal(f.saved.length, 0);
});

test('handoff and sample validation after final awaited check reject stale, asynchronous or unreadable references', async t => {
  let live = true, mode = 'ok', ready = false, checks = 0, sampleChecks = 0, sample = true;
  const f = fixture({async prepare(req, turn) {
    ready = true;
    turn.handoff = {valid() {
      checks++;
      if (mode === 'fail')throw Error('PRIVATE_STORAGE');
      return mode === 'async' ? Promise.resolve(true) : live;
    }};
    turn.referenceValid = () => {sampleChecks++; return sample;};
    return req;
  }});
  f.sessions.services.memory.sessionMeta = async() => {
    if (ready) {await sleep(1); live = mode !== 'revoke'; sample = mode !== 'sample'; ready = false;}
    return f.meta;
  };
  t.after(f.install());
  await f.invoke();
  for (mode of ['revoke', 'fail', 'async', 'sample'])await assert.rejects(f.invoke(), /授权/);
  assert.equal(checks, 5); assert.equal(sampleChecks, 2);
  assert.equal(f.saved.length, 1);
});

test('audit never consumes a response twice or invents success for interrupted requests', async t => {
  let attempts = 0, interrupted = false, received = [], events = [];
  const rows = [], originalFetch = globalThis.fetch;
  globalThis.fetch = async() => new Response('{}');
  const f = fixture({publish: row => events.push(row)});
  f.llm.chat = async function(req) {
    ++attempts;
    await fetch('http://127.0.0.1/private', {method: 'POST', body: JSON.stringify({messages: req.messages, tools: req.tools})});
    req.onProtocolDelta?.({role: 'assistant', content: ''});
    req.onProtocolDelta?.({reasoning_content: 'PRIVATE_REASONING'});
    req.onProtocolDelta?.({content: 'PRIVATE_TEXT'});
    if (interrupted)throw Error('PRIVATE_ERROR');
    return {usage: {...usage, currency: 'CNY', cost: .02, leak: 'PRIVATE_USAGE'}};
  };
  const restore = installRequestAudit(f.llm, row => rows.push(row), {wire: true});
  const detach = f.install(); t.after(() => {detach(); restore(); globalThis.fetch = originalFetch;});
  await f.invoke(); await f.invoke();
  const wire = rows.filter(r => r.stage === 'provider-http-json');
  assert.equal(wire.length, 2); assert.equal(wire[0].compared, false); assert.equal(wire[1].compared, true);
  const one = rows.find(r => r.stage === 'provider-usage');
  assert.equal(one.cache_hit_ratio, .75); assert.equal(one.first_delta_kind, 'reasoning');
  assert.ok(one.ttft_ms !== null && one.first_visible_ms >= one.ttft_ms);
  assert.equal(one.turn, 1); assert.equal(one.reported_cost.total, .02);
  interrupted = true;
  await assert.rejects(f.invoke(), /PRIVATE_ERROR/);
  assert.equal(rows.at(-1).ok, false); assert.equal(rows.at(-1).prompt_tokens, null);
  assert.equal(attempts, 3);
  const turns = () => events.filter(r => r.stage === 'private-turn');
  assert.deepEqual(turns()[2].evidence.request, {sent: true, completed: false});
  assert.deepEqual(turns()[1].evidence.request, {sent: true, completed: true});
  assert.deepEqual(turns()[0].evidence.request, {sent: true, completed: true});
  interrupted = false;
  await f.llm.chat({provider, messages, onProtocolDelta: delta => received.push(delta)});
  assert.equal(rows.at(-1).turn, undefined);
  assert.equal(turns().length, 3);
  assert.equal(received.length, 3);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|https:|web_|deepseek|127\.0\.0\.1|hello/u);
});

test('explicit offline receipt reconciliation refuses dry runs, mixed rounds, invented splits and partial billing', async() => {
  const {reconcile} = await import('../cache-reconcile.mjs');
  const rows = Array.from({length: 5}, (_, i) => ({arm: 'B'+(i+1), step: 'reply',
    sent_at: new Date(1000*i).toISOString(), timing_basis: 'provider-sse-local-clock', metrics: usage}));
  const report = {schema: 'qx.study.v1', suite: 'B', basis: 'live-sse-synthetic-input', attempts: 5, planned_attempts: 5, rows};
  const receipt = {schema: 'qx.study-receipt.v1', matched_exclusive_run: true, currency: 'CNY', first_sent_at: rows[0].sent_at,
    last_sent_at: rows.at(-1).sent_at, requests: 5, prompt_tokens: 10000, completion_tokens: 505,
    input: '0.00001', output: '0.00002', total: '0.00003'};
  assert.equal(reconcile(report, receipt).provider_authenticated, false);
  assert.equal(reconcile(report, {...receipt, input: null, output: null}).input, null);
  for (const patch of [{extra: 'SECRET'}, {total: '0.0000301'}, {input: null}, {prompt_tokens: 9999}, {matched_exclusive_run: false},
    {last_sent_at: rows[1].sent_at}, {currency: 'SECRET'}, {requests: 4}])assert.throws(() => reconcile(report, {...receipt, ...patch}));
  for (const patch of [{basis: 'offline-wire-plan'}, {attempts: 4}, {rows: rows.slice(1)}, {rows: [rows[0], ...rows.slice(0, 3), rows[4]]}])
    assert.throws(() => reconcile({...report, ...patch}, receipt));
});
