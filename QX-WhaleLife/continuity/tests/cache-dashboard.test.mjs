import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cacheMetrics, installPrivateCache} from '../cache.mjs';
import {openCacheDashboard, cacheLimits} from '../cache-dashboard.mjs';
import {installRequestAudit} from '../../native-runtime/request-audit.mjs';
import {openContinuitySettings, QX_OWNER} from '../settings.mjs';

const provider = {model: 'deepseek-flash', base_url: 'https://api.deepseek.com', api_key: 'HIDDEN_KEY'};
const first = Date.parse('2026-12-15T08:35:00+08:00'), DAY = 86_400_000;
const sid = 'web_'+'7'.repeat(32), other = 'web_'+'4'.repeat(32);
const desktop = (turn, {prompt = 100, hit = 80, completion = 11, reasoning = 3, cost, more = {}, round = 1, cacheEnabled = true} = {}) => ({
  ...cacheMetrics({prompt_tokens: prompt, completion_tokens: completion, prompt_cache_hit_tokens: hit,
    prompt_cache_miss_tokens: prompt-hit, completion_tokens_details: {reasoning_tokens: reasoning},
    ...cost}, {provider, startMs: 0, firstMs: 10, endMs: 110, at: first}), stage: 'provider-usage', turn, round, ok: true, cacheEnabled, ...more});
const meta = {activity: 'desktop', sessionId: sid, modelKey: 'a'.repeat(64), pluginSet: 'c'.repeat(64),
  publicModel: provider.model, requestBudget: 1000, compression: false};
const hidden = /HIDDEN|PRIVATE|web_|api\.deepseek|[0-9a-f]{64}/u;
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const clock = {value: first, now: () => clock.value};
  const dash = openCacheDashboard(db, QX_OWNER, clock);
  return {db, dash, clock};
}
const done = (turn, total_ms = 160) => ({stage: 'private-turn', turn, total_ms, ok: true});

test('multiple tool rounds are one turn; no retries, cross-session fallback or raw identities', t => {
  const {dash, db} = fixture(t);
  assert.equal(dash.view().summary.requests, 0);
  assert.equal(dash.view().summary.cache_hit_ratio, null);
  assert.equal(dash.view().summary.prompt_tokens, null);
  assert.equal(dash.record(desktop(1), {...meta, sessionId: 'PRIVATE'}), false);
  assert.equal(dash.record(desktop(1), {...meta, activity: 'qq-group'}), false);
  assert.equal(dash.record({...desktop(1), api_key: 'HIDDEN'}, meta), true);
  assert.equal(dash.record(desktop(1), meta), false);
  assert.equal(dash.record(desktop(2), {...meta, sessionId: other}), true);
  assert.equal(dash.record(desktop(1, {round: 2, prompt: 200, hit: 20}), meta), true);
  assert.equal(dash.finish(done(1)), true);
  assert.equal(dash.finish(done(1, 9001)), false);
  const turn = dash.view({period: 'turn', nativeSessionId: sid});
  assert.equal(turn.insights.heatmap.reduce((n, cell) => n + cell.requests, 0), 2);
  assert.equal(turn.summary.requests, 2); assert.equal(turn.summary.turn_ms, 160);
  assert.equal(turn.summary.cache_hit_ratio, 100/300);
  assert.equal(turn.summary.context_tokens, 200);
  assert.equal(turn.summary.prompt_tokens, 300);
  assert.equal(turn.summary.completion_tokens, 22);
  assert.equal(turn.summary.reasoning_tokens, 6);
  assert.equal(turn.summary.ttft_ms, 10); assert.equal(turn.summary.generated_tokens_per_second, 100);
  assert.equal(turn.rows[0].ratio_drop, true);
  assert.equal(turn.rows[0].model_changed, false);
  assert.equal(turn.rows[0].model, 'deepseek-flash');
  assert.ok(Math.abs(turn.summary.reference_cost.saved.min-100*.98/1e6)<1e-14);
  const otherView = dash.view({period: 'session', nativeSessionId: other});
  assert.equal(otherView.summary.requests, 1);
  assert.equal(otherView.rows[0].turn_ms, null);
  assert.equal(otherView.rows[0].model_changed, null);
  assert.equal(otherView.sessions.length, 1);
  assert.equal(dash.view({period: 'turn', nativeSessionId: 'web_'+'c'.repeat(32)}).summary.requests, 0);
  assert.equal(dash.view({period: 'today', nativeSessionId: other}).summary.requests, 3);
  assert.equal(dash.view({period: 'session', session: turn.selectedSession}).summary.requests, 2);
  assert.doesNotMatch(JSON.stringify(dash.view()), hidden);
  const dbText = db.prepare('SELECT data FROM qx_cache_metrics').all();
  assert.doesNotMatch(JSON.stringify(dbText), hidden);
  assert.throws(() => dash.view({period: 'bad'}));
  assert.throws(() => dash.view({session: sid}));
  assert.throws(() => dash.view({nativeSessionId: sid, session: turn.selectedSession}));
  assert.throws(() => dash.view({model: 'PRIVATE'}));
});

