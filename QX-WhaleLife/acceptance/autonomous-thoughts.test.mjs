import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLifeEngine} from '../native-life/world.mjs';

const scope = 'qq:fixture';
const me = {author: 'qx', origin: 'qq', ref: 'qq:71'};
const owner = {author: 'owner', origin: 'owner', ref: 'owner:abc'};
function setup(t) {
  let at = Date.parse('2026-12-17T10:00:00+08:00');
  const world = createLifeEngine(':memory:', {now: () => at});
  t.after(() => world.close());
  return {world, thoughts: world.thoughts, advance: min => {at += min*60000;}};
}

test('owner suggestions are optional; no auto-plan, cross-scope read, silent promotion or change to a real reminder', t => {
  const {world, thoughts, advance} = setup(t);
  const {id} = thoughts.change(scope, owner, {action: 'add', text: '或许可以晒晒太阳', author: 'qx', scope: 'other'});
  assert.equal(thoughts.view(scope)[0].author, 'owner');
  assert.equal(thoughts.change(scope, me, {action: 'edit', id, text: '这是我想做的'}).ok, false);
  assert.deepEqual(thoughts.ready('other'), []);
  assert.equal(thoughts.change('other', me, {action: 'drop', id}).ok, false);
  assert.equal(thoughts.change(scope, me, {action: 'drop', id}).ok, true);
  assert.equal(world.snapshot().pending, 0);
  const reminder = world.schedule({title: '取包裹', dueAt: world.snapshot().now+60000});
  advance(1); world.tick();
  assert.equal(world.snapshot().activities.find(row => row.id === reminder.id).state, 'due');
  assert.equal(thoughts.ready(scope).length, 0);
});

test('self-written edits, retention, postponement, expiry, covered, merging and source rollback', t => {
  const {thoughts, advance} = setup(t);
  const edit = op => thoughts.change(scope, me, op);
  const {id} = edit({action: 'add', text: '给千夏看叶子', visibility: 'share'});
  assert.equal(edit({action: 'add', text: '给千夏看叶子', visibility: 'share'}).id, id);
  assert.equal(edit({action: 'edit', text: '再看叶脉', id}).ok, true);
  assert.equal(edit({action: 'keep', id}).ok, true);
  assert.equal(thoughts.ready(scope)[0].visibility, 'next');
  assert.equal(edit({action: 'later', id, minutes: 60}).ok, true);
  assert.equal(thoughts.ready(scope).length, 0);
  advance(60);
  assert.equal(thoughts.ready(scope)[0].text, '再看叶脉');
  const other = thoughts.change(scope, {...me, ref: 'qq:72'}, {action: 'add', text: '找找花苞'});
  assert.equal(edit({action: 'merge', id, mergeId: other.id, text: '再看叶脉与花苞'}).ok, true);
  assert.deepEqual(thoughts.ready(scope).map(r => r.id), [id]);
  thoughts.retract(scope, 'qq:72');
  assert.deepEqual(thoughts.ready(scope), []);
  const {id:privateId} = edit({action: 'add', text: '只留给我自己', visibility: 'self'});
  assert.equal(edit({action: 'edit', id: privateId, text: '想法', visibility: 'share'}).ok, false);
  assert.doesNotMatch(JSON.stringify(thoughts.view(scope)), /只留给我自己/);
  const item = edit({action: 'add', text: '放到下午', ttlMinutes: 15});
  advance(16);
  assert.equal(edit({action: 'edit', id: item.id, text: '不再适用'}).ok, false);
  assert.equal(thoughts.ready(scope).length, 0);
  const mentioned = edit({action: 'add', text: '已经听千夏讲过啦'});
  assert.equal(edit({action: 'covered', id: mentioned.id}).ok, true);
  assert.equal(thoughts.ready(scope).length, 0);
});

test('a scheduled or similar title is not an observed event; matching owner completion is linked without inventing a photo', t => {
  const {world, thoughts, advance} = setup(t);
  const bloom = world.schedule({title: '番茄开花', dueAt: world.snapshot().now});
  const {id} = thoughts.change(scope, me, {action: 'add', text: '想把第一朵花拍给千夏看', when: '番茄开花', visibility: 'share'});
  const other = world.schedule({title: '番茄开花了吗', dueAt: world.snapshot().now});
  world.tick(); world.complete(other.id);
  advance(30); assert.deepEqual(thoughts.ready(scope), []);
  world.complete(bloom.id);
  const [candidate] = thoughts.ready(scope);
  const proof = world.recentEvents().find(e => e.id === candidate.event);
  assert.equal(proof.activityId, bloom.id); assert.equal(proof.type, 'owner-completed');
  assert.equal(proof.class, 'owner-reported');
  assert.equal(candidate.id, id); assert.equal(candidate.photo, undefined);
  assert.equal(thoughts.change(scope, me, {action: 'covered', id}).ok, true);
  assert.deepEqual(thoughts.ready(scope), []);
});

