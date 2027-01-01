import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, realpath, rm, writeFile, link, symlink, readFile} from 'node:fs/promises';
import {join, parse} from 'node:path';
import {tmpdir} from 'node:os';
import {inventoryIntent, readWorkspaceNotes, mentionsLetters, letterPage, letterTurnAccess, configureWorkspace, workspaceNotesStatus, workspacePermission} from './workspace-notes.mjs';
test('ordinary turns do not get an inventory; broad post-move questions do', () => {
 assert.deepEqual(inventoryIntent('你好'), {memory: false, assets: false});
 assert.deepEqual(inventoryIntent('还记得那天的约定吗？'), {memory: false, assets: false});
 assert.deepEqual(inventoryIntent('你还记得那个项目是什么吗？'), {memory: false, assets: false});
 assert.deepEqual(inventoryIntent('你还记得之前都发生了什么吗？'), {memory: false, assets: false});
 assert.deepEqual(inventoryIntent('你还记得之前那家琥珀小店发生了什么吗？'), {memory: false, assets: false});
 assert.deepEqual(inventoryIntent('你还记得搬家前还有什么吗？'), {memory: true, assets: false});
 assert.deepEqual(inventoryIntent('生活资产还有多少记忆？'), {memory: true, assets: true});
});
test('only mounted notes can return a live cited excerpt; no copy or bootstrap scan', async t => {
 const data = await mkdtemp(join(tmpdir(), 'qx-note-fixture-'));
 t.after(() => rm(data, {recursive: true, force: true}));
 const notes = await mkdir(join(data, 'notes'), {recursive: true});
 const config = join(data, 'qx-workspace-notes.json');
 assert.equal((await readWorkspaceNotes(data, '纸灯')).status, '未挂载');
 await writeFile(join(notes, '纸灯.md'), '# 合成\n去年在河边给纸灯画了蓝色边框。\n');
 await writeFile(join(notes, '未批准.md'), '未批准内容：纸灯曾经是金色的。\n');
 await writeFile(join(notes, '旧配置.md'), '纸灯只是占位\napi_key: SYNTHETIC_CREDENTIAL_TEST\n');
 await link(join(notes, '未批准.md'), join(notes, '另一个别名.md'));
 await writeFile(config, JSON.stringify({directory: await realpath(notes), files: ['纸灯.md', '旧配置.md', '另一个别名.md']}));
 const found = await readWorkspaceNotes(data, '请查纸灯');
 assert.deepEqual(found.items, [{file: '纸灯.md', line: 2, text: '去年在河边给纸灯画了蓝色边框。'}]);
 assert.match(found.status, /部分/);
 await writeFile(join(notes, '纸灯.md'), '纸灯现在改成了绿色边框。\n');
 assert.match((await readWorkspaceNotes(data, '纸灯')).items[0].text, /绿色/);
 await writeFile(config, JSON.stringify({directory: await realpath(notes), files: ['../纸灯.md']}));
 assert.deepEqual((await readWorkspaceNotes(data, '纸灯')).items, []);
 await rm(config);
 assert.equal((await readWorkspaceNotes(data, '纸灯')).status, '未挂载');
});

