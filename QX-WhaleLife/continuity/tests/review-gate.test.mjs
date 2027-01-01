import test from 'node:test';
import assert from 'node:assert/strict';
import {installPrivateTurnGate} from '../turn-scope.mjs';

// Deterministic race fixture. Change one piece of trusted state during the
// await in lookup/prepare. Never rely on wall time, user history or transport.
function session(t, during = () => {}) {
  const id = 'web_' + '9'.repeat(32);
  const state = {reads: 0, arrived: 0, model: 0, chunks: [], records: [], active: true,
    context: {history_enabled: true, history_scope: 'session'}};
  const llm = {async chat() { state.model++; return 'MODEL'; }};
  const toolOrder = {};
  const memory = {async sessionMeta() {
    state.reads++;
    return {context: {...state.context}, channel_bindings: state.bindings};
  }};
  const sessions = {config: {memory: {}}, services: {memory, llm, toolOrder},
    identities: new Map([[id, {persona_id: 'qx'}]]),
    async runChat() { return llm.chat({messages: [{role: 'user', content: 'hi'}]}, toolOrder); }};
  const stop = installPrivateTurnGate({sessions, llm, toolOrder}, {
    enabled: () => state.active,
    contextPolicy: (_, p) => ({...p}),
    recognizeLocal: text => state.active && text === 'LOOKUP' ? {role: 'user'} : null,
    async localReply() {
      state.arrived++;
      await during(state);
      return {text: 'ORIGINAL_ONLY', found: true, valid() {return state.accepted !== false;}};
    },
    async prepare(req, turn) {
      state.arrived++;
      await during(state);
      turn.referenceValid = () => true;
      return {...req, messages: [{role: 'user', content: 'REFERENCE_ONLY'}, ...req.messages]};
    },
    publish: event => state.records.push(event),
  });
  t.after(stop);
  state.stop = stop;
  const route = {channel: 'web', account: 'local', peer: id, persona: 'qx',
    origin: {plugin: 'core', channel: 'web', platform: '控制台'}};
  const run = (text = 'LOOKUP') => sessions.runChat(id, text, chunk => state.chunks.push(chunk),
    new AbortController().signal, undefined, 'qx', route, false, {}, {tryFinish: () => !state.pending});
  return {run, state};
}

test('local original text reaches its operator only; no model call, no body or key in audit', async t => {
  const {run, state} = session(t);
  assert.equal(await run(), 'ORIGINAL_ONLY');
  assert.equal(state.model, 0);
  assert.deepEqual(state.chunks, ['ORIGINAL_ONLY']);
  assert.equal(state.records.find(x => x.stage === 'local-verbatim')?.found, true);
  assert.doesNotMatch(JSON.stringify(state.records), /ORIGINAL_ONLY|LOOKUP|web_/);
});

for (const [reason, mutate] of Object.entries({
  'history disabled': s => {s.context.history_enabled = false;},
  'history narrowed': s => {s.context.history_scope = 'persona';},
  'plugin stopped': s => {s.active = false;},
  'source revoked': s => {s.accepted = false;},
  'new binding': s => {s.bindings = {qq: {}};},
  'late message': s => {s.pending = true;},
})) {
  test('recheck local quote before display: '+reason, async t => {
    const {run, state} = session(t, mutate);
    const reply = await run().catch(error => error.message);
    assert.equal(state.arrived, 1);
    assert.ok(state.reads >= 2);
    assert.equal(state.model, 0);
    assert.doesNotMatch(JSON.stringify([reply, state.chunks, state.records]), /ORIGINAL_ONLY/);
    assert.equal(state.records.some(row => row.found), false);
  });
}

test('admit a stable reference but prevent model dispatch after a history-policy change', async t => {
  const good = session(t);
  assert.equal(await good.run('NORMAL'), 'MODEL');
  assert.equal(good.state.model, 1);
  for (const patch of [{history_enabled: false}, {history_scope: 'persona'}]) {
    const {run, state} = session(t, s => Object.assign(s.context, patch));
    await assert.rejects(run('NORMAL'), /变化|不满足|授权/u);
    assert.equal(state.arrived, 1);
    assert.equal(state.model, 0);
  }
});
