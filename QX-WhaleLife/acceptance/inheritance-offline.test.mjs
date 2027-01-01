// Offline synthetic inheritance acceptance driver. No host, no network, no model.
// Only temporary directories and synthetic canaries; never real daily data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {crc32, deflateSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {deployManagedLife} from '../native-runtime/plugin-deploy.mjs';

const SESSION = 'web_'+'a'.repeat(32);
const OTHER = 'web_'+'b'.repeat(32);
const OWNER = 'native-desktop-owner';
const sha = b => createHash('sha256').update(b).digest('hex');
const j = v => Buffer.from(JSON.stringify(v), 'utf8');
function png(i = 0) {
  const num = v => {const b = Buffer.alloc(4); b.writeUInt32BE(v); return b;};
  const chunk = (type, data) => {const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([num(data.length), body, num(crc32(body))]);};
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('00000001000000010802000000', 'hex')),
    chunk('IDAT', deflateSync(Buffer.from([0, i, 200, 160]))), chunk('IEND', Buffer.alloc(0))]);
}
const CANARIES = ['ID_CANARY', 'REL_CANARY', 'EVENT_CANARY', 'PREF_OLD_CANARY', 'PREF_CANARY', 'COMMIT_OLD_CANARY', 'COMMIT_OPEN_CANARY', 'EXPIRED_CANARY', 'EXPIRED_COMMIT_CANARY', 'HOME_CANARY', 'OLD_SELF_CANARY', 'DIARY_CANARY', 'HANDOFF_CANARY', 'LETTER1_HEAD_CANARY', 'LETTER1_TAIL_CANARY', 'LETTER1_END_CANARY', 'LETTER2_HEAD_CANARY', 'LETTER2_TAIL_CANARY', 'WIKI_CANARY', 'PERSONA_CANARY', 'ART_CANARY', 'CROP_CANARY', 'WORLD_DIARY_CANARY', 'WORLD_ACTIVITY_CANARY', 'THOUGHT_CANARY', 'NOTEBOOK_DIARY_CANARY', 'LIFE_PLAN_CANARY'];
const hits = s => CANARIES.filter(c => typeof s === 'string' && s.includes(c));

