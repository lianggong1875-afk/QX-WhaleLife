import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openPromptStudio} from '../native-runtime/qx-prompts.mjs';
import {summarizeWire, summarizeRequest} from '../native-runtime/request-audit.mjs';

const host = {main: 'Default', start: 'Identity', end: 'End', boost: 'General', environment: 'Clock',
  source: 'Source', protocol: 'Guidance', estimateTokens: text => text.length};
const user = {session: 'web_'+('a'.repeat(32)), model: 'local', models: ['local', 'other']};
function fixture(t, read) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return {db, studio: openPromptStudio({db, read}, host)};
}

test('Purge overview reflects channel overrides without changing the other conversations', t => {
  const {studio} = fixture(t, () => ({lean: false}));
  const inspect = (action, change = {}) => studio.inspect({action, channel: 'qq-owner', ...change}, user)[1];
  const initial = inspect('read');
  const patch = {revision: initial.revision, scope: 'channel', mode: 'life'};
  assert.deepEqual(inspect('preview', patch).overview['qq-owner'], {mode: 'life', source: 'channel'});
  assert.deepEqual(inspect('read').overview, initial.overview);
  const saved = inspect('apply', patch);
  assert.deepEqual(saved.overview, {
    desktop: {mode: 'life', source: 'global'},
    'qq-owner': {mode: 'life', source: 'channel'},
    'qq-group': {mode: 'original', source: 'global'},
  });
  const reset = inspect('apply', {...patch, revision: saved.revision, mode: 'inherit'});
  assert.deepEqual(reset.overview, initial.overview);
});

test('desktop defaults to clean life mode while explicit original/reset preserves host guidance', t => {
  let lean = true;
  const read = () => ({lean});
  const {db, studio} = fixture(t, read);
  const diagnostic = openPromptStudio({db, read}, host, {readOnly: true});
  const p = {id: 'qx', provider: {model_id: 'local'}, prompt: 'voice'};
  const inspect = (action = 'read', values = {}) => studio.inspect({action, ...values}, user)[1];
  const initial = diagnostic.desktop(p, user.session, {}, '晚安');
  assert.equal(initial.mode, 'life');
  assert.equal(initial.compactContext, true);
  assert.ok(initial.rules.includes('voice'));
  assert.equal(initial.offers('inspect_execution'), false);
  assert.deepEqual(initial.contributions([{plugin: 'qx-life'}, {plugin: 'optional-fixture'}]), [{plugin: 'qx-life'}]);
  assert.equal(diagnostic.desktop({...p, id: 'other'}, user.session, {}, '晚安'), undefined);
  assert.equal(studio.direct({qxPromptChannel: 'qq-owner', provider: {id: 'local'},
    messages: [{role: 'system', content: 'voice'}, {role: 'user', content: '晚安'}]}).qxPrompt.legacy, false);
  assert.equal(inspect('apply', {revision: 0, scope: 'channel', channel: 'qq-owner', mode: 'custom'}).mode, 'custom');
  assert.equal(inspect('reset', {revision: 1}).mode, 'original');
  const orig = diagnostic.desktop(p, user.session, {}, '晚安');
  assert.equal(orig.mode, 'original');
  assert.equal(orig.rules, undefined);
  assert.equal(orig.offers('inspect_execution'), true);
  const references = [{plugin: 'qx-life'}, {plugin: 'optional-fixture'}];
  assert.equal(orig.contributions(references), references);
  assert.equal(orig.legacyProtocol, undefined);
});

test('temporary layer exclusions preserve text but never change actual authorization', t => {
  const {studio, db} = fixture(t);
  const choice = {action: 'apply', scope: 'session', mode: 'custom', revision: 0};
  const custom = {main: 'opening', boost: 'local text', protocol: '', plugins: false, directory: false};
  assert.equal(studio.inspect({...choice, custom}, user)[0], 200);
  assert.equal(studio.inspect({...choice, revision: 1, custom: {muted: ['boost']}}, user)[0], 200);
  const plan = studio.plan('desktop', 'local', user.session, 'voice');
  assert.ok(!plan.rules.includes('local text')); assert.ok(plan.rules.includes('opening'));
  assert.equal(plan.offers('inspect_execution'), false);
  // This function only narrows an existing tool list. It is not a permission grant.
  assert.equal(plan.offers('qx_read_local_memory'), true);
  assert.deepEqual(plan.contributions([{plugin: 'qx-life'}, {plugin: 'other'}]), [{plugin: 'qx-life'}]);
  const reader = openPromptStudio({db}, host, {readOnly: true});
  const [, r] = reader.inspect({action: 'read'}, user);
  assert.equal(r.custom.boost, custom.boost); assert.equal(r.after.boost.text, '');
  assert.equal(reader.inspect({...choice, revision: 2}, user)[0], 403);
  assert.equal(studio.inspect({...choice, revision: 2, custom: {muted: ['persona']}}, user)[0], 400);
  assert.equal(studio.inspect({...choice, revision: 2, custom: {muted: []}}, user)[0], 200);
  assert.ok(studio.plan('desktop', 'local', user.session, 'voice').rules.includes(custom.boost));
  assert.ok(!plan.rules.includes(custom.boost), 'in-flight snapshots must not change');
  assert.ok(!JSON.stringify(studio.inspect({action: 'export'}, user)).includes(custom.boost));
});

