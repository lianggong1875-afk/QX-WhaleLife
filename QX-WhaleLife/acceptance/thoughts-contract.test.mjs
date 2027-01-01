import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createLifeEngine} from '../native-life/world.mjs';

const scope = 'qq:fixture-same-owner';
const me = {author: 'qx', origin: 'qq', ref: 'qq:contract-1'};
const owner = {author: 'owner', origin: 'owner', ref: 'owner:contract-1'};
function setup(t) {
  let at = Date.parse('2026-12-17T10:00:00+08:00');
  const world = createLifeEngine(':memory:', {now: () => at});
  t.after(() => world.close());
  return {world, thoughts: world.thoughts, advance: min => {at += min*60000;}};
}

test('add/get/list/ready tell the truth for private, ordinary, delayed and conditional thoughts', t => {
  const {world, thoughts, advance} = setup(t);
  const privateAdd = thoughts.change(scope, me, {action: 'add', text: '只想自己留一句', visibility: 'self'});
  assert.equal(privateAdd.ok, true); assert.equal(privateAdd.saved, true);
  assert.equal(privateAdd.duplicate, false);
  assert.equal(privateAdd.item.text, '只想自己留一句');
  assert.deepEqual(privateAdd.item.trigger, {kind: 'private', eligible: false});
  assert.equal(thoughts.ready(scope).length, 0);
  assert.doesNotMatch(JSON.stringify(thoughts.view(scope)), /只想自己留一句/u);
  assert.equal(thoughts.change(scope, me, {action: 'get', id: privateAdd.id}).item.text, '只想自己留一句');
  assert.ok(thoughts.change(scope, me, {action: 'list'}).items.some(x => x.id === privateAdd.id && x.text === '只想自己留一句'));

  const ordinary = thoughts.change(scope, me, {action: 'add', text: '普通的念头', visibility: 'share'});
  assert.deepEqual(ordinary.item.trigger, {kind: 'open', eligible: true});
  assert.deepEqual(thoughts.change(scope, me, {action: 'ready'}).items.map(x => x.id), [ordinary.id]);
  const duplicate = thoughts.change(scope, me, {action: 'add', text: '普通的念头', visibility: 'share'});
  assert.equal(duplicate.id, ordinary.id); assert.equal(duplicate.duplicate, true); assert.equal(duplicate.saved, true);
  assert.equal(thoughts.change(scope, me, {action: 'list'}).total, 2);

  const delayed = thoughts.change(scope, me, {action: 'add', text: '稍后再想', visibility: 'share', minutes: 45});
  assert.equal(delayed.item.trigger.kind, 'delay');
  assert.equal(delayed.item.afterAt, Date.parse('2026-12-17T10:45:00+08:00'));
  assert.ok(thoughts.change(scope, me, {action: 'list'}).items.some(x => x.id === delayed.id));
  assert.equal(thoughts.ready(scope).some(x => x.id === delayed.id), false);
  advance(45); assert.ok(thoughts.ready(scope).some(x => x.id === delayed.id));

  world.schedule({title: '合成花期', dueAt: world.snapshot().now+60000});
  const conditional = thoughts.change(scope, me, {action: 'add', text: '开花时讲给你听', visibility: 'share', when: '合成花期'});
  assert.deepEqual(conditional.item.trigger, {kind: 'event', when: '合成花期', event: null, confirmed: false});
  assert.ok(thoughts.change(scope, me, {action: 'list'}).items.some(x => x.id === conditional.id));
  assert.equal(thoughts.ready(scope).some(x => x.id === conditional.id), false);
  advance(1);
});

