import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {openPrivateCycle} from './private-cycle.mjs';
import {admitOwnerTurn} from '../continuity/arbiter.mjs';
import {QX_OWNER} from '../continuity/settings.mjs';

const id = 'fixture-native';
const local = (text, change = {}) => ({type: 'message', role: 'user', channel: 'web', account: 'local', persona_id: 'qx',
  id: 'source-12345', ts: Date.parse('2026-12-15T01:00:00Z'), origin: {channel: 'web', plugin: 'core', platform: '控制台'},
  session: 'web_'+'a'.repeat(32), external_message_id: 'web_test_12345', text, ...change});
const admit = row => admitOwnerTurn(row, QX_OWNER, Date.parse('2026-12-15T02:00:00Z'));
test('来源检查收取真实主人原话，不依句式把提问或反话认作事实', () => {
  const fact = admit(local('我平时喜欢橘红色手账。'));
  assert.equal(fact.actor, 'owner'); assert.ok(fact.lineId);
  assert.equal(fact.id, admit(local('我平时喜欢橘红色手账。')).id);
  for (const text of ['我是另一个人。', '我平时喜欢橘红色手账？', '我喜欢橘红色手账才怪。', '我平时喜欢看工具日志的排版。',
    '我朋友完成了壁画。', '我完成了壁画吗？']) {
    const row = admit(local(text));
    assert.equal(row.text, text);
    assert.equal(row.kind, undefined, 'source attribution is not semantic interpretation');
  }
  for (const row of [local('我平时喜欢橘红色手账。', {ts: null}),
    local('我平时喜欢 API key: 1234567。'), local('我平时喜欢橘红色手账。', {channel: 'qq'}),
    local('我平时喜欢橘红色手账。', {origin: {channel: 'web', plugin: 'external', platform: '控制台'}}),
    local('我平时喜欢橘红色手账。', {metadata: {groupId: 'other'}}),
    local('我平时喜欢橘红色手账。', {forwarded: true}), local('我平时喜欢橘红色手账。', {tool_calls: [{}]}),
    local('我平时喜欢橘红色手账。', {role: 'assistant'}), local('我平时喜欢橘红色手账。', {context_scope: 'task'})])
    assert.equal(admit(row), null);
});
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qx-private-cycle-')), path = join(dir, 'qx-memory.sqlite');
  writeFileSync(path, '', {mode: 0o600});
  const v = {time: Date.parse('2026-12-15T20:31:00+08:00'), active: true, calls: 0, fail: false,
    base: 'http://127.0.0.1:41111/v1', facts: [], events: [], activities: [], transcripts: []};
  const handles = [];
  const open = (overrides = {}) => {
    const settings = openPrivateCycle(path, {
      now: () => v.time, active: () => v.active, models: () => [{id, name: '合成模型', callable: true}],
      connection: () => ({id, type: 'chat', base_url: v.base, provider_id: 'synthetic', model: 'fixture', protocol: 'openai-compatible'}),
      chat: async req => {
        v.calls++; assert.equal(req.model, id); assert.ok(!req.tools?.length);
        v.onChat?.(req);
        assert.deepEqual(req.messages.map(m => m.role), ['system', 'system']);
        const text = req.messages[1].content;
        assert.doesNotMatch(text, /RAW_CHAT|IMPORTANT_EVENT_TITLE|local-chat-id/);
        if (v.fail)throw Error('unconfirmed-paid-attempt');
        return v.reply ?? {text: '今天的合成回顾。'};
      }, events: () => v.events, memories: () => v.facts, activities: () => v.activities,
      transcripts: async args => typeof v.transcripts === 'function' ? v.transcripts(args) : v.transcripts,
      ...overrides,
    });
    handles.push(settings);
    return settings;
  };
  t.after(async() => {
    for (const settings of handles)await settings.close();
    rmSync(dir, {recursive: true, force: true});
  });
  const arm = (s, extra = {}) => s.configure({revision: s.view().revision, enabled: true, autoMemory: true, recallPaused: false, modelId: id, dailyAt: '20:30', ...extra});
  return {v, open, arm, path};
}
test('生活日记按总量取整句，不把句末否定切掉或把游戏当成现实', async t => {
  const {v, open, arm} = fixture(t), cycle = open(); arm(cycle);
  const text = '我在游戏里修好了'+Array.from({length: 48}, (_, i) => '第'+(i+1)+'座').join('、')+'灯塔，但还没完成。';
  v.facts = [{source: '主人私人聊天', text, id: 'game-a', kind: 'event', status: 'current', observedAt: v.time-1000,
    claim: {subject: 'owner', world: 'virtual', certainty: 'uncertain', evidenceIds: ['line-fixture-game-a']}}];
  let messages;
  v.onChat = req => {messages = req.messages;};
  assert.equal((await cycle.run()).status, 'saved');
  assert.deepEqual(JSON.parse(messages[1].content).已记录的日常事实, [{类别: 'event', 状态: '截至这条记录仍保留', 主体: '千夏',
    环境: '虚拟生活或游戏', 依据: '有原话但未确定', 日期: new Date(v.time-1000).toISOString().slice(0, 10), 记忆: text}]);
  assert.match(messages[0].content, /第一人称.*游戏/);
});
test('只有桌面原话时按上海日期读取宿主 ISO 时间，保留说话人且不重复写', async t => {
  const { v, open, arm } = fixture(t);
  const cycle = open();
  arm(cycle);
  v.transcripts = [
    { role: 'assistant', ts: '2026-12-15T12:00:00.000Z', text: '我想试试画小屋。' },
    { role: 'user', ts: '2026-12-14T16:00:00.000Z', text: '今天想画什么？' },
    { role: 'user', ts: '2026-12-14T15:59:59.000Z', text: '昨天' },
    { role: 'user', ts: '2026-12-15T14:00:00.000Z', text: '未来' },
    { role: 'tool', ts: '2026-12-15T12:00:00.000Z', text: '工具回执' },
  ];
  let lines;
  v.onChat = req => { lines = JSON.parse(req.messages[1].content).今天的原话; };
  assert.equal((await cycle.run()).status, 'saved');
  assert.deepEqual(lines.map(x => [x.发言者, x.原话]), [
    ['千夏', '今天想画什么？'], ['千星', '我想试试画小屋。'],
  ]);
  assert.equal((await cycle.run()).status, 'daily-budget-used');
  assert.equal(v.calls, 1);
});