test('desktop request-model state is scoped and ordered by successful dispatch, including across a restart', t => {
  const {dash, db, clock} = fixture(t);
  const empty = {requestedModel: null, responseModel: null, responseBasis: 'host-metadata-unavailable'};
  const read = (d = dash, session = sid) => d.view({period: 'today', nativeSessionId: session}).modelState;
  const observe = (d, turn, seq, model, {sessionId = sid, ok = true, turnOk = true, attempts = 1} = {}) => {
    const key = (model === 'deepseek-v4-pro' ? 'b' : 'a').repeat(64);
    assert.ok(d.record(desktop(turn, {more: {seq, ok, responseModel: 'PRIVATE_untrusted_response'}}), {
      ...meta, sessionId, wire: {attempts}, modelKey: key, publicModel: model,
    }));
    if (turnOk !== null)assert.ok(d.finish({...done(turn), ok: turnOk}));
  };
  assert.deepEqual(read(), empty);
  // No attempt means no proven outbound call, even if the older metrics say it succeeded.
  assert.ok(dash.record(desktop(10), meta));
  assert.ok(dash.finish(done(10)));
  assert.deepEqual(read(), empty);
  observe(dash, 2, 2, 'deepseek-v4-pro');
  observe(dash, 1, 1, 'deepseek-flash'); // older dispatch finishes after the newer one
  observe(dash, 3, 3, 'deepseek-flash', {ok: false, turnOk: false});
  observe(dash, 4, 4, 'deepseek-flash', {turnOk: false}); // provider returned; host did not finish the turn
  observe(dash, 5, 5, 'deepseek-flash', {turnOk: null});  // crash, no turn completion
  observe(dash, 6, 6, 'deepseek-flash', {attempts: 2});  // ambiguous network attribution
  observe(dash, 7, 7, 'deepseek-flash', {sessionId: other});
  assert.deepEqual(read(), {...empty, requestedModel: 'deepseek-v4-pro'});
  assert.deepEqual(read(dash, other), {...empty, requestedModel: 'deepseek-flash'});
  assert.deepEqual(read(dash, 'web_'+'0'.repeat(32)), empty);
  assert.deepEqual(dash.view({period: 'today'}).modelState, empty);
  const reopened = openCacheDashboard(db, QX_OWNER, clock);
  assert.deepEqual(read(reopened), {...empty, requestedModel: 'deepseek-v4-pro'});
  observe(reopened, 1, 1, 'deepseek-flash'); // sequence and clock may be equal across restart
  assert.deepEqual(read(), {...empty, requestedModel: 'deepseek-flash'});
  assert.deepEqual(reopened.modelIdentity(sid), {...empty, requestedModel: 'deepseek-flash', scope: 'last-completed-recorded-turn'});
  assert.equal(reopened.modelIdentity('web_'+'0'.repeat(32)), null);
  assert.equal(reopened.modelIdentity('web_'+'7'.repeat(31)+'8'), null);
  assert.equal(reopened.modelIdentity('PRIVATE'), null);
  clock.value += 30*DAY;
  assert.deepEqual(read(), empty);
  assert.equal(reopened.modelIdentity(sid), null);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT data FROM qx_cache_metrics').all()), hidden);
});

