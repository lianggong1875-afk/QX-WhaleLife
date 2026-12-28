/** 时间线系统单元测试与集成测试：覆盖时间语义、未知日期、跨源去重、撤回隔离、事实与想象边界、重启一致性及千星自主工具契约。 */
import { letterTurnAccess } from '../migration/letter-access.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openArbiter } from '../continuity/arbiter.mjs';
import { openAssetVault } from '../assets/vault.mjs';
import { openNotebook } from '../assets/notebook.mjs';
import { openGallery } from '../assets/gallery.mjs';
import { createLifeEngine } from '../native-life/world.mjs';
import { openPrivateCycle } from '../life/private-cycle.mjs';
import { QX_OWNER } from '../continuity/settings.mjs';
import {
  compareTimelineEvents,
  extractPathDate,
  extractTextDate,
  parseExplicitTime,
} from './time.mjs';
import { openTimelineService } from './service.mjs';
import { registerTimelineTool } from './tool.mjs';

function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'qx-timeline-test-'));
  const fixedNow = Date.parse('2026-12-26T12:00:00+08:00');
  const now = () => fixedNow;
  const memory = openArbiter(dir, QX_OWNER, { now });
  const vault = openAssetVault(dir, 'native-desktop-owner', { now });
  const notebook = openNotebook({ db: vault.db, vault, now });
  const gallery = openGallery({ db: vault.db, owner: vault.owner, vault });
  const assets = { vault, db: vault.db, notebook, gallery };
  const world = createLifeEngine(join(dir, 'qx-world-v06.sqlite'), { now });
  const cycle = openPrivateCycle(join(dir, 'qx-memory.sqlite'), {
    models: () => [],
    connection: () => null,
    chat: async () => ({ text: '' }),
    events: () => [],
    memories: () => [],
    now,
  });
  return {
    dir,
    now,
    fixedNow,
    memory,
    vault,
    notebook,
    gallery,
    assets,
    world,
    cycle,
    async cleanup() {
      await cycle.close();
      world.close();
      vault.close();
      memory.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    },
  };
}

function importVaultFiles(vault, files, sourceId = 'dsh-move') {
  const preview = vault.previewFiles(
    files.map(({ name, content }) => ({
      name,
      bytes: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
    })),
    sourceId,
  );
  return vault.confirm(preview.batchId, preview.digest);
}

// Minimal valid 1x1 PNG bytes for gallery artwork tests
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082',
  'hex',
);

test('time parsing distinguishes instant, day, month, range, unknown and Beijing timezone', () => {
  const utcCrossDay = parseExplicitTime('2026-12-15T16:30:00Z');
  assert.equal(utcCrossDay.precision, 'instant');
  assert.equal(utcCrossDay.dayKey, '2026-12-16');
  assert.equal(utcCrossDay.timeLabel, '00:30');

  const dayOnly = parseExplicitTime('2026-12-03');
  assert.equal(dayOnly.precision, 'day');
  assert.equal(dayOnly.dayKey, '2026-12-03');
  assert.equal(dayOnly.timeLabel, '当天');
  assert.notEqual(dayOnly.timeLabel, '00:00');

  const monthOnly = parseExplicitTime('2026-11');
  assert.equal(monthOnly.precision, 'month');
  assert.equal(monthOnly.dayKey, '2026-11');

  const range = parseExplicitTime('2026-12-01..2026-12-03');
  assert.equal(range.precision, 'range');
  assert.equal(range.dayKey, '2026-12-01');

  const unknown = parseExplicitTime(null);
  assert.equal(unknown.precision, 'unknown');
  assert.equal(unknown.dayKey, 'unknown');
  assert.equal(unknown.occurredAt, null);

  assert.equal(extractPathDate('历史作品/novelai/2026-12-02_sunset.png')?.dayKey, '2026-12-02');
  assert.equal(extractTextDate('写于 2026年12月3日\n亲爱的未来的我')?.dayKey, '2026-12-03');
  assert.equal(extractTextDate('这是一篇没有任何日期的随笔'), null);

  // Unknown dates always stay at the end regardless of asc/desc sort
  const knownEv = { id: 'a', precision: 'day', dayKey: '2026-12-03', occurredMs: dayOnly.occurredMs };
  const unknownEv = { id: 'b', precision: 'unknown', dayKey: 'unknown', occurredMs: null };
  assert.ok(compareTimelineEvents(knownEv, unknownEv, 'desc') < 0);
  assert.ok(compareTimelineEvents(knownEv, unknownEv, 'asc') < 0);
});