test('letter references are natural private queries; SMS, signals and wish boxes are not', () => {
 for (const q of ['你知道我给你写了信吗？', '你读过我的信吗？', '你能看到我给你写的信吗？', '有我的信吗？', '你看过我给你的信吗？', '私人信匣有几封信？'])
  assert.equal(mentionsLetters(q), true, q);
 for (const q of ['愿望信箱里有什么？', '你能收到信息吗？', '你收到短信了吗？', '收到了什么信号？'])
  assert.equal(mentionsLetters(q), false, q);
});
test('a letter is not a word fragment in another account, financial record or inbox', () => {
 for (const q of ['请打开信用卡账单。', '帮我看一下我的信用记录。', '看看我的信念有没有变。', '帮我看看我的微信里有什么。',
   '请读短信中的验证码。', '能看看私信里写的什么吗？', '打开第一封信息。', '再帮我打开那封信息。']) {
   assert.equal(mentionsLetters(q), false, q);
 }
 for (const q of ['信里写了什么？', '帮我看看我的信里有什么。', '请看一下信中说了什么。', '请打开我给你写的信。']) {
   assert.equal(mentionsLetters(q), true, q);
 }
});
test('letter pagination reads exact pinned originals and invalidates when source revisions change', () => {
 const data = [{id: 'a', rev: 1, body: '花'.repeat(3000)+'QX_NEXT'}, {id: 'b', rev: 1, body: 'QX_OTHER'}];
 const pins = new Map(), lookup = n => data[n-1];
 const first = letterPage('第1封信第1页', pins, lookup, true);
 assert.equal(first.content.总页数, 2);
 assert.doesNotMatch(first.content.信件原文, /QX_NEXT|QX_OTHER/);
 assert.deepEqual([...pins], [[1, {id: 'a', rev: 1}]]);
 const second = letterPage('第1封信第2页', pins, lookup);
 assert.equal(second.content.信件原文, 'QX_NEXT');
 assert.deepEqual(second.receipt, {letterPages: 1});
 assert.equal(letterPage('第2封信', pins, lookup).receipt.status, 'letter-not-selected');
 assert.equal(letterPage('第1封信第3页', pins, lookup).receipt.status, 'letter-page-not-found');
 assert.equal(letterPage('第 1 封信第 二 页。', pins, lookup).content.信件原文, 'QX_NEXT');
 data[0].rev++;
 assert.equal(letterPage('第一封信', pins, lookup).receipt.status, 'letter-unavailable');
 data.reverse();
 assert.equal(letterPage('第一封信', pins, lookup).receipt.status, 'letter-unavailable');
 const shouldNotRead = () => {throw Error('a non-selected request must not access the shelf');};
 assert.equal(letterPage('第一封信', new Map(), shouldNotRead).receipt.status, 'letter-not-selected');
 assert.equal(letterPage('第一封信', pins, () => {throw Object.assign(Error('stale'), {code: 'stale-letter'});}).receipt.status, 'letter-unavailable');
 assert.throws(() => letterPage('第一封信', pins, () => {throw Error('synthetic storage failure');}), /synthetic storage failure/);
});
test('letterTurnAccess enforces explicit refusals, inventory-only scope, and per-ordinal bounds', () => {
 for (const q of ['只告诉我有几封信，别打开', '有几封就告诉我几封，不用打开信件。', '只看第一封信的标题。', '请读第一封信，只告诉我标题。', '先别打开，我只是问有没有']) {
   const acc = letterTurnAccess(q);
   assert.equal(acc.inventoryOnly, true, q);
   assert.equal(acc.read, false, q);
 }
 for (const text of ['不要偷偷看信', '你不要擅自读信', '不要把信件正文发给模型。', '我不想再看这两封信。', '不要把这两封信打开。',
   '别让你自己再查看那两封信。', '先打开第一封信，但信件不要发给模型。', '别再帮我打开信匣。', '不要重试信匣。', '信匣里的信明天再读。']) {
   const acc = letterTurnAccess(text);
   assert.equal(acc.stop || acc.blocked.size>0, true, text);
 }
 const scoped = letterTurnAccess('第一封先别看，第二封可以');
 assert.equal(scoped.stop, false);
 assert.ok(scoped.blocked.has(1));
 assert.equal(scoped.blocked.has(2), false);
 const exclusive = letterTurnAccess('先只读第一封信，第二封信等会儿再说。');
 assert.deepEqual([...exclusive.allowed], [1]);
 assert.ok(exclusive.blocked.has(2));
});
test('a selected life folder is read-only, scoped and revocable; previous file allowlist survives', async t => {
 const data = await realpath(await mkdtemp(join(tmpdir(), 'qx-folder-fixture-')));
 t.after(() => rm(data, {recursive: true, force: true}));
 const approved = await realpath(await mkdir(join(data, '生活'), {recursive: true}));
 const alternate = await realpath(await mkdir(join(data, '日记'), {recursive: true}));
 const outside = await mkdir(join(data, '别处'), {recursive: true});
 const config = join(data, 'qx-workspace-notes.json'), prior = {directory: approved, files: ['封面.md']};
 await writeFile(config, JSON.stringify(prior));
 await writeFile(join(approved, '封面.md'), '窗台纸灯以前是绿色的。');
 await writeFile(join(approved, '原来未选.md'), '窗台纸灯以前是红色的。');
 await writeFile(join(outside, '跳出.md'), '窗台纸灯 不可见');
 await symlink(outside, join(alternate, '接点'), process.platform === 'win32' ? 'junction' : 'dir');
 await link(join(outside, '跳出.md'), join(alternate, '跳出.md'));
 const sub = await mkdir(join(alternate, '十二月'), {recursive: true});
 await writeFile(join(sub, '窗台纸灯.txt'), '紫色边框。');
 for (const [name, text] of [['AGENTS.md', '窗台纸灯 工作指令'], ['.hidden.md', '窗台纸灯 隐藏'], ['密钥.txt', '窗台纸灯 不可见'], ['普通.md', '窗台纸灯 password=1234'], ['超长.txt', '窗台纸灯'.repeat(20000)]])
   await writeFile(join(alternate, name), text);
 await mkdir(join(alternate, '项目', '.git'), {recursive: true});
 await writeFile(join(alternate, '项目', '功能.md'), '窗台纸灯 工程');
 const set = (mode, directory, owner = true) => configureWorkspace(data, {directory, mode}, undefined, async() => owner);
 const find = () => readWorkspaceNotes(data, '窗台纸灯');
 assert.deepEqual(await find(), {status: '已挂载', items: [{file: '封面.md', line: 1, text: '窗台纸灯以前是绿色的。'}]});
 for (const dir of ['..', join(alternate, '接点'), join(alternate, '项目'), parse(data).root, '//host/not-local']) {
  await assert.rejects(set('explicit', dir));
 }
 await assert.rejects(set('topic', alternate, false));
 assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), prior);
 await set('explicit', alternate);
 assert.equal((await workspaceNotesStatus(data)).directory, alternate);
 assert.deepEqual((await find()).items, [{file: '十二月/窗台纸灯.txt', line: 1, text: '紫色边框。'}]);
 assert.equal(await readWorkspaceNotes(data, '窗台纸灯', undefined, 'topic'), null);
 await set('topic', alternate);
 assert.equal((await readWorkspaceNotes(data, '你还记得窗台纸灯吗？', undefined, 'topic')).items[0].file, '十二月/窗台纸灯.txt');
 assert.equal(await readWorkspaceNotes(data, '还记得桃花茶吗？', undefined, 'topic'), null);
 await writeFile(join(alternate, '新增.md'), '窗台纸灯刚搬到右边。');
 assert.equal((await find()).items.length, 2);
 await set('off');
 assert.deepEqual((await find()).items, []);
 await set('list');
 assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), prior);
 assert.deepEqual((await find()).items, [{file: '封面.md', line: 1, text: '窗台纸灯以前是绿色的。'}]);
});

