import assert from 'node:assert/strict';
import test from 'node:test';
import {desktopModel, dialogueModel, modelBackground, modelSelection, modelLabel} from '../dialogue-model.mjs';

const provider = {id: 'service', name: 'private-provider', base_url: 'http://127.0.0.1/local', api_key: 'secret-key', model: 'route-a', model_id: 'first'};
const a = modelSelection(provider, '甲'), b = modelSelection({...provider, model: 'route-b'}, '乙');
const one = {...a, at: 1000, reported: 'observed-a'}, two = {...b, at: 2000, reported: 'observed-b'};
const id = 'web_'+'d'.repeat(32);
const event = {type: 'message', persona_id: 'qx', session: id, peer: id, account: 'local', channel: 'web', origin: {channel: 'web', plugin: 'core'}};
const user = i => ({...event, id: i, qx_turn: i, role: 'user'});
const reply = (i, model) => ({...event, role: 'assistant', qx_turn: i, qx_dialogue_model: model, ts: model.at});
const read = rows => desktopModel({models: [{id: 'first', name: '甲'}]}, provider, id, rows).state;

test('old reply completed late or clock rolled back: use request order, never the active tab', () => {
  const rows = [user('older'), user('newer'), reply('newer', two), reply('older', {...one, at: 3000})];
  const got = read(rows);
  assert.equal(got.status, 'pending');
  assert.equal(got.current.requested, 'route-a');
  assert.equal(got.latest.reported, 'observed-b');
  assert.equal(got.previous.reported, 'observed-a');
  assert.equal(got.changedAt, new Date(2000).toISOString());
  assert.doesNotMatch(JSON.stringify(got), /127\.0|service|secret|receiver|web_|private-provider/);
});

test('non-dialogue rows, unlinked assistant, scoped activity and another identity cannot switch desktop model', () => {
  for (const other of [{peer: 'someone'}, {channel: 'qq'}, {account: 'other'}, {session: 'other'}, {context_scope: 'task'},
      {persona_id: 'another'}, {transient: true}, {origin: {plugin: 'qx-life', channel: 'web'}}, {context_policy: {history_enabled: false}}]) {
    assert.equal(read([user('ignored'), {...reply('ignored', two), ...other}]).latest, null);
  }
  assert.equal(read([reply('no user', two)]).latest, null);
  const old = read([{...event, role: 'assistant', request_usage: {model: 'old-alias'}, ts: 1000}]);
  assert.equal(old.latest.requested, 'old-alias');
  assert.equal(old.latest.reported, null);
});

test('alias, unknown report, renamed configuration and actual report changes stay distinct', () => {
  const same = dialogueModel(b, [one, {...two, reported: one.reported}]);
  assert.equal(same.change, '请求变化、实报相同');
  assert.equal(dialogueModel(a, [one, {...one, reported: null}]).change, null);
  assert.equal(dialogueModel({...a, name: '新名字'}, [one]).status, 'renamed');
  assert.equal(modelBackground(dialogueModel(a, [one]), '晚安。'), null);
  const fallback = {...one, at: 3000, reported: 'observed-c'};
  assert.ok(modelBackground(dialogueModel(a, [one, fallback]), '继续。'));
  const stable = dialogueModel(a, [one, fallback, {...fallback, at: 4000}]);
  assert.equal(modelBackground(stable, '继续。'), null);
  assert.match(modelBackground(stable, '现在用的哪个模型？').content, /observed-c/);
  assert.equal(stable.changedAt, new Date(3000).toISOString());
});

test('labels carry no credentials, URLs, filesystem paths or raw SSE instructions', () => {
  for (const bad of ['secret-key', 'sk-value', 'http://hidden:8080', './abc', 'C:\\a', 'D:/local/model.gguf', 'X\nY', 'alias-127.0.0.1', 'Z'.repeat(1024)])
    assert.equal(modelLabel(bad, provider), null);
  assert.equal(modelLabel('org/model-Preview.2', provider), 'org/model-Preview.2');
  assert.equal(modelLabel('org/models/preview-2026.1', provider), 'org/models/preview-2026.1');
  assert.equal(modelLabel('月白 · 私聊', provider), '月白 · 私聊');
});