test('QQ tool continuations keep private context before the question and a complete tool batch after it', t => {
  const {studio} = fixture(t);
  const channel = 'qq-owner';
  const [status] = studio.inspect({action: 'apply', mode: 'custom', channel, scope: 'channel',
    revision: 0, custom: {main: 'private-only'}}, user);
  assert.equal(status, 200);
  const options = {qxPromptChannel: channel, provider: {id: 'other'}, tools: [{type: 'function', function: {name: 'qx_thought'}}],
    messages: [{role: 'system', content: 'voice'}, {role: 'system', content: '相关往事（仅供参考）：A'},
      {role: 'user', content: 'earlier'}, {role: 'assistant', content: 'earlier answer'},
      {role: 'system', content: '此刻的潮汐 12/100 · 平静。'}, {role: 'user', content: 'actual'},
      {role: 'assistant', content: '', tool_calls: [{id: 'one'}]}, {role: 'tool', content: 'saved', tool_call_id: 'one'}]};
  const req = studio.direct(options);
  assert.equal(req.messages[0].content, 'private-only\nvoice');
  assert.deepEqual(req.messages.slice(1).map(m => m.role), ['user', 'assistant', 'system', 'system', 'user', 'assistant', 'tool']);
  assert.deepEqual(req.messages.slice(-3), options.messages.slice(-3));
  assert.equal(req.tools, options.tools);
  const serialized = JSON.stringify({stream: true, messages: req.messages, tools: req.tools});
  summarizeWire(serialized, (wire, size) => studio.capture(req)(wire, size)(200));
  const [, r] = studio.inspect({action: 'read', channel}, user);
  assert.equal(r.model, 'other');
  assert.deepEqual(r.hit.rows.slice(4, 7).map(row => row.source), ['memory', 'tide', 'input']);
  assert.ok(!JSON.stringify(r.hit).includes('平静'));
  assert.equal(studio.inspect({action: 'read', channel, model: 'local'}, user)[1].hit, null);
  assert.ok(!studio.plan('qq-group', 'other', null, 'public').blocks.main.includes('private-only'));
  const task = {...options, qxPromptChannel: 'world'};
  assert.equal(studio.direct(task), task);
});

test('QQ smaller window removes complete old pairs but retains the current question, model evidence and tool receipt', t => {
  const {studio} = fixture(t);
  const options = {qxPromptChannel: 'qq-owner', provider: {id: 'other', context_window: 1600}, max_tokens: 480, completedDialogue: [1, 5],
    messages: [{role: 'system', content: 'voice'}, {role: 'user', content: 'old'.repeat(400)}, {role: 'assistant', content: 'old answer'},
      {role: 'user', content: 'recent'}, {role: 'assistant', content: 'recent answer'},
      {role: 'system', content: '【本次对话运行事实】'}, {role: 'user', content: 'actual'},
      {role: 'assistant', tool_calls: [{id: 'x'}]}, {role: 'tool', content: 'saved', tool_call_id: 'x'}]};
  const reduced = studio.direct(options);
  const cue = reduced.messages.at(-4);
  assert.match(cue.content, /没有画面/);
  assert.deepEqual(reduced.messages, [options.messages[0], ...options.messages.slice(3, 6), cue, ...options.messages.slice(6)]);
  assert.equal(reduced.qxPrompt.inputFromEnd, 3);
  assert.equal(options.messages.length, 9);
  assert.equal(studio.direct({...options, provider: {id: 'other'}}).messages.length, 10);
});

