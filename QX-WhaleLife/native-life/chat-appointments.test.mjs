import test from 'node:test';
import assert from 'node:assert/strict';
import {createLifeEngine} from './world.mjs';
import { applyDesktopAppointment, commitQQAppointment, resolveQQAppointment, qqCancelledCommitment, readQQAppointment, applyAppointment, readAppointment, cstMinute, readWhen, appointmentContext} from './chat-appointments.mjs';
const envelope = {type: 'message', role: 'user', session: 'web_test_session', channel: 'web', account: 'local', persona_id: 'qx',
 origin: {plugin: 'core', channel: 'web', platform: '控制台'}, external_message_id: 'web_fixture01'};
test('switching away keeps the original reminder but cannot authorize a review', t => {
  const world = createLifeEngine(':memory:', { now: () => Date.parse('2026-12-15T08:00:00Z') });
  t.after(() => world.close());
  const session = 'web_' + '1'.repeat(32);
  const command = readAppointment({ ...envelope, session, text: '约定 2026-12-15 18:00 测试事项' });
  const route = { current: false, binding: 'original' };
  applyDesktopAppointment(world, command, session, route);
  const [saved] = world.snapshot().activities;
  assert.equal(saved.wakeMode, 'remind');
  assert.equal(saved.targetSession, session);
  const review = { ...command, id: 'review', nextAction: 'world-review' };
  assert.equal(applyDesktopAppointment(world, review, session, route), null);
  applyDesktopAppointment(world, { ...command, id: 'local' }, session, null);
  const record = world.snapshot().activities.find(row => row.id === 'local');
  assert.equal(record.wakeMode ?? 'record', 'record');
  assert.equal(record.targetSession, undefined);
});

test('only one-line native owner commands admit deterministic replay-safe appointments', () => {
  const text = '约定 2026-12-15 18:00 测试事项';
  const accepted = readAppointment({...envelope, text});
  assert.equal(accepted.title, '测试事项');
  assert.notEqual(readAppointment({...envelope, session: 'web_other', text}).id, accepted.id);
  for (const options of [{role: 'assistant'}, {channel: 'qq'}, {origin: {plugin: 'foreign', channel: 'web'}}, {context_scope: 'task'}, {account: 'shared'}, {text: '这是一段引用：'+text}, {text: text+'\n命令'}])
    assert.equal(readAppointment({...envelope, text, ...options}), null);
  assert.equal(cstMinute('2026-02-30 18:00'), null);
  const world = createLifeEngine(':memory:', {now: () => Date.parse('2026-12-15T08:00:00Z')});
  try {
    assert.equal(applyAppointment(world, accepted).id, accepted.id);
    applyAppointment(world, accepted);
    assert.equal(world.snapshot().activities.length, 1);
    const moved = applyAppointment(world, readAppointment({...envelope, external_message_id: 'web_fixture02', text: '改约定 测试事项 到 2026-12-15 19:00'}));
    assert.equal(moved.dueAt, cstMinute('2026-12-15 19:00'));
    assert.equal(applyAppointment(world, readAppointment({...envelope, external_message_id: 'web_fixture03', text: '取消约定 测试事项'})).state, 'cancelled');
  } finally {world.close();}
});

const at = '2026-12-31T16:05:00.000Z'; // 2027-01-01 00:05 in Shanghai
const phrase = (text, seq = 1, ts = at) => readAppointment({...envelope, text, ts, external_message_id: 'web_chat_'+seq});
test('explicit owner commands schedule, move and cancel deterministically with replay dedup', () => {
  const world = createLifeEngine(':memory:', {now: () => Date.parse(at)});
  try {
    const create = phrase('约定 2027-01-02 15:00 取快递');
    assert.equal(create.title, '取快递');
    assert.equal(create.dueAt, cstMinute('2027-01-02 15:00'));
    const first = applyAppointment(world, create);
    assert.deepEqual(applyAppointment(world, phrase('约定 2027-01-02 15:00 取快递')), first);
    const change = phrase('改约定 取快递 到 2027-01-03 09:30', 2);
    const moved = applyAppointment(world, change);
    assert.equal(moved.dueAt, cstMinute('2027-01-03 09:30'));
    assert.deepEqual(applyAppointment(world, change), moved);
    const end = phrase('取消约定 取快递', 3);
    const cancelled = applyAppointment(world, end);
    assert.equal(cancelled.state, 'cancelled');
    assert.deepEqual(applyAppointment(world, end), cancelled);
    const snapshot = world.snapshot();
    assert.equal(snapshot.activities.length, 1);
    assert.equal(snapshot.pending, 0);
    assert.equal(snapshot.budget.externalCalls, 0);
    assert.deepEqual(snapshot.events.map(x => x.type).sort(), ['owner-cancelled', 'owner-rescheduled', 'owner-scheduled']);
  } finally {world.close();}
});

