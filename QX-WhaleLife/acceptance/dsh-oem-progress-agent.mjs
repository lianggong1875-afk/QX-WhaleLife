// Installed DSH runtime; no network models, no filesystem tool, no user profile.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const [archive, adapter, workspace] = process.argv.slice(2);
assert([archive, adapter, workspace].every(isAbsolute));
const deps = createRequire(join(archive, 'package.json')), load = id => import(pathToFileURL(deps.resolve('@deepseek-ai/'+id)).href);
const {Context} = await load('cordis'), {LlmAdapter} = await load('dsh-llm');
const ctx = new Context(), input = createInterface({input: process.stdin, crlfDelay: Infinity}), controls = input[Symbol.asyncIterator]();
const tell = (phase, more = {}) => process.stdout.write(JSON.stringify({phase, ...more})+'\n');
const realFetch = globalThis.fetch, posts = [];
let stage = 'load', handle, other, plugin, release, started;
try {
  const {url, token, raw} = JSON.parse((await controls.next()).value);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u); assert.match(raw, /^QX_DSH_RAW_[a-f0-9]{32}$/u);
  globalThis.fetch = async (address, options) => {
    const endpoint = new URL(address);
    assert.equal(endpoint.origin, url);
    const body = JSON.parse(options.body);
    const progress = endpoint.pathname === '/qx/v1/progress';
    if (endpoint.pathname === '/qx/v1/experiences')assert.deepEqual(Object.keys(body).sort(), ['grant', 'worker']);
    if (progress) {
      assert.deepEqual(Object.keys(body).sort(), ['grant', 'sequence', 'status', 'worker']);
      assert(!options.body.includes(raw) && !options.body.includes(token));
      posts.push({body: options.body, status: body.status, sequence: body.sequence});
    }
    const response = await realFetch(address, options);
    if (progress && posts.length === 1) {
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      throw Error('fixture: first progress response lost after durable receipt');
    }
    return response;
  };
  async function mount(name, settings = {}) {
    const p = await load('dsh-'+name);
    await ctx.plugin(p.default ?? p, settings);
  }
  stage = 'stock project registry';
  await mount('storage');
  await mount('storage-json', {root: join(process.cwd(), 'scoped-storage')});
  await mount('storage-domain', {backend: 'json'});
  await mount('session-persistence-jsonl', {root: join(process.cwd(), 'scoped-sessions')});
  for (const name of ['session-data-persisted', 'session-projection', 'session-store', 'llm', 'agent', 'commands', 'tools', 'tool-registry-native', 'agent-loop', 'workspace'])
    await mount(name);
  await mount('system-prompt', {includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: 'Synthetic engineering only.'});
  await mount('sandbox-policy', {mode: 'read-only', workspaceRoot: workspace});
  await mount('fs-sandbox', {cwd: workspace});
  await mount('working-directory', {defaultDirectory: workspace});
  await mount('user-approval');
  ctx.provide('shell', {sandboxMode: 'read-only'});
  await mount('permission-presets', {presets: {'qx-project-read': {sandbox: 'read-only', approval: 'ask'}}, defaultPreset: 'qx-project-read'});
  let fixedRounds = 0;
  class Fixed extends LlmAdapter{
    async *stream(req) {
      fixedRounds++;
      const wire = JSON.stringify(req.messages.at(-1));
      assert(wire.includes(raw) && !wire.includes(token));
      if (wire.includes('paused-turn')) {
        await new Promise(resolve => {release = resolve; started();});
      }
      const text = '工程原话不应同步 '+raw;
      yield {type: 'block-start', index: 0, blockType: 'text'};
      yield {type: 'text-delta', index: 0, text};
      yield {type: 'block-end', index: 0, block: {type: 'text', text}};
      yield {type: 'finish', reason: {kind: 'stop'}};
    }
  }
  ctx.llm.registerAdapter(['qx-fixture'], new Fixed());
  const sessionId = 'qx-direct-proof';
  const make = id => ctx.agents.create({sessionId: id, meta: {cwd: workspace}, agentOptions: {provider: 'qx-fixture', model: 'fixture'}});
  handle = await make(sessionId); const {agent} = handle;
  other = await make('different-dsh-window');
  process.env.QX_DSH_HANDOFF_SESSION = sessionId;
  process.env.QX_DSH_HANDOFF_URL = url; process.env.QX_DSH_HANDOFF_TOKEN = token;
  const issue = (text, subject = agent) => ctx.commands.execute(subject, '/qx-handoff '+text, [], AbortSignal.timeout(65000)).then(r => r.result);
  plugin = await ctx.plugin(await import(pathToFileURL(adapter).href), {enabled: true});
  const notMember = await issue('watch 合成项目甲');
  assert.equal(notMember.kind, 'error'); assert.match(notMember.text, /已登记的本机项目/u);
  const selected = await ctx.workspaceRegistry.create(workspace, '合成项目甲');
  await selected.attachSession(sessionId);
  await selected.attachSession(other.agent.session.id);
  assert.deepEqual(new Set(selected.sessionIds), new Set([sessionId, other.agent.session.id]));
  assert.equal((await issue('watch 未绑定窗口', other.agent)).kind, 'error');
  const enter = (subject, kind, text) => subject.followup({id: randomUUID(), role: 'user', source: {kind}, content: [{type: 'text', text: raw+' '+text}]});
  const turn = async(subject, kind, text) => {enter(subject, kind, text); await subject.whenIdle();};
  stage = 'unapproved';
  await turn(agent, 'user', 'no-opt-in');
  assert.equal(fixedRounds, 1); assert.equal(posts.length, 0);
  tell('ready', {version: deps('@deepseek-ai/dsh-agent-loop/package.json').version, registeredNative: true, beforeApprovalPosts: 0});
  const next = async() => {
    for (;;) {
      const input = JSON.parse((await controls.next()).value);
      if (input.action !== 'watch-again')return input;
      assert.equal((await issue('watch 合成项目甲')).kind, 'success');
      tell(input.phase);
    }
  };
  const command = async() => (await next()).action;
  assert.equal(await command(), 'watch');
  stage = 'owner approves watch';
  const watch = await issue('watch 合成项目甲');
  assert.equal(watch.kind, 'success'); assert.match(watch.text, /将同步简短状态/u);
  tell('watched');
  const wait = async count => {for (let i = 0; i<90 && posts.length<count; i++)await delay(20); assert.equal(posts.length, count);};
  const d1 = JSON.parse((await controls.next()).value);
  assert.equal(d1.action, 'private-decision');
  assert.equal((await issue('decision')).text, '当前没有共享决定。');
  tell('unshared');
  const d2 = JSON.parse((await controls.next()).value);
  assert.equal(d2.action, 'share-decision');
  assert.equal((await issue('decision', other.agent)).kind, 'error');
  assert.equal((await issue('decision')).text, '千星共享决定： '+d2.note);
  tell('shared', {modelCalls: fixedRounds, visible: true});
  assert.equal(await command(), 'hide-decision');
  assert.equal((await issue('decision')).text, '当前没有共享决定。'); tell('hidden');
  stage = 'owner-selected desktop notes';
  assert.equal((await issue('experiences', other.agent)).kind, 'error');
  for (;;) {
    const input = await next();
    if (input.action === 'direct')break;
    assert(['experiences', 'decision'].includes(input.action));
    const result = await issue(input.action);
    if (input.expected === null)assert.equal(result.kind, 'error');
    else {
      assert.equal(result.kind, 'success');
      assert.equal(result.text, input.action === 'decision' ? '千星共享决定： '+input.expected :
        (input.expected.length ? '千星分享的经历：\n'+input.expected.join('\n') : '当前没有共享经历。'));
    }
    assert.equal(fixedRounds, 1, 'reading experiences must not invoke a model');
    tell(input.phase);
  }
  stage = 'direct input';
  await turn(agent, 'user', 'direct-first');
  await wait(2);
  assert.deepEqual(posts[0], posts[1]);
  tell('first', {attempts: posts.length, sequence: posts[0].sequence, identicalRetry: true});
  assert.equal(await command(), 'out-of-scope');
  stage = 'relay and alternate window';
  await turn(other.agent, 'user', 'alternate-window');
  await turn(agent, 'qx-handoff', 'relayed-qx-input');
  assert.equal(posts.length, 2);
  tell('skipped');
  assert.equal(await command(), 'direct-again');
  await turn(agent, 'user', 'direct-follow-up'); await wait(3);
  assert.equal(posts[2].status, 'ended'); assert.equal(posts[2].sequence, 2); tell('second');
  assert.equal(await command(), 'stop-turn');
  stage = 'real agent cancellation';
  const begin = new Promise(resolve => {started = resolve;});
  enter(agent, 'user', 'paused-turn'); await begin;
  const canceled = agent.cancel({kind: 'user'}); release(); await canceled; await agent.whenIdle();
  await wait(4);
  assert.equal(posts[3].status, 'stopped'); assert.equal(posts[3].sequence, 3);
  tell('stopped', {sequence: 3});
  assert.equal(await command(), 'after-revoke');
  stage = 'revoked';
  assert.equal((await issue('experiences')).kind, 'error');
  await turn(agent, 'user', 'after-revoke');
  await wait(5);
  // The rejected late report tears down the local observer; a subsequent turn is quiet.
  await delay(200); await turn(agent, 'user', 'one-more');
  assert.equal(posts.length, 5);
  tell('done', {genuineDshFixedRounds: fixedRounds, posts: posts.length, typedOnly: true, revokedThenQuiet: true});
} catch (e) {
  tell('fault', {stage, name: e?.name, message: String(e?.message ?? '').slice(0, 350)});
  process.exitCode = 1;
} finally {
  globalThis.fetch = realFetch;
  await plugin?.dispose(); await other?.dispose(); await handle?.dispose(); input.close();
}