test('relative-time when is rejected; a provisional event title ages into an ordinary thought', t => {
  const {thoughts, advance} = setup(t);
  const before = thoughts.change(scope, me, {action: 'list'}).total;
  for (const when of ['下次见面', '明天', '过几天再说', '周末再讲', '等有空', '还没定', '看情况']) {
    const result = thoughts.change(scope, me, {action: 'add', text: '未定的念想', visibility: 'share', when});
    assert.equal(result.ok, false, when); assert.equal(result.error, 'unsupported-when', when);
  }
  assert.equal(thoughts.change(scope, me, {action: 'list'}).total, before);
  const orphan = thoughts.change(scope, me, {action: 'add', text: '不能把愿望变成永远不会到的提醒', visibility: 'share', when: '陶艺展'});
  assert.equal(orphan.ok, true); assert.equal(orphan.item.progress, 'pending-event');
  assert.deepEqual(orphan.item.trigger, {kind: 'event', when: '陶艺展', event: null, confirmed: false});
  assert.equal(thoughts.ready(scope).some(x => x.id === orphan.id), false);
  advance(23*60); assert.equal(thoughts.ready(scope).some(x => x.id === orphan.id), false);
  advance(61); const fallback = thoughts.ready(scope).find(x => x.id === orphan.id);
  assert.equal(fallback.text, '不能把愿望变成永远不会到的提醒'); assert.equal(fallback.when, null); assert.equal(fallback.progress, 'detached');
  const ordinary = thoughts.change(scope, me, {action: 'add', text: '不附带条件也能保存的念头', visibility: 'share'});
  assert.equal(ordinary.ok, true); assert.deepEqual(ordinary.item.trigger, {kind: 'open', eligible: true});
  const plan = thoughts.change(scope, me, {action: 'add', text: '没有确定日期的计划先当普通念头', visibility: 'self'});
  assert.equal(plan.ok, true);
  const delayed = thoughts.change(scope, me, {action: 'add', text: '到点已经过期', visibility: 'share', minutes: 30, ttlMinutes: 20});
  assert.equal(delayed.ok, false);
  const badEdit = thoughts.change(scope, me, {action: 'edit', id: plan.id, text: '普通念头', when: '下次见面'});
  assert.equal(badEdit.ok, false); assert.equal(badEdit.error, 'unsupported-when');
  assert.equal(thoughts.change(scope, me, {action: 'get', id: plan.id}).item.text, '没有确定日期的计划先当普通念头');
});

test('confirmed owner-completed event enables ready, while edit/drop/expiry preserve exact get history', t => {
  const {world, thoughts, advance} = setup(t);
  world.schedule({title: '合成花落', dueAt: world.snapshot().now+2*60000});
  const bloom = world.schedule({title: '合成花开', dueAt: world.snapshot().now});
  const {id} = thoughts.change(scope, me, {action: 'add', text: '花开时告诉你', visibility: 'share', when: '合成花开'});
  assert.deepEqual(thoughts.ready(scope), []);
  world.tick(); world.complete(bloom.id);
  advance(1);
  const [candidate] = thoughts.ready(scope); assert.equal(candidate.id, id); assert.equal(candidate.when, '合成花开');
  assert.ok(candidate.event);
  assert.equal(thoughts.change(scope, me, {action: 'edit', id, text: '改成花落再聊', when: '合成花落'}).item.trigger.kind, 'event');
  assert.deepEqual(thoughts.ready(scope), []);
  const closed = thoughts.change(scope, me, {action: 'drop', id});
  assert.equal(closed.item.status, 'dropped'); assert.equal(closed.item.text, '改成花落再聊');
  assert.deepEqual(closed.item.trigger, {kind: 'closed', status: 'dropped'});
  assert.equal(thoughts.change(scope, me, {action: 'ready'}).items.length, 0);
  assert.equal(thoughts.change(scope, me, {action: 'list'}).items.find(x => x.id === id).status, 'dropped');
  const expiring = thoughts.change(scope, me, {action: 'add', text: '很快失效的念头', visibility: 'share', ttlMinutes: 5});
  advance(6);
  assert.deepEqual(thoughts.change(scope, me, {action: 'get', id: expiring.id}).item.trigger, {kind: 'expired'});
  assert.equal(thoughts.ready(scope).length, 0);
  assert.equal(thoughts.change(scope, me, {action: 'get', id: 'missing'}).error, 'not-found');
  const other = 'qq:other-owner';
  assert.equal(thoughts.change(other, me, {action: 'get', id: expiring.id}).error, 'not-found');
  assert.equal(thoughts.change(other, me, {action: 'list'}).total, 0);
  assert.equal(thoughts.change(scope, owner, {action: 'list'}).ok, true);
});

