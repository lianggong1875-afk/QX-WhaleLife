import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {createLocalPlanner} from './index.mjs';
import {createPlannerScheduler} from './scheduler.mjs';

const clock = Date.UTC(2026, 11, 15, 9);
const plan = JSON.stringify({actions: [{kind: 'review-receipts', title: '回顾已有收据', delayMinutes: 20}]});
const run = (p, changes = {}) => p.run({scope: 'private-room', kind: 'plan', windowKey: 'd-2026-12-15', ...changes});
const enable = (p, scope = 'private-room') => p.settings(scope, {enabled: true, rev: p.settings(scope).rev});

test('default disabled, scoped revision check, and enabled but unavailable is not a lost receipt', async t => {
  const p = createLocalPlanner(':memory:', {now: () => clock});
  t.after(() => p.close());
  assert.deepEqual(await run(p), {status: 'disabled'});
  assert.throws(() => p.settings('private-room', {enabled: true, rev: 1}), {code: 'conflict'});
  assert.deepEqual(enable(p), {enabled: true, rev: 1});
  assert.deepEqual(await run(p), {status: 'unconfigured'});
  assert.deepEqual(p.list('private-room'), []);
  assert.deepEqual(p.settings('other-room'), {enabled: false, rev: 0});
  assert.deepEqual(await run(p, {scope: 'group space'}).catch(e => e.code), 'bad-input');
});

test('loopback model drafts, review receipt CAS, and no raw title, URL or scope in model data', async t => {
  const packets = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/planner') {res.writeHead(404).end(); return;}
    const chunks = []; for await(const b of req)chunks.push(b);
    const parsed = JSON.parse(Buffer.concat(chunks));
    packets.push(parsed);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({answer: plan}));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:'+server.address().port+'/planner';
  let scopeReceived;
  const p = createLocalPlanner(':memory:', {now: () => clock, invoke: async({scope, signal, ...request}) => {
    scopeReceived = scope;
    return (await (await fetch(url, {
      method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(request), signal,
    })).json()).answer;
  }});
  t.after(() => p.close());
  enable(p);
  const row = await run(p, {evidence: [{id: 'receipt-secret-x', kind: 'owner-completed', at: clock-123, title: 'Raw user title https://example.invalid/secret'}]});
  assert.equal(row.status, 'proposed');
  assert.deepEqual(row.proposal, {type: 'local-plan-draft', actions: JSON.parse(plan).actions});
  assert.equal(scopeReceived, 'private-room');
  assert.equal(packets.length, 1);
  assert.equal(packets[0].maxOutputTokens, 8192);
  assert.doesNotMatch(JSON.stringify(packets[0]), /receipt-secret-x|private-room|Raw user title|example\.invalid/u);
  assert.deepEqual(JSON.parse(packets[0].input).receipts, [{id: 'r1', kind: 'owner-completed', time: new Date(clock-123).toISOString()}]);
  assert.deepEqual(await run(p), row);
  assert.equal(packets.length, 1);
  assert.throws(() => p.review('other-room', {id: row.id, revision: row.revision, action: 'accept'}), {code: 'conflict'});
  assert.deepEqual(p.list('other-room'), []);
  const reviewed = p.review('private-room', {id: row.id, revision: row.revision, action: 'accept'});
  assert.equal(reviewed.status, 'accepted');
  assert.equal(reviewed.proposal.type, 'local-plan-draft');
  assert.throws(() => p.review('private-room', {id: row.id, revision: row.revision, action: 'reject'}), {code: 'conflict'});
});

test('diary cannot cite planned or nonexistent experience; arbitrary output never becomes an action', async t => {
  let calls = 0;
  let supplied = '{"receiptIds":["never-seen"],"reflection":"我帮你约好了。"}';
  const p = createLocalPlanner(':memory:', {now: () => clock, dailyCalls: 5, monthlyCalls: 8, invoke: () => {
    calls++; return supplied;
  }});
  t.after(() => p.close());
  enable(p);
  const scheduleOnly = [{id: 'p01', kind: 'owner-scheduled', at: clock}];
  assert.deepEqual(await run(p, {kind: 'diary', evidence: scheduleOnly}), {status: 'no-evidence'});
  assert.equal(calls, 0);
  const observed = {id: 'p02', kind: 'became-missed', at: clock-1};
  const result = await run(p, {kind: 'diary', evidence: [...scheduleOnly, observed]});
  assert.equal(result.status, 'invalid');
  assert.equal(result.proposal, null);
  supplied = '{"receiptIds":["r1"],"reflection":"我可以在以后回顾安排。"}';
  const cited = await run(p, {kind: 'diary', windowKey: 'another', evidence: [...scheduleOnly, observed]});
  assert.equal(cited.status, 'proposed');
  assert.deepEqual(cited.proposal, {type: 'diary-review-draft', receipts: [observed], modelReflection: '我可以在以后回顾安排。'});
  supplied = JSON.stringify({actions: [{kind: 'rest-local', title: '以后休息', delayMinutes: 5, exec: 'malicious-command'}]});
  assert.equal((await run(p, {windowKey: 'unknown-field'})).status, 'invalid');
  assert.doesNotMatch(JSON.stringify(p.list('private-room')), /malicious-command/u);
});