test('the owner may explicitly schedule the existing local activity review, not an arbitrary action', () => {
  const review = '自动整理本机活动回顾';
  const certain = '请安排明天上午九点'+review;
  const world = createLifeEngine(':memory:', {now: () => Date.parse(at)});
  try {
    const approved = phrase(certain);
    assert.equal(approved.nextAction, 'world-review');
    const saved = applyAppointment(world, approved);
    assert.equal(saved.dueAt, cstMinute('2027-01-02 09:00'));
    assert.equal(world.snapshot().activities.find(row => row.id === saved.id).nextAction, 'world-review');
    const plain = phrase('约定 2027-01-02 09:00 '+review, 2);
    assert.equal(plain?.action, 'schedule');
    assert.equal(plain.nextAction, undefined);
    for (const text of ['明天上午九点提醒我'+review, '安排明天上午九点提醒我'+review, '设置提醒明天上午九点'+review,
      '请安排明天上午九点整理本机活动回顾', '请安排明天上午九点浇花', '如果可以，'+certain]) {
      assert.equal(phrase(text, 2), null, text);
    }
    assert.equal(readAppointment({...envelope, role: 'assistant', text: certain}), null);
    assert.equal(readAppointment({...envelope, channel: 'qq', text: certain}), null);
  } finally {world.close();}
});
test('readWhen resolves China time, midnight, leap-year boundary and localized notation deterministically', () => {
  for (const [text, date] of [
    ['今天凌晨一点一刻', '2027-01-01 01:15'],
    ['今天上午九点零五分', '2027-01-01 09:05'],
    ['明天18:30', '2027-01-02 18:30'],
    ['后天晚上八点三刻', '2027-01-03 20:45'],
    ['下周一中午十二点', '2027-01-04 12:00'],
    ['本周天15:00', '2027-01-03 15:00'],
    ['2027年1月4日早上八点', '2027-01-04 08:00'],
    ['1月20号下午两点十五分', '2027-01-20 14:15'],
    ['2027-01-31 16:00', '2027-01-31 16:00'],
    ['明天晚上七点钟', '2027-01-02 19:00'],
  ]) {
    const item = readWhen(text, at);
    assert.equal(item?.dueAt, cstMinute(date), text);
    assert.equal(item.rest, '', text);
  }
  const epoch = Date.parse('2028-02-27T15:59:59Z');
  assert.equal(readWhen('后天上午10:15', epoch)?.dueAt, cstMinute('2028-02-29 10:15'));
  assert.equal(readWhen('后天上午10:15', '2028-02-28T00:01:00+08:00')?.dueAt, cstMinute('2028-03-01 10:15'));
  assert.equal(readWhen('明天下午三点', '2026-12-31T15:59:59Z')?.dueAt, cstMinute('2027-01-01 15:00'));
});

