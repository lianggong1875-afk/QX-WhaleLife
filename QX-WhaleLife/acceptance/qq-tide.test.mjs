import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {join, dirname, basename} from 'node:path';
import {tmpdir} from 'node:os';
import {eventOf, openTide, withoutActions} from '../native-life/qq-tide.mjs';

function scene(t, when = '2026-12-17T12:00') {
  let time = Date.parse(when+':00+08:00');
  const temp = realpathSync(tmpdir()), root = mkdtempSync(join(temp, 'qx-tide-'));
  t.after(() => {
    const actual = realpathSync(root);
    assert.equal(dirname(actual), temp); assert.ok(basename(actual).startsWith('qx-tide-'));
    rmSync(actual, {recursive: true, force: true});
  });
  const clock = () => time;
  return {root, clock, open: (login = '91', peer = '81') => openTide(root, login, peer, clock),
    go: iso => {time = Date.parse(iso+':00+08:00');}, minutes: n => {time += 60000*n;}};
}

test('tide: direct actions count once; examples, quotes, reported actions and hypotheticals are not events', () => {
  for (const text of ['不要摸尾巴', '如果我摸尾巴会怎么样', '他说“抱抱”', '我没有冷落你', '插件里的小母鱼', '今天几点',
    '引用一下：\n抱抱', '有人说过，抱抱', '现在只是示例，抱抱', '我在想，抱抱，还是算了', '抱抱，还是算了', '摸摸尾巴，你觉得怎么样？', '我刚才抱了你？',
    '我梦见自己在摸你的尾巴', '（假如我靠近你）', '难道，抱抱？', '你真好看吗', '抱抱？', '我想象了一下，抱抱',
    '朋友刚才说抱抱', '他抱住你', '我们讨论一下摸尾巴的规则', '示例：抱抱', '朋友说，抱抱', '她告诉我小母鱼的故事',
    '我没说要抱抱你', '我没失约了', '我没有抱住你', '别叫我小母鱼', '我不想抱抱', '> 摸尾巴', '“好啦，摸尾巴”',
    '「抱抱」', '<b>抱抱</b>', '`抱抱`', '```text\n抱抱\n```', '暂时离线', '我走了', '我刚读了相关内容']) {
    assert.equal(eventOf(text), null, text);
  }
  for (const [text, delta] of [
    ['摸摸尾巴。今天吃什么？', 8], ['（摸摸你的尾巴）', 8], ['我刚才摸了一下你的尾鳍。', 8],
    ['我刚才摸了摸你的尾巴', 8], ['嗯，摸摸尾巴', 8], ['我刚才摸了一下你的尾巴，饿了吗？', 8], ['我刚才抱了抱你', 10], ['（抱抱你）', 10], ['亲了亲你', 10], ['千星，抱抱', 10],
    ['我刚才失约了', -10], ['我刚才主动看了相关内容', 6], ['我刚抱住你', 10], ['我刚才抱了你一下', 10], ['亲亲', 10], ['贴近你', 10], ['小母鱼，早上好', 5],
    ['你今天真好看', 3], ['千星好可爱！', 3], ['盯着你看', 3], ['我们已经开始亲热了', 15],
    ['我不理你了', -8], ['我冷落了你', -8], ['你话还没说完我就走了', -6], ['我答应你的事没做到', -10], ['我失约了', -10],
    ['抱抱，再抱抱，摸摸尾巴', 10]]) {
    assert.equal(eventOf(text)?.delta, delta, text);
  }
});

test('tide: only remove action spans; preserve code, technical notes, time and arithmetic', () => {
  for (const text of ['每周一次（周五）（尾部参数）', '数学(抬升系数)与(呼吸频率)', '12:00（UTC+8）', 'f(靠近你)',
    '`f(靠近你)`', '```js\n（靠近你）\n```', 'a*(b+c)*d', 'x=(a+b)*(c-d)', '**重要**', '[注](https://example.org)',
    '示例代码：echo "（眨眼）"', '函数(靠近你)', '我说“（靠近你）”不是建议', '请标注「（轻笑）」',
    '命令（停止服务）和参数（尾部空格）', '（眼压 12）', '【动作分类】', '今天（12 月 18 日）', '$(抬头)$', '（靠近你）是例子', '`（动作：眨眼）`', '「（动作：点头）」']) {
    assert.equal(withoutActions(text), text);
  }
  assert.equal(withoutActions('（动作：靠近你）你好（周五）'), '你好（周五）');
  assert.equal(withoutActions('【动作：轻轻点头】今天见。*动作：眨眨眼*'), '今天见。');
  assert.equal(withoutActions('(动作:微微一笑)嗯（动作：低头，轻笑）'), '嗯');
  assert.equal(withoutActions('（动作：轻轻抱了你一下）你好'), '你好');
  assert.equal(withoutActions('（动作：抱了抱你）我在'), '我在');
  assert.equal(withoutActions('（动作：坐到你身边）我来晚了'), '我来晚了');
  assert.equal(withoutActions('（动作：靠近你）'), '');
});