test('report and estimate are partitioned by basis and currency; unknown is not zero', t => {
  const {dash} = fixture(t);
  dash.record(desktop(1, {cost: {currency: 'USD', cost: 1}}), meta);
  dash.record(desktop(2, {cost: {currency: 'CNY', input_cost: 2, output_cost: 3, cost: 5}}), meta);
  dash.record(desktop(3, {prompt: 0, hit: 0, reasoning: 12}), meta);
  dash.record({...desktop(4), ...cacheMetrics({prompt_tokens: 200, prompt_cache_miss_tokens: 95, completion_tokens: 8})}, meta);
  dash.record({...desktop(5), ...cacheMetrics({prompt_tokens: 800, completion_tokens: 4,
    prompt_cache_hit_tokens: 2, prompt_cache_miss_tokens: 100}, {provider, at: first})}, meta);
  dash.record({...desktop(6), ok: false, ...cacheMetrics()}, meta);
  const {rows, summary:s} = dash.view();
  assert.equal(rows[0].cache_hit_ratio, null);
  assert.equal(rows[0].reported_cost, null);
  assert.equal(rows[0].reference_cost, null);
  assert.equal(rows[1].cache_basis, 'inconsistent');
  assert.equal(rows[1].reference_cost.saved, null);
  assert.equal(rows[2].cache_basis, 'derived-hit');
  assert.equal(rows[3].reasoning_tokens, null);
  assert.equal(rows[3].prompt_cache_hit_tokens, 0);
  assert.equal(rows[3].cache_hit_ratio, null);
  assert.equal(s.cache_derived, 1); assert.equal(s.cache_requests, 4);
  assert.equal(s.prompt_tokens, 1200); assert.equal(s.cache_input_tokens, 400);
  assert.equal(s.cache_hit_ratio, 265/400); assert.equal(s.failures, 1);
  assert.equal(s.coverage.prompt_tokens, 5); assert.equal(s.coverage.reasoning_tokens, 2);
  assert.equal(s.reference_cost.saved, null);
  assert.equal(s.reference_cost.requests, 4);
  assert.equal(s.reported_cost.length, 2);
  assert.deepEqual(s.reported_cost.find(x => x.currency === 'USD'), {currency: 'USD', input: null, output: null, total: 1, requests: 1});
  assert.deepEqual(s.reported_cost.find(x => x.currency === 'CNY'), {currency: 'CNY', input: 2, output: 3, total: 5, requests: 1});
});

test('period boundaries use fixed UTC+8 days; grouping and filtered breakdowns cannot escape the domain', t => {
  const {db, dash, clock} = fixture(t);
  const otherDash = openCacheDashboard(db, 'other-owner', clock);
  const now = Date.parse('2026-12-15T00:00:00+08:00');
  const before = [30*DAY, 29*DAY, 6*DAY+1, 6*DAY, 1, 0];
  for (const [i, gap] of before.entries()) {
    clock.value = now-gap;
    dash.record(desktop(i+1, {cacheEnabled: i%2 === 0}), {...meta, publicModel: i%2 === 0 ? null : provider.model,
      modelKey: (i%2 === 0 ? 'e' : 'f').repeat(64), pluginSet: (i<4 ? '7' : '2').repeat(64), compression: i === 2});
  }
  assert.equal(otherDash.view().summary.requests, 0);
  assert.equal(dash.view().summary.requests, 1);
  assert.equal(dash.view({period: '7d'}).summary.requests, 3);
  const month = dash.view({period: '30d'});
  assert.equal(month.summary.requests, 5);
  assert.equal(month.byModel.length, 2); assert.equal(month.byOptimization.length, 2);
  assert.equal(month.byPlugins.length, 2); assert.equal(month.byCompression.length, 2);
  assert.equal(month.bySwitch[0].label, '切换后');
  assert.equal(dash.view({period: '30d', model: provider.model}).summary.requests, 3);
  const foreign = dash.view({period: '30d', activity: 'qq-dm'});
  assert.equal(foreign.summary.requests, 0); assert.deepEqual(foreign.sessions, []);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM qx_cache_metrics').get().n, 5);
});

test('policy revisions and limits cap only optional material, never infer actual cost or grow the model window', t => {
  const {dash} = fixture(t);
  const initial = dash.policy();
  assert.equal(initial.mode, 'balanced');
  const saving = dash.updatePolicy({revision: 0, mode: 'saving'});
  assert.equal(saving.revision, 1);
  assert.equal(saving.recallCount, 1);
  assert.throws(() => dash.updatePolicy({revision: 0, mode: 'quality'}), /刷新/);
  assert.throws(() => dash.updatePolicy({...saving, mode: 'custom', quoteChars: -1}));
  assert.throws(() => dash.updatePolicy({...saving, mode: 'custom', tools: 'all'}));
  assert.throws(() => dash.updatePolicy({...saving, mode: 'quality', api_key: 'NO'}));
  const custom = dash.updatePolicy({...saving, mode: 'custom', contextTokens: 2048, quoteChars: 0, backgroundPerDay: 0});
  const limited = cacheLimits(custom, {requestBudget: 1120, usedTokens: 1070});
  assert.equal(limited.contextTokens, 1120); assert.equal(limited.quoteChars, 0);
  assert.equal(limited.compressionDue, true); assert.equal(limited.recallCount, 0);
  assert.equal(cacheLimits(saving, {requestBudget: null}).recallCount, 0);
  assert.equal(cacheLimits(saving, {requestBudget: 200000}).contextTokens, saving.contextTokens);
  assert.equal(dash.view().policy.revision, 2);
});

