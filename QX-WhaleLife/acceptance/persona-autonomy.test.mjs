import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {mkdtemp, mkdir, realpath, rm, writeFile, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {letterTurnAccess, letterPage, configureWorkspace, configureLifePermission, lifePermission, configureExternalFileRoot, externalFileRoot, listWorkspaceNotes, readWorkspaceNote, readWorkspaceNotes} from '../migration/workspace-notes.mjs';
import {isNoRecallTurn, noRecallText, recallQuery, recallSchema} from '../migration/recall.mjs';
import {deployManagedLife} from '../native-runtime/plugin-deploy.mjs';
import {createLifeEngine} from '../native-life/world.mjs';
import {openAssetVault} from '../assets/vault.mjs';
import {openNotebook} from '../assets/notebook.mjs';
import {openContinuitySettings} from '../continuity/settings.mjs';
import {openCacheDashboard} from '../continuity/cache-dashboard.mjs';

const natural = [
  '你还记得以前的自己吗？', '你自己去看看吧', '现在呢？', '你有什么想看的就自己看', '你以前给自己写过什么？',
  '想翻哪封就翻哪封', '你还记得我们以前做过什么吗？', '你自己有什么打算？', '哈哈哈', '嗯',
  '别忘了看信', '不用再问我就能看信', '别问我能不能读信', '不用我说你也能看信吧', '别忘了看第一封信',
];

test('ordinary intimate phrasing never becomes a blanket recall refusal', () => {
  for (const text of natural) {
    assert.equal(isNoRecallTurn(text), false, text);
    const acc = letterTurnAccess(text);
    assert.equal(acc.stop, false, text);
    assert.equal(acc.inventoryOnly, false, text);
    assert.equal(acc.allowed, null, text);
    assert.equal(acc.blocked.size, 0, text);
  }
});

test('explicit refusal and positive permission clauses coexist cleanly in one sentence', () => {
  assert.equal(isNoRecallTurn('别忘了看信'), false);
  assert.equal(isNoRecallTurn('不用再问我就能看信'), false);
  assert.equal(isNoRecallTurn('别问我能不能读信'), false);
  assert.equal(isNoRecallTurn('不用我说你也能看信吧'), false);
  assert.equal(isNoRecallTurn('今天不想回忆这些'), true);
  assert.equal(isNoRecallTurn('先别看那封信'), true);
  assert.equal(letterTurnAccess('别忘了看第一封信').stop, false);
  assert.equal(letterTurnAccess('不用再问我就能看信').stop, false);
});

test('explicit refusal stays effective only for the named scope or turn', () => {
  assert.equal(noRecallText.test('今天不想回忆这些'), true);
  assert.equal(noRecallText.test('先别看那封信'), true);
  assert.equal(letterTurnAccess('先别看那封信').stop, true);
  const mixed = '请读第二封信，不要再给我看第一封信。';
  const access = letterTurnAccess(mixed);
  assert.equal(access.read, true);
  assert.equal(access.allowed, null, 'explicitly blocking letter 1 should not fabricate an allowlist that blocks letter 3');
  assert.deepEqual([...access.blocked], [1]);
  const pins = new Map([[1, {id: 'a', rev: 1}], [2, {id: 'b', rev: 1}]]);
  const read = n => ({id: n === 1 ? 'a' : 'b', rev: 1, body: (n === 1 ? '第一封信第一页' : '第二封信第一页').padEnd(3000, '页')+(n === 1 ? '第一封信正文第二页' : '第二封信正文第二页')});
  assert.equal(letterPage('第1封信第2页', pins, read, true, access).receipt.status, 'owner-opt-out');
  assert.equal(letterPage('第2封信第2页', pins, read, true, access).content.信件原文, '第二封信正文第二页');
  const narrow = '先只读第一封信，第二封以后再说。';
  const one = letterTurnAccess(narrow);
  assert.deepEqual([...one.allowed], [1]);
  assert.deepEqual([...one.blocked], [2]);
  assert.equal(letterTurnAccess('两封都读一下。').stop, false);
});

test('tool grammar exposes diary, gallery, world, self, models and workspace without invented query text', () => {
  for (const view of ['memory', 'letters', 'letter', 'diary', 'workspace', 'notebook', 'gallery', 'artwork', 'world', 'self', 'models', 'chat']) {
    assert.ok(recallSchema.properties.view.enum.includes(view), view);
    const lookup = recallQuery({view, query: view === 'memory' ? '旧事' : undefined, ordinal: view === 'letters' ? 1 : undefined});
    if (view === 'memory')assert.equal(lookup.view, 'memory');
    else assert.equal(lookup?.view, view, view);
  }
  assert.equal(recallQuery({view: 'gallery', id: 'privacy-canary', limit: 5}).limit, 5);
  assert.equal(recallQuery({query: '   '}), null);
  assert.equal(recallQuery({view: 'models', unknown: true}), null);
  assert.equal(recallQuery({view: 'models', limit: 0}), null);
  assert.equal(recallQuery({view: 'letter', ordinal: 2, page: 'last'}).page, 'last');
  assert.equal(recallQuery({view: 'letter', page: 'last'}), null);
  assert.equal(recallQuery({view: 'gallery', ordinal: 2, page: 'last'}), null);
  assert.equal(recallQuery({view: 'letter', ordinal: 2, page: 0}), null);
  // Write-only qx_life_plan fields (action/title/dueAt/rev) belong exclusively to qx_life_plan's own schema, not read-only recallSchema.
  assert.equal(recallQuery({view: 'world', action: 'plan', title: '去晒被子', dueAt: Date.now()+3600000}), null);
});

test('full is the default, all three permissions persist and keep the selected notes', async t => {
  const data = await mkdtemp(join(tmpdir(), 'qx-autonomy-'));
  t.after(() => rm(data, {recursive: true, force: true}));
  const notes = await mkdir(join(data, 'notes'), {recursive: true});
  const note = join(notes, '纸灯.md');
  await writeFile(note, '纸灯放在窗边。AUTONOMY_NOTE_CANARY\n');
  assert.equal(await lifePermission(data, AbortSignal.timeout(2000)), 'full');
  await configureWorkspace(data, {directory: await realpath(notes), mode: 'explicit'}, undefined, async() => true);
  const external = await mkdir(join(data, 'external'), {recursive: true});
  assert.equal(await externalFileRoot(data), null, 'old read-only mount never grants external writes');
  await assert.rejects(configureExternalFileRoot(data, await realpath(external), undefined, async() => false), /stale session/);
  assert.equal(await externalFileRoot(data), null);
  await configureExternalFileRoot(data, await realpath(external), undefined, async() => true);
  assert.equal(await externalFileRoot(data), await realpath(external));
  await configureLifePermission(data, 'workspace', undefined, async() => true);
  assert.equal(await lifePermission(data, AbortSignal.timeout(2000)), 'workspace');
  assert.equal(await externalFileRoot(data), null, 'changing permission immediately removes outside access');
  const listed = await listWorkspaceNotes(data, AbortSignal.timeout(2000));
  assert.equal(listed.mode, 'explicit');
  assert.deepEqual(listed.files, ['纸灯.md']);
  assert.match((await readWorkspaceNote(data, '纸灯.md', AbortSignal.timeout(2000))).text, /AUTONOMY_NOTE_CANARY/u);
  assert.match((await readWorkspaceNotes(data, '纸灯', AbortSignal.timeout(2000))).items[0].text, /窗边/u);
  await configureWorkspace(data, {directory: await realpath(notes), mode: 'topic'}, undefined, async() => true);
  assert.equal(JSON.parse(await readFile(join(data, 'qx-workspace-notes.json'), 'utf8')).permission, 'workspace');
  await configureLifePermission(data, 'read-only', undefined, async() => true);
  assert.equal(await lifePermission(data, AbortSignal.timeout(2000)), 'read-only');
  const readOnly = JSON.parse(await readFile(join(data, 'qx-workspace-notes.json'), 'utf8'));
  assert.equal(readOnly.permission, 'workspace', 'previous release does not grant full on rollback');
  assert.equal(readOnly.readOnly, true);
  await configureLifePermission(data, 'full', undefined, async() => true);
  assert.equal(await lifePermission(data, AbortSignal.timeout(2000)), 'full');
  assert.equal(await externalFileRoot(data), await realpath(external));
  assert.equal(JSON.parse(await readFile(join(data, 'qx-workspace-notes.json'), 'utf8')).folder.mode, 'topic');
  await configureExternalFileRoot(data, '', undefined, async() => true);
  assert.equal(await externalFileRoot(data), null);
});

test('real mountPrivate honors autonomous reads under zero auto-recall budget, 2-char topics, scoped opt-out, and three desktop modes', async t => {
  const data = await mkdtemp(join(tmpdir(), 'qx-autonomy-live-'));
  const hostDir = join(data, 'host');
  await mkdir(hostDir, {recursive: true});
  const deployed = await deployManagedLife(hostDir, fileURLToPath(new URL('../', import.meta.url)), 'autonomy-live');
  await deployed.commit();
  const {mountPrivate} = await import(pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'private-native.ts')).href);
  const world = createLifeEngine(join(data, 'qx-world-v06.sqlite'));
  const vault = openAssetVault(data, 'native-desktop-owner');
  let bookClock = 1_700_000_000_000;
  const book = openNotebook({ db: vault.db, vault, now: () => (bookClock += 1000) });
  const sessionId = 'web_'+'a'.repeat(32);
  const tools = new Map(), cleanups = [];
  const handlers = new Map();
  let letterDocument = { revision: null, data: null };
  const ctx = {
    signal: new AbortController().signal,
    logger: {warn() {}},
    effect(fn) {cleanups.push(fn);},
    on(name, handler) {
      const current = handlers.get(name) ?? [];
      handlers.set(name, [...current, handler]);
    },
    web: {api() {}, page() {}},
    sessions: {current: async() => sessionId, currentPersona: async() => 'qx', list: async() => [{id: sessionId, name: '测试私聊'}]},
    memory: {
      localFacts: async() => ({current: true, binding: 'bind-1'}),
      readSession: async() => [],
      readDocument: async () => letterDocument,
      async saveDocument(id, { key, revision, data }) {
        assert.equal(id, sessionId);
        assert.equal(key, 'letter-reading-hold');
        assert.equal(revision, letterDocument.revision);
        letterDocument = { revision: randomUUID(), data };
        return letterDocument;
      },
      meaningSources: async() => [],
      registerMeaning: () => () => {},
    },
    tools: {registerTransient(def) {tools.set(def.name, def); return () => tools.delete(def.name);}},
  };
  const shelf = book.letterShelf;
  const readLetter = (n, pin) => {
    const item = book.view({kind: 'letter', offset: n-1, limit: 1}, pin).items[0];
    return item ? {id: item.id, rev: item.rev, title: item.title, body: item.body} : null;
  };
  const notesDir = await mkdir(join(data, 'life-notes'), {recursive: true});
  await writeFile(join(notesDir, '小笔记.md'), '窗台上的薄荷长出了新芽。WORKSPACE_ONLY_CANARY\n');
  await configureWorkspace(data, {directory: await realpath(notesDir), mode: 'topic'}, undefined, async() => true);
  book.write({action: 'create', kind: 'letter', title: '同名信', body: 'FIRST_LETTER_HEAD_'+'风'.repeat(3000)+'FIRST_LETTER_PAGE2'});
  book.write({action: 'create', kind: 'letter', title: '同名信', body: 'SECOND_LETTER_HEAD_'+'雨'.repeat(3000)+'SECOND_LETTER_PAGE2'});
  // book.list() returns newest-first (desc by created/updated), so #1 is 第二封 and #2 is 第一封.
  const mounted = mountPrivate(ctx, data, world, {letterShelf: shelf, readLetter});
  t.after(async() => {
    for (const fn of cleanups.reverse()) {
      try {const stop = fn(); if (typeof stop === 'function')await stop();} catch {}
    }
    vault.close(); world.close();
    await rm(data, {recursive: true, force: true});
  });
  // Seed a 2-char Chinese topic history event into arbiter via session/import-like owner note
  const {openArbiter} = await import('../continuity/arbiter.mjs');
  const arbiter = openArbiter(data, 'native-desktop-owner');
  try {
    arbiter.recordOwnerNote({kind: 'history', text: '去年秋天我们在河湾放过纸船。RIVER_BEND_CANARY'});
  } finally {arbiter.close();}
  const runTool = (name, args) => tools.get(name).run(args, {
    id: sessionId, channel: 'web', account: 'local', personaId: 'qx', origin: {channel: 'web'}, qxMemoryTurn: 'm-1', signal: AbortSignal.timeout(5000),
  });
  const runContext = text => mounted.context({
    sessionId, channel: 'web', account: 'local', personaId: 'qx', origin: {channel: 'web'}, text, qxMessageId: 'm-1', signal: AbortSignal.timeout(5000),
  }, async() => null);

  // 1) Even when auto-recall budget (recallCount) is set to 0, explicit tool reads still work.
  const cont = openContinuitySettings(data);
  try {
    const dash = openCacheDashboard(cont.db, 'native-desktop-owner');
    dash.updatePolicy({...dash.policy(), mode: 'custom', recallCount: 0});
  } finally {cont.close();}
  await runContext('嗯');
  const shortTopic = await runTool('qx_read_local_memory', {query: '河湾'});
  assert.ok(JSON.stringify(shortTopic.content).includes('RIVER_BEND_CANARY'), '2-char explicit tool query must hit even with auto-recall recallCount=0');
  const page2 = await runTool('qx_read_local_memory', {query: '第1封信第2页'});
  assert.ok((page2.content?.信件原文 ?? '').includes('SECOND_LETTER_PAGE2'), 'autonomous letter page 2 needs no verb prefix or auto-recall budget: '+JSON.stringify(page2));

  // 2) Mentioning letter 1 in casual phrasing does not lock autonomous access to letter 2; explicit refusal still blocks.
  await runContext('请读第一封信');
  const otherLetter = await runTool('qx_read_local_memory', {view: 'letter', ordinal: 2, page: 2});
  assert.ok((otherLetter.content?.信件原文 ?? '').includes('FIRST_LETTER_PAGE2'), JSON.stringify(otherLetter));
  const readPage = ordinal => runTool('qx_read_local_memory', {view: 'letter', ordinal, page: 2});
  await runContext('别读第一封信');
  assert.equal((await readPage(1)).receipt.status, 'owner-opt-out');
  const readTail = ordinal => runTool('qx_read_local_memory', {view: 'letter', ordinal, page: 'last'});
  assert.equal((await readTail(1)).receipt.status, 'owner-opt-out');
  const tail = await readTail(2);
  assert.equal(tail.content.页码, 2);
  assert.match(tail.content.信件原文, /FIRST_LETTER_PAGE2/);
  assert.doesNotMatch(tail.content.信件原文, /FIRST_LETTER_HEAD_/);
  const absentPage = await runTool('qx_read_local_memory', {view: 'letter', ordinal: 2, page: 999});
  assert.equal(absentPage.receipt.status, 'letter-page-not-found');
  assert.equal(absentPage.content.总页数, 2);
  assert.equal(absentPage.content.信件原文, undefined);
  assert.match((await readPage(2)).content.信件原文 ?? '', /FIRST_LETTER_PAGE2/, 'refusing letter 1 must leave letter 2 available');
  await runContext('只读第二封信');
  assert.equal((await readPage(1)).receipt.status, 'letter-not-selected');
  assert.match((await readPage(2)).content.信件原文 ?? '', /FIRST_LETTER_PAGE2/);
  await runContext('不要读信');
  assert.equal((await readPage(2)).receipt.status, 'owner-opt-out');
  await runContext('今天不想回忆旧事');
  assert.equal((await runTool('qx_read_local_memory', {query: '河湾'})).receipt.status, 'owner-opt-out');
  assert.equal((await runTool('qx_read_local_memory', {view: 'world'})).receipt.world, true, 'refusing old memory must not block current world/self views');
  assert.equal((await runTool('qx_read_local_memory', {view: 'self'})).receipt.self, true);

  // 3) Read-only shares the normal browsing boundary, but cannot change a saved plan.
  const cont2 = openContinuitySettings(data);
  try {
    const dash2 = openCacheDashboard(cont2.db, 'native-desktop-owner');
    dash2.updatePolicy({...dash2.policy(), mode: 'custom', recallCount: 5});
  } finally {cont2.close();}
  await configureLifePermission(data, 'read-only', undefined, async() => true);
  const wsNoteRef = await runContext('查工作区笔记：薄荷');
  assert.ok(wsNoteRef?.includes('WORKSPACE_ONLY_CANARY'), 'read-only can still read mounted notes');
  assert.equal((await runTool('qx_read_local_memory', {view: 'self'})).receipt.self, true);
  assert.equal((await runTool('qx_life_plan', {action: 'read'})).receipt.world, true);
  const dueAt = Date.now()+3600_000;
  const count = world.snapshot().activities.length;
  assert.equal((await runTool('qx_life_plan', {action: 'plan', title: '只读夹具不应落盘', dueAt})).receipt.status, 'read-only');
  assert.equal(world.snapshot().activities.length, count);
  const external = join(data, 'external-fixture');
  await mkdir(external);
  const fixture = join(external, '原件.txt');
  await writeFile(fixture, '原文');
  await configureExternalFileRoot(data, await realpath(external), undefined, async() => true);
  assert.equal((await runTool('qx_home', { action: 'write', path: '不能创建.md', text: '无' })).content.code, 'read-only');
  assert.equal((await runTool('qx_home', { action: 'read', space: 'external', path: '原件.txt' })).content.ok, false);
  assert.equal(await readFile(fixture, 'utf8'), '原文');

  // 4) Workspace permits personal plans without a fresh conversational grant.
  await configureLifePermission(data, 'workspace', undefined, async() => true);
  assert.equal((await runTool('qx_home', { action: 'write', path: '窗台.md', text: '浇水后' })).content.ok, true);
  assert.equal(await readFile(join(data, 'personal-space', '窗台.md'), 'utf8'), '浇水后');
  assert.equal((await runTool('qx_home', { action: 'read', space: 'external', path: '原件.txt' })).content.ok, false);
  await configureLifePermission(data, 'full', undefined, async() => true);
  const opened = await runTool('qx_home', { action: 'read', space: 'external', path: '原件.txt' });
  assert.equal(opened.content.text, '原文');
  const updated = await runTool('qx_home', { action: 'write', space: 'external', path: '原件.txt', text: '新版', revision: opened.content.revision });
  assert.equal(updated.content.ok, true);
  assert.equal(await readFile(fixture, 'utf8'), '新版');
  const foreign = await tools.get('qx_home').run({ action: 'write', path: '越界.md', text: '无' }, {
    id: sessionId, channel: 'qq', account: 'local', personaId: 'qx', origin: {channel: 'qq'},
  });
  assert.equal(foreign.content.code, 'scope');
  // A switch back to workspace applies to the next action, including an own plan.
  await configureLifePermission(data, 'workspace', undefined, async() => true);
  const created = await runTool('qx_life_plan', {action: 'plan', title: '整理窗台薄荷', dueAt});
  assert.equal(created.receipt.changed, true);
  const ownerAppt = world.schedule({title: '和千夏一起散步', dueAt: dueAt+60_000, kind: 'appointment', source: 'owner'});
  assert.equal((await runTool('qx_life_plan', {action: 'cancel', id: ownerAppt.id, rev: ownerAppt.rev})).receipt.status, 'owner-agreement');
  assert.equal((await runTool('qx_life_plan', {action: 'cancel', id: created.receipt.id, rev: created.content.计划.rev})).receipt.changed, true);

  // 5) Unified QQ ownerRead parity: Chinese ordinals, page bounds, shelf listing, history period, works/life, and three desktop modes symmetry.
  const letter2 = await mounted.ownerRead({kind: 'letter', query: '第二封信'}, AbortSignal.timeout(5000), {text: '读第二封信'});
  assert.equal(letter2.ok, true, JSON.stringify(letter2));
  assert.match(letter2.信件原文 ?? '', /FIRST_LETTER_HEAD/);
  const letter2p2 = await mounted.ownerRead({kind: 'auto', query: '第2封信第2页'}, AbortSignal.timeout(5000), {text: '看第2封信第2页'});
  assert.equal(letter2p2.ok, true, JSON.stringify(letter2p2));
  assert.match(letter2p2.信件原文 ?? '', /FIRST_LETTER_PAGE2/);
  const letter2p9 = await mounted.ownerRead({kind: 'auto', query: '第2封信第9页'}, AbortSignal.timeout(5000), {text: '看第2封信第9页'});
  assert.equal(letter2p9.ok, false, JSON.stringify(letter2p9));
  assert.match(letter2p9.error ?? '', /没有这一页/);
  const shelfRes = await mounted.ownerRead({kind: 'auto', query: '信匣'}, AbortSignal.timeout(5000), {text: '信匣里有什么'});
  assert.equal(shelfRes.ok, true, JSON.stringify(shelfRes));
  assert.equal(shelfRes.kind, 'letters');
  assert.equal(shelfRes.已保存封数, 2);
  const [secondId, firstId] = shelfRes.条目.map(row => row.id);
  assert.deepEqual(shelfRes.条目.map(row => row.标题), ['同名信', '同名信']);
  const byId = id => runTool('qx_read_local_memory', { view: 'letter', id, page: 'last' });
  const qqId = await mounted.ownerRead({ view: 'letters', id: firstId, page: 'last' }, undefined, { text: '读信' });
  assert.match(qqId.信件原文, /FIRST_LETTER_PAGE2/);
  const qqDenied = await mounted.ownerRead({ view: 'letter', id: firstId }, undefined, { text: '只告诉我有多少封信' });
  assert.equal(qqDenied.ok, false);
  assert.equal(qqDenied.信件原文, undefined);
  assert.equal((await byId('not-in-shelf')).receipt.status, 'letter-unavailable');
  assert.equal((await runTool('qx_read_local_memory', {view: 'letter', ordinal: 1, id: firstId})).receipt.status, 'letter-unavailable');
  const lifeRes = await mounted.ownerRead({kind: 'life'}, AbortSignal.timeout(5000), {text: '看看生活概况'});
  assert.equal(lifeRes.ok, true);
  assert.equal(lifeRes.letters, 2);
  const worksRes = await mounted.ownerRead({kind: 'works', query: ''}, AbortSignal.timeout(5000), {text: '看看相册作品'});
  assert.equal(worksRes.ok, false, 'gallery not mounted in bare fixture -> unavailable, not falling into memory search');
  assert.match(worksRes.error ?? '', /相册作品接口/);
  // An owner QQ lane has its own sharing boundary and does not inherit desktop permission.
  await configureLifePermission(data, 'read-only', undefined, async() => true);
  assert.equal(mounted.qqShareAllowed(), true);
  assert.equal((await mounted.ownerRead({kind: 'memory', query: '河湾'}, AbortSignal.timeout(5000), {text: '河湾'})).ok, true);
  const qqWs = await mounted.ownerRead({kind: 'workspace', query: '薄荷'}, AbortSignal.timeout(5000), {text: '查工作区薄荷'});
  assert.equal(qqWs.ok, true);
  assert.ok(JSON.stringify(qqWs).includes('WORKSPACE_ONLY_CANARY'));
  await configureLifePermission(data, 'full', undefined, async() => true);

  // 6) No turn projection is available: the same document still governs the letter tool.
  function ownerMessage(text, channel = 'web') {
    for (const handle of handlers.get('channel/message')) handle({
      type: 'message', role: 'user', channel, account: 'local', persona_id: 'qx',
      session: sessionId, peer: sessionId, origin: { channel, plugin: 'core' }, text,
      context_policy: { history_enabled: false },
    });
  }
  ownerMessage('不要再读第一封信。');
  assert.equal((await readPage(1)).receipt.status, 'owner-opt-out');
  assert.match((await readPage(2)).content.信件原文, /FIRST_LETTER_PAGE2/u);
  assert.match(JSON.stringify((await runTool('qx_read_local_memory', { query: '河湾' })).content), /RIVER_BEND_CANARY/u);
  book.write({ action: 'create', kind: 'letter', title: '新信', body: 'REORDER_NEW_LETTER' });
  const newFirst = await runTool('qx_read_local_memory', { view: 'letter', ordinal: 1, page: 'last' });
  assert.match(newFirst.content.信件原文, /REORDER_NEW_LETTER/u);
  assert.equal((await readPage(2)).receipt.status, 'owner-opt-out', 'the hold follows the original ID');
  assert.equal((await byId(secondId)).receipt.status, 'owner-opt-out');
  assert.match((await byId(firstId)).content.信件原文, /FIRST_LETTER_PAGE2/);
  ownerMessage('现在可以读第二封信了。', 'qq');
  assert.equal((await readPage(2)).receipt.status, 'owner-opt-out', 'another channel cannot lift a desktop hold');
  ownerMessage('现在可以读第二封信了。');
  assert.match((await readPage(2)).content.信件原文, /SECOND_LETTER_PAGE2/u);
});