test('global reservation budget covers all scopes, do not retry timed out calls', async t => {
  const p = createLocalPlanner(':memory:', {
    timeoutMs: 50, dailyCalls: 1, monthlyCalls: 2, now: () => clock,
    invoke: () => new Promise(() => {}),
  });
  t.after(() => p.close());
  enable(p); enable(p, 'second');
  const first = run(p);
  assert.deepEqual(await run(p, {scope: 'second'}), {status: 'busy'});
  const finished = await first;
  assert.equal(finished.status, 'uncertain');
  assert.equal((await run(p)).status, 'uncertain');
  assert.deepEqual(await run(p, {scope: 'second'}), {status: 'budget'});
  assert.deepEqual(p.list('second'), []);
});

test('disabling during provider call suppresses the draft and consumes that attempt', async t => {
  let entered;
  const started = new Promise(ok => entered = ok);
  let providerSignal;
  const p = createLocalPlanner(':memory:', {now: () => clock, dailyCalls: 1, invoke: ({signal}) => {
    providerSignal = signal; entered();
    return new Promise(() => {});
  }});
  t.after(() => p.close());
  enable(p);
  const first = run(p); await started;
  p.settings('private-room', {enabled: false, rev: 1});
  assert.equal(providerSignal.aborted, true);
  assert.equal((await first).status, 'discarded');
  enable(p);
  assert.deepEqual(await run(p, {windowKey: 'new-window'}), {status: 'budget'});
});

test('a changed model binding cancels the previous revision before the queued provider invocation', async t => {
  let calls = 0;
  const p = createLocalPlanner(':memory:', {now: () => clock, invoke: () => {calls++; return plan;}});
  t.after(() => p.close());
  enable(p);
  const first = run(p);
  enable(p);
  assert.equal((await first).status, 'discarded');
  assert.equal(calls, 0);
  assert.equal((await run(p)).status, 'discarded');
});

test('rolling the clock back cannot replenish the budget; a new UTC day can', async t => {
  let at = clock;
  const p = createLocalPlanner(':memory:', {now: () => at, dailyCalls: 1, monthlyCalls: 2, invoke: () => plan});
  t.after(() => p.close());
  enable(p);
  assert.equal((await run(p)).status, 'proposed');
  at -= 86400_000;
  assert.deepEqual(await run(p, {windowKey: 'previous'}), {status: 'budget'});
  at = clock+86400_000;
  assert.equal((await run(p, {windowKey: 'tomorrow'})).status, 'proposed');
  at += 86400_000;
  assert.deepEqual(await run(p, {windowKey: 'day-three'}), {status: 'budget'});
});

test('process terminated after admission leaves an uncertain receipt and never retries', {timeout: 10_000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-planner-fixture-')), file = join(dir, 'planner.sqlite');
  const sourceUrl = new URL('./index.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import{createLocalPlanner}from ${JSON.stringify(sourceUrl)};
    const p=createLocalPlanner(process.argv[1],{now:()=>${clock},timeoutMs:2500,invoke:()=>{console.log('dispatched');return new Promise(()=>{});}});
    p.settings('private-room',{enabled:true,rev:0});
    await p.run({scope:'private-room',kind:'plan',windowKey:'d-2026-12-15'});
  `, file], {stdio: ['ignore', 'pipe', 'pipe']});
  const exit = once(child, 'close');
  void exit.catch(() => {});
  let p;
  t.after(async() => {
    try {
      if (child.exitCode === null && child.signalCode === null)child.kill();
      await exit;
    } finally {
      p?.close();
      await rm(dir, {recursive: true, force: true});
    }
  });
  assert.match(String((await once(child.stdout, 'data'))[0]), /dispatched/u);
  child.kill('SIGKILL');
  await exit;
  let raced = 0;
  p = createLocalPlanner(file, {now: () => clock+9500, invoke: () => {raced++; return plan;}});
  const before = p.list('private-room');
  assert.equal(before[0].status, 'uncertain');
  assert.equal((await run(p)).id, before[0].id);
  assert.equal(raced, 0);
  assert.doesNotMatch(String(await readFile(file)), /Raw user title/u);
});

test('MIT segmented wake adapter has no idle timers and rechecks a trusted time window', async t => {
  let at = clock, serial = 0, latest = null;
  const queued = new Map();
  const timers = {set(fn, ms) {const id = ++serial; queued.set(id, {fn, ms}); return id;}, clear(id) {queued.delete(id);}};
  let calls = 0;
  const planner = createLocalPlanner(':memory:', {now: () => at, invoke: () => {calls++; return plan;}});
  let scheduler;
  t.after(() => {scheduler?.close(); planner.close();});
  enable(planner);
  const results = [];
  scheduler = createPlannerScheduler(planner, {next: () => latest, now: () => at, timers, onResult: r => results.push(r)});
  assert.equal(queued.size, 0);
  latest = {scope: 'private-room', kind: 'plan', windowKey: 'auto', dueAt: at+600_000};
  scheduler.arm();
  assert.equal([...queued.values()][0].ms, 300_000);
  const fire = () => {
    const [id, item] = [...queued][0]; queued.delete(id);
    item.fn();
  };
  at += 300_000; fire();
  assert.equal(calls, 0);
  assert.equal([...queued.values()][0].ms, 300_000);
  at += 300_000; fire(); await nextTurn();
  assert.equal(calls, 1); assert.equal(results[0].status, 'proposed');
  assert.equal(queued.size, 0);
  scheduler.arm();
  assert.equal(queued.size, 0);
});