test('tide: per-kind taper, seven +8 events, unclipped penalties, aliases and channel-free state', t => {
  const s = scene(t), tide = s.open();
  const first = tide.snapshot();
  assert.deepEqual([first.current, first.actions, first.details, first.events], [12, false, false, []]);
  const pending = tide.accept('摸摸尾巴');
  for (const expected of [26, 30, 32, 34, 36, 38])assert.equal(tide.accept('摸摸尾巴').current, expected);
  assert.match(tide.prompt(pending), /20\/100/u, 'a queued reply keeps the value at receipt, not a later one');
  assert.equal(tide.snapshot().events.length, 0);
  assert.equal(s.open().snapshot().current, 38);
  assert.equal(tide.accept('抱抱').current, 48);
  assert.equal(tide.accept('摸摸尾鳍').current, 50);
  for (let i = 0; i<4; i++)assert.equal(tide.accept('我失约了').current, 40-i*10);
  tide.set('details', true);
  assert.deepEqual(tide.snapshot().events.map(e => e.delta), [-10, -10, -10, -10, 2]);
  tide.set('viewed');
  assert.equal(tide.snapshot().current, 16);
  assert.equal(s.open('92', '81').snapshot().current, 12);
  assert.equal(s.open('91', '82').snapshot().current, 12);
  assert.equal(readdirSync(s.root).length, 3);
  for (const name of readdirSync(s.root)) {
    assert.match(name, /^qx-qq-tide-[a-f0-9]{24}\.json$/u);
    assert.doesNotMatch(readFileSync(join(s.root, name), 'utf8'), /摸摸尾巴|我失约了|抱抱/u);
  }
});

test('tide: five independent moods, inclusive limits, December rollover and ×4 awake growth', t => {
  const s = scene(t), tide = s.open();
  for (const [date, shift] of [['2026-12-17', 0], ['2026-12-18', 15], ['2026-12-20', 15], ['2026-12-21', 0]]) {
    s.go(date+'T12:00');
    const seen = new Set();
    for (const [i, at] of [20, 45, 70, 89, 100].entries()) {
      const v = at === 100 ? 100 : at-shift;
      tide.set('value', v);
      const now = tide.snapshot();
      assert.equal(now.tier, ['平静', '有点想', '难耐', '快撑不住', '发情'][i]);
      seen.add(tide.accept('今天几点').voice);
      if (v<100) {tide.set('value', v+1); assert.notEqual(tide.snapshot().tier, now.tier);}
    }
    assert.equal(seen.size, 5);
    tide.set('reset'); s.minutes(120);
    assert.equal(tide.snapshot().current, shift ? 16 : 13);
    assert.equal(tide.snapshot().history.at(-1), tide.snapshot().current);
  }
  s.go('2026-12-31T23:59'); assert.equal(tide.snapshot().season.daysUntil, 18);
  tide.set('reset'); tide.accept('摸尾巴');
  s.go('2027-01-01T00:01'); assert.equal(tide.accept('摸尾巴').current, 28);
  s.go('2027-01-01T07:59'); assert.equal(tide.snapshot().current, 28);
  s.go('2027-01-18T00:00'); assert.deepEqual(tide.snapshot().season, {active: true, day: 1});
});

test('tide: one deterministic wake and rebound, restart, manual adjustment and reset', t => {
  const s = scene(t, '2026-12-16T23:59'), tide = s.open();
  tide.set('value', 92);
  s.go('2026-12-17T07:59');
  assert.equal(tide.snapshot().current, 92);
  s.minutes(1);
  const morning = tide.snapshot();
  assert.ok(morning.current >= 20 && morning.current <= 28 && morning.waking);
  assert.deepEqual(s.open().snapshot(), morning);
  tide.set('wake'); assert.deepEqual(tide.snapshot(), morning);
  s.minutes(29); assert.equal(tide.snapshot().current, morning.current);
  s.minutes(61);
  const after = tide.snapshot().current;
  assert.ok(after >= morning.current+16 && after <= morning.current+28);
  assert.equal(s.open().snapshot().current, after);
  s.minutes(20); assert.equal(tide.snapshot().current, after);
  for (const [d, action, want] of [['18', 'value', 30], ['19', 'reset', 12]]) {
    s.go('2026-12-'+d+'T05:00');
    tide.set('value', 92); tide.set('wake');
    assert.ok(tide.snapshot().waking);
    tide.set(action, 30);
    s.minutes(95); tide.set('wake'); assert.equal(tide.snapshot().current, want);
    s.go('2026-12-'+d+'T08:00');
    assert.equal(tide.snapshot().current, want);
  }
  s.go('2026-12-19T23:59'); tide.set('value', 4);
  s.go('2026-12-20T08:00'); assert.equal(tide.snapshot().current, 4);
});

test('tide: the locally customized file is used in place, including saved gain, counts, and both switches', t => {
  const s = scene(t), stamp = new Date(s.clock()).toISOString();
  const id = createHash('sha256').update('91/81').digest('hex').slice(0, 24);
  const file = join(s.root, 'qx-qq-tide-'+id+'.json');
  const old = {value: 22, baseline: 12, updatedAt: stamp, events: [{at: stamp, note: '睡醒', delta: -60}], samples: [{at: stamp, value: 22}],
    enabled: true, actions: true, details: true, last: '11', tally: {'2026-12-17': {'摸尾巴': 2}},
    wake: {day: Math.floor((s.clock()+28800000)/86400000), at: s.clock(), recallAt: s.clock()+2700000, gain: 18}};
  writeFileSync(file, JSON.stringify(old));
  const tide = s.open();
  assert.deepEqual(JSON.parse(readFileSync(file)), old);
  assert.ok(tide.snapshot().actions && tide.snapshot().details);
  const accepted = tide.accept('摸尾巴'); assert.equal(accepted.current, 26);
  s.minutes(46); assert.equal(s.open().snapshot().current, 44);
  tide.set('enabled', false); assert.equal(tide.prompt(accepted), undefined);
  s.minutes(180); assert.equal(tide.accept('抱抱'), undefined);
  assert.equal(s.open().snapshot().current, 44);
  tide.set('enabled', true); assert.equal(tide.accept('今天几点').current, 44);
  assert.throws(() => tide.set('value', 101));
  assert.throws(() => tide.set('actions', 'true'));
  const broken = '{"value":';
  writeFileSync(file, broken); assert.throws(() => s.open());
  assert.equal(readFileSync(file, 'utf8'), broken);
});