test('withdrawal erases private text from get/list and cannot be restored by edit or merge', t => {
  const {world, thoughts, advance} = setup(t);
  const secret = 'WITHDRAWN_PRIVATE_CANARY_只留给自己';
  const a = thoughts.change(scope, {...me, ref: 'qq:withdraw-source-a'}, {action: 'add', text: secret, visibility: 'self'});
  const b = thoughts.change(scope, me, {action: 'add', text: '另一个可合并的念头', visibility: 'self'});
  assert.equal(a.item.text, secret);
  thoughts.retract(scope, 'qq:withdraw-source-a');
  const got = thoughts.change(scope, me, {action: 'get', id: a.id});
  assert.equal(got.ok, true); assert.equal(got.item.status, 'withdrawn');
  assert.equal(got.item.text, undefined); assert.equal(got.item.body, undefined);
  assert.deepEqual(got.item.trigger, {kind: 'closed', status: 'withdrawn'});
  const listed = thoughts.change(scope, me, {action: 'list'}).items.find(x => x.id === a.id);
  assert.equal(listed.status, 'withdrawn'); assert.equal(listed.text, undefined);
  assert.ok(!JSON.stringify(thoughts.view(scope)).includes('WITHDRAWN_PRIVATE_CANARY'));
  assert.ok(!JSON.stringify(thoughts.change(scope, me, {action: 'ready'})).includes('WITHDRAWN_PRIVATE_CANARY'));
  assert.equal(thoughts.ready(scope).some(x => JSON.stringify(x).includes('WITHDRAWN_PRIVATE_CANARY')), false);
  for (const op of [
    {action: 'edit', id: a.id, text: '想把撤回的原文改回来'},
    {action: 'merge', id: b.id, mergeId: a.id, text: '借用另一个念头恢复'},
    {action: 'keep', id: a.id}, {action: 'later', id: a.id, minutes: 5}, {action: 'drop', id: a.id},
  ])assert.equal(thoughts.change(scope, me, op).ok, false, op.action);
  assert.equal(thoughts.change(scope, me, {action: 'get', id: b.id}).item.text, '另一个可合并的念头');
  // Closed, expired and withdrawn remain different states. Ordinary expiry
  // does not erase an unretracted record; withdrawal does.
  const short = thoughts.change(scope, me, {action: 'add', text: '会过期的普通念头', visibility: 'self', ttlMinutes: 1});
  advance(2);
  const expired = thoughts.change(scope, me, {action: 'get', id: short.id});
  assert.deepEqual(expired.item.trigger, {kind: 'expired'});
  assert.equal(expired.item.text, '会过期的普通念头');
});

