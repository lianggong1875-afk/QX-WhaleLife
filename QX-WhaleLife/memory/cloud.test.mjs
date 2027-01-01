import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openCloudMemory, CLOUD_DEFAULTS} from './cloud.mjs';

// All inputs are fixtures. No environment key, production records or live endpoint.
const key = 'test-credential-greengate', scope = 'owner-home-a';
const other = 'never-sent-from-source';
const example = text => ({id: 'r-'+text, text, status: 'current', source: other});
const vector = (text, n = 4096) => {
  const values = Array(n).fill(0);
  values[text.includes('远足') ? 1 : text.includes('飞船') ? 2 : 0] = 1;
  return values;
};
function answer(data) {
  if (data.documents) return {results: data.documents.map((t, index) => ({
    index, document: {text: 'invented'}, relevance_score: t.includes('柚子') ? 0.96 : 0.33,
  }))};
  return {data: data.input.map((s, index) => ({index, embedding: vector(s, data.dimensions)})).reverse()};
}
function setup(t, initial = [example('柚子茶')]) {
  const dir = mkdtempSync(join(tmpdir(), 'qx-cloud-synthetic-'));
  const calls = [], instances = [], records = [...initial];
  const dbPath = join(dir, 'qx-semantic.sqlite');
  const send = async(url, options) => {
    calls.push({url, options});
    return Response.json(answer(JSON.parse(options.body)));
  };
  const open = (extra = {}) => {
    const m = openCloudMemory({scope, dir, readRecords: () => records, fetchImpl: send, ...extra});
    instances.push(m); return m;
  };
  t.after(() => {instances.forEach(x => x.close()); rmSync(dir, {recursive: true, force: true});});
  return {open, calls, send, records, dbPath};
}
const enabled = {enabled: true, rerank: true, apiKey: key};

