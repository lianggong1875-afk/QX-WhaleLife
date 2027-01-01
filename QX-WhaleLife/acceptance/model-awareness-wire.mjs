// A local protocol echo, not a test of a provider's reasoning or model quality.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFile, writeFile, appendFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {makeRows} from './lifecycle-wire.mjs';

const tag = '【本次对话运行事实】';
export async function exercise({path, data, upstream, start, stop, session, get, post, send}) {
  const wire = [], failures = [], servers = [], reports = {a: 'real-a.1', b: 'real-b.2'}, summaries = [];
  let hold;
  const provider = async id => {
    const s = createServer(async(req, res) => {
      let phase = 'route';
      try {
        assert.equal(req.url, '/v1/chat/completions');
        assert.equal(req.method, 'POST');
        phase = 'body';
        let body = ''; req.setEncoding('utf8'); for await(const chunk of req)body += chunk;
        const {messages, model, stream} = JSON.parse(body);
        assert.equal(stream, true);
        phase = 'facts';
        const frames = messages.filter(x => x.role === 'system' && x.content.startsWith(tag));
        assert.ok(frames.length <= 1);
        const line = frames[0]?.content.split('\n').at(-1);
        const facts = line ? JSON.parse(line) : null;
        const maintenance = messages[0].content.includes('第一人称') && messages[1]?.content?.includes('"records":');
        if (maintenance) {
          phase = 'maintenance';
          assert.equal(facts, null);
          const {records} = JSON.parse(messages[1].content);
          assert.ok(records.length && records.every(x => !x.qx_dialogue_model && !x.text.includes(tag)));
          summaries.push(records);
          const source = records.find(x => x.role === 'user' && x.text.includes('明天')) ?? records.find(x => x.role === 'user');
          const diary = '我听千夏说，'+source.text.slice(0, 96);
          const data = {model: 'maintenance-only', choices: [{delta: {content: JSON.stringify({diary})}, finish_reason: 'stop'}]};
          return res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n');
        }
        phase = 'reply';
        wire.push({id, model, messages, facts});
        if (hold) {const gate = hold; hold = null; gate.arrived.resolve(); await gate.release.promise;}
        if (reports[id] === 'fail')return res.writeHead(400).end('{"error":{"message":"fixture refusal"}}');
        // Return the received model evidence, not a canned answer for A or B.
        const content = line ? '读到：'+line : '收到。';
        const data = {...(reports[id] ? {model: reports[id]} : {}), choices: [{delta: {content, model: 'untrusted-delta'}, finish_reason: 'stop'}]};
        res.writeHead(200, {'Content-Type': 'text/event-stream'}).end('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n');
      } catch (e) {
        const failure = {endpoint: id, phase, aborted: req.aborted,
          route: req.url === '/v1/chat/completions' ? 'chat' : req.url === '/v1/models' ? 'models' : 'other',
          method: ['POST', 'GET'].includes(req.method) ? req.method : 'other',
          kind: e?.code === 'ERR_ASSERTION' ? 'assertion' : e instanceof SyntaxError ? 'json' : 'transport'};
        failures.push(failure);
        process.stderr.write(JSON.stringify({fixtureFailure: failure})+'\n');
        if (!res.destroyed) {
          if (!res.headersSent)res.writeHead(500);
          res.end();
        }
      }
    });
    servers.push(s); s.listen(0, '127.0.0.1'); await once(s, 'listening');
    return {id: 'endpoint-'+id, name: '本地 '+id, protocol: 'openai-compatible', api_key: 'synthetic-private-key',
      base_url: 'http://127.0.0.1:'+s.address().port+'/v1'};
  };
  try {
    const cfg = JSON.parse(await readFile(path, 'utf8'));
    cfg.providers = await Promise.all(['a', 'b'].map(provider));
    cfg.models = ['a', 'b'].map(id => ({id: 'chat-'+id, name: id === 'a' ? '羽蓝' : '月白', type: 'chat', model: 'route-'+id,
      provider: 'endpoint-'+id, context_window: id === 'a' ? 65536 : 32768, enabled: true}));
    cfg.model_bindings.chat = 'chat-a'; cfg.personas.qx.model = 'chat-a';
    await writeFile(path, JSON.stringify(cfg));
    await start();
    const key = session();
    const context = () => get('/api/session/context?id='+key);
    const state = async() => (await context()).qx_context?.dialogueModel;
    const choose = async(id, rename) => {
      const {revision, timezone, providers, models, bindings, personas} = await get('/api/model-config');
      const personaModels = Object.fromEntries(personas.map(x => [x.id, x.model ?? null]));
      personaModels.qx = 'chat-'+id;
      if (rename)models.find(x => x.id === personaModels.qx).name = rename;
      const reply = await post('/api/model-config', {revision, timezone, providers, models, bindings, personaModels});
      assert.equal(reply.status, 200, reply.body?.error);
    };
    const code = randomUUID().slice(0, 8);
    const painting = '我这幅画的编号是 '+code+'，明天我们一起补背景。';
    assert.equal((await state()).status, 'first');
    await send(painting);
    assert.equal(wire.at(-1).facts, null);
    assert.equal(wire.at(-1).model, 'route-a');
    await choose('b');
    const pending = await state();
    const firstReply = await send('我想给它加一点蓝色。');
    const first = wire.at(-1);
    assert.equal(first.id, 'b');
    assert.ok(first.facts, 'the first B request did not receive any runtime evidence');
    assert.equal(pending.status, 'pending'); assert.equal(pending.latest.reported, 'real-a.1');
    assert.equal(first.facts.current.requested, 'route-b');
    assert.equal(first.facts.latest.reported, 'real-a.1');
    assert.ok(!JSON.stringify(first.facts).includes('real-b.2'), 'future SSE information');
    assert.ok(firstReply.includes('real-a.1') && firstReply.includes('route-b'));
    assert.ok(JSON.stringify(first.messages).includes(code), 'First request after switch lost the immediately preceding user turn: '+
      JSON.stringify(first.messages.map(x => ({role: x.role, chars: String(x.content ?? '').length, head: String(x.content ?? '').slice(0, 120)}))));
    const ask = '你刚才换模型了吗，现在用的哪个，之前呢';
    const reply = await send(ask);
    const current = wire.at(-1).facts;
    assert.equal(current.latest.reported, 'real-b.2');
    assert.equal(current.previous.reported, 'real-a.1');
    assert.ok(reply.includes('月白') && reply.includes('real-b.2'));
    await send('那幅画还差什么？');
    assert.equal(wire.at(-1).facts, null);
    assert.ok(wire.at(-1).messages.some(x => x.role === 'user' && x.content.includes(painting)));
    assert.equal(wire.length, 4);
    assert.equal((await context()).model.context_window, 32768);
    const switched = current.changedAt;
    assert.ok(Number.isFinite(Date.parse(switched)));

    await choose('b', '月白新名');
    assert.equal((await state()).status, 'renamed');
    await send('我再想一想。');
    assert.equal(wire.at(-1).facts, null);
    assert.equal((await state()).changedAt, switched);
    const ctx = await context();
    assert.equal((await post('/api/session/context', {id: key, context: {...ctx.policy, diary_enabled: true,
      history_enabled: true, budget_tokens: 32768, compression_trigger_percent: 75, compression_target_percent: 45}})).status, 200);
    await stop();
    const memoryRoot = join(data, 'host', 'memory'), dir = join(memoryRoot, 'sessions', key, 'episodes');
    const file = join(dir, (await readdir(dir)).find(name => name.endsWith('.jsonl')));
    const templates = (await readFile(file, 'utf8')).trimEnd().split('\n').map(JSON.parse);
    const {Memory} = await import(pathToFileURL(join(upstream, 'core', 'memory.ts')).href);
    const {MemoryEngine} = await import(pathToFileURL(join(upstream, 'core', 'memory-engine.ts')).href);
    const engine = new MemoryEngine(new Memory(memoryRoot, {info() {}, error() {}, warn() {}}));
    await engine.settings(key, {...(await engine.state(key)).settings, daily_memory_tokens: 300000}, []);
    // No fake model receipts on synthetic filler rows. The switch remains
    // attributable only to the real A/B responses that preceded the filler.
    const filler = makeRows(templates, 0).filter((_, i) => i%10 === 0).map(({qx_dialogue_model, request_usage, ...row}) => row);
    await appendFile(file, filler.map(row => JSON.stringify(row)).join('\n')+'\n');
    await start();
    assert.equal(session(), key);
    await send('继续聊画。');
    assert.equal(wire.at(-1).facts, null);
    assert.equal(summaries.length, 1, 'actual host compression');
    assert.ok(summaries[0].some(x => x.text === painting));
    assert.equal((await context()).qx_context.daily.result, 'written');
    await stop(); await start();
    await send(ask);
    assert.equal(wire.at(-1).facts.latest.reported, 'real-b.2');
    assert.equal(wire.at(-1).facts.previous.reported, 'real-a.1');
    assert.equal(wire.at(-1).facts.changedAt, switched);
    // Old detail need not stay resident after compression/restart. The model
    // still has the model-change facts above; exact original prose is verified
    // through the owner-scoped on-demand path on the next turn.
    const postCompressionResident = wire.at(-1).messages.some(x => typeof x.content === 'string' && x.content.includes(code));
    const beforeQuote = wire.length;
    const quoted = await send('请查一下我说过包含「'+code+'」的原话');
    assert.ok(quoted.includes(painting), 'Neither resident history nor the on-demand original quote retained the synthetic painting.');
    assert.equal(wire.length, beforeQuote, 'a local quote is not another model request');

    await choose('a');
    assert.equal((await state()).failureAt, undefined);
    reports.a = 'fail';
    await assert.rejects(send('再问一次。'), /fixture-turn-failed/);
    const failed = await state();
    assert.equal(failed.status, 'pending');
    assert.ok(Number.isFinite(Date.parse(failed.failureAt)));
    assert.equal(failed.latest.reported, 'real-b.2');
    reports.a = 'real-a.1';
    await send('我继续上色。');
    assert.equal(wire.at(-1).facts.failureAt, failed.failureAt);
    assert.equal((await context()).model.context_window, 65536);
    await send(ask);
    assert.equal(wire.at(-1).facts.latest.reported, 'real-a.1');
    assert.equal(wire.at(-1).facts.previous.reported, 'real-b.2');
    assert.equal(wire.at(-1).facts.failureAt, undefined);
    reports.a = null;
    await send('先画到这里。');
    await send(ask);
    assert.equal(wire.at(-1).facts.latest.reported, null);
    assert.equal(wire.at(-1).facts.latest.requested, 'route-a');
    reports.a = 'real-a.1';
    await send('再来一笔。');
    reports.a = 'real-b.2';
    await send('再画一点点。');
    await send(ask);
    const fallback = wire.at(-1).facts;
    assert.equal(fallback.current.requested, 'route-a');
    assert.equal(fallback.latest.reported, 'real-b.2');
    assert.equal(fallback.change, '接入端实报变化');
    assert.equal(fallback.previous.reported, 'real-a.1');

    // A reply already in flight retains its old model; changing the selected
    // route while waiting must not label it as the new configuration's answer.
    const gate = hold = {arrived: Promise.withResolvers(), release: Promise.withResolvers()};
    reports.a = 'real-a.1';
    const old = send('等我落下这一笔。').then(() => true, () => false);
    try {await Promise.race([gate.arrived.promise, old.then(() => assert.fail('not dispatched'))]); await choose('b');}
    finally {gate.release.resolve();}
    const delivered = await old;
    assert.equal((await state()).status, 'pending');
    if (delivered)assert.equal((await state()).latest.requested, 'route-a');
    await send('接着上次说的吧。');
    assert.equal(wire.at(-1).facts.current.requested, 'route-b');
    assert.equal((await state()).latest.requested, 'route-b');
    const other = (await post('/api/session/current', {create: true})).body.id;
    assert.notEqual(other, key);
    await send(ask, other);
    const clean = wire.at(-1).facts;
    assert.equal(clean.latest, null); assert.equal(clean.previous, null);
    assert.equal(clean.status, 'first');
    assert.equal((await context()).qx_context, undefined);
    assert.deepEqual(failures, [], 'unexpected requests or failures at the synthetic provider');
    for (const row of wire)assert.doesNotMatch(JSON.stringify(row.facts), /127\.0\.0\.1|synthetic-private|endpoint-|maintenance-only|untrusted-delta|receiver|web_[a-f0-9]{32}/);
    assert.equal(wire.length, 18, 'no extra request just to acknowledge a switch');
    return {modelAwareness: true, syntheticOnly: true, wireCalls: wire.length, maintenanceCalls: summaries.length,
      providers: 2, firstSwitchEvidence: true, verifiedReplyPath: true, pendingBeforeSend: true,
      unknownReport: true, failedAttempt: true, reportedRouteChange: true, aliasRename: true, priorQuote: true,
      priorQuoteResidentAfterCompression: postCompressionResident, priorQuoteOnDemand: true,
      restartAfterCompression: true, lateReply: true, oldRouteDelivered: delivered, privateSessionIsolation: true,
      requestsDistinctFromReports: true, external: 0, paid: 0};
  } finally {
    await stop();
    await Promise.all(servers.map(s => new Promise(done => {s.close(done); s.closeAllConnections();})));
  }
}