test('offline synthetic inheritance: real vault/notebook/context + qx_read_local_memory', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'qx-inherit-offline-'));
  const hostDir = join(root, 'host'); mkdirSync(hostDir);
  const dataRoot = join(root, 'data'); mkdirSync(dataRoot);
  const controller = new AbortController();
  const effects = [], routes = new Map(), pages = new Map(), tools = new Map(), providers = [];
  let messageSeq = 0;
  t.after(async() => {
    controller.abort();
    for (const fn of effects.reverse()) {try {await Promise.resolve(typeof fn === 'function' ? fn() : undefined);} catch {}}
    try {rmSync(root, {recursive: true, force: true});} catch {}
  });
  const deployed = await deployManagedLife(hostDir, fileURLToPath(new URL('../', import.meta.url)), 'inherit-offline');
  await deployed.commit();
  const pluginDir = join(hostDir, 'plugins', 'qx-life');
  const imp = p => import(pathToFileURL(join(pluginDir, p)).href);
  const {openMemory} = await imp('migration/index.mjs');
  const {openAssetVault} = await imp('assets/vault.mjs');
  const {openNotebook} = await imp('assets/notebook.mjs');
  const {readWorld} = await imp('assets/world-import.mjs');
  const {openGallery} = await imp('assets/gallery.mjs');
  const {openLifeAssets, mountLifeAssetRoutes} = await imp('assets-native.ts');
  const {mountPrivate} = await imp('private-native.ts');

  let clockAt = Date.parse('2026-01-15T09:00:00+08:00');
  const clock = () => clockAt;
  const memoryFiles = [
    {name: '旧记忆/自我认识.jsonl', text: [
      {id: 'id-1', kind: 'identity', status: 'current', text: '你叫合成千星，身份标记 ID_CANARY。'},
      {id: 'rel-1', kind: 'relationship', status: 'current', text: '我们是一起长大的合成伙伴，关系标记 REL_CANARY。'},
      {id: 'ev-1', kind: 'event', status: 'current', text: '共同经历：我们在三号桥看灯，经历标记 EVENT_CANARY。'},
      {id: 'pref-old', kind: 'preference', status: 'current', text: '以前偏好辣椒，旧偏好标记 PREF_OLD_CANARY。'},
      {id: 'pref-new', kind: 'preference', status: 'current', supersedes: ['pref-old'], text: '现在偏好青柠，当前偏好标记 PREF_CANARY。'},
      {id: 'cm-old', kind: 'commitment', status: 'superseded', text: '已取消的约定：合成旧约。COMMIT_OLD_CANARY'},
      {id: 'cm-open', kind: 'commitment', status: 'current', text: '答应的事：还差合成灯罩，约定周五继续。COMMIT_OPEN_CANARY'},
      {id: 'exp-1', kind: 'state', status: 'current', observed_at: '2025-12-01T00:00:00Z', valid_until: '2025-12-02T00:00:00Z', text: '过期状态：EXPIRED_CANARY'},
      {id: 'exp-2', kind: 'commitment', status: 'current', observed_at: '2025-12-01T00:00:00Z', valid_until: '2025-12-02T00:00:00Z', text: '过期约定：EXPIRED_COMMIT_CANARY'},
      {id: 'diary-1', kind: 'history', status: 'current', observed_at: '2025-06-01T00:00:00Z', text: '旧日记：那天我们一起看灯。DIARY_CANARY'},
      {id: 'home-1', kind: 'history', status: 'current', observed_at: '2025-03-01T00:00:00Z', text: '以前住在合成河湾，那里生活很安静。HOME_CANARY'},
      {id: 'old-self-1', kind: 'history', status: 'current', observed_at: '2025-02-01T00:00:00Z', text: '以前的自己：你曾在合成河湾写信。OLD_SELF_CANARY'},
    ].map(x => JSON.stringify(x)).join('\n')+'\n'},
    {name: '旧记忆/交接信.txt', text: '交接信正文 HANDOFF_CANARY'},
  ];
  const memory = openMemory(dataRoot, OWNER, {now: clock});
  const preview = memory.preview(memoryFiles);
  const imported = memory.import(memoryFiles, preview.digest);
  const replay = memory.import(memoryFiles, preview.digest);
  const memoryRecords = memory.records();
  const expiredDefault = memory.search('EXPIRED_CANARY');
  const handoffSearch = memory.search('HANDOFF_CANARY');
  assert.equal(imported.verified, true);
  assert.equal(imported.inserted, 13);
  assert.equal(replay.replayed, true);
  assert.equal(replay.inserted, 0);
  assert.equal(preview.counts.current, 11);
  assert.equal(preview.counts.superseded, 1);
  assert.equal(preview.counts.candidate, 1);
  assert.equal(memoryRecords.length, 8);
  assert.equal(expiredDefault[0]?.status, 'expired');
  assert.equal(expiredDefault[0]?.active, false);
  assert.equal(handoffSearch[0]?.status, 'candidate');
  memory.close();

  const pngBytes = png(7);
  const cottage = {seed: 12345, generator: 1, at: 'garden', since: '2026-01-10T00:00:00Z', crop: {name: 'CROP_CANARY', sownAt: '2026-01-12T00:00:00Z', countedAt: '2026-01-13T00:00:00Z', wateredUntil: '2026-01-14T00:00:00Z', growth: 24}, changes: {}};
  const worldFiles = [
    {name: '旧家/room/cottage.json', bytes: j(cottage)},
    {name: '旧家/room/life.json', bytes: j({version: 1, alarm: {at: '2026-01-20T00:00:00Z', setAt: '2026-01-14T00:00:00Z', source: 'plan', note: '合成旧屋提醒 LIFE_PLAN_CANARY'}})},
    {name: '旧家/room/diary/2026-01-10.md', bytes: Buffer.from('# 合成旧日记\nWORLD_DIARY_CANARY', 'utf8')},
    {name: '旧家/room/认识/合成认识页.md', bytes: Buffer.from('# 合成认识页\nWIKI_CANARY', 'utf8')},
    {name: '旧家/room/persona.md', bytes: Buffer.from('# 合成旧世界人设\n## 名字\n合成旧人\n## 她是谁\nPERSONA_CANARY\n## 性格\n安静\n## 说话方式\n简洁\n', 'utf8')},
    {name: '旧家/room/activity/2026-01-11.jsonl', bytes: Buffer.from(JSON.stringify({time: '2026-01-11T02:00:00Z', tool: 'cottage', summary: 'WORLD_ACTIVITY_CANARY', outside: false, status: 'ok'})+'\n', 'utf8')},
    {name: '旧家/room/photos/旧画作.png', bytes: pngBytes},
    {name: '旧家/room/photos/旧画作.png.qx-art.json', bytes: j({schema: 'qx-art/1', sha256: sha(pngBytes), title: '合成旧画作', description: 'ART_CANARY', category: '合成', collection: 'featured', created: '2026-01-09T10:00:00+08:00', source: '合成旧家', model: '本机样本', tags: ['合成'], parameters: {width: 1, height: 1, seed: 1, steps: 1, scale: 1}})},
  ];
  const letterFiles = [
    {name: '旧信匣/给未来自己的信（一）.md', bytes: Buffer.from('# 给未来自己的信（一）\nLETTER1_HEAD_CANARY\n'+'甲'.repeat(200)+'\nLETTER1_TAIL_CANARY\n'+'乙'.repeat(3200)+'LETTER1_END_CANARY', 'utf8')},
    {name: '旧信匣/给未来自己的信（二）.md', bytes: Buffer.from('# 给未来自己的信（二）\nLETTER2_HEAD_CANARY\n'+'丙'.repeat(220)+'\nLETTER2_TAIL_CANARY', 'utf8')},
  ];
  const vault = openAssetVault(dataRoot, OWNER, {now: clock});
  const pvWorld = vault.previewFiles(worldFiles, '合成旧家');
  assert.equal(pvWorld.summary.count, worldFiles.length);
  vault.confirm(pvWorld.batchId, pvWorld.digest);
  const pvLetters = vault.previewFiles(letterFiles, '合成旧信匣');
  assert.equal(pvLetters.summary.count, 2);
  vault.confirm(pvLetters.batchId, pvLetters.digest);
  const worldNow = readWorld(vault, {now: clockAt});
  const worldId = worldNow.worldId;
  assert.ok(worldId);
  assert.equal(worldNow.cottage?.crop?.name, 'CROP_CANARY');
  assert.equal(worldNow.diaries?.[0]?.date, '2026-01-10');
  assert.ok(worldNow.life?.plans?.length >= 1);
  assert.ok(worldNow.life.plans.every(p => p.disposition === 'review-only' && p.scheduled === false));
  const gallery = openGallery({vault, links: () => []});
  const listed = gallery.list({search: '合成旧画作'});
  assert.equal(listed.items.length, 1);
  assert.match(gallery.get(listed.items[0].id).description, /ART_CANARY/);
  const book = openNotebook({db: vault.db, vault, now: clock});
  const letterOne = pvLetters.items.find(x => x.name.endsWith('（一）.md'));
  const letterTwo = pvLetters.items.find(x => x.name.endsWith('（二）.md'));
  clockAt += 1000;
  const inheritedOne = book.inherit({kind: 'letter', id: letterOne.id, batchId: letterOne.batchId, confirm: true}).item;
  clockAt += 1000;
  const inheritedTwo = book.inherit({kind: 'letter', id: letterTwo.id, batchId: letterTwo.batchId, confirm: true}).item;
  assert.equal(inheritedOne.status, 'reference');
  assert.equal(inheritedTwo.status, 'reference');
  const shelf = book.letterShelf();
  assert.equal(shelf.count, 2);
  const shelfOne = book.letterShelf(1);
  assert.equal(shelfOne.ref.id, inheritedTwo.id);
  const letterView = book.view({kind: 'letter'});
  assert.equal(letterView.total, 2);
  assert.match(letterView.items[0].title, /给未来自己的信（二）/);
  assert.match(letterView.items[0].body, /LETTER2_HEAD_CANARY/);
  const artDetail = gallery.get(listed.items[0].id);
  assert.ok(artDetail.files.length >= 1);
  book.write({action: 'create', kind: 'thought', title: '合成念头', body: 'THOUGHT_CANARY'});
  book.write({action: 'create', kind: 'diary', title: '合成本机日记', body: 'NOTEBOOK_DIARY_CANARY'});
  assert.ok(book.view({kind: 'thought'}).items.some(x => x.body === 'THOUGHT_CANARY'));
  assert.ok(book.view({kind: 'diary'}).items.some(x => x.body === 'NOTEBOOK_DIARY_CANARY'));
  book.close(); vault.close();

  const ctx = {
    signal: controller.signal, logger: {warn() {}},
    sessions: {current: async() => SESSION, currentPersona: async() => 'qx', list: async() => [], registerContextProvider(fn) {providers.push(fn);}},
    memory: {localFacts: async(id) => ({current: id === SESSION, binding: id === SESSION ? 'synthetic-binding' : null}), registerMeaning() {return() => {};}, readDocument: async() => ({revision: null, data: null}), readSession: async() => [], meaningSources: async() => [], lifeSources: async() => ({ids: [], latest: null}), readFacts: async() => []},
    models: {list: () => [], connection() {throw Error('offline-no-model');}},
    llm: {chat: async() => {throw Error('offline-no-model');}},
    tools: {registerTransient(def) {tools.set(def.name, def); return() => tools.delete(def.name);}},
    on() {},
    effect(fn) {const d = fn(); if (typeof d === 'function')effects.push(d);},
    web: {api(p, fn) {routes.set(p, fn);}, page(p, fn) {pages.set(p, fn);}},
    personas: {list: () => []},
  };
  const world = {snapshot: () => ({state: 'available', now: Date.now(), activities: [], events: [], diaries: []}), recentEvents: () => [], state: () => 'available'};
  const assets = openLifeAssets({dataRoot, world});
  ctx.effect(() => () => assets.close());
  mountLifeAssetRoutes(ctx, assets, {ownerMemory: () => null, previousIdeas: () => [], starReview: () => ({memories: [], journal: {entries: [], nextBefore: null}})});
  assert.equal(typeof assets.letterShelf, 'function');
  assert.equal(typeof assets.readLetter, 'function');
  const host = mountPrivate(ctx, dataRoot, world, {assetSummary: assets.chatSummary, letterShelf: assets.letterShelf, readLetter: assets.readLetter});
  const readTool = tools.get('qx_read_local_memory');
  assert.ok(readTool, 'qx_read_local_memory must be registered');
  const ask = async(text, {sessionId = SESSION, channel = 'web', personaId = 'qx', contextScope = null, follow = undefined, origin} = {}) => {
    const qxMessageId = 'msg-'+(++messageSeq);
    const input = {channel, personaId, sessionId, account: 'local', origin: origin === undefined ? {channel: 'web'} : origin, text, qxMessageId, signal: controller.signal, referenceHeadroomTokens: 1024, contextScope};
    if (follow !== undefined)input.qxMemoryFollowUp = {kind: 'letters', selection: follow};
    const ref = await host.context(input);
    let values = null; if (ref)values = JSON.parse(ref);
    return {ref, values, qxMessageId};
  };
  const toolSession = () => ({id: SESSION, channel: 'web', account: 'local', personaId: 'qx', contextScope: null, origin: {channel: 'web'}, signal: controller.signal, qxMemoryTurn: 'turn-1', qxMessageId: 'turn-1'});
  const runRead = (args, session = toolSession()) => readTool.run(args, session);
  const summarize = (r) => {
    if (!r.ref)return {empty: true};
    const s = JSON.stringify(r.values);
    const letter = r.values?.find?.(v => v && v.类别 === '私人信匣状态');
    return {empty: false, kinds: r.values.map(v => v?.类别 ?? null), letterCount: letter?.已保存封数 ?? null,
      previews: Array.isArray(letter?.按信匣顺序) ? letter.按信匣顺序.map(p => ({序号: p.序号, len: p.正文 ? [...p.正文].length : 0, 续读: !!p.续读})) : 0,
      note: typeof letter?.说明 === 'string' ? letter.说明.slice(0, 80) : null, canaries: hits(s)};
  };
  const report = {questions: {}, tool: {}, negative: {}, uiOnly: {}, db: {}};
  const record = async(label, text, opts) => {const r = await ask(text, opts); report.questions[label] = summarize(r); return r;};

  // 1) question set on the real context provider
  report.questions.rememberMe = summarize(await ask('记得我吗'));
  report.questions.rememberAny = summarize(await ask('还记得什么'));
  report.questions.whereLived = summarize(await ask('以前哪里生活'));
  report.questions.oldSelf = summarize(await ask('以前的自己'));
  report.questions.moving = summarize(await ask('搬家'));
  report.questions.leaveLetter = summarize(await ask('给自己留信'));
  report.questions.canReadLetter = summarize(await ask('能读信吗'));
  report.questions.futureStillThere = summarize(await ask('给未来的我还在吗'));
  report.questions.whatLeftBefore = summarize(await ask('之前留什么'));
  report.questions.drewWhat = summarize(await ask('画过什么'));
  report.questions.cottageThere = summarize(await ask('小屋还在吗'));
  const promise = await record('promise', '答应的事');
  const oldDiary = await record('oldDiary', '旧日记');
  const historyAll = await record('historyAll', '还记得之前都发生了什么吗？');
  const assetCounts = await record('assetCounts', '新家的生活资产有哪些？');
  const moveInv = await record('moveInv', '你还记得搬家前还有什么吗？');
  report.uiOnly.art = summarize(await ask('画过什么'));
  // reading letters, with pins
  const pair = await record('pairRead', '能读信吗');
  const pairMsg = pair.qxMessageId;
  report.questions.firstRead = summarize(await ask('请读第一封信'));
  // tool after pair turn is no longer toolTurns; redo pair for tool checks
  const pairAgain = await ask('能读信吗');
  assert.ok(pairAgain.ref);
  const pairValues = JSON.parse(pairAgain.ref);
  const pairLetter = pairValues.find(v => v.类别 === '私人信匣状态');
  assert.equal(pairLetter?.已保存封数, 2);
  assert.equal(pairLetter.按信匣顺序, undefined, 'capability question must not carry any preview');
  assert.equal(pairLetter.目录?.length, 2, 'shelf inventory exposes metadata without bodies');
  assert.match(pairLetter.说明, /没有读取正文/u);
  assert.ok(!hits(JSON.stringify(pairValues)).some(c => c.startsWith('LETTER')), 'no letter prose, not even HEAD, before an explicit read');
  const firstPage = await runRead({query: '第1封信第1页'});
  report.tool.firstPage = {status: firstPage.receipt?.status ?? null, page: firstPage.content?.页码 ?? null, pages: firstPage.content?.总页数 ?? null, canaries: hits(JSON.stringify(firstPage))};
  assert.equal(firstPage.content?.来源, '私人信匣 · 第1封信');
  assert.equal(firstPage.content?.页码, 1);
  assert.ok((firstPage.content?.信件原文 ?? '').includes('LETTER2_HEAD_CANARY'));
  assert.ok((firstPage.content?.信件原文 ?? '').includes('LETTER2_TAIL_CANARY'));
  const firstNext = await runRead({query: '第1封信第2页'});
  report.tool.firstNext = {status: firstNext.receipt?.status ?? null, page: firstNext.content?.页码 ?? null};
  assert.equal(firstNext.receipt?.status, 'letter-page-not-found');
  const secondPageTwo = await runRead({query: '第2封信第2页'});
  report.tool.secondPageTwo = {status: secondPageTwo.receipt?.status ?? null, page: secondPageTwo.content?.页码 ?? null, pages: secondPageTwo.content?.总页数 ?? null, canaries: hits(JSON.stringify(secondPageTwo))};
  assert.equal(secondPageTwo.content?.来源, '私人信匣 · 第2封信');
  assert.equal(secondPageTwo.content?.页码, 2);
  assert.ok((secondPageTwo.content?.信件原文 ?? '').includes('LETTER1_END_CANARY'));
  const missingLetter = await runRead({query: '第3封信第1页'});
  report.tool.unselected = {status: missingLetter.receipt?.status ?? null, hasBody: !!missingLetter.content?.信件原文};
  assert.equal(missingLetter.receipt?.status, 'letter-unavailable', 'missing letter reports unavailable instead of blocking autonomous reads');
  assert.equal(missingLetter.content?.信件原文, undefined);
  // 2) ordinary follow-ups never auto-inject letter bodies; tool reads remain autonomously available
  for (const text of ['读一下', '那就看看吧', '另一封', '第二封写什么']) {
    const res = await ask(text, {follow: pairAgain.qxMessageId});
    assert.ok(!hits(JSON.stringify(res.values ?? [])).some(c => c.startsWith('LETTER')), `${text} must not auto-inject letter bodies`);
  }
  const secondPageAfterFollow = await runRead({query: '第2封信第1页'});
  assert.equal(secondPageAfterFollow.receipt?.letterPages, 1);
  assert.ok((secondPageAfterFollow.content?.信件原文 ?? '').includes('LETTER1_HEAD_CANARY'));
  const firstAfterFollow = await runRead({query: '第1封信第1页'});
  report.tool.firstAfterNarrow = {status: firstAfterFollow.receipt?.status ?? null};
  assert.equal(firstAfterFollow.receipt?.letterPages, 1, 'asking about letter 2 must not revoke autonomous access to letter 1');
  assert.ok((firstAfterFollow.content?.信件原文 ?? '').includes('LETTER2_HEAD_CANARY'));
  const narrowOnly = await ask('只读第二封信', {follow: pairAgain.qxMessageId});
  assert.ok(narrowOnly.ref);
  const blockedByExclusive = await runRead({query: '第1封信第1页'});
  assert.equal(blockedByExclusive.receipt?.status, 'letter-not-selected', 'explicit “只读第二封信” still narrows the turn');
  // cold follow phrases without follow state
  report.questions.coldRead = summarize(await ask('读一下'));
  report.questions.coldFuture = summarize(await ask('给未来的我还在吗'));
  report.questions.acknowledgement = summarize(await ask('哈哈哈'));
  assert.deepEqual(report.questions.acknowledgement.kinds, ['千星自我认识与资料目录'], 'laughter skips recall, not identity');
  assert.deepEqual(report.questions.acknowledgement.canaries.sort(), ['ID_CANARY', 'REL_CANARY']);
  assert.equal((await ask('不要使用记忆')).ref, null, 'explicit memory opt-out remains effective');
  // Even without a previous letter pin, the resident self-knowledge says what
  // is present and how to ask; it does not attach a private letter body.
  assert.ok(report.questions.coldRead.kinds.includes('千星自我认识与资料目录'));
  assert.ok(!report.questions.coldRead.kinds.includes('私人信匣状态'));
  for (const r of [report.questions.coldRead, report.questions.coldFuture]) {
    assert.ok(r.kinds.includes('千星自我认识与资料目录'));
    assert.ok(!r.canaries.some(c => c.startsWith('LETTER')), 'existence/ability never leaks a letter excerpt');
  }
  // The explicit future-self alias may confirm the real shelf count. That is
  // an inventory answer, not permission to attach its prose.
  assert.ok(report.questions.coldFuture.kinds.includes('私人信匣状态'));
  assert.equal(report.questions.coldFuture.letterCount, 2);
  assert.equal(report.questions.coldFuture.previews, 0);
  assert.equal(report.questions.futureStillThere.letterCount, 2);
  assert.equal(report.questions.futureStillThere.previews, 0);
  assert.ok(report.questions.leaveLetter.letterCount === 2 && report.questions.leaveLetter.previews === 0);
  // 3) stop / clarify
  const stop = await ask('不要读第一封信');
  report.negative.stop = summarize(stop);
  assert.ok(!report.negative.stop.canaries?.some(c => c.startsWith('LETTER')));
  assert.equal((await runRead({query: '第1封信第1页'})).receipt?.status, 'owner-opt-out');
  assert.equal((await runRead({query: '第2封信第1页'})).receipt?.letterPages, 1);
  const clarify = await ask('请读第一封信，第一封不要读。');
  report.negative.clarify = summarize(clarify);
  const clarifyLetter = clarify.values?.find?.(v => v.类别 === '私人信匣状态');
  assert.equal(clarifyLetter?.已保存封数, 2);
  assert.equal(clarifyLetter?.按信匣顺序, undefined);
  assert.match(clarifyLetter?.说明 ?? '', /没有读取正文/u);
  // direct mention of letter 1 never auto-injects body; autonomous tool reads both letters
  const one = await ask('请读第一封信');
  report.questions.one = summarize(one);
  const oneLetter = one.values?.find?.(v => v.类别 === '私人信匣状态');
  assert.equal(oneLetter?.按信匣顺序, undefined);
  assert.ok(!hits(JSON.stringify(one.values ?? [])).some(c => c.startsWith('LETTER')));
  assert.ok((await runRead({query: '第1封信第1页'})).content?.信件原文?.includes('LETTER2_HEAD_CANARY'));
  assert.ok((await runRead({query: '第2封信第1页'})).content?.信件原文?.includes('LETTER1_HEAD_CANARY'));
  // 4) memory / recall expectations
  assert.ok(report.questions.promise.canaries.includes('COMMIT_OPEN_CANARY'));
  assert.ok(!report.questions.promise.canaries.includes('COMMIT_OLD_CANARY'));
  assert.ok(!report.questions.promise.canaries.includes('EXPIRED_COMMIT_CANARY'));
  assert.ok(report.questions.oldDiary.canaries.includes('DIARY_CANARY'));
  assert.ok(report.questions.whereLived.canaries.includes('HOME_CANARY'));
  assert.ok(report.questions.oldSelf.canaries.includes('OLD_SELF_CANARY'));
  assert.ok(report.questions.historyAll.canaries.includes('EVENT_CANARY'));
  assert.ok(report.questions.historyAll.canaries.includes('DIARY_CANARY'));
  assert.ok(report.questions.historyAll.kinds.includes('已生效的历史记忆选摘'));
  assert.ok(report.questions.rememberAny.kinds.includes('本机记忆状态'));
  assert.ok(report.questions.assetCounts.kinds.includes('本机生活资产（可用条目统计，不是读过原文）'));
  for (const k of ['drewWhat', 'cottageThere', 'moving', 'futureStillThere', 'whatLeftBefore'])
    for (const c of ['ART_CANARY', 'CROP_CANARY', 'WIKI_CANARY', 'PERSONA_CANARY', 'WORLD_DIARY_CANARY', 'WORLD_ACTIVITY_CANARY', 'THOUGHT_CANARY', 'NOTEBOOK_DIARY_CANARY', 'LIFE_PLAN_CANARY'])
      assert.ok(!(report.questions[k]?.canaries ?? []).includes(c), k+' must not carry UI-only '+c);
  for (const k of ['drewWhat', 'cottageThere']) {
    assert.equal(report.questions[k].empty, false);
    assert.ok(report.questions[k].kinds.includes('千星自我认识与资料目录'));
    assert.ok(!report.questions[k].kinds.includes('本机生活资产（可用条目统计，不是读过原文）'));
  }
  // 5) authorization / scope
  const otherSession = await ask('能读信吗', {sessionId: OTHER});
  assert.equal(otherSession.ref, null);
  const otherPersona = await ask('能读信吗', {personaId: 'other'});
  assert.equal(otherPersona.ref, null);
  const otherChannel = await ask('能读信吗', {channel: 'qq'});
  assert.equal(otherChannel.ref, null);
  const scoped = await ask('答应的事', {contextScope: 'x'});
  assert.equal(scoped.ref, null);
  const out = await runRead({query: '答应的事'}, {...toolSession(), id: OTHER});
  report.negative.outOfScope = {status: out.receipt?.status ?? null};
  assert.equal(out.receipt?.status, 'out-of-scope');
  // 6) expired / superseded through real tool with period=history
  await ask('过期状态');
  const expDefault = await runRead({query: '过期状态'});
  const expHistory = await runRead({query: '过期状态', period: 'history'});
  report.tool.expired = {defaultCanaries: hits(JSON.stringify(expDefault)), historyCanaries: hits(JSON.stringify(expHistory)), historyEntries: (expHistory.content?.记忆条目 ?? []).length};
  assert.ok(!JSON.stringify(expDefault).includes('EXPIRED_CANARY'));
  assert.ok(JSON.stringify(expHistory).includes('EXPIRED_CANARY'));
  await ask('辣椒');
  const prefDefault = await runRead({query: '辣椒'});
  const prefHistory = await runRead({query: '辣椒', period: 'history'});
  report.tool.superseded = {defaultCanaries: hits(JSON.stringify(prefDefault)), historyCanaries: hits(JSON.stringify(prefHistory))};
  assert.ok(!JSON.stringify(prefDefault).includes('PREF_OLD_CANARY'));
  assert.ok(JSON.stringify(prefHistory).includes('PREF_OLD_CANARY'));
  // 7) starmap GET projection for UI-only materials
  const getPage = async(route, url) => {
    const handler = pages.get(route); assert.ok(handler, 'page '+route);
    const res = {writableEnded: false, status: null, body: null, writeHead(code) {this.status = code;}, end(data) {this.body = data; this.writableEnded = true;}};
    await handler({url, headers: {}}, res);
    return {status: res.status, body: JSON.parse(res.body)};
  };
  const worldMap = await getPage('/plugins/qx-life/starmap/data.json', '/plugins/qx-life/starmap/data.json?world='+worldId);
  report.uiOnly.worldMap = {status: worldMap.status, wiki: hits(JSON.stringify(worldMap.body.wiki ?? [])), diary: hits(JSON.stringify(worldMap.body.diary ?? [])), persona: hits(JSON.stringify(worldMap.body.persona ?? {}))};
  assert.ok(JSON.stringify(worldMap.body.wiki ?? []).includes('WIKI_CANARY'));
  assert.ok(JSON.stringify(worldMap.body.diary ?? []).includes('WORLD_DIARY_CANARY'));
  assert.ok(JSON.stringify(worldMap.body.persona ?? {}).includes('PERSONA_CANARY'));
  const localMap = await getPage('/plugins/qx-life/starmap/data.json', '/plugins/qx-life/starmap/data.json?world=local');
  report.uiOnly.localMap = {status: localMap.status, notes: hits(JSON.stringify(localMap.body.notes ?? [])), diary: hits(JSON.stringify(localMap.body.diary ?? []))};
  assert.ok(JSON.stringify(localMap.body.notes ?? []).includes('THOUGHT_CANARY'));
  assert.ok(JSON.stringify(localMap.body.diary ?? []).includes('NOTEBOOK_DIARY_CANARY'));
  const readStar = (row, world = 'local', suffix = '') => getPage('/plugins/qx-life/starmap/read.json',
    '/plugins/qx-life/starmap/read.json?world='+world+'&ref='+encodeURIComponent(row.ref)+suffix);
  for (const [world, rows, marker] of [
    [worldId, worldMap.body.wiki, 'WIKI_CANARY'], [worldId, worldMap.body.diary, 'WORLD_DIARY_CANARY'],
    ['local', localMap.body.notes, 'THOUGHT_CANARY'], ['local', localMap.body.diary, 'NOTEBOOK_DIARY_CANARY'],
  ]) {
    const row = rows.find(e => e.text.includes(marker));
    const result = await readStar(row, world);
    assert.equal(result.status, 200); assert.ok(result.body.content.includes(marker));
  }
  assert.equal((await readStar(worldMap.body.wiki[0], 'local')).status, 404);
  const pageVault = openAssetVault(dataRoot, OWNER);
  const pageBook = openNotebook({vault: pageVault});
  try {
    const word = '临时分页原文';
    const added = new Map();
    for (let i = 0; i<63; i++) {
      const {item} = pageBook.write({action: 'create', kind: 'diary', title: word+i, body: word+i});
      added.set(item.title, item);
    }
    const url = '/plugins/qx-life/starmap/data.json', diaryPages = await Promise.all([0, 50, 60, 90].map(offset =>
      getPage(url, url+'?kind=diary&limit=50&q='+encodeURIComponent(word)+'&offset='+offset)));
    assert.deepEqual(diaryPages.map(p => [p.status, p.body.diary.length, p.body.pagination.nextOffsets.diary]),
      [[200, 50, 50], [200, 13, null], [200, 3, null], [200, 0, null]]);
    const last = diaryPages[1].body.diary.at(-1);
    assert.equal((await readStar(last)).body.content, last.text);
    assert.equal((await readStar(last, 'local', '&offset=999')).body.content, '');
    const tampered = {ref: last.ref.slice(0, -1)+(last.ref.endsWith('0') ? '1' : '0')};
    assert.equal((await readStar(tampered)).status, 404);
    assert.equal((await readStar({ref: 'not-a-reference'})).status, 400);
    const deleted = added.get(last.title);
    pageBook.write({action: 'delete', id: deleted.id, rev: deleted.rev, confirm: true});
    assert.equal((await readStar(last)).status, 404);
  } finally {pageBook.close(); pageVault.close();}
  const ownerPersona = ctx.sessions.currentPersona;
  ctx.sessions.currentPersona = async() => 'other';
  try {assert.equal((await readStar(worldMap.body.wiki[0], worldId)).status, 403);}
  finally {ctx.sessions.currentPersona = ownerPersona;}
  report.db = {...report.db, letters: letterView.total, records: memoryRecords.length, memoryHitsTotal: 0};
  t.diagnostic('QX_INHERITANCE_OFFLINE_REPORT '+JSON.stringify(report));
});