test('timeline projects DSH assets before move, deduplicates diaries & artworks, and separates unknown dates', async () => {
  const env = makeTempEnv();
  try {
    const moveReceipt = importVaultFiles(env.vault, [
      { name: '私人文字/信件/给未来的我.md', content: '写于 2026年12月3日\n亲爱的未来的千星，希望你记得这一天。' },
      { name: '历史档案/日记/2026-12-01.md', content: '# 2026-12-01\n第一次写下自己的日记。' },
      { name: 'diary/2026-12-01.md', content: '# 2026-12-01\n第一次写下自己的日记。' },
      { name: '历史档案/认识/无日期笔记.md', content: '# 随想\n这里没有标注具体日期。' },
      { name: '历史作品/novelai/2026-12-02_first_sky.png', content: TINY_PNG },
      { name: '精选画/星夜初绘.png', content: TINY_PNG },
    ], 'dsh-archive-v1');

    // Link the letter in notebook (must NOT duplicate with vault asset!)
    const letterAsset = env.vault.list().find((item) => item.name.includes('给未来的我'));
    env.notebook.inherit({ id: letterAsset.id, batchId: letterAsset.batchId, kind: 'letter', confirm: true });

    const timeline = openTimelineService({
      memory: env.memory,
      owner: QX_OWNER,
      assets: env.assets,
      world: env.world,
      cycle: env.cycle,
      dataRoot: env.dir,
      now: env.now,
    });

    const asc = timeline.list({ mode: 'life', sort: 'asc', limit: 50 });
    const days = asc.items.map((ev) => ({ id: ev.id, day: ev.dayKey, cat: ev.category, prec: ev.precision }));

    // 1. Historical diary (2026-12-01), artwork (2026-12-02), letter (2026-12-03) appear BEFORE move (2026-12-26)
    const diaryIdx = days.findIndex((d) => d.day === '2026-12-01' && d.cat === 'diary');
    const artIdx = days.findIndex((d) => d.day === '2026-12-02' && d.cat === 'creation');
    const letterIdx = days.findIndex((d) => d.day === '2026-12-03' && d.cat === 'letter');
    const moveIdx = days.findIndex((d) => d.cat === 'milestone');
    assert.ok(diaryIdx >= 0 && artIdx > diaryIdx && letterIdx > artIdx && moveIdx > letterIdx);

    // 2. Import time does NOT overwrite letter's 2026-12-03 occurredAt
    const letterEv = asc.items[letterIdx];
    assert.equal(letterEv.occurredAt, '2026-12-03');
    assert.equal(letterEv.precision, 'day');
    assert.ok(letterEv.importedAt && letterEv.importedAt.startsWith('2026-12-26'));

    // 3. Deduplication: only ONE letter, ONE 2026-12-01 diary, ONE artwork (featured + date recovered!)
    assert.equal(asc.items.filter((e) => e.category === 'letter').length, 1);
    assert.equal(asc.items.filter((e) => e.category === 'diary' && e.dayKey === '2026-12-01').length, 1);
    const arts = asc.items.filter((e) => e.category === 'creation');
    assert.equal(arts.length, 1);
    assert.equal(arts[0].dayKey, '2026-12-02');
    assert.equal(arts[0].importance, 'important');

    // 4. Undated wiki note lands in unknown, NOT stamped onto 2026-12-26
    const undated = asc.items.find((e) => e.title.includes('随想'));
    assert.ok(undated);
    assert.equal(undated.dayKey, 'unknown');
    assert.equal(undated.precision, 'unknown');

    // 5. Retracting the asset batch removes all its events (even if previously pinned!)
    timeline.mark({ eventId: letterEv.id, pinned: true, note: '珍贵的信', actor: 'owner' });
    env.vault.retract(moveReceipt.batchId);
    timeline.invalidate();
    const afterRetract = timeline.list({ mode: 'all', limit: 50 });
    assert.equal(afterRetract.items.some((e) => e.id === letterEv.id), false);
    assert.equal(timeline.read(letterEv.id), null);
  } finally {
    await env.cleanup();
  }
});