test('durable shared cap: no double reservation across handles, credentials or unreported failures; owner scopes independent', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-usage-'));
  const init = new DatabaseSync(join(dir, 'qx-memory.sqlite')); init.close();
  const a = openContinuitySettings(dir), b = openContinuitySettings(dir);
  t.after(() => {a.close(); b.close(); rmSync(dir, {recursive: true, force: true});});
  const clock = {value: first, now: () => clock.value};
  const A = openCacheDashboard(a.db, QX_OWNER, clock), B = openCacheDashboard(b.db, QX_OWNER, clock);
  const options = {activity: 'memory', currency: 'CNY', maxCalls: 2, maxCost: .05, session: 'PRIVATE_daily'};
  const x = A.budget(options), y = B.budget({...options, activity: 'world'});
  const ticket = x.reserve({maxCost: .04});
  assert.ok(ticket);
  assert.equal(y.reserve({maxCost: .02}), null);
  assert.equal(B.budget({...options, currency: 'USD'}).reserve({maxCost: .01}), null);
  assert.equal(y.settle(ticket, {ok: true, provider, usage: {currency: 'CNY', cost: 0}}), false);
  assert.equal(B.budget(options).settle(ticket, {ok: true, provider, usage: {currency: 'CNY', cost: .01, completion_tokens: 12}, totalMs: 550}), true);
  assert.equal(x.settle(ticket, {ok: true}), false);
  const two = y.reserve({maxCost: .04});
  assert.ok(two);
  assert.equal(x.reserve({maxCost: .001}), null);
  assert.equal(y.settle(two, {ok: false}), true);
  assert.equal(A.view().budget[0].charged_or_held, .05);
  assert.equal(A.view().byActivity.length, 2);
  assert.equal(A.recentMemoryRequests().some(r => r.kind === 'review' && r.total_ms === 550), true);
  assert.doesNotMatch(JSON.stringify(A.recentMemoryRequests()), hidden);
  assert.equal(A.view({activity: 'memory'}).rows[0].total_ms, 550);
  assert.equal(A.view({activity: 'memory'}).rows[0].reported_cost.total, .01);
  assert.doesNotMatch(JSON.stringify(A.view()), hidden);
  clock.value += DAY;
  const pending = x.reserve({maxCost: .05});
  assert.ok(pending); assert.equal(B.view().budget[0].pending, 1);
  assert.equal(y.reserve({maxCost: .0001}), null);
  assert.equal(x.settle(pending, {ok: true, usage: {currency: 'CNY', cost: .06}}), true);
  assert.equal(y.reserve({maxCost: .001}), null);
  clock.value += DAY;
  A.updatePolicy({...A.policy(), mode: 'custom', backgroundPerDay: 0});
  assert.equal(x.reserve({maxCost: .01}), null);
});

test('transaction failure rolls reservation settlement back without a fake usage row', t => {
  const {dash, db} = fixture(t);
  const b = dash.budget({activity: 'world', session: 'fixture', currency: 'CNY', maxCost: 1, maxCalls: 2});
  const ticket = b.reserve({maxCost: .1});
  db.exec("CREATE TRIGGER fail_metric BEFORE INSERT ON qx_cache_metrics BEGIN SELECT RAISE(ABORT,'injected'); END;");
  assert.throws(() => b.settle(ticket, {ok: true, usage: {currency: 'CNY', cost: .001}}), /injected/);
  assert.equal(dash.view().budget[0].pending, 1);
  assert.equal(dash.view().summary.requests, 0);
  db.exec('DROP TRIGGER fail_metric');
  assert.equal(b.settle(ticket, {ok: false}), true);
  assert.equal(dash.view().budget[0].charged_or_held, .1);
});