test('日记收到当天原话与真实生活活动，不把调度噪声或凭据塞进材料', async t => {
  const {v, open, arm} = fixture(t), cycle = open(); arm(cycle);
  v.events = [{id: 'noise', type: 'became-due', class: 'observed', at: v.time-20, activityId: 'mint'},
    {id: 'done', type: 'owner-completed', class: 'owner-reported', source: 'owner', at: v.time-10, activityId: 'mint'}];
  v.activities = [{id: 'mint', title: '傍晚和千夏在阳台给薄荷浇水'}];
  v.transcripts = [{role: 'user', at: v.time-3600000, text: '今晚一起给薄荷浇水吧。'},
    {role: 'assistant', at: v.time-3500000, text: '好，我去拿小水壶。'},
    {role: 'user', at: v.time-3400000, text: 'api_key 不该进入日记材料。'}];
  let captured;
  v.onChat = req => {captured = JSON.parse(req.messages[1].content);};
  assert.equal((await cycle.run()).status, 'saved');
  assert.deepEqual(captured.今天的生活安排与变化, [{时间: new Date(v.time-10).toISOString(), 记录: '傍晚和千夏在阳台给薄荷浇水', 变化: 'owner-completed'}]);
  assert.deepEqual(captured.生活事件凭据.map(row => row.凭据), ['done']);
  assert.deepEqual(captured.今天的原话.map(row => [row.发言者, row.原话]), [['千夏', '今晚一起给薄荷浇水吧。'], ['千星', '好，我去拿小水壶。']]);
});
test('旧日记表结构不匹配时保留原始错误并释放文件', t => {
  const {path, open} = fixture(t), db = new DatabaseSync(path);
  db.exec('CREATE TABLE qx_private_diary(legacy TEXT)'); db.close();
  const prepare = t.mock.method(DatabaseSync.prototype, 'prepare');
  assert.throws(open, /no such column: day/);
  const handle = prepare.mock.calls.at(-1).this;
  try {assert.equal(handle.isOpen, false);} finally {if (handle.isOpen)handle.close();}
});
test('旧窗口不能在另一窗口关闭日记后重新覆盖它的授权', async t => {
  const {v, open, arm} = fixture(t), a = open(), b = open();
  const old = b.view();
  arm(a, {enabled: false});
  assert.throws(() => arm(b, {revision: old.revision}), /stale-life-options/);
  assert.equal(b.view().enabled, false); assert.equal(v.calls, 0);
});
test('自主日记只在启用、有凭据且非静默时执行，每日仅一次并保留重启状态', async t => {
  const {v, open, arm} = fixture(t); let s = open();
  assert.equal((await s.run()).status, 'disabled-or-not-due');
  arm(s);
  assert.equal((await s.run()).status, 'no-evidence');
  v.events = [{id: 'confirmed-fixture-completion', type: 'owner-completed', class: 'owner-reported', at: v.time-10, title: 'IMPORTANT_EVENT_TITLE'}];
  v.onChat = req => assert.deepEqual(JSON.parse(req.messages[1].content).生活事件凭据, [{
    类别: 'owner-completed', 时间: new Date(v.time-10).toISOString(), 凭据: 'confirmed-fixture-completion', 事件归属: 'owner-reported',
  }]);
  v.facts = [{source: '主人私人聊天', text: '我平时喜欢合成卡片。', id: 'local-chat-id', observedAt: v.time-1000},
    {source: '原始私人聊天', text: 'RAW_CHAT', observedAt: v.time-800}];
  v.active = false;
  assert.equal((await s.run({manual: true})).status, 'paused');
  v.active = true;
  const [a, b] = await Promise.all([s.run(), s.run({manual: true})]);
  assert.equal(a.status, 'saved'); assert.deepEqual(a, b); assert.equal(v.calls, 1);
  await s.close(); s = open();
  assert.equal((await s.run({manual: true})).status, 'daily-budget-used');
  assert.equal(s.view().latestDiary.text, '今天的合成回顾。');
  assert.equal(s.view().callsToday, 1); assert.equal(v.calls, 1);
});
test('模型目标变更须重设；瞬时失败有限自动重试，耗尽后仍可手动重试', async t => {
  const {v, open, arm} = fixture(t); let s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time-10}];
  v.base = 'http://127.0.0.1:41112/v1';
  assert.equal(s.view().modelReady, false);
  assert.equal((await s.run()).status, 'reselect-model');
  assert.equal(v.calls, 0);
  arm(s, {recallPaused: true}); assert.ok(s.recallPaused()); assert.ok(s.shouldCapture());
  assert.equal(s.view().modelReady, true);
  v.fail = true;
  const first = await s.run();
  assert.equal(first.status, 'uncertain'); assert.equal(first.reason, 'network_error');
  assert.equal(s.view().diaryFailure.code, 'network_error');
  assert.equal(s.view().diaryFailure.retryable, 1);
  assert.equal(s.view().diaryCanWrite, true);
  await s.close(); s = open();
  assert.equal((await s.run()).status, 'uncertain'); assert.equal(v.calls, 2);
  assert.equal((await s.run()).status, 'uncertain'); assert.equal(v.calls, 3);
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 3);
  assert.equal(s.view().diaryAttempt.status, 'uncertain');
  assert.equal(s.view().diaryAttemptsToday, 3);
  // 自动恢复有上限；用户主动重试不受自动上限影响，仍必须先经过同一日记存储。
  assert.equal((await s.run({manual: true})).status, 'uncertain'); assert.equal(v.calls, 4);
  assert.equal(s.view().diaryFailure.automatic, 0);
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 4);
});