test('structured provenance narrows rerank before any document leaves the authoritative snapshot', async t => {
  const claim = (id, text, subject, world = 'real', certainty = 'stated') => ({id, text, status: 'current',
    claim: {subject, world, certainty, evidenceIds: ['line-'+id]}});
  const {open, calls, records} = setup(t, [
    claim('dream', '柚子梦', 'owner', 'dream'), claim('third', '柚子转述', 'third-party'),
    claim('owner', '柚子茶', 'owner'), claim('third-twin', '柚子茶', 'third-party'),
    claim('guess', '柚子猜想', 'owner', 'real', 'uncertain'),
  ]);
  const cloud = open();
  cloud.configure({enabled: true, rerank: true, baseUrl: 'http://127.0.0.1:1/v1', dimensions: 2});
  await cloud.sync();
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].options.body).input.filter(t => t === '柚子茶').length, 1);
  const [owner, third, dream] = await Promise.all([
    cloud.search('柚子', {criteria: {subject: 'owner'}}),
    cloud.search('柚子', {criteria: {subject: 'third-party'}}),
    cloud.search('柚子', {criteria: {world: 'dream'}}),
  ]);
  assert.deepEqual(owner.map(r => r.id), ['owner']);
  assert.deepEqual(new Set(third.map(r => r.id)), new Set(['third', 'third-twin']));
  assert.deepEqual(dream.map(r => r.id), ['dream']);
  const reranks = calls.filter(x => x.url.endsWith('/rerank')).map(x => JSON.parse(x.options.body).documents);
  assert.deepEqual(reranks.map(x => [...x].sort()).sort((a, b) => a.join(' ').localeCompare(b.join(' '))),
    [['柚子茶'], ['柚子梦'], ['柚子转述', '柚子茶'].sort()].sort((a, b) => a.join(' ').localeCompare(b.join(' '))));
  records.find(r => r.id === 'owner').status = 'superseded';
  const before = calls.length;
  assert.deepEqual(await cloud.search('柚子', {criteria: {subject: 'owner'}}), []);
  assert.equal(calls.length, before, 'a ready but superseded vector cannot trigger an unrelated query or rerank');
});
test('real loopback HTTP: authorize once, 4096D batch, out-of-order embeddings, rerank, restart, no unrelated or stale data', async t => {
  const {open, records, dbPath} = setup(t, [example('远足步道'), example('柚子茶'), example('茉莉香'), example('柚子茶'),
    {...example('never-foreign'), scope: 'group-x'}, {...example('never-candidate'), status: 'candidate'},
    {...example('never-superseded'), status: 'superseded'}, {...example('never-expired'), expiresAt: '2000-01-01'},
    {...example('never-identity'), kind: 'identity'}, example('密码：SYNTHETIC_ONLY'), example('api_key=test-only')]);
  const requests = [];
  const http = createServer(async(req, res) => {
    let data = ''; for await(const part of req)data += part;
    const body = JSON.parse(data); requests.push({path: req.url, body, auth: req.headers.authorization});
    res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'}); res.end(JSON.stringify(answer(body)));
  });
  http.listen(0, '127.0.0.1'); await once(http, 'listening');
  t.after(() => {http.closeAllConnections(); http.close();});
  const baseUrl = 'http://127.0.0.1:'+http.address().port+'/v1';
  let m = open({fetchImpl: globalThis.fetch});
  assert.equal(m.status().enabled, false); assert.equal(m.status().due, false);
  await m.sync(); assert.deepEqual(await m.search('柚子茶'), []); assert.equal(requests.length, 0);
  const saved = m.configure({...enabled, baseUrl: baseUrl+'/'});
  assert.equal(saved.hasKey, true); assert.equal(saved.due, true);
  assert.equal(JSON.stringify(saved).includes(key), false);
  assert.equal(saved.remaining, 3);
  const [first, second] = await Promise.all([m.sync(), m.sync()]);
  assert.equal(first.indexed, 3); assert.deepEqual(second, first);
  assert.deepEqual(requests, [{path: '/v1/embeddings', auth: 'Bearer '+key, body: {
    model: 'Qwen/Qwen3-Embedding-8B', input: ['远足步道', '柚子茶', '茉莉香'], dimensions: 4096, encoding_format: 'float',
  }}]);
  assert.equal(m.status().due, false);
  m.close(); m = open({fetchImpl: globalThis.fetch});
  assert.equal(m.configure({apiKey: '', baseUrl}).hasKey, true);
  assert.equal((await m.sync()).added, 0);
  const [hits, parallel] = await Promise.all([m.search('我上次喝了什么？'), m.search('我上次喝了什么？')]);
  assert.deepEqual(hits, [{id: 'r-柚子茶', score: 0.96}, {id: 'r-茉莉香', score: 0.33}]); assert.deepEqual(hits, parallel);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].path, '/v1/rerank'); assert.equal(requests[2].auth, 'Bearer '+key);
  assert.equal(requests[2].body.model, 'Qwen/Qwen3-Reranker-8B');
  assert.equal(requests[2].body.return_documents, false); assert.equal(requests[2].body.top_n, 2);
  assert.deepEqual(await m.search('飞船去哪里'), []); assert.equal(requests.length, 4);
  records[0].text = '远足计划变更'; assert.equal(m.status().due, true);
  assert.equal((await m.sync()).added, 1); assert.deepEqual(requests.at(-1).body.input, ['远足计划变更']);
  records.length = 0; assert.equal(m.status().due, true);
  assert.equal((await m.sync()).indexed, 0); assert.deepEqual(await m.search('我上次喝了什么？'), []);
  assert.equal(requests.length, 5);
  assert.doesNotMatch(JSON.stringify(requests), /never-|密码|api_key/u);
  assert.doesNotMatch(readFileSync(dbPath).toString('utf8'), /柚子|远足|never-/u);
  if (process.platform === 'win32')assert.equal(readFileSync(dbPath).includes(key), false);
  else assert.equal(statSync(dbPath).mode&0o777, 0o600);
});
test('opening an existing healthy semantic index does not rewrite the SQLite file', async t => {
  const {open, calls, dbPath} = setup(t);
  const first = open();
  first.configure({enabled: true, baseUrl: 'http://127.0.0.1:1/v1', dimensions: 2, rerank: false});
  assert.equal((await first.sync()).indexed, 1);
  first.close();
  const bytes = readFileSync(dbPath);
  const reopened = open();
  assert.equal(reopened.status().indexed, 1);
  reopened.close();
  assert.equal(Buffer.compare(readFileSync(dbPath), bytes), 0);
  assert.equal(calls.length, 1);
});