test('actual wrapped POST shape: per-message change, plugin/definition drift, model switch, quiet strict scopes and no marker leakage', async t => {
  const {dash, db} = fixture(t);
  const original = globalThis.fetch, rows = [];
  globalThis.fetch = async() => new Response('{}');
  let count = 0, history = true, telemetry = true, change = false, names = ['HIDDEN_plugin'];
  const llm = {async chat(req) {
    count++;
    await fetch('http://127.0.0.1/PRIVATE', {method: 'POST', body: JSON.stringify({messages: req.messages, tools: req.tools})});
    req.onProtocolDelta?.({reasoning_content: 'HIDDEN_reasoning'});
    req.onProtocolDelta?.({content: 'PRIVATE_answer'});
    return {usage: {prompt_tokens: 100, prompt_cache_hit_tokens: count === 1 ? 95 : 10, completion_tokens: 12,
      completion_tokens_details: {reasoning_tokens: 2}, key: 'HIDDEN_secret'}};
  }};
  const order = {};
  const sessions = {services: {memory: {async sessionMeta() {return {}; }}, llm, toolOrder: order}, identities: new Map(),
    async runChat(id, req, ...rest) {
      this.identities.set(id, {persona_id: 'qx'});
      try {return await llm.chat(req, order);} finally {this.identities.delete(id);}
    }};
  const publish = x => {rows.push(x); if (x.stage === 'private-turn')dash.finish(x);};
  const restore = installRequestAudit(llm, publish, {wire: true, dashboard: dash, activePlugins: () => names});
  const detach = installPrivateCache({llm, sessions, toolOrder: order}, {
    enabled: () => true, cacheEnabled: () => true, publish, contextPolicy: () => ({history_enabled: history}),
    prepare(req, turn) {turn.telemetryAllowed = telemetry; turn.handoff = {changed: change}; return req;}
  });
  t.after(() => {detach(); restore(); globalThis.fetch = original;});
  const route = {channel: 'web', account: 'local', peer: sid, persona: 'qx', origin: {channel: 'web', platform: '控制台', plugin: 'core'}};
  const req = {messages: [{role: 'system', content: 'HIDDEN_Persona'.repeat(30)}, {role: 'user', content: 'HIDDEN_B'}],
    tools: [{type: 'function', function: {name: 'PRIVATE_tool'}}], provider};
  const send = () => sessions.runChat(sid, req, () => {}, new AbortController().signal, null, null, route);
  await send();
  req.messages.push({role: 'user', content: 'HIDDEN_C'});
  await send();
  const next = dash.view().rows[0];
  assert.equal(next.first_changed_message, 3); assert.equal(next.change_kind, 'append'); assert.equal(next.ratio_drop, true);
  assert.ok(next.common_prefix_bytes>256); assert.ok(next.local_token_estimate>0);
  const sent = dash.contextView(sid).turns[0].requests[0];
  assert.equal(sent.wireInputEstimate, next.local_token_estimate);
  assert.equal(sent.usage.prompt_tokens, 100);
  assert.equal(next.reasoning_tokens, 2);
  assert.ok(next.diagnoses.some(x => x.includes('无法证实')));
  change = true; names = ['HIDDEN_extra']; req.tools[0].function.name = 'HIDDEN_other'; req.messages[1].content = 'HIDDEN_D';
  await send();
  const changed = dash.view().rows[0];
  assert.equal(changed.first_changed_message, 2); assert.equal(changed.tools_changed, true);
  assert.equal(changed.plugins_changed, true); assert.equal(changed.compression, true);
  req.provider = {...provider, model: 'PRIVATE_alt'};
  await send();
  assert.equal(dash.view().rows[0].model_changed, true);
  assert.equal(dash.view().rows[0].common_prefix_bytes, null);
  assert.ok(dash.view().rows[0].turn_ms !== null);
  await llm.chat(req); history = false; await send(); history = true; telemetry = false; await send();
  assert.equal(dash.view().summary.requests, 4); assert.equal(count, 7);
  assert.doesNotMatch(JSON.stringify([rows, dash.view()]), hidden);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT data FROM qx_cache_metrics').all()), hidden);
});

test('reply details survive restart outside the latest eight and never substitute another turn', t => {
  const {db, dash, clock} = fixture(t);
  for (let i = 1; i <= 11; i++) {
    const marker = {...meta, assistantId: 'PRIVATE_'+i, compression: i === 1};
    dash.record(desktop(i, {prompt: 100+i}), marker);
    if (i === 1)dash.record(desktop(i, {round: 2, prompt: 150}), marker);
    dash.finish({...done(i), rounds: i === 1 ? 2 : 1});
  }
  const next = openCacheDashboard(db, QX_OWNER, clock);
  assert.equal(next.contextView(sid).turns.length, 8);
  const selected = next.contextView(sid, 'PRIVATE_1');
  assert.equal(selected.turns.length, 1);
  assert.equal(selected.turns[0].totals.prompt_tokens, 251);
  assert.equal(selected.turns[0].requests[0].compression, true);
  assert.doesNotMatch(JSON.stringify(selected), hidden);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT data FROM qx_cache_metrics').all()), /PRIVATE_/);
  assert.deepEqual(next.contextView(other, 'PRIVATE_1').turns, []);
  assert.deepEqual(next.contextView(sid, 'missing').turns, []);
  clock.value += 31*DAY;
  assert.deepEqual(next.contextView(sid, 'PRIVATE_1').turns, []);
});