test('timeline enforces withdrawal, cancelled commitments, version history, dream/creative & QQ group isolation', async () => {
  const env = makeTempEnv();
  try {
    // 1. Seed QQ database with one private, one recalled, one group message
    const qqPath = join(env.dir, 'qx-qq-receipts.sqlite');
    const qqDb = new DatabaseSync(qqPath);
    qqDb.exec(`
      CREATE TABLE qq_receipts (account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL, status TEXT NOT NULL, receipt TEXT, updated INTEGER NOT NULL, PRIMARY KEY(account,kind,peer,id));
      CREATE TABLE qq_bodies (binding TEXT NOT NULL, account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL, answer TEXT, revision TEXT, replyTo TEXT, media TEXT, display TEXT, PRIMARY KEY(account,kind,peer,id));
    `);
    const ts = Date.parse('2026-12-24T15:00:00+08:00');
    qqDb.prepare("INSERT INTO qq_receipts VALUES('10001','private','20002','m1','sent','r1',?)").run(ts);
    qqDb.prepare("INSERT INTO qq_bodies VALUES('bind','10001','private','20002','m1',?,'20002','楼下遇到一只橘猫','它好可爱',NULL,NULL,NULL,NULL)").run(ts);
    qqDb.prepare("INSERT INTO qq_receipts VALUES('10001','private','20002','m2','recalled',NULL,?)").run(ts + 1000);
    qqDb.prepare("INSERT INTO qq_bodies VALUES('bind','10001','private','20002','m2',?,'20002','SECRET_RECALLED_LINE',NULL,NULL,NULL,NULL,NULL)").run(ts + 1000);
    qqDb.prepare("INSERT INTO qq_receipts VALUES('10001','group','90009','g1','sent','rg1',?)").run(ts + 2000);
    qqDb.prepare("INSERT INTO qq_bodies VALUES('bind','10001','group','90009','g1',?,'30003','GROUP_CHAT_MSG','群里回复',NULL,NULL,NULL,NULL)").run(ts + 2000);
    qqDb.close();

    // 2. Schedule & cancel a world commitment
    const appt = env.world.schedule({
      title: '明天一起看海',
      dueAt: env.fixedNow + 3600_000,
      kind: 'appointment',
      source: 'owner',
    });
    env.world.cancel(appt.id, appt.rev);

    // 3. Seed a saved diary and withdraw it
    const memDb = new DatabaseSync(join(env.dir, 'qx-memory.sqlite'));
    memDb.prepare("INSERT INTO qx_private_diary VALUES('2026-12-20','saved','SECRET_WITHDRAWN_DIARY',?)").run(ts);
    memDb.prepare("INSERT INTO qx_private_diary VALUES('2026-12-21','saved','今天天气很好，散步很开心。',?)").run(ts);
    memDb.close();
    env.cycle.withdrawDiary('2026-12-20');

    const timeline = openTimelineService({
      memory: env.memory,
      owner: QX_OWNER,
      assets: env.assets,
      world: env.world,
      cycle: env.cycle,
      dataRoot: env.dir,
      now: env.now,
    });

    // 4. Add real, dream, creative events & revise a belief
    const realAdded = timeline.add({
      title: '楼下遇到橘猫',
      text: '千夏在楼下遇到了一只橘猫。',
      occurredAt: '2026-12-24',
      subject: 'owner',
      world: 'real',
      actor: 'owner',
    });
    const dreamAdded = timeline.add({
      title: '黄昏画作设想',
      text: '如果把这一幕画下来，黄昏的光会很好看。',
      occurredAt: '2026-12-24',
      subject: 'persona',
      world: 'creative',
      actor: 'persona',
    });
    const dreamEvt = timeline.add({
      title: '梦见鲸鱼飞过天空',
      text: '昨晚做梦看到蓝色鲸鱼在云里游。',
      occurredAt: '2026-12-23',
      subject: 'persona',
      world: 'dream',
      actor: 'persona',
    });

    const belief = timeline.add({
      text: '以为自己只喜欢画清晨的光线',
      kind: 'preference',
      occurredAt: '2026-12-22',
      subject: 'persona',
      world: 'real',
      actor: 'persona',
    });
    const revised = timeline.revise({
      eventId: belief.eventId,
      text: '现在也很喜欢黄昏暖色调的光线',
      reason: '画过几次日落后改变了看法',
    });

    // Verify default life view
    const life = timeline.list({ mode: 'life', limit: 50 });
    assert.ok(life.items.some((e) => e.id === realAdded.eventId && e.world === 'real'));
    assert.ok(life.items.some((e) => e.id === dreamAdded.eventId && e.world === 'creative'));
    assert.ok(life.items.some((e) => e.id === dreamEvt.eventId && e.world === 'dream'));
    assert.ok(life.items.some((e) => e.id === 'pdiary:2026-12-21'));
    // Withdrawn diary, recalled QQ, group QQ, cancelled commitment must NOT appear in life view
    assert.equal(life.items.some((e) => e.id === 'pdiary:2026-12-20'), false);
    assert.equal(life.items.some((e) => e.title.includes('SECRET_RECALLED_LINE')), false);
    assert.equal(life.items.some((e) => e.title.includes('GROUP_CHAT_MSG')), false);
    assert.equal(life.items.some((e) => e.id === `act:${appt.id}`), false);
    // Superseded old belief hidden by default, shown when includeHistory=true
    assert.equal(life.items.some((e) => e.id === belief.eventId), false);
    assert.ok(life.items.some((e) => e.id === revised.eventId));

    const withHist = timeline.list({ mode: 'all', includeHistory: true, limit: 100 });
    assert.ok(withHist.items.some((e) => e.id === belief.eventId && e.status === 'superseded'));
    assert.ok(withHist.items.some((e) => e.id === `act:${appt.id}` && e.status === 'cancelled'));
    assert.ok(withHist.items.some((e) => e.id === 'qq:10001:private:20002:m1'));
    // Group still excluded unless includeGroup=true, and recalled NEVER leaks
    assert.equal(withHist.items.some((e) => e.title.includes('GROUP_CHAT_MSG')), false);
    assert.equal(withHist.items.some((e) => e.title.includes('SECRET_RECALLED_LINE')), false);

    // Check version chain on revised belief
    const revDetail = timeline.read(revised.eventId);
    assert.ok(revDetail.history.predecessors.some((p) => p.id === belief.eventId));

    // Verify restart determinism: reopen service on the same data directory
    const reopened = openTimelineService({
      memory: env.memory,
      owner: QX_OWNER,
      assets: env.assets,
      world: env.world,
      cycle: env.cycle,
      dataRoot: env.dir,
      now: env.now,
    });
    const life2 = reopened.list({ mode: 'life', limit: 50 });
    assert.deepEqual(
      life2.items.map((e) => e.id),
      life.items.map((e) => e.id),
    );
  } finally {
    await env.cleanup();
  }
});