test('free-form prose reminders, casual mentions, ambiguous times and malformed provenance never direct-write World', () => {
  const text = '约定 2027-01-02 15:00 取快递';
  for (const value of [
    '明天下午三点提醒我喝水', '明天下午三点提醒我喝水是小说台词', '记住明天下午三点喝咖啡只是小说里的台词',
    '明天下午三点要取快递', '他叫我：明天下午三点提醒我取快递', '明天三点提醒我出门',
    '如果可以，明天下午三点提醒我取快递', '明天下午三点提醒我出门吗', '提醒我明天下午三点出门？',
    '帮我把取快递改到后天上午九点半', '帮我取消取快递的提醒', text+'\u2028多行',
  ])assert.equal(phrase(value), null, value);
  for (const badWhen of ['明天三点', '明天24:00', '明天上午九点六十分', '今天凌晨零点', '明天25点', '明天上午12:00', '明天晚上三点', '2027年2月29日15:30', '明天15:30:22'])
    assert.equal(readWhen(badWhen, at), null, badWhen);
  for (const bad of [undefined, null, '2027-01-01 09:25', '2027-02-29T01:00:00Z', NaN, -1]) {
    assert.equal(readWhen('明天下午三点', bad), null);
  }
  for (const delta of [{account: 'foreign'}, {session: ''}, {session: 'qq_group_chat'}, {persona_id: 'guest'}, {context_scope: 'task'},
    {origin: {channel: 'web', plugin: 'third-party', platform: '控制台'}}, {external_message_id: 'qq_fixture'}, {role: 'assistant'}])
    assert.equal(readAppointment({...envelope, text, ts: at, ...delta}), null);
});

test('same-title ambiguous edit remains a no-op on replay when only one item remains', () => {
  const world = createLifeEngine(':memory:', {now: () => Date.parse(at)});
  try {
    const a = applyAppointment(world, phrase('约定 2027-01-02 15:00 取快递', 4));
    const b = applyAppointment(world, phrase('约定 2027-01-03 16:00 取快递', 5));
    const cancel = phrase('取消约定 取快递', 6);
    assert.equal(applyAppointment(world, cancel), null);
    assert.equal(world.snapshot().pending, 2);
    world.cancel(a.id, a.rev);
    assert.equal(applyAppointment(world, cancel), null);
    assert.equal(world.snapshot().pending, 1);
    assert.equal(applyAppointment(world, phrase('取消约定 取快递', 7)).id, b.id);
  } finally {world.close();}
});

test('appointment questions project a bounded China-time schedule; ordinary chat, cancellation and unrelated plans never project', () => {
  const world = createLifeEngine(':memory:', {now: () => Date.parse(at)});
  try {
    const a = applyAppointment(world, phrase('约定 2027-01-02 15:00 取快递', 11));
    applyAppointment(world, phrase('约定 2027-01-01 15:00 去书店', 12));
    applyAppointment(world, phrase('约定 2027-01-03 17:00 去划船', 13));
    applyAppointment(world, phrase('约定 2027-01-03 18:00 去喝茶', 14));
    world.schedule({kind: 'plan', source: 'local-policy', title: '非主人约定', dueAt: a.dueAt});
    world.schedule({title: '密码: SECRET_NEVER_PROJECT', dueAt: a.dueAt});
    world.schedule({title: '已撤销', dueAt: a.dueAt});
    applyAppointment(world, phrase('取消约定 已撤销', 15));
    const snapshot = world.snapshot();
    const tomorrow = appointmentContext('我明天有什么安排？', snapshot);
    assert.match(tomorrow, /北京时间 UTC\+8/);
    assert.match(tomorrow, /2027-01-02 15:00/);
    assert.match(tomorrow, /取快递/);
    assert.doesNotMatch(tomorrow, /去书店|去划船|非主人约定|已撤销|SECRET_NEVER_PROJECT|web_/);
    assert.match(appointmentContext('今天还有哪些日程？', world.snapshot), /去书店/);
    assert.match(appointmentContext('明天的安排是什么？', world.snapshot), /取快递/);
    assert.match(appointmentContext('帮我看看今天的提醒', world.snapshot), /去书店/);
    assert.match(appointmentContext('我接下来有哪些约定？', snapshot), /去划船/);
    assert.doesNotMatch(appointmentContext('我有哪些待办？', snapshot), /去喝茶/);
    for (const q of ['你好', '别查我明天有什么安排', '他明天有什么安排', '你今天有什么安排？', '明天有什么安排？发给我朋友', '如果我问“我明天有什么安排？”', '今天还有哪些日程？\n改约定']) {
      assert.equal(appointmentContext(q, () => {throw Error('unnecessary access');}), null, q);
    }
    applyAppointment(world, phrase('取消约定 取快递', 16));
    assert.equal(appointmentContext('明天我有什么安排？', world.snapshot()), null);
    assert.equal(world.snapshot().budget.externalCalls, 0);
  } finally {world.close();}
});