test('context inspection projects only safe counts, and observes rather than invents missing rounds', t => {
  const {dash, db} = fixture(t);
  const keys = ['system', 'pluginReference', 'history', 'longTermMemory', 'summary', 'input', 'toolMessages', 'toolDefinitions', 'hostTime', 'unattributed'];
  const tokens = Object.fromEntries(keys.map((key, i) => [key, i]));
  const context = {version: 1, tokens: {...tokens, private: 'HIDDEN_TEXT'}, images: 0, messageCount: 4, toolCount: 2, body: 'PRIVATE_PROMPT'};
  assert.equal(dash.record(desktop(1, {round: 1, prompt: 90, hit: 40, cost: {cost: 0, cost_currency: 'CNY'}}),
    {...meta, context, wire: {attempts: 1}}), true);
  assert.equal(dash.record(desktop(1, {round: 2, prompt: 110, hit: 80}),
    {...meta, context: {...context, messageCount: -1}, wire: {attempts: 2, images: 0, local_token_estimate: 400}}), true);
  assert.equal(dash.finish({...done(1), rounds: 3}), true);
  const snapshot = dash.contextView(sid), [turn] = snapshot.turns;
  assert.equal(turn.knownComplete, false);
  assert.equal(turn.possibleRetries, true);
  assert.equal(turn.declared, 3);
  assert.deepEqual(turn.totals, {prompt_tokens: 200, completion_tokens: 22, prompt_cache_hit_tokens: 120, prompt_cache_miss_tokens: 80});
  assert.deepEqual(turn.requests[0].context, {version: 1, tokens, images: 0, messageCount: 4, toolCount: 2});
  assert.equal(turn.requests[0].reportedCost.total, 0);
  assert.equal(turn.requests[0].responseModel, null);
  assert.equal(turn.requests[1].context, null);
  assert.equal(turn.requests[1].wireInputEstimate, null, 'multiple POSTs cannot be paired with one receipt');
  assert.equal(turn.requests[0].wireInputEstimate, null, 'no recorded wire estimate is not zero');
  assert.equal(turn.requests[1].reportedCost, null);
  assert.deepEqual(dash.contextView(other), {turns: [], partial: false});
  assert.doesNotMatch(JSON.stringify(snapshot), hidden);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT data FROM qx_cache_metrics').all()), hidden);
});

test('finished private turn keeps normalized memory evidence, exposes anonymous export and survives restart', t => {
  const {dash, db, clock} = fixture(t);
  const context = {version: 1, tokens: {system: 1, pluginReference: 0, history: 2, longTermMemory: 3, summary: 0, input: 1, toolMessages: 0, toolDefinitions: 0, hostTime: 0, unattributed: 0}, images: 0, messageCount: 4, toolCount: 2};
  assert.equal(dash.record(desktop(1, {round: 1}), {...meta, context, wire: {attempts: 1}}), true);
  const evidence = {
    turn: {receivedAt: first, hostTime: first, pluginTime: first, channel: 'web', sessionId: sid},
    admission: {outcome: 'admitted'},
    formation: {entered: true, pending: 1, taskId: 'PRIVATE_TASK'},
    candidates: {selected: 3, budgetTrimmed: 1, targetCovered: false},
    writes: {failed: 1},
    tools: [{name: 'bookmark_list', ok: false, status: 'failed'}],
    recall: {timedOut: true, rawArchiveExists: false, hits: 0, injected: 0, sources: ['memory.lexical', 'PRIVATE_SOURCE'],
      semanticStatus: 'timeout', rerankStatus: 'failed'},
    request: {sent: true, completed: false, relatedMaterialDelivered: false},
  };
  assert.equal(dash.finish({...done(1), rounds: 1, evidence}), true);
  assert.equal(dash.finish({...done(1), evidence}), false);
  const read = d => d.contextView(sid, null, {qxVersion: '0.13.10', hostSha: '5bd86346aeaa93957298c38fc0720bf7f2de3afb'});
  let snapshot = read(dash), [turn] = snapshot.turns;
  assert.ok(turn.diagnostics);
  const {evidence:e, diagnosis, anonymous:a, correlationId} = turn.diagnostics;
  assert.match(correlationId, /^[a-f0-9]{8}$/u);
  assert.equal(e.message.sessionId, null);
  assert.equal(e.formation.taskId, null);
  assert.deepEqual(e.recall.sources, ['memory.lexical']);
  for (const code of ['memory-write-failed', 'recall-timeout', 'semantic-timeout', 'rerank-failed', 'raw-archive-missing',
    'target-not-covered', 'budget-trimmed', 'tool-failed', 'model-request-incomplete', 'related-material-not-in-request'])
    assert.ok(diagnosis.findings.some(f => f.code === code), code);
  assert.equal(a.schema, 'qx.anonymous-diagnostics.v1');
  assert.equal(a.versions.qx, '0.13.10');
  assert.equal(a.versions.whaleLife, '5bd86346aeaa93957298c38fc0720bf7f2de3afb');
  assert.equal(a.turn.correlationId, correlationId);
  assert.equal(a.turn.channelType, 'web');
  assert.equal(a.memory.stages.writes, 'failed');
  assert.equal(a.memory.candidates.budgetTrimmed, 1);
  assert.equal(a.request.toolDefinitionCount, 2);
  assert.equal(a.request.messageCount, 4);
  assert.equal(a.timings.turnMs, 160);
  assert.equal(a.tools[0].status, 'failed');
  const exported = JSON.stringify(a);
  assert.doesNotMatch(exported, new RegExp(sid+'|PRIVATE_TASK|PRIVATE_SOURCE'));
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT data FROM qx_cache_metrics').all()), /PRIVATE_|web_/);
  clock.value += 1000;
  const reopened = openCacheDashboard(db, QX_OWNER, clock);
  snapshot = read(reopened);
  assert.equal(snapshot.turns[0].diagnostics.correlationId, correlationId);
  assert.equal(snapshot.turns[0].diagnostics.anonymous.findings.some(f => f.code === 'recall-timeout'), true);
  assert.equal(reopened.contextView(other).turns.length, 0);
});