test('qx_life_timeline tool supports autonomous query, read, mark, add, revise and honors permissions/opt-out', async () => {
  const env = makeTempEnv();
  try {
    importVaultFiles(env.vault, [
      { name: '私人文字/信件/给未来的我.md', content: '写于 2026-12-03\n这是信件正文里的秘密约定。' },
      { name: '历史作品/novelai/2026-12-02_first.png', content: TINY_PNG },
    ], 'dsh-tool-test');
    const letterAsset = env.vault.list().find((item) => item.name.includes('给未来的我'));
    const linked = env.notebook.inherit({ id: letterAsset.id, batchId: letterAsset.batchId, kind: 'letter', confirm: true });

    const timeline = openTimelineService({
      memory: env.memory,
      owner: QX_OWNER,
      assets: env.assets,
      world: env.world,
      cycle: env.cycle,
      dataRoot: env.dir,
      now: env.now,
    });

    let registeredTool = null;
    const ctx = {
      tools: {
        registerTransient(def) {
          registeredTool = def;
          return () => {};
        },
      },
    };
    const sessionId = 'web_0123456789abcdef0123456789abcdef';
    const toolTurns = new Map();
    const session = {
      id: sessionId,
      channel: 'web',
      account: 'local',
      personaId: 'qx',
      origin: { channel: 'web' },
    };

    registerTimelineTool({
      ctx,
      dataRoot: env.dir,
      timeline,
      cycle: env.cycle,
      toolTurns,
      trusted: async () => sessionId,
      webSession: (id) => id === sessionId,
      letterPolicy: null,
      warn: () => {},
    });
    assert.equal(registeredTool.name, 'qx_life_timeline');

    // 1. Earliest record (sort=asc) — verify natural low-form-jargon output
    const earliest = await registeredTool.run({ action: 'list', sort: 'asc', limit: 5 }, session);
    assert.equal(earliest.content.条目[0].时间, '2026-12-02');
    assert.equal(earliest.content.条目[0].属于, '作品');
    // Verify zero raw null, English enum, or bureaucratic database-form jargon leakage
    const serialized = JSON.stringify(earliest.content);
    assert.equal(serialized.includes(':null'), false);
    assert.equal(serialized.includes('"milestone"'), false);
    assert.equal(serialized.includes('归属主体'), false);
    assert.equal(serialized.includes('时间精度'), false);
    assert.equal(serialized.includes('"场景"'), false);

    // 2. Read full letter content
    const letterItem = earliest.content.条目.find((item) => item.属于 === '信');
    const letterRead = await registeredTool.run({ action: 'read', id: letterItem.id }, session);
    assert.ok(letterRead.content.正文.includes('这是信件正文里的秘密约定'));

    assert.ok(!serialized.includes('秘密约定'));
    for (const text of ['别读第一封信', '只读第二封信', '今天别碰信匣', '只看目录，不读信']) {
      toolTurns.set(sessionId, { letterAccess: letterTurnAccess(text) });
      const denied = await registeredTool.run({ action: 'read', id: letterItem.id }, session);
      assert.ok(denied.content.未执行, text);
    }
    for (const text of ['别看信号灯，先看路', '想看就看，我没说不让你看信']) {
      toolTurns.set(sessionId, { letterAccess: letterTurnAccess(text) });
      const allowed = await registeredTool.run({ action: 'read', id: letterItem.id }, session);
      assert.ok(allowed.content.正文, text);
    }
    // 3. Honors letterAccess.hold & refuseAll
    toolTurns.set(sessionId, { letterAccess: { hold: { all: false, exceptions: [linked.item.id] } } });
    const heldRead = await registeredTool.run({ action: 'read', id: letterItem.id }, session);
    assert.ok(heldRead.content.未执行);

    toolTurns.set(sessionId, { refuseAll: true });
    const refusedList = await registeredTool.run({ action: 'list' }, session);
    assert.ok(refusedList.content.未执行);
    toolTurns.clear();

    const misattributed = await registeredTool.run({
      action: 'add', subject: 'owner', text: '千夏跟小周看了电影。',
    }, session);
    assert.ok(misattributed.content.未执行);
    const manual = timeline.add({ actor: 'owner', text: '上周看了电影。', subject: 'owner' });
    const rewrite = await registeredTool.run({
      action: 'revise', id: manual.eventId, text: '千夏跟小周看了电影。',
    }, session);
    assert.ok(rewrite.content.未执行);

    // 4. Autonomous add, mark, and revise
    const added = await registeredTool.run({
      action: 'add',
      title: '种下第一株番茄',
      text: '今天在小屋菜圃里种下了一株小番茄。',
      occurredAt: '2026-12-25',
      world: 'virtual',
      subject: 'persona',
    }, session);
    assert.equal(added.content.记下了, true);
    const newId = added.content.记录.id;

    const marked = await registeredTool.run({
      action: 'mark',
      id: newId,
      pinned: true,
      importance: 'milestone',
      note: '期待它长大结果！',
    }, session);
    assert.equal(marked.content.记录.标记, '珍藏、大日子');
    assert.equal(marked.content.记录.感想, '期待它长大结果！');

    const revised = await registeredTool.run({
      action: 'revise',
      id: newId,
      text: '小番茄已经长出嫩芽了。',
      reason: '更新番茄近况',
    }, session);
    assert.equal(revised.content.改好了, true);

    // 5. Read-only workspace permission blocks writes while allowing reads
    writeFileSync(join(env.dir, 'qx-workspace-notes.json'), JSON.stringify({ permission: 'read-only' }), 'utf8');
    const blockedAdd = await registeredTool.run({ action: 'add', text: '不应写入' }, session);
    assert.ok(blockedAdd.content.未执行);
    const allowedRead = await registeredTool.run({ action: 'search', query: '番茄' }, session);
    assert.ok(allowedRead.content.共找到 >= 1);

    // 6. Future autobiography slice
    const slice = timeline.autobiographySlice({ from: '2026-12-01', to: '2026-12-31' });
    assert.ok(slice.events.length >= 3);
    assert.ok(slice.events[0].dayKey <= slice.events.at(-1).dayKey);
  } finally {
    await env.cleanup();
  }
});