test('contact uses the World clock, merged wakes, midnight quiet time and a durable upper bound, not a quota', t => {
  const {world, thoughts, advance} = setup(t);
  const {contact} = thoughts;
  const arm = patch => {
    const {rev, settings} = contact.view(scope);
    assert.equal(contact.configure(scope, {rev, settings: {...settings, ...patch}}), true);
  };
  const offer = () => contact.begin(scope, null);
  function reason(expected) {
    assert.equal(offer(), undefined); assert.equal(contact.view(scope).reason, expected);
  }
  const note = text => thoughts.change(scope, me, {action: 'add', text, visibility: 'share'});
  const {id} = note('窗台的花');
  reason('off'); arm({enabled: true}); reason('warmup');
  advance(5); contact.human(scope); reason('cooldown');
  advance(29); reason('cooldown'); advance(1);
  const first = offer();
  assert.equal(first.item.id, id);
  assert.equal(offer(), undefined);
  assert.equal(contact.current(first, null), true);
  assert.equal(contact.current(first, 'resting'), false);
  contact.human(scope); assert.equal(contact.submit(first, null), false); contact.finish(first, 'changed');
  advance(31); reason('waiting');
  assert.equal(contact.configure(scope, {rev: contact.view(scope).rev, pauseMinutes: 60}), true);
  note('这一次留着'); reason('paused');
  advance(12*60); reason('quiet');
  advance(90); reason('quiet');
  advance(8*60); reason('waiting');
  note('白天见'); const wake = offer();
  assert.equal(contact.current(wake, null), true); arm({dailyCap: 0}); assert.equal(contact.submit(wake, null), false);
  contact.finish(wake, 'changed'); reason('limit'); advance(2);
  arm({dailyCap: 1, cooldownMinutes: 0}); note('不必每天都聊');
  const delivered = offer();
  assert.equal(contact.submit(delivered, null), true); contact.finish(delivered, 'sent');
  contact.human(scope); note('留到下次'); reason('limit');
  assert.equal(world.snapshot().pending, 0);
});

test('confirmed content alone is eligible; a closed thought, expired source or decision to stay silent is not recycled', t => {
  const {thoughts, advance} = setup(t);
  const {contact} = thoughts;
  const {settings} = contact.view(scope);
  contact.configure(scope, {rev: 0, settings: {...settings, warmupMinutes: 0, enabled: true}});
  const make = text => thoughts.change(scope, me, {action: 'add', visibility: 'share', text});
  make('适合分享');
  for (const text of ['私藏一', '私藏二', '私藏三', '私藏四'])thoughts.change(scope, me, {action: 'add', visibility: 'self', text});
  const offer = contact.begin(scope, null);
  assert.equal(offer.item.text, '适合分享');
  assert.doesNotMatch(JSON.stringify(offer), /私藏/);
  contact.finish(offer, 'silent'); advance(2);
  assert.equal(contact.begin(scope, null), undefined);
  const {id} = make('已经聊了');
  const other = contact.begin(scope, null); assert.equal(other.item.id, id);
  thoughts.change(scope, me, {id, action: 'covered'});
  assert.equal(contact.submit(other, null), false); contact.finish(other, 'changed');
  advance(2); make('收回中'); const pending = contact.begin(scope, null);
  thoughts.retract(scope, me.ref);
  assert.equal(contact.current(pending, null), false);
});

test('a friend has one cooldown and one day budget even across listening, model switches and unconfirmed delivery', t => {
  const {thoughts, advance} = setup(t), {contact} = thoughts;
  const owner = 'friend:same-endpoint-account-peer';
  const second = 'qq:another-model';
  contact.human(owner);
  for (const key of [scope, second]) {
    const {settings} = contact.view(key);
    contact.configure(key, {rev: 0, settings: {...settings, enabled: true, dailyCap: 1, warmupMinutes: 0}});
    thoughts.change(key, me, {action: 'add', text: key, visibility: 'share'});
    assert.equal(contact.begin(key, null, null, owner), undefined);
    assert.equal(contact.view(key).reason, 'cooldown');
  }
  advance(31);
  const offer = contact.begin(scope, null, null, owner);
  assert.equal(contact.submit(offer, null), true);
  contact.finish(offer, 'unknown');
  contact.human(owner);
  advance(31);
  for (const key of [scope, second]) {
    assert.equal(contact.begin(key, null, null, owner), undefined);
    assert.equal(contact.view(key).reason, 'limit');
  }
  assert.equal(thoughts.view(scope)[0].status, 'unknown');
  assert.deepEqual(thoughts.ready(second).map(x => x.text), [second]);
});