test('insights separates uncovered input from misses, including zero misses and conflicting reports', t => {
  const { dash } = fixture(t);
  const missing = cacheMetrics({ prompt_tokens: 100 });
  dash.record({ ...desktop(1), ...missing }, meta);
  const view = () => dash.view({ period: 'today' }).insights;
  assert.equal(view().totals.cacheHitRatio, null);
  assert.deepEqual(view().tokenBreakdown.map(x => [x.key, x.tokens]), [['cacheUnknown', 100]]);
  dash.record(desktop(2, { hit: 100 }), meta);
  assert.equal(view().totals.cacheHitRatio, 1);
  assert(!view().tokenBreakdown.some(x => x.key === 'cacheMiss'));
  dash.record(desktop(3, { hit: 60 }), meta);
  dash.record({ ...desktop(4), ...cacheMetrics({
    prompt_tokens: 20, prompt_cache_hit_tokens: 18, prompt_cache_miss_tokens: 3,
  }) }, meta);
  const { totals, tokenBreakdown } = view();
  assert.equal(totals.cacheHitRatio, 0.8);
  assert.equal(totals.cacheCoveredRequests, 2);
  assert.equal(totals.cacheUnknownTokens, 120);
  assert.deepEqual(tokenBreakdown.slice(0, 3).map(x => x.tokens), [160, 40, 120]);
  assert.equal(tokenBreakdown.reduce((n, x) => n + x.tokens, 0), totals.totalTokens);
});

test('insights prices each request once and separates currencies and sources in hourly and daily charts', t => {
  const { dash } = fixture(t);
  const estimate = (min, max = min) => ({
    basis: 'published-estimate', currency: 'CNY', price_date: '2026-12-15',
    period: 'off_peak', total: { min, max },
  });
  dash.record(desktop(1, { cost: { currency: 'USD', cost: 1 } }), meta);
  dash.record({ ...desktop(2), reference_cost: estimate(2) }, meta);
  const view = () => dash.view({ period: 'today', pageSize: 1 }).insights;
  const { totals, daily, hourly } = view();
  assert.equal(totals.costCoveredRequests, 2);
  for (const bucket of [daily[0], hourly[8]]) {
    assert.equal(bucket.cost, null);
    assert.equal(bucket.costBasis, null);
    assert.deepEqual(bucket.costs, [
      { currency: 'USD', basis: 'reported', min: 1, max: 1, requests: 1 },
      { currency: 'CNY', basis: 'reference', min: 2, max: 2, requests: 1 },
    ]);
    assert.deepEqual(bucket.costs, totals.costs);
  }
  dash.record(desktop(3, { cost: { currency: 'CNY', cost: 0 } }), meta);
  dash.record({ ...desktop(4), reference_cost: estimate(1, 3) }, meta);
  dash.record({ ...desktop(5), reference_cost: null }, meta);
  const mixed = view().totals;
  assert.equal(mixed.costCoveredRequests, 4);
  assert.deepEqual(mixed.costs.find(x => x.basis === 'reference'),
    { currency: 'CNY', basis: 'reference', min: 3, max: 5, requests: 2 });
  assert(mixed.costs.some(x => x.currency === 'CNY' && x.basis === 'reported' && x.max === 0));
  const week = dash.view({ period: '7d' }).insights;
  assert.deepEqual(week.daily.at(-1).costs, mixed.costs);
  assert.deepEqual(week.daily[0].costs, []);
});