test('stable scope partition; URL change cannot reuse a key; disabling, revoking, restarting protect budget and suppress credentials', async t => {
  const {open, calls, dbPath} = setup(t);
  const a = open(), b = open({scope: 'owner-other', readRecords: () => [example('Other')]});
  const state = a.configure(enabled);
  assert.equal(state.baseUrl, CLOUD_DEFAULTS.baseUrl); await a.sync();
  assert.deepEqual(await b.search('hello'), []); assert.equal(b.status().hasKey, false);
  assert.equal(b.status().indexed, 0); assert.equal(b.status().usedToday, 0);
  assert.equal(calls.length, 1); assert.equal(calls[0].url, CLOUD_DEFAULTS.baseUrl+'/embeddings');
  assert.equal(calls[0].options.redirect, 'error'); assert.equal(calls[0].options.credentials, 'omit');
  for (const baseUrl of ['http://host.invalid', 'https://host.invalid/key?secret=oops', 'https://u:p@host.invalid', 'https://new.invalid/v1'])
    assert.throws(() => a.configure({baseUrl}), e => !e.message.includes(key));
  assert.equal(a.status().baseUrl, state.baseUrl);
  assert.equal(a.configure({enabled: false}).hasKey, true);
  await a.sync(); assert.deepEqual(await a.search('a'), []); assert.equal(calls.length, 1);
  a.configure({enabled: true, baseUrl: 'https://new.invalid/v1', apiKey: 'different-fixture'});
  assert.equal(a.status().indexed, 0); await a.sync();
  assert.equal(calls.at(-1).options.headers.Authorization, 'Bearer different-fixture');
  const revoked = a.revoke(); assert.equal(revoked.enabled, false); assert.equal(revoked.hasKey, false); assert.equal(revoked.indexed, 0);
  assert.equal(revoked.usedToday, 2); assert.throws(() => a.configure({enabled: true}));
  assert.equal(readFileSync(dbPath).includes('different-fixture'), false);
  assert.equal(open().status().hasKey, false);
});
test('incremental sync claims content before network, concurrent host calls respect a single persisted budget', async t => {
  let time = Date.parse('2026-12-15T18:30:00Z');
  const {open, calls} = setup(t, Array.from({length: 12}, (_, i) => example('资料'+i)));
  const a = open({now: () => time}), b = open({now: () => time});
  a.configure({...enabled, dailyLimit: 1});
  await Promise.all([a.sync(), b.sync()]);
  assert.equal(calls.length, 1); assert.equal(a.status().usedToday, 1);
  assert.equal(a.status().remaining, 4); assert.deepEqual(await b.search('最近？'), []);
  b.configure({dailyLimit: 1}); assert.equal(b.status().due, false);
  time += 86400000;
  const next = await b.sync(); assert.equal(next.indexed, 12);
  assert.equal(calls.length, 2); assert.equal(a.status().usedToday, 1); assert.equal(a.status().remaining, 0);
  time += 86400000;
  assert.equal(a.status().due, true); await a.sync(); assert.equal(calls.length, 2);
  assert.equal(a.status().nextSyncAt, time+30*60000);
  a.configure({autoSync: false}); assert.equal(a.status().due, false);
  assert.equal(a.status().nextSyncAt, null);
});
test('indeterminate charges are not automatically retried, including after process recreation; explicit manual sync can retry', async t => {
  const {open, calls} = setup(t);
  const a = open({fetchImpl: async() => {throw Error('user-secret-do-not-echo');}});
  a.configure(enabled); const failed = await a.sync();
  assert.equal(failed.uncertain, 1); assert.equal(a.status().usedToday, 1); assert.doesNotMatch(JSON.stringify(failed), /user-secret/);
  a.close();
  const b = open(); assert.equal((await b.sync()).uncertain, 1); assert.equal(calls.length, 0);
  assert.equal((await b.sync({manual: true})).added, 1); assert.equal(calls.length, 1); assert.equal(b.status().usedToday, 2);
});
test('old readers and pending providers cannot publish results after revoke, pause or source withdrawal', async t => {
  const {open, records} = setup(t);
  let blocked = Promise.withResolvers(), go = Promise.withResolvers();
  const slow = open({fetchImpl: async(_, opts) => {
    blocked.resolve(opts.signal);
    await go.promise;
    return Response.json(answer(JSON.parse(opts.body)));
  }});
  const second = open();
  slow.configure(enabled);
  const indexing = slow.sync();
  const signal = await blocked.promise; slow.revoke(); go.resolve();
  assert.equal(signal.aborted, true); await indexing; assert.equal(second.status().indexed, 0);
  second.configure(enabled); await second.sync();
  blocked = Promise.withResolvers(); go = Promise.withResolvers();
  const lookup = slow.search('柚子'); await blocked.promise;
  second.revoke(); go.resolve();
  assert.deepEqual(await lookup, []); assert.equal(slow.status().indexed, 0);
  second.configure(enabled); await second.sync();
  blocked = Promise.withResolvers(); go = Promise.withResolvers();
  const otherLookup = slow.search('茶'); await blocked.promise; records[0].status = 'superseded'; go.resolve();
  assert.deepEqual(await otherLookup, []); assert.equal(slow.status().indexed, 0);
});
test('recheck provider and memory permissions immediately before rerank; no response or diagnostic leak', async t => {
  const {open, send, calls} = setup(t);
  let allow = true;
  const m = open({allow: s => s === scope && allow, fetchImpl: async(...args) => {
    const result = await send(...args);
    if (calls.length === 2)allow = false;
    return result;
  }});
  m.configure(enabled);
  await m.sync(); assert.deepEqual(await m.search('user-recall'), []);
  assert.equal(calls.length, 2); assert.equal(m.status().due, false);
  await m.sync(); await m.search('blocked'); assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(m.status()), /user-recall|test-credential|never-/u);
});
test('response shape/dimension validation and external query credential filtering', async t => {
  const {open, calls} = setup(t);
  const malformed = open({fetchImpl: async() => Response.json({data: [{index: 0, embedding: [1]}]})});
  malformed.configure(enabled); assert.equal((await malformed.sync()).indexed, 0);
  const valid = open(); await valid.sync({manual: true});
  const count = calls.length;
  assert.deepEqual(await valid.search('API Key: test-secret'), []);
  assert.deepEqual(await valid.search('密钥：12345'), []);
  assert.deepEqual(await valid.search('我记得的是'+key), []);
  assert.throws(() => valid.configure({...enabled, embeddingModel: key}));
  assert.equal(calls.length, count);
  const badRanks = open({fetchImpl: async(_, opts) => {
    const data = JSON.parse(opts.body);
    if (data.input)return Response.json(answer(data));
    return Response.json({results: [{index: 47, relevance_score: 1, document: {text: 'not a memory'}}]});
  }});
  assert.deepEqual(await badRanks.search('茶'), []); assert.ok(badRanks.status().lastError);
});
test('redirects blocked before any second request; non-owned databases not replaced', async t => {
  const {open, dbPath} = setup(t);
  let hits = 0;
  const app = createServer((req, res) => {
    hits++;
    res.writeHead(307, {Location: '/other'}); res.end();
  });
  app.listen(0, '127.0.0.1'); await once(app, 'listening'); t.after(() => {app.closeAllConnections(); app.close();});
  const safe = open({fetchImpl: globalThis.fetch}); safe.configure({...enabled, baseUrl: 'http://127.0.0.1:'+app.address().port+'/v1'});
  await safe.sync(); assert.equal(hits, 1); assert.equal(safe.status().indexed, 0);
  safe.close(); writeFileSync(dbPath, 'unrelated database placeholder');
  assert.throws(() => open()); assert.equal(readFileSync(dbPath, 'utf8'), 'unrelated database placeholder');
});