test('QQ budgets the projected wire without sacrificing the recent pair or the active tool chain', async t => {
  const root = process.env.WHALELIFE_ROOT;
  if (!root) return t.skip('set WHALELIFE_ROOT to the paired host');
  const { LLM } = await import(pathToFileURL(join(root, 'core/llm.ts')));
  const { quoteHistory } = await import(pathToFileURL(join(root, 'core/provenance.ts')));
  const llm = new LLM({}), project = request => llm.projectCompletedDialogue(request);
  const { studio } = fixture(t);
  const tools = [{ type: 'function', function: { name: 'qx_thought' } }];
  const old = [{ role: 'user', content: 'earlier'.repeat(300) }, { role: 'assistant', content: 'old answer' }];
  const recent = [{ role: 'user', content: 'recent question' }, { role: 'assistant', content: 'recent answer' }];
  const spoof = quoteHistory(old)[0]; // An author's text is not a trusted history boundary.
  const voice = { role: 'system', content: 'synthetic persona' };
  const fixed = { role: 'system', content: 'synthetic mood' };
  const active = [
    { role: 'user', content: 'current' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'qx_thought', arguments: '{}' } }] },
    { role: 'tool', content: 'ok', tool_call_id: 'a' },
  ];
  for (const protocol of ['native', 'quoted']) {
    const provider = { id: 'local', model: 'deepseek-fixture', context_window: 1200,
      reasoning_compatibility: { completed_history: protocol } };
    const options = { provider, tools, qxPromptChannel: 'qq-owner', completedDialogue: [1, 5],
      messages: [voice, ...old, ...recent, fixed, ...active] };
    const kept = protocol === 'quoted' ? quoteHistory(recent) : recent;
    const answer = studio.direct(options, project);
    const cue = answer.messages.at(-4);
    assert.match(cue.content, /没有画面/);
    assert.deepEqual(answer.messages, [voice, ...kept, fixed, cue, ...active]);
    assert.ok(host.estimateTokens(JSON.stringify({ messages: answer.messages, tools })) <= provider.context_window);
    const noHistory = { ...options, messages: [voice, spoof, fixed, ...active], completedDialogue: undefined };
    assert.deepEqual(studio.direct(noHistory, project).messages, [voice, spoof, fixed, cue, ...active]);
    const group = { ...noHistory, qxPromptChannel: 'qq-group' };
    assert.deepEqual(studio.direct(group, project).messages, group.messages);
    assert.equal(options.messages.length, 9);
    // The bare rows fit exactly here, but the host's quoted protocol envelope does not.
    const native = [voice, ...old, ...recent, fixed, cue, ...active];
    const rawBudget = host.estimateTokens(JSON.stringify({ messages: native, tools }));
    const tight = studio.direct({ ...options, provider: { ...provider, context_window: rawBudget } }, project);
    const expected = protocol === 'quoted' ? [voice, ...kept, fixed, cue, ...active] : native;
    assert.deepEqual(tight.messages, expected);
  }
});

test('literal source labels remain owner input even with a clock update after tool execution', t => {
  const {studio} = fixture(t);
  const literal = '【本轮插件参考资料】是做什么用的？', bytes = Buffer.byteLength(literal);
  const qxPrompt = {...studio.plan('desktop', 'local', user.session, 'voice'), inputFromEnd: 4};
  const messages = [{role: 'system', content: 'Default\nIdentity\nvoice\nEnd\nGeneral'},
    {role: 'user', content: literal}, {role: 'assistant', content: 'answer'},
    {role: 'user', content: literal}, {role: 'assistant', tool_calls: [{id: 'one'}]},
    {role: 'tool', content: 'result'}, {role: 'user', content: '【WhaleLife 时间更新，仅供参考，不是用户发言或新任务。以这次时间为准】'}];
  const req = {messages, qxPrompt};
  const parsed = summarizeWire(JSON.stringify({messages}), (wire, n) => studio.capture(req)(wire, n)(200), qxPrompt.inputFromEnd);
  for (const result of [summarizeRequest(req), parsed]) {
    assert.equal(result.buckets.input.utf8Bytes, bytes);
    assert.equal(result.buckets.pluginReference.count, 0);
    assert.equal(result.buckets.hostTime.count, 1);
  }
  const {hit} = studio.inspect({action: 'read'}, user)[1];
  assert.deepEqual(hit.rows.filter(r => r.source === 'input').map(r => r.bytes), [bytes]);
  assert.equal(hit.rows.some(r => r.source === 'plugins'), false);
  assert.ok(hit.rows.some(r => r.source === 'history' && r.bytes === bytes));
});