test('insights keeps known durations without inventing generation speed or borrowing filtered rounds', t => {
  const { dash } = fixture(t);
  const more = { total_ms: 100, ttft_ms: null, first_visible_ms: null, generated_tokens_per_second: null };
  dash.record(desktop(1, { more }), meta);
  dash.finish(done(1, 150));
  dash.record(desktop(2, { more }), meta);
  const { totals, timingBreakdown } = dash.view().insights;
  assert.equal(totals.totalMs, 250);
  assert.equal(totals.avgTps, null);
  assert.deepEqual(timingBreakdown.map(x => [x.key, x.ms]), [['unsplit', 200], ['overhead', 50]]);

  dash.record(desktop(3, { more }), meta);
  assert(dash.record(desktop(3, { more, round: 2 }), { ...meta, publicModel: null, modelKey: 'e'.repeat(64) }));
  dash.finish({ ...done(3, 500), rounds: 2 });
  const filtered = dash.view({ model: dash.view().rows[0].model }).insights;
  assert.equal(filtered.totals.totalMs, 100);
  assert.equal(filtered.timingBreakdown.length, 1);
  assert.equal(filtered.timingBreakdown[0].key, 'unsplit');
  assert.equal(dash.view().insights.totals.totalMs, 750);
});

test('insights does not attribute unknown output to replies or omit inputs without context', t => {
  const { dash } = fixture(t);
  const context = {
    version: 1, images: 0, messageCount: 1, toolCount: 0,
    tokens: { system: 60, pluginReference: 0, history: 0, longTermMemory: 0, summary: 0,
      input: 0, toolMessages: 0, toolDefinitions: 0, hostTime: 0, unattributed: 5 },
  };
  dash.record(desktop(1, { completion: 10, more: { reasoning_tokens: null } }), { ...meta, context });
  const rich = dash.view().insights;
  assert.equal(rich.tokenSliceSum, 75);
  assert.equal(rich.totals.totalTokens, 110);
  assert(rich.tokenBreakdown.some(x => x.key === 'unattributed' && x.tokens === 5));
  dash.record(desktop(2, { completion: 10, more: { reasoning_tokens: null } }), meta);
  const mixed = dash.view({ page: 99, pageSize: 1 }).insights;
  assert.equal(mixed.tokenBreakdownBasis, 'usage-only');
  assert.equal(mixed.tokenSliceSum, 220);
  assert.equal(mixed.pagination.page, 2);
  assert.deepEqual(mixed.tokenBreakdown.map(x => [x.key, x.tokens]),
    [['cacheHit', 160], ['cacheMiss', 40], ['outputUnknown', 20]]);
});

test('insights aggregates daily series, 30-day heatmap, token/timing breakdowns, and paginated request rows', t => {
  const { dash, clock } = fixture(t);
  const richMeta = {
    ...meta,
    wire: { attempts: 1, messageCount: 6, toolCount: 11, serializedBytes: 14000, local_token_estimate: 3200 },
    context: {
      version: 1,
      tokens: {
        system: 400, pluginReference: 300, history: 1200, longTermMemory: 250,
        summary: 100, input: 150, toolMessages: 200, toolDefinitions: 1800,
        hostTime: 50, unattributed: 0,
      },
      images: 0, messageCount: 6, toolCount: 11,
    },
  };
  for (let i = 1; i <= 5; i++) {
    clock.value = first + i * 3_600_000;
    const ev = desktop(i, {
      prompt: 2000 + i * 100,
      hit: 1500,
      completion: 240,
      reasoning: 80,
      more: { ttft_ms: 420, total_ms: 1920, generated_tokens_per_second: 160 },
    });
    assert.equal(dash.record(ev, richMeta), true);
    assert.equal(dash.finish({ stage: 'private-turn', turn: i, ok: true, total_ms: 2300, rounds: 1 }), true);
  }
  const page1 = dash.view({ period: '7d', page: 1, pageSize: 2 });
  const page3 = dash.view({ period: '7d', page: 3, pageSize: 2 });
  assert.equal(page1.insights.totals.requests, 5);
  assert.equal(page1.insights.totals.turns, 5);
  assert.equal(page1.insights.totals.sessions, 1);
  assert.equal(page1.insights.totals.toolRequests, 5);
  assert.equal(page1.insights.daily.length, 7);
  assert.equal(page1.insights.heatmap.length, 30);
  assert.equal(page1.insights.tokenBreakdownBasis, 'context+usage');
  assert.ok(page1.insights.tokenBreakdown.some(item => item.key === 'toolDefinitions' && item.tokens === 9000));
  assert.ok(page1.insights.tokenBreakdown.some(item => item.key === 'reasoning' && item.tokens === 400));
  assert.ok(page1.insights.timingBreakdown.some(item => item.key === 'waiting' && item.ms === 2100));
  assert.ok(page1.insights.timingBreakdown.some(item => item.key === 'overhead' && item.ms === 1900));
  assert.equal(page1.insights.pagination.page, 1);
  assert.equal(page1.insights.pagination.totalPages, 3);
  assert.equal(page1.insights.pagination.items.length, 2);
  assert.equal(page3.insights.pagination.items.length, 1);
});