test('chat-source withdrawal, cross-scope isolation and restart never recover withdrawn text', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-thought-withdraw-'));
  const file = join(dir, 'life.sqlite');
  let at = Date.parse('2026-12-17T10:00:00+08:00');
  const now = () => at;
  let world = createLifeEngine(file, {now});
  const meChat = {author: 'qx', origin: 'qq', ref: 'web:source-withdraw'};
  const secret = 'SOURCE_WITHDRAWN_CANARY_撤回消息原文';
  const added = world.thoughts.change(scope, meChat, {action: 'add', text: secret, visibility: 'share'});
  assert.equal(added.ok, true);
  const other = 'qq:other-session';
  assert.equal(world.thoughts.change(other, me, {action: 'get', id: added.id}).error, 'not-found');
  assert.equal(world.thoughts.change(other, me, {action: 'list'}).total, 0);
  assert.equal(world.thoughts.hasWebSource(scope), true);
  // The active chat source is no longer visible: associated thoughts withdraw.
  world.thoughts.syncSources(scope, new Set());
  assert.equal(world.thoughts.hasWebSource(scope), false);
  assert.ok(!JSON.stringify(world.thoughts.change(scope, me, {action: 'get', id: added.id})).includes('SOURCE_WITHDRAWN_CANARY'));
  world.close();
  // Also exercise restart persistence and cleanup of a legacy row that kept
  // its body despite the withdrawn status.
  const raw = new DatabaseSync(file);
  const legacy = 'legacy-withdrawn';
  raw.prepare("INSERT INTO life6_thought(id,scope,author,origin,refs,body,visibility,whenKey,afterAt,expiresAt,status,progress,updated,rev,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(legacy, scope, 'qx', 'qq', JSON.stringify(['legacy']), 'LEGACY_WITHDRAWN_CANARY', 'self', null, at, null, 'withdrawn', 'withdrawn', at, 2, at);
  raw.close();
  world = createLifeEngine(file, {now});
  for (const id of [added.id, legacy]) {
    const result = world.thoughts.change(scope, me, {action: 'get', id});
    assert.equal(result.ok, true); assert.equal(result.item.text, undefined);
    assert.ok(!JSON.stringify(world.thoughts.change(scope, me, {action: 'list'})).includes('WITHDRAWN_CANARY'));
    assert.ok(!JSON.stringify(world.thoughts.view(scope)).includes('WITHDRAWN_CANARY'));
  }
  world.close();
  const check = new DatabaseSync(file);
  assert.deepEqual(check.prepare("SELECT id,body FROM life6_thought WHERE status='withdrawn' ORDER BY id").all().map(x => x.body), ['', '']);
  check.close();
  rmSync(dir, {recursive: true, force: true});
});

test('legacy orphan event conditions detach into ordinary thoughts, while real scheduled events stay gated', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-thought-event-'));
  const file = join(dir, 'life.sqlite');
  let at = Date.parse('2026-12-20T14:00:00+08:00');
  const now = () => at;
  let world = createLifeEngine(file, {now});
  world.close();
  const raw = new DatabaseSync(file);
  const orphan = 'legacy-unbacked-wish';
  raw.prepare("INSERT INTO life6_thought(id,scope,author,origin,refs,body,visibility,whenKey,afterAt,expiresAt,status,progress,updated,rev,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(orphan, scope, 'qx', 'web', JSON.stringify(['web:fixture']), '陶艺展以后有空再聊', 'next', '周六下午陶艺展', at-60000, null, 'open', 'new', at-60000, 1, at-60000);
  raw.close();
  world = createLifeEngine(file, {now});
  const repaired = world.thoughts.change(scope, me, {action: 'get', id: orphan});
  assert.equal(repaired.item.when, null); assert.equal(repaired.item.progress, 'detached');
  assert.deepEqual(repaired.item.trigger, {kind: 'open', eligible: true});
  assert.deepEqual(world.thoughts.ready(scope).map(x => x.id), [orphan]);
  // A later write cannot silently recreate the orphan condition.
  const pending = world.thoughts.change(scope, me, {action: 'add', text: '新愿望', when: '周六下午陶艺展'});
  assert.equal(pending.ok, true); assert.equal(pending.item.progress, 'pending-event'); assert.equal(pending.item.trigger.confirmed, false);
  world.close(); world = createLifeEngine(file, {now});
  const waiting = world.thoughts.change(scope, me, {action: 'get', id: pending.id}).item;
  assert.equal(waiting.when, '周六下午陶艺展'); assert.equal(waiting.progress, 'pending-event');
  // A recorded real event remains conditional, including across another reopen.
  world.schedule({title: '周六下午陶艺展', dueAt: world.snapshot().now+60000});
  const real = world.thoughts.change(scope, me, {action: 'add', text: '看展后把白瓷碗告诉千夏', when: '周六下午陶艺展', visibility: 'share'});
  assert.equal(real.ok, true); assert.equal(real.item.trigger.kind, 'event');
  world.close(); world = createLifeEngine(file, {now});
  assert.equal(world.thoughts.change(scope, me, {action: 'get', id: real.id}).item.when, '周六下午陶艺展');
  assert.deepEqual(world.thoughts.ready(scope).map(x => x.id), [orphan]);
  world.close(); rmSync(dir, {recursive: true, force: true});
});