test('formal import → fresh semantic selection only; supersession, candidate confirmation, expiry and retraction close both lanes', async t => {
  const {openMemory} = await import('../migration/index.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'qx-formal-'));
  let time = Date.parse('2026-12-15T18:30:00Z');
  const owner = openMemory(dir, scope, {now: () => time});
  const wire = [], gate = Promise.withResolvers(), wait = Promise.withResolvers();
  const cloud = openCloudMemory({dir: join(dir, 'vectors'), scope, readRecords: () => owner.indexable(), now: () => time,
    fetchImpl: async(url, options) => {
      const data = JSON.parse(options.body); wire.push(data);
      if (data.query === '等待撤回') {gate.resolve(); await wait.promise;}
      return Response.json(answer(data));
    }});
  t.after(() => {cloud.close(); owner.close(); rmSync(dir, {recursive: true, force: true});});
  function load(rows) {
    const files = [{name: '首批记忆.jsonl', text: '\uFEFF'+rows.map(row => JSON.stringify({...row, source: 'D:\\合成\\来源说明'})).join('\r\n')}];
    const preview = owner.preview(files);
    assert.equal(preview.skipped.length, 0); return owner.import(files, preview.digest);
  }
  const initial = load([
    {id: 'a', kind: 'preference', text: '远足偏好旧版'},
    {id: 'b', kind: 'relationship', text: '不可输出候选', status: 'candidate'},
    {id: 'c', kind: 'state', text: '临时今天', expiresAt: time+3000},
    {id: 'd', kind: 'identity', text: '稳定本地身份'},
    {id: 'e', kind: 'history', text: '失效历史', status: 'superseded'},
  ]);
  cloud.configure(enabled); assert.equal((await cloud.sync()).indexed, 2);
  const first = owner.indexable().find(v => v.externalId === 'a');
  assert.deepEqual(await cloud.search('远足去哪'), [{id: first.id, score: 0.33}]);
  assert.doesNotMatch(JSON.stringify(wire), /来源说明|首批记忆|稳定本地身份|失效历史|不可输出候选/);
  const second = load([{id: 'f', kind: 'preference', text: '远足新计划', supersedes: first.id}]);
  assert.deepEqual(await cloud.search('远足去哪'), []);
  const pending = owner.status().candidates.find(v => v.externalId === 'b');
  owner.review(pending.id, true); time += 3100;
  assert.equal((await cloud.sync()).added, 2);
  assert.deepEqual(wire.at(-1).input.sort(), ['远足新计划', '不可输出候选'].sort());
  const inflight = cloud.search('等待撤回'); await gate.promise;
  owner.withdraw(initial.batchId); wait.resolve();
  assert.deepEqual(await inflight, []);
  owner.withdraw(second.batchId);
  assert.equal(owner.indexable().length, 0);
  assert.equal(cloud.status().indexed, 0); assert.equal(cloud.status().due, true);
  const count = wire.length; await cloud.sync(); await cloud.search('远足去哪');
  assert.equal(wire.length, count); assert.equal(cloud.status().due, false);
});

test('soft rank deadline falls back only to strong live vectors; cancellation and revoked evidence take precedence', async t => {
  const {open, records} = setup(t, [example('强相关'), example('弱相关')]);
  let mode = 'timeout', rankCalls = 0;
  const m = open({fetchImpl: async(_, options) => {
    const payload = JSON.parse(options.body);
    if (payload.input) {
      const data = payload.input.map((text, index) => {
        const embedding = vector(text);
        if (text === '弱相关') {embedding[0] = 0.5; embedding[1] = Math.sqrt(0.75);}
        return {index, embedding};
      });
      return Response.json({data});
    }
    rankCalls++;
    if (mode === 'timeout') {
      await new Promise((resolve, reject) => {
        const temporary = setTimeout(resolve, 500);
        options.signal.addEventListener('abort', () => {clearTimeout(temporary); reject(Error('network stopped'));}, {once: true});
      });
    }
    if (mode === 'withdraw')records[0].withdrawn = true;
    if (mode === 'revoke')m.revoke();
    if (mode === 'cancel')cancel.abort();
    return Response.json({}, {status: 503});
  }});
  const cancel = new AbortController();
  m.configure(enabled); await m.sync();
  // Budget too short: skip rerank; no extra call is spent.
  const strong = [{id: 'r-强相关', score: 1}];
  assert.deepEqual(await m.search('测试跳过', {deadlineAt: Date.now()+35}), strong);
  assert.equal(rankCalls, 0);
  assert.deepEqual(await m.search('测试超时', {deadlineAt: Date.now()+180}), strong);
  assert.equal(rankCalls, 1); assert.match(m.status().lastError, /高相似度/u);
  mode = 'error'; assert.deepEqual(await m.search('测试服务错误'), strong);
  const previousError = m.status().lastError;
  mode = 'cancel'; assert.deepEqual(await m.search('测试中止', {signal: cancel.signal}), []);
  assert.equal(m.status().lastError, previousError);
  mode = 'withdraw'; assert.deepEqual(await m.search('测试撤回'), []);
  mode = 'revoke'; records[0].withdrawn = false; assert.deepEqual(await m.search('测试撤销'), []);
  assert.equal(m.status().hasKey, false);
});