test('QQ timeline distinguishes an unavailable database from an absent message', async () => {
  const { readTimelineEventDetail } = await import('./reader.mjs');
  const { projectQQ } = await import('./project-world.mjs');
  const env = makeTempEnv();
  try {
    const path = join(env.dir, 'broken.sqlite');
    const event = { source: { kind: 'qq-chat', id: '1:private:3:a' } };
    const read = () => readTimelineEventDetail(event, { resolvedQqDb: path });
    const warnings = [];
    assert.deepEqual(projectQQ(path, m => warnings.push(m)), []);
    assert.equal(warnings.length, 0);
    assert.match(read().restricted, /不再保留/);
    writeFileSync(path, 'not a database');
    assert.deepEqual(projectQQ(path, m => warnings.push(m)), []);
    assert.equal(warnings.length, 1);
    assert.match(read().restricted, /历史库暂时无法读取/);
  } finally { await env.cleanup(); }
});

test('QQ keys include the account, only confirmed replies count and old marks move once', async () => {
  const env = makeTempEnv();
  try {
    const path = join(env.dir, 'receipts.sqlite');
    const db = new DatabaseSync(path);
    try {
      db.exec('CREATE TABLE qq_receipts(account,kind,peer,id,status,receipt); CREATE TABLE qq_bodies(account,kind,peer,id,at,sender,text,answer,display)');
      for (const [account, id, status, receipt] of [
        ['1','a','sent','10'], ['2','a','draft',null], ['2','b','uncertain','11'],
        ['2','c','uncertain',null], ['2','d','recalled',null],
      ]) {
        db.prepare("INSERT INTO qq_receipts VALUES(?,'private','3',?,?,?)").run(account,id,status,receipt);
        db.prepare("INSERT INTO qq_bodies VALUES(?,'private','3',?,?,'3','消息',?,NULL)")
          .run(account,id,env.fixedNow,'ANSWER_'+status);
      }
    } finally { db.close(); }
    const { openTimelineStore } = await import('./store.mjs');
    const warnings = [];
    const opts = { memory: env.memory, owner: QX_OWNER, now: env.now, qqDbPath: path, warn: m => warnings.push(m) };
    const store = openTimelineStore(opts);
    for (const id of ['a','b']) store.setMark({eventId:'qq:private:3:'+id, pinned:true, note:id});
    const tl = openTimelineService(opts);
    const list = tl.list({mode:'all'}).items.filter(e => e.id.startsWith('qq:'));
    assert.equal(list.length,4);
    assert.equal(warnings.length,1);
    assert.ok(store.listMarks().has('qq:private:3:a'));
    assert.ok(!store.listMarks().has('qq:private:3:b'));
    assert.equal(tl.read('qq:private:3:a'),null);
    assert.ok(!tl.read('qq:1:private:3:a').event.pinned);
    assert.match(tl.read('qq:1:private:3:a').body,/ANSWER_sent/);
    const draft = tl.read('qq:2:private:3:a');
    assert.match(draft.body,/草稿/);
    assert.doesNotMatch(JSON.stringify(draft),/ANSWER_/);
    assert.match(tl.read('qq:2:private:3:b').body,/部分已发送/);
    assert.match(tl.read('qq:2:private:3:c').body,/送达未确认/);
    assert.equal(openTimelineService(opts).read('qq:2:private:3:b').event.note,'b');
  } finally { await env.cleanup(); }
});

