import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import { ARM_POST_LIMIT, DRY_TOKEN, createDryAttemptGuard } from './trial-attempt-guard.mjs';
import {openHost, MODEL} from '../dialogue-study/native-frames.mjs';
import {LIFE, SESSION, ZONE} from '../dialogue-study/stimuli.mjs';

async function isolated(t) {
  const tmp = await realpath(tmpdir()), root = await mkdtemp(join(tmp, 'qx-q12-cap-'));
  t.after(async() => {const p = await realpath(root);
    assert.equal(dirname(p), tmp);
    assert.equal(p, root);
    assert.match(basename(p), /^qx-q12-cap-/u);
    await rm(p, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
  });
  return root;
}

const body = (changes = {}) => JSON.stringify({model: MODEL, stream: true, max_tokens: 64, messages: [{role: 'user', content: '夹具'}], ...changes});
const request = (changes = {}) => ({method: 'POST', headers: {Authorization: 'Bearer '+DRY_TOKEN}, body: body(), ...changes});

test('Same six slots after reopen; simultaneous tries, a failed send and a revoked caller cannot escape the cap', async t => {
  const root = await isolated(t);
  const address = {address: '127.0.0.1', port: 19827};
  const endpoint = 'http://127.0.0.1:19827/v1/chat/completions';
  let sent = 0;
  const open = () => createDryAttemptGuard({root, address, model: MODEL, fetcher: async(_, opts) => {
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.credentials, 'omit');
    if (++sent === 1)throw Error('fixture-aborted-after-dispatch');
    return new Response('offline');
  }});
  const a = open();
  await assert.rejects(a(endpoint, request()), /fixture-aborted-after-dispatch/u);
  await assert.rejects(a(endpoint, request({body: body({model: 'wrong-model'})})), /body-not-approved/u);
  await assert.rejects(a(endpoint, request({body: body({max_tokens: 513})})), /output-cap/u);
  await assert.rejects(a(endpoint, request({body: body({max_completion_tokens: 64})})), /output-cap/u);
  await assert.rejects(a(endpoint, request({headers: {Authorization: 'Bearer fake-not-fixture'}})), /credentials-only/u);
  await assert.rejects(a('https://example.invalid/v1/chat/completions', request()), /route-only/u);
  await assert.rejects(a(endpoint, request({signal: AbortSignal.abort()})), e => e.name === 'AbortError');
  assert.equal(sent, 1);
  const b = open();
  const settled = await Promise.allSettled(Array.from({length: 20}, () => b(endpoint, request())));
  assert.equal(settled.filter(r => r.status === 'fulfilled').length, 5);
  assert.ok(settled.filter(r => r.status === 'rejected').every(r => /attempt-limit/u.test(r.reason.message)));
  assert.equal(sent, ARM_POST_LIMIT);
  assert.deepEqual((await readdir(root)).sort(), [1, 2, 3, 4, 5, 6].map(n => 'attempt-'+n));
  await assert.rejects(open()(endpoint, request()), /attempt-limit/u);
});

const upstream = process.env.QX_Q12_UPSTREAM;
if (upstream)test('Two isolated profiles, pinned LLM and durable native writeDiary share the actual six-POST ceiling', async t => {
  assert.ok(isAbsolute(upstream));
  await openHost(upstream);
  const mod = name => import(pathToFileURL(join(upstream, 'core', name+'.ts')).href);
  const {LLM} = await mod('llm'), {Memory} = await mod('memory'), {MemoryEngine} = await mod('memory-engine');
  const {writeDiary, diaryContext} = await mod('memory-diary');
  const root = await isolated(t);
  const model = MODEL, logger = {info() {}, error() {}, warn() {}};
  const localDiary = '千夏取消了电影，改去花市，要带蓝伞。还未出发。';
  const localReply = '这是合成答复。';
  const wire = [], original = globalThis.fetch;
  let turnCalls = 0;
  const server = createServer(async(req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      const chunks = []; for await(const bytes of req)chunks.push(bytes);
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const isDiary = v.response_format?.type === 'json_object';
      wire.push(isDiary ? 'diary' : 'chat');
      if (++turnCalls === 4) {
        res.writeHead(500, {'Content-Type': 'application/json'}).end('{"error":{"message":"fixture failed"}}'); return;
      }
      const data = {choices: [{index: 0, delta: {content: isDiary ? JSON.stringify({diary: localDiary}) : localReply}, finish_reason: 'stop'}]};
      res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+JSON.stringify(data)+'\n\n'+
        'data: {"choices":[],"usage":{"prompt_tokens":521,"prompt_cache_hit_tokens":512,"prompt_cache_miss_tokens":9,"completion_tokens":17}}\n\n'+
        'data: [DONE]\n\n');
    } catch (e) {res.destroy(e);}
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address(), provider = {base_url: 'http://127.0.0.1:'+address.port+'/v1', model,
      protocol: 'openai-compatible', api_key: DRY_TOKEN, parameters: {thinking: {type: 'disabled'}}};
    for (const arm of ['old-fixture', 'new-fixture']) {
      turnCalls = 0;
      const dir = join(root, arm); await mkdir(dir); const ledger = await realpath(dir);
      const memory = new Memory(join(ledger, 'native-synthetic'), logger), memoryEngine = new MemoryEngine(memory);
      const episode = join(memory.sessionDir(SESSION), 'episodes');
      await mkdir(episode, {recursive: true});
      const month = LIFE[0].ts.slice(0, 7);
      await writeFile(join(memory.root, 'index.json'), JSON.stringify({version: 1, sessions: {[SESSION]: {format: 2}}}));
      await writeFile(join(episode, month+'.jsonl'), LIFE.map(r => JSON.stringify(r)).join('\n')+'\n');
      const llm = new LLM(logger);
      const descriptor = {root: ledger, address, model, fetcher: original};
      globalThis.fetch = createDryAttemptGuard(descriptor);
      const messages = [{role: 'user', content: '我们之前说要带些什么？'}];
      const ask = () => llm.chat({provider, messages, max_tokens: 96});
      messages.push({role: 'assistant', content: (await ask()).text}, {role: 'user', content: '先聊会儿花市的安排。'});
      assert.equal((await ask()).text, localReply);
      const rows = await memoryEngine.contextRows(SESSION);
      assert.equal(rows.length, LIFE.length);
      const cut = await writeDiary({id: SESSION, scope: 'session', rows, provider,
        services: {llm, memoryEngine}, limit: 8192, outputTokens: 256, timezone: ZONE});
      assert.equal(cut.status, 'written', cut.reason);
      assert.equal((await diaryContext(memoryEngine, SESSION, 'session', rows)).entries[0].text, localDiary);
      await assert.rejects(ask); // 4: failure observed at provider HTTP.
      assert.equal(turnCalls, 4);
      globalThis.fetch = createDryAttemptGuard(descriptor); // An in-process reopen must NOT reset.
      assert.equal((await ask()).text, localReply); // 5: explicit fixture retry; no retry in guard.
      assert.equal((await ask()).text, localReply); // 6: final allowed request.
      assert.equal(turnCalls, ARM_POST_LIMIT);
      await assert.rejects(ask); // 7: no actual network write.
      assert.equal(turnCalls, ARM_POST_LIMIT);
    }
    assert.deepEqual(wire, [...Array(2)].flatMap(() => ['chat', 'chat', 'diary', 'chat', 'chat', 'chat']));
  } finally {
    globalThis.fetch = original;
    server.closeAllConnections(); await new Promise(r => server.close(r));
  }
});