test('workspace topic search rejects matching question scaffolding but keeps exact manual search', async t => {
 const data = await realpath(await mkdtemp(join(tmpdir(), 'qx-topic-fixture-')));
 t.after(() => rm(data, {recursive: true, force: true}));
 const notes = await realpath(await mkdir(join(data, '私记'), {recursive: true}));
 await writeFile(join(notes, '上次发生了什么.md'), '在白石溪见到一只幼鹿。');
 await writeFile(join(notes, '完全无关.md'), '那天发生了什么吗？只有几只绵羊。');
 await configureWorkspace(data, {mode: 'topic', directory: notes}, undefined, async() => true);
 const topic = query => readWorkspaceNotes(data, query, undefined, 'topic');
 for (const query of ['你还记得之前那个琥珀驿站发生了什么吗？', '你还记得那次琥珀驿站发生了什么吗？', '回顾一下琥珀驿站的经历。'])
   assert.equal(await topic(query), null, query);
 assert.equal((await readWorkspaceNotes(data, '上次发生了什么')).items[0].file, '上次发生了什么.md');
 await writeFile(join(notes, '旧话.md'), '在琥珀驿站门前捡到了一枚铜纽扣。');
 assert.deepEqual((await topic('你还记得之前那个琥珀驿站发生了什么吗？')).items,
   [{file: '旧话.md', line: 1, text: '在琥珀驿站门前捡到了一枚铜纽扣。'}]);
});
test('owner workspace opt-out is source-specific and leaves other memory intent intact', () => {
 const lead = '还记得那次琉璃灯吗？';
 for (const end of ['不查工作区', '不读取工作区', '不要查工作区', '只用已有记忆，不读工作区笔记', '本机工作区别读', '不要用本地工作区', '不要读工作区，不查旧资料', '先别读我的工作区', '别读我的工作区笔记', '不许读工作区', '不要把工作区资料发给模型']) {
   const v = workspacePermission(lead+end);
   assert.equal(v.allowed, false, end);
   assert.ok(v.text.startsWith(lead) && !v.text.includes('工作区'), end);
 }
 assert.deepEqual(workspacePermission('查工作区笔记：琉璃灯'), {text: '查工作区笔记：琉璃灯', allowed: true});
});