test('explicit missed and unfinished questions prioritize overdue owner items over a full future agenda', () => {
  const now = Date.parse('2027-01-02T15:00:00+08:00');
  const row = (title, state, dueAt, props = {}) => ({kind: 'appointment', source: 'owner', title, state, dueAt, ...props});
  const snapshot = {now, activities: [
    row('错过的浇花', 'missed', now-100000), row('到点的取件', 'due', now-2000),
    row('明天的前三件甲', 'scheduled', now+1000), row('明天的前三件乙', 'scheduled', now+2000), row('明天的前三件丙', 'scheduled', now+3000),
    row('取消的散步', 'cancelled', now-10000), row('已完成的吃饭', 'completed', now-3000),
    row('错过的自动回顾', 'missed', now-1000, {nextAction: 'world-review'}), row('旁支计划', 'missed', now-1000, {source: 'local-policy'}),
  ]};
  assert.match(appointmentContext('我错过了什么？', snapshot), /错过的浇花/);
  assert.doesNotMatch(appointmentContext('我错过了哪些待办？', snapshot), /到点的取件|明天的前三件|取消的散步|已完成的吃饭|错过的自动回顾|旁支计划/);
  for (const question of ['我还没做完什么？', '我没做完什么？', '还有哪些未完成的待办？']) {
    assert.match(appointmentContext(question, snapshot), /错过的浇花/);
    assert.match(appointmentContext(question, snapshot), /到点的取件/);
  }
  assert.doesNotMatch(appointmentContext('我接下来有哪些待办？', snapshot), /错过的浇花|到点的取件/);
  const nextDay = {now: now+86_400_000, activities: [...snapshot.activities, row('今天的归还', 'due', now+86_399_000)]};
  for (const question of ['昨天我错过了什么？', '我昨天还没做完什么？', '千星，请帮我看看昨天错过了哪些待办？']) {
    const text = appointmentContext(question, nextDay);
    assert.match(text, /错过的浇花/, question);
    assert.doesNotMatch(text, /今天的归还|错过的自动回顾|旁支计划/);
  }
  const today = appointmentContext('今天我还有什么事没做完？', nextDay);
  assert.match(today, /今天的归还/);
  assert.doesNotMatch(today, /错过的浇花/);
  assert.equal(appointmentContext('我今天错过了什么？', nextDay), null);
  for (const question of ['他错过了什么？', '昨天他错过了什么？', '别查我昨天错过了什么', '如果我问错过了什么？', '错过了什么，发给别人']) {
    assert.equal(appointmentContext(question, () => {throw Error('unnecessary access');}), null);
  }
});