test('已保存的日记不会被次日失败覆盖；重启后瞬时失败可恢复，撤回保留原档', async t => {
  const {v, open, arm, path} = fixture(t); let s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time-10}];
  assert.equal((await s.run()).status, 'saved');
  v.time += 86400000; v.events = [{type: 'owner-completed', at: v.time-10}]; v.fail = true;
  assert.equal((await s.run()).status, 'uncertain');
  assert.equal(s.view().latestDiary?.day, '2026-12-15');
  assert.equal(s.view().diaryAttempt.status, 'uncertain');
  assert.deepEqual(s.journal().entries.map(x => x.day), ['2026-12-15']);
  assert.equal(s.journal('2026-12-15').entries.length, 0);
  assert.equal(s.lookupDiary('请读 2026-12-15 的日记').text, '今天的合成回顾。');
  const trigger = new DatabaseSync(path);
  try {
    trigger.exec("CREATE TRIGGER cannot_hide BEFORE UPDATE ON qx_private_diary WHEN NEW.state='withdrawn' BEGIN SELECT RAISE(ABORT,'fixture-write-failed'); END");
    assert.throws(() => s.withdrawDiary('2026-12-15'), /fixture-write-failed/);
    assert.equal(s.journal().entries[0].text, '今天的合成回顾。');
    assert.equal(trigger.prepare('SELECT count(*) AS n FROM qx_withdrawn_diary').get().n, 0);
    trigger.exec('DROP TRIGGER cannot_hide');
  } finally {trigger.close();}
  assert.equal(s.withdrawDiary('2026-12-15'), true);
  assert.equal(s.withdrawDiary('2026-12-15'), false);
  assert.equal(s.journal().entries.length, 0);
  assert.equal(s.lookupDiary('请读昨天的日记'), null);
  assert.equal(s.lookupDiary('请读 2026-12-15 的日记'), null);
  const db = new DatabaseSync(path);
  try {
    assert.deepEqual({...db.prepare('SELECT state, body FROM qx_private_diary WHERE day=?').get('2026-12-15')},
      {state: 'withdrawn', body: null});
    assert.equal(db.prepare('SELECT body FROM qx_withdrawn_diary WHERE day=?').get('2026-12-15').body, '今天的合成回顾。');
    // The previous Windows runtime prepared a four-column insert on startup.
    db.prepare("INSERT INTO qx_private_diary SELECT ?,'attempted',NULL,? FROM qx_private_options WHERE revision=?");
  } finally {db.close();}
  v.fail = false;
  await s.close(); s = open();
  assert.equal(s.view().callsToday, 1);
  assert.equal((await s.run()).status, 'saved');
  assert.equal(v.calls, 3);
  assert.equal(s.view().latestDiary.day, '2026-12-16');
  assert.equal(s.journal().entries[0].day, '2026-12-16');
  assert.equal((await s.run()).status, 'daily-budget-used');
  assert.equal(v.calls, 3);
});
test('生成期间生活暂停或切换模型，迟到正文不落入日记，恢复策略与失败原因准确', async t => {
  const {v, open, arm} = fixture(t), s = open();
  for (const change of [() => {v.active = false;}, () => {v.base = 'http://127.0.0.1:41112/v1';}]) {
    arm(s);
    v.events = [{type: 'owner-completed', at: v.time}];
    v.onChat = change;
    const first = await s.run();
    assert.equal(first.status, 'uncertain');
    assert.equal(s.lookupDiary('今天的日记'), null);
    v.active = true;
    v.onChat = undefined;
    if (v.base.endsWith('41111/v1')) {
      assert.equal(first.reason, 'interrupted');
      assert.equal(s.view().diaryFailure.retryable, 1);
      assert.equal((await s.run()).status, 'saved');
    } else {
      assert.equal(first.reason, 'configuration_changed');
      assert.equal(s.view().diaryFailure.retryable, 0);
      assert.equal((await s.run()).status, 'reselect-model');
      assert.equal((await s.run({manual: true})).status, 'reselect-model');
      assert.equal(v.calls, 3);
    }
    v.time += 86400000;
  }
  assert.equal(v.calls, 3);
});
test('未来记忆不能写入今天；回拨到未使用过的旧日也不能再开一次额度', async t => {
  const {v, open, arm} = fixture(t), s = open(); arm(s);
  v.facts = [{source: '主人私人聊天', text: '我平时喜欢合成卡片。', id: 'local-chat-id', observedAt: v.time+1000}];
  assert.equal((await s.run()).status, 'no-evidence');
  v.time += 2000;
  assert.equal((await s.run()).status, 'saved');
  v.time -= 86400000; v.events = [{type: 'owner-completed', at: v.time}];
  assert.equal((await s.run({manual: true})).status, 'daily-budget-used');
  assert.equal(v.calls, 1);
});
test('被供应商截断的文字不保存为日记，原因可定位，自动不重发但可手动重写', async t => {
  const {v, open, arm} = fixture(t), s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time}];
  v.reply = {text: '没有写完的合成日记，', finish_reason: 'length'};
  const first = await s.run();
  assert.equal(first.status, 'uncertain'); assert.equal(first.reason, 'truncated_reply');
  assert.equal(s.lookupDiary('今天的日记'), null);
  assert.equal((await s.run()).status, 'daily-budget-used');
  assert.equal(v.calls, 1);
  v.reply = {text: '这次写完的合成日记。', finish_reason: 'stop'};
  assert.equal((await s.run({manual: true})).status, 'saved');
  assert.equal(s.lookupDiary('今天的日记').text, '这次写完的合成日记。');
});
test('日记只使用真实输出预算，不安装思考或正文的字符上限，长正文完整保存', async t => {
  const {v, open, arm} = fixture(t), s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time}];
  const long = '今天慢慢写完了一篇很长的合成回顾。'.repeat(220);
  v.onChat = req => {
    assert.equal(req.max_tokens, 8192);
    assert.equal(req.onChunk, undefined); assert.equal(req.onReasoning, undefined);
    assert.ok(req.signal instanceof AbortSignal);
  };
  v.reply = {text: long, finish_reason: 'stop', usage: {completion_tokens: 3000, completion_tokens_details: {reasoning_tokens: 1800}}};
  assert.equal((await s.run()).status, 'saved');
  assert.equal(s.lookupDiary('今天的日记').text, long);
  assert.equal(s.view().diaryAttemptsToday, 1);
});
test('日记输出预算按任务设置传入请求，并按实际上限诊断截断', async t => {
  const { v, open, arm } = fixture(t);
  let budget = 6144;
  const cycle = open({ outputBudget: () => budget });
  arm(cycle);
  v.events = [{ type: 'owner-completed', at: v.time }];
  const requests = [];
  v.onChat = (request) => requests.push(request);
  v.reply = {
    text: '',
    finish_reason: 'length',
    usage: {
      completion_tokens: 6144,
      completion_tokens_details: { reasoning_tokens: 6144 },
    },
  };
  assert.equal((await cycle.run()).reason, 'output_budget_exhausted');
  assert.equal(requests[0].max_tokens, 6144);
  assert.equal(cycle.view().diaryFailure.max_tokens, 6144);

  budget = 12288;
  v.reply = {
    text: '调高上限后保存的合成记录。',
    finish_reason: 'stop',
  };
  assert.equal((await cycle.run({ manual: true })).status, 'saved');
  assert.equal(requests[1].max_tokens, 12288);
  assert.equal(cycle.lookupDiary('今天的日记').text, '调高上限后保存的合成记录。');
});
test('模型忽略中止时仍能卸载，晚到正文不写库；重启生成新内容而不是落盘旧回复', async t => {
  const {v, open, arm} = fixture(t), s = open(); arm(s);
  const {promise, resolve} = Promise.withResolvers();
  v.reply = promise;
  v.events = [{type: 'owner-completed', at: v.time}];
  const pending = s.run(), close = s.close();
  const stopped = await Promise.race([close.then(() => true), new Promise(ok => setImmediate(ok, false))]);
  resolve({text: '不应保存的迟到结果。'});
  await close;
  assert.equal((await pending).status, 'uncertain');
  assert.equal(stopped, true);
  const next = open();
  assert.equal(next.view().diaryFailure.code, 'cancelled');
  assert.equal(next.view().diaryFailure.retryable, 1);
  assert.equal(next.lookupDiary('今天的日记'), null);
  v.reply = {text: '重启后的新回复。', finish_reason: 'stop'};
  assert.equal((await next.run()).status, 'saved');
  assert.equal(next.lookupDiary('今天的日记').text, '重启后的新回复。');
  assert.equal(v.calls, 2);
});
test('保存日记失败不能被吞为模型错误，重启不重发', async t => {
  const {v, open, arm, path} = fixture(t), s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time}];
  const db = new DatabaseSync(path);
  try {db.exec("CREATE TRIGGER full BEFORE UPDATE ON qx_private_diary WHEN NEW.state='saved' BEGIN SELECT RAISE(ABORT,'disk-full'); END");}
  finally {db.close();}
  await assert.rejects(s.run(), /disk-full/);
  await s.close();
  const next = open();
  assert.equal(next.view().diaryFailure.code, 'storage_failed');
  assert.equal(next.view().diaryFailure.retryable, 0);
  assert.equal((await next.run()).status, 'daily-budget-used');
  assert.equal(v.calls, 1);
});
test('推理耗尽8192 Token 且正文为零时明确诊断，不自动重发，手动重新生成可完整保存', async t => {
  const {v, open, arm, path} = fixture(t), s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time}];
  v.reply = {text: '', finish_reason: 'length', usage: {completion_tokens: 8192,
    completion_tokens_details: {reasoning_tokens: 8192}}};
  let request;
  v.onChat = req => {request = req;};
  const first = await s.run();
  assert.equal(first.status, 'uncertain'); assert.equal(first.reason, 'output_budget_exhausted');
  assert.equal(request.max_tokens, 8192); assert.equal(request.onChunk, undefined); assert.equal(request.onReasoning, undefined);
  assert.equal(s.lookupDiary('今天的日记'), null);
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 1);
  const failure = s.view().diaryFailure;
  assert.equal(failure.code, 'output_budget_exhausted'); assert.equal(failure.retryable, 0);
  assert.equal(failure.max_tokens, 8192); assert.equal(failure.model, id); assert.equal(failure.finish_reason, 'length');
  assert.equal(failure.completion_tokens, 8192); assert.equal(failure.reasoning_tokens, 8192); assert.equal(failure.visible_chars, 0);
  const answer = '这一篇是用户主动重试后写完的合成记录。'.repeat(90);
  v.reply = {text: answer, finish_reason: 'stop', usage: {completion_tokens: 2400,
    completion_tokens_details: {reasoning_tokens: 1700}}};
  assert.equal((await s.run({manual: true})).status, 'saved');
  assert.equal(s.lookupDiary('今天的日记').text, answer);
  assert.equal(s.view().diaryAttemptsToday, 2);
  const db = new DatabaseSync(path);
  try {assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_failures WHERE day=?').get('2026-12-15').n, 1);}
  finally {db.close();}
});
test('宿主超时或限流只触发有限自动恢复，并在下一轮成功保存', async t => {
  const {v, open, arm} = fixture(t), s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time}];
  let failures = 0;
  v.onChat = req => {
    assert.equal(req.max_tokens, 8192);
    if (failures === 0) {failures++; throw Object.assign(Error('synthetic-timeout'), {status: 504});}
    if (failures === 1) {failures++; throw Object.assign(Error('synthetic-rate-limit'), {status: 429});}
  };
  const timeout = await s.run();
  assert.equal(timeout.reason, 'timeout'); assert.equal(s.view().diaryFailure.status, 504);
  const limited = await s.run();
  assert.equal(limited.status, 'uncertain'); assert.equal(limited.reason, 'rate_limited');
  assert.equal(s.view().diaryFailure.status, 429);
  assert.equal((await s.run()).status, 'saved'); assert.equal(v.calls, 3);
  assert.equal(s.view().latestDiary.text, '今天的合成回顾。'); assert.equal(s.view().diaryAttemptsToday, 3);
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 3);
});
test('旧版本留下的 uncertain 不自动重放，但允许用户选择日期后手动补写并保存', async t => {
  const {v, open, arm, path} = fixture(t), s = open(); arm(s);
  v.events = [{type: 'owner-completed', at: v.time}];
  const db = new DatabaseSync(path);
  try {db.prepare('INSERT INTO qx_private_diary(day,state,body,attempted_at) VALUES(?,?,?,?)')
    .run('2026-12-15', 'uncertain', null, v.time-1000);} finally {db.close();}
  assert.equal(s.view().diaryFailure, null, '旧失败没有分类数据，不伪造原因');
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 0);
  const retry = await s.run({manual: true});
  assert.equal(retry.status, 'saved'); assert.equal(v.calls, 1);
  assert.equal(s.lookupDiary('今天的日记').text, '今天的合成回顾。');
});
test('原话按整条消息取舍，超长句不截掉否定也不挡住晚上的较短材料', async t => {
  const {v, open, arm} = fixture(t), s = open(); arm(s);
  const negated = '今天签了合同，其实没有签。';
  const evening = '后来确认合同没有签，已经撤回。';
  v.transcripts = [
    {role: 'user', at: v.time-600000, text: '甲'.repeat(11992)+negated},
    {role: 'assistant', at: v.time-500000, text: evening},
  ];
  let sent;
  v.onChat = req => {sent = JSON.parse(req.messages[1].content).今天的原话;};
  assert.equal((await s.run()).status, 'saved');
  assert.deepEqual(sent, [{发言者: '千星', 时间: '2026-12-15 20:22', 原话: evening}]);
  assert.equal(JSON.stringify(sent).includes('甲'), false);
  assert.equal(JSON.stringify(sent).includes('签了合同，其'), false);
  v.time += 86400000;
  const exact = '甲'.repeat(12000-[...negated].length)+negated;
  v.transcripts = [{role: 'user', at: v.time-5000, text: exact}];
  sent = null;
  assert.equal((await s.run()).status, 'saved');
  assert.equal([...exact].length, 12000);
  assert.equal(sent.length, 1); assert.equal(sent[0].原话, exact); assert.ok(sent[0].原话.endsWith(negated));
});
test('原话超过32条时保留最近的完整对话，不被早晨消息占满且仍按时间顺序送入', async t => {
  const {v, open, arm} = fixture(t), s = open(); arm(s);
  const since = Date.parse('2026-12-15T00:00:00+08:00');
  v.transcripts = Array.from({length: 40}, (_, i) => ({role: i%2 ? 'assistant' : 'user', at: since+i*60000, text: '早晨-'+i}));
  for (let i = 0; i<3; i++)v.transcripts.push({role: i%2 ? 'assistant' : 'user', at: v.time-300000+i*1000, text: '晚上-'+i});
  let sent;
  v.onChat = req => {sent = JSON.parse(req.messages[1].content).今天的原话;};
  assert.equal((await s.run()).status, 'saved');
  assert.equal(sent.length, 32);
  assert.equal(sent[0].原话, '早晨-11'); assert.equal(sent.at(-1).原话, '晚上-2');
  assert.equal(sent.some(row => row.原话 === '早晨-10' || row.原话 === '早晨-0'), false);
  assert.ok(sent.every((row, i) => i === 0 || Date.parse(sent[i-1].时间) <= Date.parse(row.时间)));
});
test('同一SQLite上的两个句柄共享进行中租约，手动和自动都不并发第二次请求', async t => {
  const {v, open, arm, path} = fixture(t), a = open(), b = open(); arm(a);
  v.events = [{id: 'shared-lease', type: 'owner-completed', class: 'owner-reported', at: v.time-10}];
  const first = Promise.withResolvers();
  v.onChat = () => {v.reply = v.calls === 1 ? first.promise : {text: '不应出现的第二次回复。'};};
  const running = a.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(v.calls, 1); assert.equal(a.view().diaryGenerating, true);
  assert.equal(b.view().diaryGenerating, true); assert.equal(b.view().diaryCanWrite, false);
  assert.equal((await b.run({manual: true})).status, 'in-progress');
  assert.equal((await b.run()).status, 'in-progress');
  assert.equal(v.calls, 1);
  first.resolve({text: '自动请求完整保存的日记。', finish_reason: 'stop'});
  assert.equal((await running).status, 'saved');
  assert.equal(b.lookupDiary('今天的日记').text, '自动请求完整保存的日记。');
  assert.equal(b.view().diaryGenerating, false);
  assert.equal((await b.run({manual: true})).status, 'daily-budget-used'); assert.equal(v.calls, 1);
  const db = new DatabaseSync(path);
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_failures').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);
  } finally {db.close();}
});
test('过期租约被接替后，旧请求的迟到结果不能覆盖新一次尝试', async t => {
  const {v, open, arm, path} = fixture(t), a = open(), b = open(); arm(a);
  v.events = [{id: 'late-owner', type: 'owner-completed', class: 'owner-reported', at: v.time-10}];
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  v.onChat = () => {v.reply = v.calls === 1 ? first.promise : second.promise;};
  const old = a.run().then(result => ({result}), error => ({error}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(v.calls, 1);
  v.time += 15*60*1000+1;
  const newer = b.run({manual: true});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(v.calls, 2);
  first.resolve({text: '旧回调迟到的合成正文。', finish_reason: 'stop'});
  const outcome = await old;
  assert.match(outcome.error?.message ?? '', /diary-update-conflict/u);
  assert.equal(a.lookupDiary('今天的日记'), null);
  const db = new DatabaseSync(path);
  try {
    assert.equal(db.prepare('SELECT state,body FROM qx_private_diary WHERE day=?').get('2026-12-15').state, 'attempted');
    assert.equal(db.prepare('SELECT body FROM qx_private_diary WHERE day=?').get('2026-12-15').body, null);
    const failures = db.prepare('SELECT code,automatic,retryable FROM qx_private_diary_failures').all();
    assert.deepEqual(failures.map(row => ({...row})), [{code: 'interrupted', automatic: 1, retryable: 1}]);
  } finally {db.close();}
  second.resolve({text: '接替者保存的正文。', finish_reason: 'stop'});
  assert.equal((await newer).status, 'saved');
  assert.equal(b.lookupDiary('今天的日记').text, '接替者保存的正文。');
  assert.equal(a.lookupDiary('今天的日记').text, '接替者保存的正文。');
  const check = new DatabaseSync(path);
  try {assert.equal(check.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);} finally {check.close();}
});
test('离线遗留的 attempted 只登记一次中断，恢复次数耗尽后不随定时轮询累加', async t => {
  const {v, open, arm, path} = fixture(t), s = open(); arm(s);
  v.events = [{id: 'legacy-without-lease', type: 'owner-completed', class: 'owner-reported', at: v.time-10}];
  const db = new DatabaseSync(path);
  try {
    db.prepare('INSERT INTO qx_private_diary(day,state,body,attempted_at) VALUES(?,?,?,?)')
      .run('2026-12-15', 'attempted', null, v.time-1000);
    const insert = db.prepare('INSERT INTO qx_private_diary_failures '+
      '(day,attempted_at,automatic,code,retryable,model,max_tokens,finish_reason,status,completion_tokens,reasoning_tokens,visible_chars) '+
      'VALUES(?,?,?, ?,?,?,?,?,?,?,?,?)');
    for (let i = 0; i<2; i++)insert.run('2026-12-15', v.time-3000-i, 1, 'network_error', 1, id, 8192, null, null, null, null, 0);
  } finally {db.close();}
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 0);
  assert.equal(s.view().diaryAttempt.status, 'uncertain'); assert.equal(s.view().diaryFailure.code, 'interrupted');
  assert.equal(s.view().diaryGenerating, false); assert.equal(s.view().diaryCanWrite, true);
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 0);
  const inspect = new DatabaseSync(path);
  try {
    const failures = inspect.prepare('SELECT code,automatic FROM qx_private_diary_failures ORDER BY seq').all().map(row => ({...row}));
    assert.equal(failures.length, 3); assert.deepEqual(failures.at(-1), {code: 'interrupted', automatic: 1});
    assert.equal(inspect.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);
  } finally {inspect.close();}
  assert.equal((await s.run({manual: true})).status, 'saved'); assert.equal(v.calls, 1);
  assert.equal(s.lookupDiary('今天的日记').text, '今天的合成回顾。');
});
test('领取后出现意外异常会释放租约，下一次请求记一次中断并可恢复', async t => {
  const {v, open, arm, path} = fixture(t), s = open(); arm(s);
  v.events = [{id: 'after-claim-error', type: 'owner-completed', class: 'owner-reported', at: v.time-10}];
  v.transcripts = async() => {throw Error('fixture-transcript-unavailable');};
  await assert.rejects(s.run(), /fixture-transcript-unavailable/u);
  assert.equal(s.view().diaryAttempt.status, 'attempted');
  assert.equal(s.view().diaryGenerating, false); assert.equal(s.view().diaryCanWrite, true);
  let db = new DatabaseSync(path);
  try {assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);} finally {db.close();}
  v.transcripts = [];
  assert.equal((await s.run()).status, 'saved'); assert.equal(v.calls, 1);
  db = new DatabaseSync(path);
  try {
    const failures = db.prepare('SELECT code,automatic FROM qx_private_diary_failures').all().map(row => ({...row}));
    assert.deepEqual(failures, [{code: 'interrupted', automatic: 1}]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);
  } finally {db.close();}
});
test('原话采集期间暂停生效，模型请求取消释放租约且不自动重放', async t => {
  const {v, open, arm, path} = fixture(t), s = open(); arm(s);
  const source = [{role: 'user', at: v.time-1000, text: '今晚给薄荷浇水。'}];
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  v.transcripts = async() => {entered.resolve(); await release.promise; v.active = false; return source;};
  const pausing = s.run({manual: true}); await entered.promise; release.resolve();
  assert.equal((await pausing).status, 'paused'); assert.equal(v.calls, 0);
  let db = new DatabaseSync(path);
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);
  } finally {db.close();}
  v.active = true;
  v.transcripts = async() => {arm(s, {recallPaused: true}); return source;};
  assert.equal((await s.run()).status, 'paused'); assert.equal(v.calls, 0);
  arm(s, {recallPaused: false}); v.transcripts = source;
  const pending = Promise.withResolvers(); v.reply = pending.promise;
  const control = new AbortController();
  const request = s.run({manual: true, signal: control.signal});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(v.calls, 1); assert.equal(s.view().diaryGenerating, true);
  control.abort();
  const cancelled = await request;
  assert.equal(cancelled.status, 'uncertain'); assert.equal(cancelled.reason, 'cancelled');
  assert.equal((await s.run()).status, 'daily-budget-used'); assert.equal(v.calls, 1);
  db = new DatabaseSync(path);
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);
    const failures = db.prepare('SELECT code,retryable FROM qx_private_diary_failures').all().map(row => ({...row}));
    assert.deepEqual(failures, [{code: 'cancelled', retryable: 0}]);
  } finally {db.close();}
  v.reply = {text: '取消后由用户手动重写完成的日记。', finish_reason: 'stop'};
  assert.equal((await s.run({manual: true})).status, 'saved'); assert.equal(v.calls, 2);
  assert.equal(s.lookupDiary('今天的日记').text, '取消后由用户手动重写完成的日记。');
});
test('真实独立进程持租约被强制终止后，重启进程只登记一次中断并恢复', async t => {
  const {v, open, path} = fixture(t), marker = 'provider-request-started';
  const script = [
    "const {openPrivateCycle}=await import(process.env.QX_DIARY_MODULE);",
    "const id='fixture-native',now=Number(process.env.QX_DIARY_NOW);",
    'const cycle=openPrivateCycle(process.env.QX_DIARY_PATH,{',
    "  now:()=>now,models:()=>[{id,name:'合成模型',callable:true}],",
    "  connection:()=>({id,type:'chat',base_url:'http://127.0.0.1:41111/v1',provider_id:'synthetic',model:'fixture',protocol:'openai-compatible'}),",
    "  chat:async()=>{process.stdout.write('provider-request-started\\n');return new Promise(()=>{});},",
    "  events:()=>[{id:'before-crash',type:'owner-completed',class:'owner-reported',at:now-10}],",
    '  memories:()=>[],activities:()=>[],transcripts:()=>[],',
    '});',
    "cycle.configure({enabled:true,autoMemory:true,recallPaused:false,modelId:id,dailyAt:'00:00',revision:cycle.view().revision});",
    'setInterval(()=>{},1000);', 'await cycle.run();',
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, QX_DIARY_MODULE: new URL('./private-cycle.mjs', import.meta.url).href, QX_DIARY_PATH: path, QX_DIARY_NOW: String(v.time),
  }});
  t.after(() => {if (child.exitCode === null && child.signalCode === null)child.kill('SIGKILL');});
  let output = '', errors = '';
  const started = Promise.withResolvers();
  child.stdout.on('data', chunk => {output += chunk; if (output.includes(marker))started.resolve();});
  child.stderr.on('data', chunk => {errors += chunk;});
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({code, signal})));
  const startup = await Promise.race([started.promise.then(() => ({ready: true})), exited.then(exit => ({ready: false, exit})),
    new Promise(resolve => setTimeout(() => resolve({ready: false, timeout: true}), 10000))]);
  assert.equal(startup.ready, true, JSON.stringify({startup, output, errors}));
  const next = open();
  assert.equal(next.view().diaryAttempt.status, 'attempted');
  assert.equal(next.view().diaryGenerating, true); assert.equal(next.view().diaryCanWrite, false);
  assert.equal((await next.run()).status, 'in-progress'); assert.equal(v.calls, 0);
  child.kill('SIGKILL');
  const ending = await exited;
  assert.ok(ending.code !== 0 || ending.signal);
  assert.equal(next.view().diaryAttempt.status, 'attempted');
  assert.equal(next.view().diaryGenerating, false); assert.equal(next.view().diaryCanWrite, true);
  assert.equal((await next.run()).status, 'no-evidence'); assert.equal(v.calls, 0);
  assert.equal(next.view().diaryAttempt.status, 'uncertain'); assert.equal(next.view().diaryFailure.code, 'interrupted');
  assert.equal((await next.run()).status, 'no-evidence'); assert.equal(v.calls, 0);
  v.events = [{id: 'after-process-exit', type: 'owner-completed', class: 'owner-reported', at: v.time-10}];
  assert.equal((await next.run()).status, 'saved'); assert.equal(v.calls, 1);
  assert.equal(next.lookupDiary('今天的日记').text, '今天的合成回顾。');
  assert.equal((await next.run()).status, 'daily-budget-used'); assert.equal(v.calls, 1);
  const db = new DatabaseSync(path);
  try {
    const failures = db.prepare('SELECT code,automatic,retryable FROM qx_private_diary_failures').all().map(row => ({...row}));
    assert.deepEqual(failures, [{code: 'interrupted', automatic: 1, retryable: 1}]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_leases').get().n, 0);
  } finally {db.close();}
});
test('装入私人插件：慢日记不阻塞作息，写入失败有脱敏警告，卸载停止唤醒', async t => {
  const {deployManagedLife} = await import('../native-runtime/plugin-deploy.mjs');
  const {fileURLToPath, pathToFileURL} = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'qx-life-wake-')), controller = new AbortController();
  const warnings = [], effects = [];
  const {promise, resolve} = Promise.withResolvers();
  let calls = 0, wakes = 0;
  t.after(async() => {
    controller.abort(); resolve();
    for (const close of effects.reverse())await close();
    rmSync(dir, {recursive: true, force: true});
  });
  await (await deployManagedLife(dir, fileURLToPath(new URL('../', import.meta.url)), 'private-tick')).commit();
  const {mountPrivate} = await import(pathToFileURL(join(dir, 'plugins', 'qx-life', 'private-native.ts')));
  const ctx = {signal: controller.signal, logger: {warn: message => warnings.push(message)},
    tools: {registerTransient() {}}, memory: {registerMeaning(fn) {assert.equal(typeof fn, 'function'); return () => {};}},
    on: () => {}, web: {api: () => {}}, effect: fn => effects.push(fn()),
    models: {list: () => [], connection: () => ({id, type: 'chat', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:33991/v1'})},
    llm: {chat: async input => {assert.equal(input.privateTaskData, true); calls++; await promise; return {text: '本地生成的日记。'};}}};
  t.mock.timers.enable({apis: ['setInterval']});
  const events = [{id: 'completion-test', at: Date.now(), type: 'owner-completed', source: 'owner', class: 'owner-reported'}];
  const host = mountPrivate(ctx, dir, {state: () => 'available', recentEvents: () => events,
    snapshot: () => ({state: 'available', events})});
  host.startIdleCycle(() => wakes++);
  const file = join(dir, 'qx-memory.sqlite'), db = new DatabaseSync(file);
  try {
    const other = openPrivateCycle(file, {models: ctx.models.list, connection: ctx.models.connection});
    try {other.configure({enabled: true, autoMemory: false, recallPaused: false, modelId: id, revision: 0, dailyAt: '00:00'});}
    finally {await other.close();}
    db.exec("CREATE TRIGGER full BEFORE INSERT ON qx_source_links BEGIN SELECT RAISE(ABORT,'PRIVATE_DATA'); END");
    assert.throws(() => host.registerWorldReceipt('world-1'), /PRIVATE_DATA/u);
    t.mock.timers.tick(60000);
    await new Promise(setImmediate);
    assert.equal(calls, 1);
    assert.equal(wakes, 1);
    resolve();
    await new Promise(setImmediate);
    assert.equal(db.prepare('SELECT state FROM qx_private_diary').get().state, 'saved');
    assert.equal(warnings.length, 1);
    assert.doesNotMatch(JSON.stringify(warnings), /PRIVATE_DATA|world-1/);
    controller.abort();
    for (const close of effects.splice(0).reverse())await close();
    t.mock.timers.tick(60000);
    assert.equal(wakes, 1);
    assert.equal(calls, 1);
  } finally {db.close();}
});

test('仅有自主唤醒活动与手记且无桌面聊天时能写日记；单纯到期噪声不触发写日记', async t => {
  const { v, open, arm } = fixture(t);
  let lifeMaterials = { wakes: [], notebooks: [], thoughts: [], works: [] };
  const cycle = open({ lifeMaterials: async () => lifeMaterials });
  arm(cycle);

  // Bare became-due without real wake execution is NOT valid evidence.
  v.events = [{ id: 'due-only', type: 'became-due', class: 'observed', at: v.time - 1000, activityId: 'p1' }];
  assert.equal((await cycle.run()).status, 'no-evidence');
  assert.equal(cycle.view().lastCheck?.status, 'no-evidence');
  assert.match(cycle.view().lastCheck?.reason ?? '', /没有可回顾/);
  assert.equal(v.calls, 0);

  // Real completed autonomous wake + notebook entry provides valid material even with zero chat!
  lifeMaterials = {
    wakes: [{
      finishedAt: v.time - 3600_000,
      title: '下午自己画一张云朵草图',
      status: 'completed',
      summary: '醒来后写了手记，没有打扰千夏。',
    }],
    notebooks: [{
      kind: 'thought',
      title: '窗边云朵随笔',
      body: '今天的云像棉絮一样慢。',
      at: v.time - 3500_000,
    }],
    thoughts: [],
    works: [],
  };
  let payload;
  v.onChat = (req) => { payload = JSON.parse(req.messages[1].content); };
  assert.equal((await cycle.run()).status, 'saved');
  assert.equal(payload.今天自主醒来做的事.length, 1);
  assert.equal(payload.今天自主醒来做的事[0].事项, '下午自己画一张云朵草图');
  assert.equal(payload.今天写下的手记与愿望.length, 1);
  assert.equal(payload.今天写下的手记与愿望[0].标题, '窗边云朵随笔');
});

test('只有获准 QQ 私聊时按上海日期与说话人写入日记，无桌面原话也能写', async t => {
  const { v, open, arm } = fixture(t);
  const cycle = open();
  arm(cycle);
  v.transcripts = [
    { role: 'user', at: v.time - 7200_000, text: '我刚泡了一杯热乌龙茶。', channel: 'qq' },
    { role: 'assistant', at: v.time - 7199_000, text: '闻起来一定很香。', channel: 'qq' },
  ];
  let payload;
  let instruction;
  v.onChat = (req) => {
    instruction = req.messages[0].content;
    payload = JSON.parse(req.messages[1].content);
  };
  assert.equal((await cycle.run()).status, 'saved');
  assert.match(instruction, /不要猜测或虚构材料中未提及的称呼、性别/);
  assert.deepEqual(payload.今天的原话.map(x => [x.发言者, x.渠道, x.原话]), [
    ['千夏', 'QQ 主人私聊', '我刚泡了一杯热乌龙茶。'],
    ['千星', 'QQ 主人私聊', '闻起来一定很香。'],
  ]);
});

test('白日随手记不会挡住晚间成稿并汇入当天日记；补记不覆盖已保存或已撤回历史', async t => {
  const { v, open, arm } = fixture(t);
  const cycle = open();
  arm(cycle);

  // Daytime note before 20:30
  v.time = Date.parse('2026-12-15T14:00:00+08:00');
  const note = cycle.addNote('下午阳光照在书桌上，有点想写几行诗。');
  assert.equal(note.day, '2026-12-15');
  assert.equal(cycle.view().notesToday.length, 1);
  assert.equal((await cycle.run()).status, 'disabled-or-not-due');

  // Evening auto diary runs at 20:30 and incorporates the daytime note!
  v.time = Date.parse('2026-12-15T20:31:00+08:00');
  let payload;
  v.onChat = (req) => { payload = JSON.parse(req.messages[1].content); };
  assert.equal((await cycle.run()).status, 'saved');
  assert.equal(payload.今天的白日随手记.length, 1);
  assert.match(payload.今天的白日随手记[0].内容, /阳光照在书桌上/);

  // Next day: backfill an unwritten past day works, but saved/withdrawn day is NEVER overwritten!
  v.time = Date.parse('2026-12-16T10:00:00+08:00');
  assert.equal((await cycle.run({ manual: true, day: '2026-12-15' })).status, 'daily-budget-used');
  assert.equal(cycle.withdrawDiary('2026-12-15'), true);
  assert.equal((await cycle.run({ manual: true, day: '2026-12-15' })).status, 'daily-budget-used');
  v.transcripts = [{ role: 'user', at: Date.parse('2026-12-14T18:00:00+08:00'), text: '前天晚上散了步。' }];
  assert.equal((await cycle.run({ manual: true, day: '2026-12-14' })).status, 'saved');
  assert.equal(cycle.lookupDiary('2026-12-14 日记')?.day, '2026-12-14');
});

test('日记模型支持跟随主模型，切主模型后不再静默调用旧服务', async t => {
  const { v, open } = fixture(t);
  let activeMain = 'model-a';
  const requestedModels = [];
  const cycle = open({
    mainModel: () => activeMain,
    models: () => [
      { id: 'model-a', name: '模型 A', callable: true },
      { id: 'model-b', name: '模型 B', callable: true },
    ],
    connection: (mid) => ({
      id: mid,
      type: 'chat',
      base_url: 'http://127.0.0.1:41111/v1',
      provider_id: 'synthetic',
      model: mid,
      protocol: 'openai-compatible',
    }),
    chat: async (req) => {
      requestedModels.push(req.model);
      return { text: '跟随主模型写的日记。' };
    },
  });
  cycle.configure({
    revision: cycle.view().revision,
    enabled: true,
    autoMemory: false,
    recallPaused: false,
    modelId: '',
    dailyAt: '20:30',
  });
  assert.equal(cycle.view().modelMode, 'follow-main');
  assert.equal(cycle.view().effectiveModelId, 'model-a');
  assert.equal(cycle.view().modelReady, true);

  // Switch main persona model to model-b BEFORE diary runs!
  activeMain = 'model-b';
  assert.equal(cycle.view().effectiveModelId, 'model-b');
  v.transcripts = [{ role: 'user', at: v.time - 1000, text: '今天换了新模型。' }];
  assert.equal((await cycle.run()).status, 'saved');
  assert.deepEqual(requestedModels, ['model-b']);
});