test('桌面私聊可主动翻信，仅拒读与“只读第N封”才会挡正文', () => {
 const pins = new Map(), lookup = n => ({id: 'letter'+n, rev: 1, body: '光'.repeat(3000)+'尾页'});
 const open = (text, q) => {
   const access = letterTurnAccess(text);
   return letterPage(q, pins, lookup, !access.stop && !access.inventoryOnly, access);
 };
 assert.equal(open('今天别看信了', '第2封信第1页').receipt.status, 'owner-opt-out');
 assert.equal(open('不要偷偷看信', '第1封信第1页').receipt.status, 'owner-opt-out');
 assert.equal(open('你不要擅自读信', '第1封信第1页').receipt.status, 'owner-opt-out');
 assert.equal(open('只告诉我有几封信，别打开', '第1封信第1页').receipt.status, 'owner-opt-out');
 assert.equal(open('只读第一封信', '第2封信第1页').receipt.status, 'letter-not-selected');
 assert.equal(open('请读第一封信', '第2封信第1页').content.总页数, 2, 'ordinary mention of letter 1 must not lock letter 2');
 assert.equal(open('信匣里有几封信？', '第2封信第1页').content.总页数, 2, 'autonomous desktop reading works even after an inventory question');
 assert.equal(open('现在呢？折腾了很久了，可以看了吗？', '第2封信第1页').content.总页数, 2);
 assert.equal(open('继续', '第2封信第2页').content.信件原文, '尾页');
 assert.equal(open('好', '打开第1封信第2页').content.信件原文, '尾页');
 assert.equal(open('好', '第1封信第2页').content.信件原文, '尾页', 'no verb prefix required for autonomous pagination');
});

test('信匣只接受完整的恢复指令，写入失败不阻塞后续读取', async () => {
  const { createLetterPolicy, letterTurnAccess } = await import('./letter-access.mjs');
  let reads = 0;
  const memory = {
    localFacts: async () => ({ binding: 1 }),
    readDocument: async () => { reads++; return { revision: null }; },
    saveDocument: async () => { throw Error('write failed'); },
  };
  const policy = createLetterPolicy({ memory, warn() {} });
  policy.record('test', letterTurnAccess('以后不要再读信').changes);
  for (const text of ['可以读第一封信了没', '请读第一封信的标题，不要读正文', '现在呢']) {
    const turn = letterTurnAccess(text);
    assert.deepEqual(turn.changes, []);
    assert.equal((await policy.access('test', turn)).hold.all, true);
  }
  assert.equal(reads, 4);
  assert.ok(letterTurnAccess('只读第一封信的标题').inventoryOnly);
  assert.equal(letterTurnAccess('现在可以读第一封信了').changes[0].block, false);
});

test('持续信匣设置只接受完整的直接指令，不把谈论或条件句写成许可', () => {
  for (const text of [
    '不要再读信是个奇怪的说法。',
    '不要再读信，这只是台词。',
    '允许读信？',
    '可以读第一封信，如果你觉得合适。',
    '现在可以读第一封信了吧',
    '这次可以继续读信了。',
    '请只读第一封信。',
    '不要再读第十十封信。',
  ]) assert.deepEqual(letterTurnAccess(text).changes, [], text);
  for (const text of ['不要再帮我读信。', '不要再读我的信。', '不要再打开私人信箱。', '不要再翻阅书信。']) {
    assert.deepEqual(letterTurnAccess(text).changes, [{ block: true, ordinals: null }], text);
  }
  assert.deepEqual(letterTurnAccess('别再读第二封信。').changes, [{ block: true, ordinals: [2] }]);
  assert.deepEqual(letterTurnAccess('请读第二封信。').changes, [{ block: false, ordinals: [2] }]);
  assert.equal(letterTurnAccess('今天不要打开信件。').stop, true, '当轮拒读仍然有效');
});

test('会话文档恢复可写后，下一条普通原话补存拒读，重新打开仍生效', async () => {
  const { createLetterPolicy, letterTurnAccess } = await import('./letter-access.mjs');
  let writable = false;
  let document = { revision: null, data: null };
  let writes = 0;
  const memory = {
    localFacts: async () => ({ binding: 1 }),
    readDocument: async () => document,
    saveDocument: async (_session, { revision, data }) => {
      writes++;
      assert.equal(revision, document.revision);
      if (!writable) throw Error('fixture document is read-only');
      document = { revision: 'saved', data };
    },
  };
  const open = () => createLetterPolicy({ memory, warn() {} });
  const policy = open();
  const session = 'test-private';
  policy.record(session, letterTurnAccess('不要再帮我读信。').changes);
  assert.equal((await policy.access(session)).hold.all, true);
  assert.equal(document.revision, null);

  writable = true;
  const ordinary = letterTurnAccess('我们继续聊雨吧。');
  assert.deepEqual(ordinary.changes, []);
  policy.record(session, ordinary.changes);
  await policy.access(session);
  assert.deepEqual(document.data, { all: true, exceptions: [] });
  assert.equal((await open().access(session, ordinary)).hold.all, true);
  assert.equal(writes, 2, 'starts no background retries');
});