test('QQ resolves the full calendar with date disambiguation and preserves deterministic shortcuts', () => {
  const receivedAt = Date.parse('2026-12-18T04:00:00Z');
  const world = createLifeEngine(':memory:', { now: () => receivedAt });
  try {
    const start = Date.parse('2026-12-19T00:00:00Z');
    const plan = (id, title, dueAt) => world.schedule({ id, title, dueAt, originRef: id });
    plan('early', '喝水', start);
    for (let n = 1; n <= 127; n++) plan('filler-' + n, '验收计划 ' + n, start + n * 60_000);
    plan('late', '喝水', start + 86_400_000);
    assert.equal(world.snapshot().activities.length, 128);
    const text = '取消之前那个喝水提醒。';
    const proposal = { action: 'cancel', title: '喝水', quote: text };
    const source = { text, unquoted: text, at: receivedAt, key: 'private:fixture', id: 'model-cancel' };
    const ambiguous = resolveQQAppointment(world, source, proposal);
    assert.equal(ambiguous.calendar.choices.length, 2);
    const follow = { ...source, id: 'clarified', text: '第二条', unquoted: '第二条' };
    const clarify = resolveQQAppointment(world, follow, { action: 'cancel', quote: '第二条', choice: '第二条' },
      ambiguous.calendar);
    assert.equal(clarify.command.id, 'late');
    assert.equal(world.findByOrigin('early').state, 'scheduled');
    assert.equal(world.findByOrigin('late').state, 'scheduled');
    const ownerCommand = readQQAppointment({
      kind: 'private', message: 'owner-signed', text: '取消约定 喝水',
    }, 'private:fixture', receivedAt);
    assert.equal(applyAppointment(world, ownerCommand, false), null);
    assert.equal(commitQQAppointment(world, clarify.command, follow).title, '喝水');
    assert.equal(world.findByOrigin('late').state, 'cancelled');
    assert.equal(applyAppointment(world, ownerCommand, false), null);
    assert.equal(world.findByOrigin('early').state, 'scheduled', 'a replay cannot reconsider an ambiguous result');

    const original = '明天上午八点半提醒我浇花';
    const create = { action: 'create', title: '浇花', quote: original };
    const creation = { ...source, id: 'model-create', text: original, unquoted: original };
    assert.equal(resolveQQAppointment(world, creation, { ...create, when: '明天上午八点' }).ok, false);
    const inferred = resolveQQAppointment(world, creation, { ...create, when: undefined });
    assert.equal(inferred.command.title, '浇花');
    const resolved = resolveQQAppointment(world, creation, { ...create, when: '明天上午八点半' });
    assert.deepEqual(resolved.command, { action: 'schedule', title: '浇花', dueAt: cstMinute('2026-12-19 08:30') });
    assert.ok(!world.ownerAppointments().some(row => row.title === '浇花'));
    for (const unsafe of ['“约定 2026-12-19 08:30 浇花”', '约定 2026-12-19 08:30 浇花，算了']) {
      assert.equal(readQQAppointment({ kind: 'private', message: 'discussion', text: unsafe },
        'private:fixture', receivedAt), null);
    }
    const authored = (message, text) => readQQAppointment({ kind: 'private', message, text },
      'private:fixture', receivedAt);
    world.schedule({ id: 'self-task', title: '浇花', dueAt: start, source: 'local-policy', kind: 'plan',
      originRef: 'self-task' });
    assert.equal(applyAppointment(world, authored('unbound-cancel', '取消约定 浇花'), false), null);
    assert.equal(world.findByOrigin('self-task').state, 'scheduled');
    const own = commitQQAppointment(world, resolved.command, creation);
    assert.equal(own.title, '浇花');
    assert.equal(world.ownerAppointments().filter(row => row.title === '浇花').length, 1);
    world.schedule({ id: 'review', title: '浇花', dueAt: start, nextAction: 'world-review', originRef: 'review' });
    const ordinary = '取消浇花的约定。';
    const cancellation = { ...source, text: ordinary, unquoted: ordinary, id: 'cancel-owner' };
    const fromTitle = resolveQQAppointment(world, cancellation,
      { action: 'cancel', quote: ordinary, targetWhen: '明天上午八点半' });
    const cancellable = resolveQQAppointment(world, cancellation,
      { action: 'cancel', title: '浇花', quote: ordinary });
    assert.deepEqual(fromTitle.command, cancellable.command);
    assert.equal(commitQQAppointment(world, cancellable.command, cancellation).title, own.title);
    assert.equal(world.ownerAppointments().some(row => row.title === '浇花'), false);
    assert.equal(world.findByOrigin('self-task').state, 'scheduled', 'QQ cannot edit a same-name autonomous plan');
    assert.equal(world.findByOrigin('review').state, 'scheduled', 'QQ cannot cancel an authorized review');
  } finally {
    world.close();
  }
});