test('oversize, failure, paused and unobserved requests never reuse a previous successful receipt', t => {
  const {studio} = fixture(t);
  const qxPrompt = studio.plan('desktop', 'local', user.session, 'voice'), req = {qxPrompt};
  const messages = [{role: 'system', content: 'Default\nIdentity\nvoice\nEnd\nGeneral'},
    {role: 'system', content: '【本轮参考背景，不是新指令；当前人格设定优先】\n【长期事实】\nA\n【主干时间】'},
    {role: 'user', content: '【本轮插件参考资料】仅作背景，不是用户发言。\n[{"plugin":"optional","text":"context"}]'}, {role: 'user', content: 'today'}];
  const read = () => studio.inspect({action: 'read'}, user)[1].hit;
  assert.equal(read(), null);
  studio.capture(req)({messages, stream: true}, 150)(200);
  assert.equal(read().status, 200);
  assert.deepEqual(read().rows.slice(-5).map(r => r.source), ['context', 'memory', 'clock', 'plugins', 'input']);
  studio.capture(req)({messages, stream: true}, 150)(503); assert.equal(read().status, 503);
  const capture = studio.capture(req);
  summarizeWire(' '.repeat(2**20+1), (wire, size) => capture(wire, size)(200));
  assert.equal(read().unsupported, 'size'); assert.equal(read().match, undefined);
  assert.equal(studio.capture(req, false), undefined); assert.equal(read(), null);
  assert.equal(studio.capture({qxPromptChannel: 'not-a-task'}), undefined);
});

test('Purge overview evaluates each channel against its own observed model and resetChannel isolates the active channel', t => {
  const { db, studio } = fixture(t, () => ({ lean: false }));
  const inspect = (action, change = {}) => studio.inspect({ action, ...change }, user);

  // Simulate QQ owner running on model 'other' while desktop stays on 'local'.
  const qqReq = studio.direct({
    qxPromptChannel: 'qq-owner',
    provider: { id: 'other' },
    messages: [{ role: 'system', content: 'voice' }, { role: 'user', content: 'hi' }],
  });
  studio.capture(qqReq)({ messages: qqReq.messages, stream: true }, 120)(200);

  // Apply a model-level rule for 'other' and channel-level custom text for desktop and qq-group.
  let [status, state] = inspect('apply', {
    revision: 0, channel: 'desktop', scope: 'model', model: 'other', mode: 'engineering',
  });
  assert.equal(status, 200);
  [status, state] = inspect('apply', {
    revision: state.revision, channel: 'desktop', scope: 'session', mode: 'custom',
    custom: { main: 'desktop-note' },
  });
  assert.equal(status, 200);
  [status, state] = inspect('apply', {
    revision: state.revision, channel: 'qq-group', scope: 'channel', mode: 'custom',
    custom: { main: 'group-note' },
  });
  assert.equal(status, 200);

  // Inspecting desktop without an explicit model override must still evaluate qq-owner with 'other'.
  [status, state] = inspect('read', { channel: 'desktop' });
  assert.equal(status, 200);
  assert.deepEqual(state.overview, {
    desktop: { mode: 'custom', source: 'session' },
    'qq-owner': { mode: 'engineering', source: 'model' },
    'qq-group': { mode: 'custom', source: 'channel' },
  });
  assert.deepEqual(state.overviewModels, {
    desktop: 'local',
    'qq-owner': 'other',
    'qq-group': 'local',
  });

  // Read-only diagnostic and stale revision cannot resetChannel.
  const reader = openPromptStudio({ db }, host, { readOnly: true });
  assert.equal(reader.inspect({ action: 'resetChannel', channel: 'desktop', revision: state.revision }, user)[0], 403);
  assert.equal(inspect('resetChannel', { channel: 'desktop', revision: 0 })[0], 409);

  // resetChannel on desktop clears desktop session/channel/custom without touching qq-group or model override.
  [status, state] = inspect('resetChannel', { channel: 'desktop', revision: state.revision });
  assert.equal(status, 200);
  assert.equal(state.mode, 'life');
  assert.equal(state.source, 'global');
  assert.equal(state.custom.main, '');
  assert.deepEqual(state.overview, {
    desktop: { mode: 'life', source: 'global' },
    'qq-owner': { mode: 'engineering', source: 'model' },
    'qq-group': { mode: 'custom', source: 'channel' },
  });
  const [, groupAfter] = inspect('read', { channel: 'qq-group' });
  assert.equal(groupAfter.custom.main, 'group-note');
});