test('snapshot observes expiration and clock rollback without any write', async () => {
  const env = makeTempEnv();
  try {
    let clock = env.fixedNow;
    const timeline = openTimelineService({ memory: env.memory, owner: QX_OWNER, now: () => clock });
    const { eventId } = timeline.add({ actor: 'owner', text: '今天暂时不喝茶。', subject: 'owner' });
    const db = new DatabaseSync(join(env.dir, 'qx-memory.sqlite'));
    try {
      db.prepare('UPDATE qx_memories SET expiresAt=? WHERE id=?').run(clock + 1000, eventId.slice(4));
    } finally { db.close(); }
    const status = () => timeline.read(eventId).event.status;
    clock += 999;
    assert.equal(status(), 'active');
    clock++;
    assert.equal(status(), 'expired');
    assert.ok(!timeline.list().items.some(e => e.id === eventId));
    clock--;
    assert.equal(status(), 'active');
  } finally { await env.cleanup(); }
});

test('mark optimistic concurrency rejects stale edits and pinning raw events promotes them into life view', async () => {
  const env = makeTempEnv();
  let tick = env.fixedNow;
  const steppingNow = () => (tick += 1000);
  try {
    const timeline = openTimelineService({
      memory: env.memory,
      owner: QX_OWNER,
      assets: env.assets,
      world: env.world,
      cycle: env.cycle,
      dataRoot: env.dir,
      now: steppingNow,
    });
    const added = timeline.add({ text: '并发标记测试事件', occurredAt: '2026-12-20', actor: 'owner' });

    // Initial mark with expectedUpdatedAt=null succeeds
    const m1 = timeline.mark({
      eventId: added.eventId,
      pinned: true,
      note: '第一版感想',
      actor: 'owner',
      expectedUpdatedAt: null,
    });
    assert.equal(m1.event.pinned, true);
    assert.equal(m1.event.markUpdatedAt, m1.mark.updatedAt);

    // Stale concurrent update with null expectedUpdatedAt rejects with 409 mark_conflict
    assert.throws(
      () => timeline.mark({
        eventId: added.eventId,
        note: '过期覆写',
        actor: 'owner',
        expectedUpdatedAt: null,
      }),
      (err) => err.statusCode === 409 && err.code === 'mark_conflict',
    );

    // Fresh update with current markUpdatedAt succeeds
    const m2 = timeline.mark({
      eventId: added.eventId,
      note: '第二版感想',
      actor: 'owner',
      expectedUpdatedAt: m1.mark.updatedAt,
    });
    assert.equal(m2.event.note, '第二版感想');
    assert.ok(m2.mark.updatedAt > m1.mark.updatedAt);

    // Desktop dialogue raw layer uses real extract-store schema & honors qx_dialogue_hidden
    const { bindOwnerLedger } = await import('../continuity/arbiter.mjs');
    const { openDialogue } = await import('../continuity/extract-store.mjs');
    const { db: memDb } = bindOwnerLedger(env.memory, QX_OWNER);
    openDialogue(memDb, QX_OWNER, (rows) => rows);
    const dlgTs = Date.parse('2026-12-25T20:00:00+08:00');
    memDb.prepare("INSERT INTO qx_dialogue_batches(owner,sourceId,source,withdrawn) VALUES(?,?,?,0)")
      .run(QX_OWNER, 'sess-raw-1', 'whalelife');
    memDb.prepare(
      'INSERT INTO qx_dialogue_rows(owner,id,sourceId,session,kind,eligible,ordinal,happened,fingerprint,entry) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run(
      QX_OWNER, 'dlg-visible-1', 'sess-raw-1', 'web_1', 'user', 1, 1, dlgTs, 'fp1',
      JSON.stringify({ id: 'dlg-visible-1', ref: { rowId: 'r1', part: 0 }, text: '今晚一起看星星吧', ts: dlgTs }),
    );
    memDb.prepare(
      'INSERT INTO qx_dialogue_rows(owner,id,sourceId,session,kind,eligible,ordinal,happened,fingerprint,entry) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run(
      QX_OWNER, 'dlg-hidden-2', 'sess-raw-1', 'web_1', 'user', 1, 2, dlgTs + 1000, 'fp2',
      JSON.stringify({ id: 'dlg-hidden-2', ref: { rowId: 'r2', part: 0 }, text: 'HIDDEN_TOMBSTONE_TEXT', ts: dlgTs + 1000 }),
    );
    memDb.prepare("INSERT INTO qx_dialogue_hidden(owner,source,session,rowId,part) VALUES(?,'whalelife','web_1','r2',0)")
      .run(QX_OWNER);

    timeline.invalidate();
    // Default life view excludes raw desktop chat
    assert.equal(timeline.list({ mode: 'life', limit: 50 }).items.some((e) => e.id === 'chat:dlg-visible-1'), false);
    // Complete view includes visible desktop chat and strictly excludes hidden tombstone
    const allView = timeline.list({ mode: 'all', limit: 50 });
    assert.equal(allView.items.some((e) => e.id === 'chat:dlg-visible-1'), true);
    assert.equal(allView.items.some((e) => e.id === 'chat:dlg-hidden-2'), false);
    // Pinning a raw desktop chat event promotes it into life & important views
    timeline.mark({ eventId: 'chat:dlg-visible-1', pinned: true, actor: 'owner' });
    assert.equal(timeline.list({ mode: 'life', limit: 50 }).items.some((e) => e.id === 'chat:dlg-visible-1'), true);
    assert.ok(timeline.read('chat:dlg-visible-1')?.body?.includes('今晚一起看星星吧'));
  } finally {
    await env.cleanup();
  }
});