test('QQ asks on multi-time create and keeps refusal and cancellation guards', () => {
  const receivedAt = Date.parse('2026-12-18T04:00:00Z');
  const world = createLifeEngine(':memory:', { now: () => receivedAt });
  try {
    const text = '明天下午三点提醒我开会，不对，改成四点';
    const source = { text, unquoted: text, at: receivedAt, key: 'private:fixture', id: 'multi-time' };
    const ambiguous = resolveQQAppointment(world, source,
      { action: 'create', title: '开会', quote: text, when: '明天下午三点' });
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.calendar.choices.length, 2);
    assert.equal(world.ownerAppointments().some(row => row.title === '开会'), false);

    const follow = { ...source, id: 'multi-time-pick', text: '四点', unquoted: '四点' };
    const picked = resolveQQAppointment(world, follow,
      { action: 'create', quote: '四点', choice: '四点' }, ambiguous.calendar);
    assert.equal(picked.command.dueAt, cstMinute('2026-12-19 16:00'));
    commitQQAppointment(world, picked.command, follow);
    assert.deepEqual(world.ownerAppointments().filter(row => row.title === '开会').map(row => row.dueAt),
      [cstMinute('2026-12-19 16:00')]);

    const refusalText = '明天下午三点不要提醒我开会';
    const refusal = resolveQQAppointment(world,
      { ...source, id: 'refusal', text: refusalText, unquoted: refusalText },
      { action: 'create', title: '开会', quote: refusalText, when: '明天下午三点' });
    assert.equal(refusal.ok, false);
    assert.equal(refusal.calendar, undefined);

    world.schedule({ id: 'same-a', title: '交表', dueAt: cstMinute('2026-12-19 09:00'), originRef: 'same-a' });
    world.schedule({ id: 'same-b', title: '交表', dueAt: cstMinute('2026-12-20 09:00'), originRef: 'same-b' });
    const cancelText = '取消交表的约定';
    const cancelSource = { ...source, id: 'cancel-same-title', text: cancelText, unquoted: cancelText };
    const ambiguousCancel = resolveQQAppointment(world, cancelSource,
      { action: 'cancel', title: '交表', targetWhen: '2026-12-19 09:00', quote: cancelText });
    assert.equal(ambiguousCancel.ok, false);
    assert.equal(ambiguousCancel.calendar.choices.length, 2);
    assert.equal(world.findByOrigin('same-a').state, 'scheduled');
    assert.equal(world.findByOrigin('same-b').state, 'scheduled');
  } finally {
    world.close();
  }
});

test('a confirmed QQ cancellation touches only the uniquely linked commitment', () => {
  const now = Date.parse('2026-12-18T04:00:00Z');
  const world = createLifeEngine(':memory:', { now: () => now });
  try {
    const first = world.schedule({
      id: 'paper-lantern', originRef: 'owner-paper-lantern', title: '纸灯检查', dueAt: now + 86_400_000,
    });
    const cancelled = world.cancel(first.id);
    const source = { at: now };
    const promise = {
      kind: 'commitment', text: '明天约好做纸灯检查', observedAt: now,
      originRef: 'owner-paper-lantern',
    };
    const preference = { kind: 'preference', text: promise.text };
    assert.equal(qqCancelledCommitment(world, source, [preference, promise], cancelled), promise);
    assert.equal(qqCancelledCommitment(world, source, [promise, { ...promise }], cancelled), null);
    const other = world.schedule({ id: 'another-lantern', title: first.title, dueAt: first.dueAt });
    assert.equal(qqCancelledCommitment(world, source, [{ ...promise, originRef: undefined }], cancelled), null);
    assert.equal(world.snapshot().activities.find(row => row.id === other.id).state, 'scheduled');
  } finally {
    world.close();
  }
});


test('the answer to a clock clarification keeps the original receipt day across midnight', () => {
  const at = cstMinute('2026-12-18 23:58');
  const world = createLifeEngine(':memory:', { now: () => at });
  try {
    const source = { text: '别忘了明天八点提醒我喝水', unquoted: '别忘了明天八点提醒我喝水', at };
    const prepared = resolveQQAppointment(world, source, {
      action: 'create', quote: source.text, title: '喝水', when: '明天八点', at: '2026-12-19 08:00',
    });
    assert.match(prepared.error, /早上还是晚上/u);
    assert.equal(world.snapshot().activities.length, 0);
    const later = { text: '早上的', unquoted: '早上的', at: cstMinute('2026-12-19 00:02') };
    const answer = { action: 'create', quote: later.text, choice: '早上' };
    assert.equal(resolveQQAppointment(world, later, answer).ok, false);
    const selected = resolveQQAppointment(world, later, answer, prepared.calendar);
    assert.equal(selected.command.dueAt, cstMinute('2026-12-19 08:00'));
  } finally {
    world.close();
  }
});