test('an overnight contact opportunity ages out without consuming the thought or canceling explicit reminders', t => {
  const {world, thoughts, advance} = setup(t), {contact} = thoughts;
  const noTarget = scope+':no-target';
  advance(13*60); // 23:00 local, same process throughout.
  const bloom = world.schedule({title: '桂花初开', dueAt: world.snapshot().now});
  for (const key of [scope, noTarget]) {
    contact.configure(key, {rev: 0, settings: {...contact.view(key).settings, enabled: true}});
    thoughts.change(key, me, {action: 'add', text: '晚一点想说的旧话', visibility: 'share', minutes: 90});
    thoughts.change(key, me, {action: 'add', text: '新花会是另外一次机会', visibility: 'share', when: '桂花初开', minutes: 90});
    thoughts.change(key, me, {action: 'add', text: '明早十点再想', visibility: 'share', minutes: 11*60});
  }
  const plan = world.schedule({title: '中午取信', dueAt: world.snapshot().now+12*3600000});
  advance(10*60);
  assert.equal(contact.begin(scope, 'offline'), undefined);
  advance(5);
  for (const key of [scope, noTarget]) {
    assert.equal(contact.begin(key), undefined, 'missed overnight opportunity must not replay when the target returns');
    assert.equal(contact.view(key).reason, 'waiting');
    assert.deepEqual(thoughts.ready(key).map(x => x.text), ['晚一点想说的旧话']);
  }
  assert.equal(world.snapshot().activities.find(x => x.id === plan.id).state, 'scheduled');
  world.tick(); world.complete(bloom.id);
  const fresh = contact.begin(scope);
  assert.equal(fresh.item.text, '新花会是另外一次机会');
  assert.ok(world.recentEvents().some(e => e.id === fresh.event && e.activityId === bloom.id));
  contact.finish(fresh, 'silent');
  assert.equal(contact.begin(scope), undefined);
  advance(55);
  assert.equal(contact.begin(scope).item.text, '明早十点再想', 'an intentional delay is a fresh opportunity when its time arrives');
});

test('a genuine cooldown can be longer than the opportunity grace without consuming the thought', t => {
  const {thoughts, advance} = setup(t), {contact} = thoughts;
  contact.configure(scope, {rev: 0, settings: {...contact.view(scope).settings, enabled: true, cooldownMinutes: 60}});
  contact.human(scope);
  const {id} = thoughts.change(scope, me, {action: 'add', text: '说完话留个小尾巴', visibility: 'share'});
  advance(59);
  assert.equal(contact.begin(scope), undefined);
  assert.equal(contact.view(scope).reason, 'cooldown');
  advance(1);
  assert.equal(contact.begin(scope).item.id, id);
});

test('a silent fresh-review reflection does not suppress a linked event arriving inside the one-minute check throttle', t => {
  const {world, thoughts} = setup(t), {contact} = thoughts;
  // 10:00 fixture is daytime: make the review explicit, as the evening auto-review
  // would, then leave the same real World/contact state used by production.
  const watering = world.schedule({title: '番茄刚浇水', dueAt: world.snapshot().now});
  world.tick();
  assert.equal(world.snapshot().diaries.length, 0);
  world.tick({reviewNow: true});
  const review = world.snapshot().events.find(e => e.type === 'local-review');
  assert.ok(review); assert.equal(world.snapshot().diaries.length, 1);
  thoughts.change(scope, me, {action: 'add', text: '番茄开花时想给千夏看', when: '番茄开花', visibility: 'share'});
  contact.configure(scope, {rev: 0, settings: {...contact.view(scope).settings,
    enabled: true, warmupMinutes: 0, cooldownMinutes: 0, quietFrom: 0, quietTo: 0, dailyCap: 1}});
  const reflection = contact.begin(scope, null, review);
  assert.ok(reflection); assert.equal(reflection.item, undefined); assert.equal(reflection.event, review.id);
  contact.finish(reflection, 'silent');
  assert.equal(contact.view(scope).reason, 'silent');
  // No clock jump and no retry of the reflection: the owner's completion is a
  // new confirmed event in the same millisecond. s.checked must only throttle
  // periodic polling, not swallow this linked opportunity.
  const bloom = world.schedule({title: '番茄开花', dueAt: world.snapshot().now});
  world.tick();
  world.complete(bloom.id);
  const linked = contact.begin(scope, null);
  assert.ok(linked, 'new linked opportunity was suppressed');
  assert.equal(linked.item.event, world.snapshot().events.find(e => e.activityId === bloom.id && e.type === 'owner-completed').id);
  assert.equal(linked.item.text, '番茄开花时想给千夏看');
});
