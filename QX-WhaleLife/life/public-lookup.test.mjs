import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPublicLookup} from './public-lookup.mjs';

const videoId = 'BV1xx411c7mD';
const metadata = {action: 'biliMetadata', videoId};
const search = {action: 'biliSearch', query: '合成纸鸢'};
const reply = url => Response.json({code: 0, data: url.pathname.endsWith('/view') ?
  {title: '合成测试', bvid: videoId, desc: '合成简介'} : {result: [{bvid: videoId, title: '公开测试'}]}});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'qx-public-lookup-'));
  const file = join(root, 'pref.sqlite');
  const state = {now: Date.parse('2026-12-15T23:59:30+08:00'), calls: [], reply};
  const handles = [];
  const open = () => {
    const db = new DatabaseSync(file), api = openPublicLookup(db, {now: () => state.now, transport: (url, opts) => {
      state.calls.push({url, opts});
      return state.reply(url, opts);
    }});
    const row = {api, close() {if (db.isOpen) {api.close(); db.close();}}};
    handles.push(row); return row;
  };
  t.after(() => {for (const row of handles)row.close(); rmSync(root, {recursive: true, force: true});});
  return {open, state, file};
}
test('公开查询只接受手动字段，默认关闭；一次授权与长期授权独立，重启后不重复审批', async t => {
  const {open, state, file} = fixture(t);
  const a = open();
  assert.deepEqual(a.api.status(), {enabled: false, dailyLimit: 20, usedToday: 0, revision: 0});
  assert.equal((await a.api.lookup(search)).reason, 'not-authorized');
  assert.equal((await a.api.lookup({...search, confirmPublic: 'true'})).reason, 'not-authorized');
  assert.equal(state.calls.length, 0);
  assert.ok((await a.api.lookup({...search, confirmPublic: true})).ok);
  assert.equal(a.api.status().enabled, false);
  assert.equal((await a.api.lookup(search)).reason, 'not-authorized');
  a.api.configure({enabled: true, dailyLimit: 4, revision: 0});
  assert.ok((await a.api.lookup(metadata)).ok);
  a.close();
  const b = open();
  assert.deepEqual(b.api.status(), {enabled: true, dailyLimit: 4, usedToday: 2, revision: 1});
  const r = await b.api.lookup(search);
  assert.equal(r.results[0].watched, false);
  for (const {url, opts} of state.calls) {
    assert.equal(url.origin, 'https://api.bilibili.com');
    assert.equal(opts.method, 'GET'); assert.equal(opts.credentials, 'omit'); assert.equal(opts.redirect, 'error');
    assert.deepEqual(opts.headers, {Accept: 'application/json'});
    assert.ok(!opts.body);
  }
  b.close();
  assert.equal(readFileSync(file).includes(Buffer.from(search.query)), false);
  assert.equal(readFileSync(file).includes(Buffer.from(videoId)), false);
});
test('先扣预算再访问；错误计次，跨窗口和改授权不可冲掉次数；上海午夜换日且回拨不重置', async t => {
  const {open, state} = fixture(t);
  const a = open(), b = open();
  a.api.configure({enabled: true, dailyLimit: 2, revision: 0});
  assert.throws(() => b.api.configure({enabled: false, dailyLimit: 5, revision: 0}), /stale/);
  for (const limit of [0, -2, '8', 1.1, 201])assert.throws(() => a.api.configure({enabled: true, dailyLimit: limit, revision: 1}));
  state.reply = async() => {assert.ok(a.api.status().usedToday >= 1); return new Response('', {status: 503});};
  const all = await Promise.all([a.api.lookup(search), b.api.lookup(metadata), a.api.lookup(search)]);
  assert.equal(all.filter(x => x.reason === 'provider-unavailable').length, 2);
  assert.equal(all.filter(x => x.reason === 'budget-exhausted').length, 1);
  assert.equal(state.calls.length, 2);
  a.api.configure({enabled: false, dailyLimit: 2, revision: 1});
  assert.equal((await a.api.lookup({...metadata, confirmPublic: true})).reason, 'budget-exhausted');
  state.now += 60000;
  assert.equal(a.api.status().usedToday, 0);
  await a.api.lookup({...metadata, confirmPublic: true});
  assert.equal(b.api.status().usedToday, 1);
  state.now -= 60000;
  assert.equal(a.api.status().usedToday, 1);
});
test('撤销使进行中的响应失效，不能把授权更新前的结果显示给用户', async t => {
  const {open, state} = fixture(t);
  const a = open(), b = open();
  let release;
  state.reply = url => new Promise(resolve => {release = () => resolve(reply(url));});
  a.api.configure({enabled: true, dailyLimit: 20, revision: 0});
  const call = a.api.lookup(metadata);
  const sig = state.calls[0].opts.signal;
  assert.equal(sig.aborted, false);
  a.api.configure({enabled: false, dailyLimit: 20, revision: 1});
  assert.equal(sig.aborted, true);
  release();
  assert.deepEqual(await call, {ok: false, reason: 'revoked'});
  b.api.configure({enabled: true, dailyLimit: 20, revision: 2});
  const other = a.api.lookup(search);
  b.api.configure({enabled: false, dailyLimit: 20, revision: 3});
  release();
  assert.deepEqual(await other, {ok: false, reason: 'revoked'});
  assert.equal(a.api.status().usedToday, 2);
  assert.equal((await a.api.lookup(search)).reason, 'not-authorized');
});
test('无效输入、取消或非公开动作不发请求、不占预算', async t => {
  const {open, state} = fixture(t);
  const a = open(); a.api.configure({enabled: true, dailyLimit: 5, revision: 0});
  await assert.rejects(a.api.lookup({action: 'submit', query: '不会交给工程后端'}));
  await assert.rejects(a.api.lookup({...metadata, videoId: 'https://example.invalid'}));
  await assert.rejects(a.api.lookup({...search, query: '\n'}));
  assert.equal((await a.api.lookup(search, {signal: AbortSignal.abort()})).reason, 'cancelled');
  assert.equal(a.api.status().usedToday, 0); assert.equal(state.calls.length, 0);
});

