import test from 'node:test';
import assert from 'node:assert/strict';
import {createLifecycleLedger} from '../memory/lifecycle/store.mjs';
import {recallValue, appendRecallItems} from '../memory/cloud.mjs';
import {choose, matchesClaim} from '../migration/recall.mjs';

const observedAt = Date.UTC(2026, 11, 17, 8);
const row = (id, kind, text, subject, world = 'real', certainty = 'stated', status = 'current') => ({
  id, kind, status, text, observedAt,
  claim: {subject, world, certainty, evidenceIds: ['line-'+id]},
});

test('subject and world are facts about a source, not relevance votes, and explicit queries can use a short topic', () => {
  const real = row('a', 'event', '千夏完成了纸鸢。', 'owner');
  const friend = row('b', 'event', '千夏的朋友完成了纸鸢。', 'third-party');
  const dream = row('c', 'event', '千夏梦到完成了纸鸢。', 'owner', 'dream');
  const virtual = row('d', 'event', '千夏在木屋游戏里完成了纸鸢。', 'owner', 'virtual');
  const guess = row('e', 'event', '千夏猜想那幅纸鸢已经完成。', 'owner', 'real', 'uncertain', 'candidate');
  const persona = row('f', 'event', '千星做了纸鸢。', 'persona');
  const all = [friend, dream, virtual, guess, persona, real];
  // Default recall includes real stated facts for owner, joint, and persona (e.g. persona birthday/history),
  // while keeping third-party, dream, virtual, and uncertain claims excluded unless requested.
  assert.deepEqual(all.filter(x => matchesClaim(x)), [persona, real]);
  for (const [filters, source] of [[{subject: 'third-party'}, friend], [{world: 'dream'}, dream],
    [{world: 'virtual'}, virtual], [{subject: 'persona'}, persona], [{certainty: 'uncertain'}, guess]]) {
    const eligible = all.filter(x => matchesClaim(x, filters));
    assert.deepEqual(eligible, [source]);
    assert.deepEqual(choose(eligible, '纸鸢', {rankedIds: all.map(x => x.id), explicitTopic: true}), [source]);
  }
  assert.equal(recallValue(friend).主体, '第三方');
  assert.equal(recallValue(dream).环境, '梦境');
  assert.equal(recallValue(guess).状态, '待核对，不是事实');
  assert.equal(recallValue(guess).依据, '有原话但未确定');
});

test('named preferences need topical overlap while broad preference questions can find the evidence', () => {
  const tea = row('tea', 'preference', '千夏现在偏爱喝茶。', 'owner');
  const pen = row('pen', 'preference', '我喜欢钢笔。', 'owner');
  const rows = [tea, pen];
  for (const question of ['我喜欢薄荷口味吗？', '我喜欢桂花茶吗？'])
    assert.deepEqual(choose(rows, question, {rankedIds: [tea.id, pen.id]}), []);
  assert.ok(choose(rows, '我喜欢喝什么？').some(x => x.id === tea.id));
  assert.deepEqual(choose(rows, '你还记得我喜欢钢笔吗？'), [pen]);
  const confirmed = recallValue(tea);
  const { 整理进度, ...afterAnotherConversation } = recallValue(tea, { pendingAt: observedAt + 1 });
  assert.deepEqual(afterAnotherConversation, confirmed, 'a queued turn is not a judgment on an existing fact');
  assert.equal(整理进度, '后续相关对话尚未整理，没有新的事实结论。');
  assert.deepEqual(recallValue(tea, { pendingAt: observedAt }), confirmed);
  const historical = { ...tea, status: 'superseded' };
  assert.deepEqual(recallValue(historical, { pendingAt: observedAt + 1 }), recallValue(historical));
});

test('context quotes preserve state and a queryable locator, not a misleading head of a long source', () => {
  const old = row('old', 'commitment', '去踩雪。', 'joint', 'real', 'stated', 'superseded');
  old.reason = '对话中取消';
  const long = row('mem-long', 'history', '起初我们说起草木。'.repeat(45)+'最终确定完全相反的选择。', 'joint');
  const items = appendRecallItems([], [old, long], {mode: 'contextual', semanticHits: new Map([['mem-long', {part: 0}]])});
  assert.equal(items[0].value.状态, '已取消');
  assert.equal(items[0].value.主体, '千夏与千星');
  assert.equal(items[0].value.日期, '2026-12-17');
  assert.equal(items[1].value.条目, 'mem-long');
  assert.doesNotMatch(items[1].value.记忆, /草木|相反/u);
  assert.deepEqual(choose([old, long], items[1].value.条目), [long]);
  assert.deepEqual(recallValue({...old, status: 'expired'}).状态, '已取消',
    'the cancellation reason is stronger than merely passing time');
});

test('legacy hybrid fallback admits original World activity receipts, not derived or subsequently relabelled texts', () => {
  const ledger = createLifecycleLedger(':memory:', {clock: () => observedAt+100});
  const scope = {kind: 'private', id: 'fixture', scopeId: 'fixture', persona: 'qx'};
  const record = (id, kind, parents = []) => ledger.record(scope, {id, text: '合成 '+id, classification: 'experience', tier: 'daily',
    occurredAt: observedAt, derivedFrom: parents}, {id: 'source-'+id, type: kind});
  try {
    record('actual', 'activity-completed');
    record('model-echo', 'user-stated', ['actual']);
    record('world-derived', 'activity-completed', ['actual']);
    const promoted = record('relabeled', 'user-stated');
    ledger.confirm(scope, {id: promoted.id, rev: 1, source: {id: 'claimed-world-later', type: 'activity-completed'}});
    assert.equal(ledger.snapshot(scope).records.length, 4);
    assert.deepEqual(ledger.snapshot(scope, [], {worldOnly: true}).records.map(x => x.id), ['actual']);
    assert.deepEqual(ledger.snapshot({...scope, id: 'elsewhere'}, [], {worldOnly: true}).records, []);
    ledger.withdraw(scope, {id: 'actual', rev: 1});
    assert.ok(ledger.snapshot(scope, [], {worldOnly: true}).records.every(x => x.state === 'forgotten' && !x.text));
  } finally {ledger.close();}
});

test('explicit recall can find a short topic that is also a greeting', () => {
  const source = { id: 'named-piece', kind: 'event', text: '我把陶瓷作品取名为早安。' };
  assert.deepEqual(choose([source], '早安', { explicitTopic: true }), [source]);
});