test('实际连接路由拒绝群聊、错会话和其他人格，授权后无二次弹窗且不触发 DSH', async t => {
  const {deployManagedLife} = await import('../native-runtime/plugin-deploy.mjs');
  const {fileURLToPath, pathToFileURL} = await import('node:url');
  const {Readable} = await import('node:stream');
  const temp = mkdtempSync(join(tmpdir(), 'qx-public-host-'));
  const cleanup = [], controller = new AbortController();
  const nativeFetch = globalThis.fetch;
  t.after(async() => {
    controller.abort();
    for (const release of cleanup.reverse())await release();
    globalThis.fetch = nativeFetch;
    rmSync(temp, {recursive: true, force: true});
  });
  let calls = 0;
  globalThis.fetch = async url => {calls++; return reply(url);};
  const project = fileURLToPath(new URL('../', import.meta.url));
  const host = join(temp, 'host');
  await (await deployManagedLife(host, project, 'public-lookup')).commit();
  const {mountPlanner} = await import(pathToFileURL(join(host, 'plugins', 'qx-life', 'planner-native.ts')));
  const routes = new Map();
  let session = 'group-123', persona = 'qx', nextSession;
  const cottageReads = [];
  mountPlanner({
    signal: controller.signal, effect: fn => cleanup.push(fn()),
    web: {api: (key, handler) => routes.set(key, handler), page: () => {}},
    models: {list: () => [], connection: () => ({id: 'local', type: 'chat', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:3001/v1'})},
    llm: {chat: async() => {session = 'web_'+'8'.repeat(32); return {text: '{"actions":[{"kind":"rest-local","title":"休息","delayMinutes":15}]}'};}},
    sessions: {current: async() => {const id = session; if (nextSession) {session = nextSession; nextSession = null;}return id;}, currentPersona: async() => persona}
  }, {subscribe: () => () => {}, state: () => 'available', recentEvents: () => [],
    roomSnapshot: () => ({now: Date.now(), timeZone: 'Asia/Shanghai', state: 'available', nextAt: null, due: false})},
    () => ({bili: true, revision: 0}), worldId => {cottageReads.push(worldId); return {worldId: worldId ?? null};});
  const post = async(payload, route = 'connections') => {
    const req = Readable.from([Buffer.from(JSON.stringify({session, ...payload}))]);
    req.headers = {'content-type': 'application/json'};
    let status, body;
    const wired = routes.get('/plugins/qx-life/'+route);
    await wired(req, {writeHead(code) {status = code;}, end(text) {body = JSON.parse(text);}}, {signal: controller.signal});
    return {status, body};
  };
  const enable = {action: 'biliConfigure', enabled: true, dailyLimit: 1, revision: 0};
  assert.equal((await post(enable)).status, 403);
  assert.equal((await post({action: 'read'})).status, 403);
  assert.equal((await post({action: 'startRunner'})).status, 403);
  assert.equal((await post({action: 'read'}, 'planner')).status, 403);
  assert.equal((await post({}, 'room-snapshot')).status, 403);
  session = 'web_'+'1'.repeat(32);
  persona = 'other';
  assert.equal((await post(enable)).status, 403);
  persona = 'qx';
  const room = await post({}, 'room-snapshot');
  assert.equal(room.status, 200);
  assert.deepEqual(Object.keys(room.body).sort(), ['cottage', 'due', 'nextAt', 'now', 'state', 'timeZone']);
  assert.deepEqual(room.body.cottage, {worldId: null});
  assert.equal((await post({worldId: 'bad-id'}, 'room-snapshot')).status, 400);
  const worldId = 'a'.repeat(64);
  assert.deepEqual((await post({worldId}, 'room-snapshot')).body.cottage, {worldId});
  assert.deepEqual(cottageReads, [undefined, worldId]);
  assert.equal((await post({...enable, session: 'web_'+'c'.repeat(32)})).status, 409);
  assert.equal((await post(search)).status, 403);
  assert.equal((await post(enable)).status, 200);
  session = 'web_'+'2'.repeat(32);
  assert.ok((await post({action: 'biliGrant'})).body.result.enabled);
  assert.equal((await post(search)).body.result.ok, true);
  assert.equal((await post(search)).body.result.reason, 'budget-exhausted');
  assert.equal((await post({action: 'read'})).body.result.runner, 'off');
  assert.equal((await post({...enable, enabled: false, revision: 1})).status, 200);
  assert.equal((await post(search)).status, 403);
  assert.equal(calls, 1);
  const owner = session;
  nextSession = 'web_'+'7'.repeat(32);
  assert.equal((await post({action: 'startRunner', confirmRunner: true})).status, 409);
  session = owner;
  assert.equal((await post({action: 'read'})).body.result.runner, 'off');
  assert.equal((await post({action: 'configure', enabled: true, rev: 0, automatic: false, model: 'local', confirmLocal: true}, 'planner')).status, 200);
  assert.equal((await post({action: 'run', kind: 'plan'}, 'planner')).status, 409);
  session = owner;
  const receipt = (await post({action: 'read'}, 'planner')).body.proposals[0];
  assert.equal(receipt.status, 'uncertain');
  assert.equal(receipt.proposal, null);
});
