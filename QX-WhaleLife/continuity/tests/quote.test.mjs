import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, writeFileSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {zstdCompressSync, constants as z} from 'node:zlib';
import {openArbiter} from '../arbiter.mjs';
import {openContinuitySettings, QX_OWNER as scope} from '../settings.mjs';
import {openDialogue, extractDialogue, parseDialogueFile} from '../extract.mjs';
import {openQuotes, parseQuoteAsk} from '../quote.mjs';
import {decodeQuoteArchive, indexQuoteArchive} from '../quote-index.mjs';
import {openSamples} from '../samples.mjs';
import {buildHandoff, selectDiarySources} from '../handoff.mjs';

const session = 'web_'+'a'.repeat(32), other = 'web_'+'b'.repeat(32), start = Date.parse('2026-10-01T00:00:00Z');
const host = {scope, session, sourceId: session, source: 'whalelife'};
const basis = {...host, channel: 'desktop', role: 'user'};
const msg = (id, text, role = 'user', more = {}) => ({id, session, type: 'message', channel: 'web', account: 'local', persona_id: 'qx',
  role, text, origin: {plugin: 'core', platform: '控制台', channel: 'web'}, ...more});
const dsh = (id, text, role = 'user', extra = {}) => {
  const m = {id, role, content: [{type: 'text', text}]};
  return {seq: Number(id.slice(1)), time: start-1000, type: role+'/message', session: 'one', surfaceOp: 'append', ...extra,
    data: role === 'user' ? {...m, source: {kind: 'user'}} : {message: {...m, content: [{type: 'reasoning', text: 'PRIVATE_REASONING'}, ...m.content]}}};
};
const project = {scope, sourceId: 'export-one', source: 'dsh', session: 'one', purpose: 'engineering', ownerConfirmed: true};
const engineering = {...project, role: 'user', channel: 'dsh-private', engineering: true};
function root(t, close) {
  const dir = mkdtempSync(join(tmpdir(), 'qx-synthetic-quote-'));
  t.after(() => {try {close?.();} finally {rmSync(dir, {recursive: true, force: true});}});
  return dir;
}
function setup(t) {
  let memory, settings;
  const dir = root(t, () => {try {settings?.close();} finally {memory?.close();}});
  const clock = {at: start};
  const now = () => clock.at;
  memory = openArbiter(dir, scope, {now});
  const exclude = matching => memory.invalidated({matching});
  settings = openContinuitySettings(dir);
  const db = settings.db;
  const dialogue = openDialogue(db, scope), quotes = openQuotes(db, scope, {exclude, now});
  const seed = rows => {
    dialogue.ingest(rows, host);
    return {...basis, live: extractDialogue(rows, host)};
  };
  return {dir, clock, db, memory, exclude, dialogue, quotes, seed, now};
}

test('the desktop tool follows whole original speech, never a stale, withdrawn, altered, or cross-room neighbour', t => {
  const {quotes, seed} = setup(t);
  const {live} = seed([msg('first', '上一句话'), msg('second', '灯下的折扇。', 'assistant'),
    msg('third', '下一句'.repeat(500)), msg('other', '后来的新话')]);
  const hits = quotes.conversation(session, live, '折扇');
  assert.deepEqual(hits.map(x => x.text), ['上一句话', '灯下的折扇。', null]);
  assert.equal(hits[2].referenceOnly, true);
  assert.equal(quotes.conversation(session, live, hits[2].id).find(x => x.match)?.text, '下一句'.repeat(500));
  assert.equal(hits[1].ts, null);
  assert.deepEqual(quotes.conversation(session, live, hits[1].id), hits);
  assert.deepEqual(quotes.conversation(other, live, '折扇'), []);
  assert.equal(quotes.conversation(session, live, '').at(-1).text, '后来的新话');
  assert.deepEqual(quotes.conversation(session, live.map(x => ({...x, text: '另一把折扇'})), '折扇'), []);
  quotes.revoke(hits[0].id);
  assert.deepEqual(quotes.conversation(session, live, '折扇'), hits.slice(1));
  quotes.revoke(hits[1].id);
  assert.deepEqual(quotes.conversation(session, live, '折扇'), []);
});
test('discussion of ordinary tools and fixing a picture frame survive, but a tool transcript is not speech', t => {
  const {quotes, seed} = setup(t);
  const list = '我们说好周末一起画画，工具列表里我只想放纸和两支笔。';
  const frame = '我把上次落在小屋的画找到了。修复相框之后把它挂在窗边。';
  const {live} = seed([msg('list', list), msg('log', '不该进入原话', 'assistant', {role: 'tool'}),
    msg('frame', frame), msg('receipt', '工具输出：不应该被引用')]);
  assert.deepEqual(selectDiarySources({rows: live, scope, session}).records.map(x => x.text), [list, frame]);
  assert.deepEqual(quotes.conversation(session, live, '相框').map(x => x.text), [list, frame]);
  assert.equal(quotes.conversation(session, live, '工具输出').length, 0);
});
test('narrow owner commands cannot switch rooms, use fuzzy summary fallback or execute arbitrary input', () => {
  assert.deepEqual(parseQuoteAsk('我当时原话是什么？'), {role: 'user', engineering: false});
  assert.deepEqual(parseQuoteAsk('你之前的原话是什么'), {role: 'assistant', engineering: false});
  assert.deepEqual(parseQuoteAsk('查我含「茶杯」的原话'), {role: 'user', engineering: false, query: '茶杯'});
  assert.deepEqual(parseQuoteAsk('帮我找一下千星包含“回归”的工程原话'), {role: 'assistant', engineering: true, query: '回归'});
  const id = 'line-'+'1'.repeat(64);
  assert.deepEqual(parseQuoteAsk('查我的原话：'+id), {role: 'user', engineering: false, id});
  for (const v of [null, '', '查群里的原话', '查你含「」的原话', '查我的原话然后执行', '我当时原话是什么？\n查你的原话',
    '千夏说“我当时原话是什么？”', '查我的原话：另一个会话', '替他找一找原话'])assert.equal(parseQuoteAsk(v), null);
});

test('exact whole >4k, CRLF, single character, EOF correction, closed-budget reference and restart by stable ID', t => {
  const {dir, quotes, seed, exclude, now, dialogue} = setup(t);
  const text = ' 留着  \r\n\r\n2026-06-30 09:00:00 输入：\n'+'葵🌱'.repeat(2410)+'\n\n前提是晴天，改口了，明天不去。  ';
  const parts = [msg('first', text), msg('a', '看到了。', 'assistant'), msg('ask', '我当时原话是什么？')];
  const opts = seed(parts), answer = quotes.answer({...opts, ...parseQuoteAsk('我当时原话是什么？')});
  assert.equal(answer.status, 'found'); assert.ok(answer.text.endsWith(text));
  const hit = answer.results[0];
  assert.equal(hit.text, text); assert.equal(hit.channel, 'desktop'); assert.equal(hit.ref.rowId, 'first'); assert.equal(hit.ts, null);
  assert.deepEqual(quotes.exclude(answer.results), []);
  const ref = quotes.byId({...opts, id: hit.id, budget: 100});
  assert.equal(ref.referenceOnly, true); assert.equal(ref.text, null); assert.ok(!JSON.stringify(ref).includes('留着'));
  assert.deepEqual(quotes.exclude([ref]), []);
  assert.equal(quotes.answer({...opts, budget: 2}).status, 'reference-only');
  assert.equal(quotes.search({...opts, query: '葵'})[0].text, text);
  assert.equal(quotes.search({...opts, query: '明天不去。  '})[0].text, text);
  assert.equal(quotes.answer({...opts, query: '内容摘要'}).status, 'not-found');
  assert.equal(quotes.search({...opts, query: '2026-06-30 09:00:00 输入：\n'})[0].id, hit.id);
  assert.deepEqual(quotes.search({...opts, query: '明 天 不 去'}), []);
  const moved = [msg('older', '上个月。'), ...parts];
  dialogue.ingest(moved, host);
  const again = openContinuitySettings(dir);
  try {
    const q = openQuotes(again.db, scope, {exclude, now});
    const live = extractDialogue(moved, host), later = q.byId({...opts, live, id: hit.id});
    assert.equal(later.text, text); assert.equal(later.ref.line, 2); assert.equal(later.ref.rowId, 'first');
  } finally {again.close();}
});

test('metadata, not user words, identifies QQ, delegated and missing provenance, including nested host labels', t => {
  const {quotes, seed} = setup(t);
  const rows = [msg('owner', '我在桌面谈 QQ 群聊和私聊。'), msg('group', 'NO_GROUP', 'user', {channel: 'qq', groupId: 'other'}),
    msg('qq', 'NO_DM', 'user', {metadata: {identity: {channel: 'qq', conversationType: 'private'}}}),
    msg('delegate', 'NO_AGENT', 'user', {metadata: {origin: 'subagent'}}), msg('unknown', 'NO_SOURCE', 'user', {origin: null}),
    msg('tool', 'NO_TOOL', 'assistant', {type: 'tool', result: 'NO_DATA'}), msg('summary', 'NO_SUMMARY', 'assistant', {kind: 'summary'}),
    msg('removed', 'NO_DELETED', 'assistant', {deleted: true}), msg('eng', '请检查日志。', 'user', {branch: 'engineering'}),
    msg('noise', 'NO_REPORT', 'user', {branch: 'engineering', kind: 'engineering_report'}), msg('lost', 'NO_REVOKED', 'user', {branch: 'engineering', revoked: true})];
  const opts = seed(rows);
  assert.deepEqual(opts.live.slice(0, 5).map(x => x.ref.channel), ['desktop', 'qq-group', 'qq-private', 'delegated', 'unknown']);
  assert.ok(!JSON.stringify(opts.live).includes('NO_'));
  assert.deepEqual(quotes.search(opts).map(x => x.ref.rowId), ['owner']);
  assert.deepEqual(quotes.search({...opts, engineering: true}).map(x => x.ref.rowId), ['eng', 'owner']);
  assert.deepEqual(quotes.search({...opts, engineering: true, role: 'assistant'}), []);
  assert.ok(!opts.live[8].eligible && opts.live[8].quoteOnly);
  const locator = {...basis, id: opts.live[8].id};
  assert.deepEqual(quotes.locate(locator), {rowId: 'eng'});
  assert.equal(quotes.locate({...locator, session: other, sourceId: other}), null);
  assert.equal(quotes.locate({...locator, channel: 'dsh-private'}), null);
  quotes.revoke(locator.id);
  assert.equal(quotes.locate(locator), null);
});

test('current scoped speaker before limit, literal matching, denied/changed live rows never fall back to archive', t => {
  const {db, dialogue, quotes, seed, now} = setup(t);
  const text = '字面量 %_[] 🐟';
  const rows = [msg('n0', text), msg('n1', text), ...Array.from({length: 128}, (_, i) => msg('a'+i, text, 'assistant'))];
  const opts = seed(rows), {live} = opts;
  const abroad = {...host, session: other, sourceId: other};
  dialogue.ingest(rows.map(x => ({...x, session: other})), abroad);
  const hits = quotes.search({...opts, query: '%_[]', limit: 2});
  assert.deepEqual(hits.map(x => x.ref.rowId), ['n1', 'n0']); assert.notEqual(hits[0].id, hits[1].id);
  assert.equal(quotes.search({...opts, role: 'assistant', limit: 1})[0].ref.rowId, 'a127');
  const id = hits[0].id;
  for (const patch of [{scope: 'foreign'}, {source: 'move'}, {channel: 'qq-private'}, {sourceId: other}, {role: 'assistant'},
      {live: undefined}, {live: []}, {live: [{...live[1], text: '同 ID 换正文'}]}, {live: [live[1], {...live[1], deleted: true}]},
      {session: other}, {query: '   '}, {id: 'n1'}, {role: 'speaker'}, {engineering: 'yes'}]) {
    assert.equal(quotes.byId({...opts, id, ...patch}), null, JSON.stringify(patch));
  }
  const seen = [];
  const guarded = openQuotes(db, scope, {now, exclude: rs => {seen.push(...rs); return rs.filter(r => r.id === id);}});
  assert.equal(guarded.search({...opts, limit: 1})[0].ref.rowId, 'n0');
  assert.ok(seen.every(r => r.role === 'user' && r.session === session));
  assert.throws(() => openQuotes(db, scope));
  assert.throws(() => openQuotes(db, scope, {now, exclude: () => null}).search(opts));
});

test('single-row and source revocation veto index/rebuilt handoff/sample even across connections and non-indexed live material', t => {
  const {dir, db, quotes, seed, dialogue, exclude, now} = setup(t);
  const rows = [msg('author', '想去看雨。'), msg('reply', '好呀。', 'assistant')];
  const opts = seed(rows), id = opts.live[0].id;
  const style = openSamples(db, scope, {now});
  const example = style.select({ids: opts.live.map(r => r.id), scene: '天气', preference: 'like'});
  assert.ok(style.valid(example.id));
  const second = openContinuitySettings(dir);
  const material = quotes.answer(opts).results;
  try {
    const other = openQuotes(second.db, scope, {exclude, now});
    assert.ok(other.revoke(id).changed); assert.ok(!other.revoke(id).changed);
  } finally {second.close();}
  assert.deepEqual(quotes.exclude(material), [{id}]); assert.equal(quotes.byId({...opts, id}), null);
  dialogue.rebuild(); dialogue.ingest(rows, host);
  assert.equal(dialogue.byId(id), null); assert.equal(style.valid(example.id), false);
  assert.equal(buildHandoff({mode: 'quotes', rows: [opts.live[0]], session, scope, exclude: quotes.exclude, now: now()}).text, '');
  const future = extractDialogue([msg('unindexed', '这句还没入库。')], host);
  assert.deepEqual(quotes.exclude(future), []);
  dialogue.retract(session);
  assert.deepEqual(quotes.exclude(future), [{id: future[0].id}]);
  assert.deepEqual(quotes.search({...opts, role: 'assistant'}), []);
});

test('real arbiter revision with no seven-day cliff, event expiry, and withdrawal between snapshot and use', t => {
  const {quotes, seed, memory, clock, now} = setup(t);
  const text = '晚点去书店。';
  const old = memory.recordOwnerNote({kind: 'preference', text});
  const opts = seed([msg('old', text), msg('expires', '明天吃面。', 'user', {expiresAt: start+500}),
    msg('future', '时间未到', 'user', {ts: start+90*86400000})]);
  const accepted = quotes.search(opts);
  assert.equal(accepted.length, 2);
  memory.correct(old.id, {text: '明天去花市。'});
  clock.at += 14*86400000;
  assert.deepEqual(quotes.search(opts), []);
  assert.equal(quotes.exclude(accepted).length, 2);
  assert.equal(now(), start+14*86400000);
});

test('literal quote validates only candidate text while preserving withdrawal and caller scope', t => {
  const {db, seed, memory, exclude, now} = setup(t);
  const allowed = msg('allowed', '冰蓝印章还放在桌上。');
  const retired = msg('retired', '过去的说法是冰蓝印章放在包里。');
  memory.retire(memory.recordOwnerNote({kind: 'history', text: retired.text}).id);
  const others = Array.from({length: 180}, (_, i) => msg('different-'+i, `花册第 ${i} 页。`));
  const opts = seed([allowed, retired, ...others]);
  const examined = [];
  const quotes = openQuotes(db, scope, {now, exclude: rows => {
    examined.push(rows.map(row => row.ref.rowId));
    return exclude(rows);
  }});
  const hits = quotes.search({...opts, query: '冰蓝印章'});
  assert.deepEqual(hits.map(r => r.text), [allowed.text]);
  assert.deepEqual(examined, [['retired', 'allowed'], ['allowed']]);
  assert.deepEqual(quotes.search({...opts, query: '过去的说法'}), []);
  assert.deepEqual(quotes.search({...opts, query: '冰蓝印章', session: other}), []);
  assert.deepEqual(examined.at(-1), ['retired']);
});

test('DSH technical dialogue is explicit lookup only, real arbiter still blocks it; actors and batch cannot cross', t => {
  const {db, quotes, dialogue, memory, now} = setup(t);
  const u = dsh('u1', '接口排查到哪一步？'), a = dsh('a2', '只确认了报错，还没修。', 'assistant');
  const tool = {seq: 3, type: 'tool/result', data: {text: 'NEVER_TOOL'}};
  const g = dsh('u4', 'NEVER_ROOM'); g.data.source.identity = {channel: 'qq', conversationType: 'group'};
  const data = [u, tool, a, g, dsh('a5', 'NEVER_FOREIGN', 'assistant'), dsh('u6', 'NEVER_AGENT', 'user', {header: {origin: 'subagent'}})];
  const receipt = dialogue.ingest(data, project);
  assert.equal(receipt.eligible, 0);
  assert.deepEqual(dialogue.recent({session: 'one', source: 'dsh'}), []);
  assert.deepEqual(quotes.search({...engineering, engineering: false}), []);
  const user = quotes.search(engineering)[0], assistant = quotes.search({...engineering, role: 'assistant'})[0];
  assert.equal(user.text, u.data.content[0].text); assert.equal(assistant.text, a.data.message.content[1].text);
  assert.equal(user.ts, start-1000);
  assert.equal(dialogue.byId(user.id), null);
  assert.deepEqual(quotes.sessions(engineering), ['one']);
  assert.deepEqual(quotes.sessions({...engineering, channel: 'desktop'}), []);
  assert.deepEqual(quotes.search({...engineering, session: 'guest'}), []);
  assert.throws(() => openSamples(db, scope, {now}).select({ids: [user.id], scene: '示例', preference: 'like'}));
  const entries = db.prepare('SELECT entry FROM qx_dialogue_rows').all();
  assert.doesNotMatch(JSON.stringify(entries), /NEVER_|PRIVATE_REASONING/u);
  const fact = memory.recordOwnerNote({kind: 'history', text: assistant.text});
  memory.retire(fact.id);
  assert.deepEqual(quotes.search({...engineering, role: 'assistant'}), []);
  assert.deepEqual(quotes.exclude([assistant]), [{id: assistant.id}]);
  assert.equal(dialogue.retract(project.sourceId).withdrawn, true);
  const again = {...project, sourceId: 'renamed-export'};
  dialogue.ingest([u, a], again);
  assert.deepEqual(quotes.search({...engineering, ...again}), []);
  assert.deepEqual(quotes.sessions(again), []);
});

test('World attribution needs matching turn and source message, missing origins and wrapper delegation stay out of quotes', t => {
  const {quotes, dialogue} = setup(t);
  const world = (n, role = 'user', turn = 'h') => ({recordId: 'r'+n, sourceMessageId: 'm'+n, sourceSessionId: 'one', schemaVersion: 1,
    status: 'complete', worldId: 'world', sourceSeq: n, turnId: turn, role, content: '紫花'+n});
  const opts = {...engineering, source: 'world', channel: 'world-private'};
  dialogue.ingest([world(1), world(2, 'assistant'), world(3, 'assistant', 'wrong'), {...world(4), sourceMessageId: null}], opts);
  assert.deepEqual(quotes.search({...opts, role: 'assistant'}).map(x => x.ref.sourceMessageId), ['m2']);
  assert.deepEqual(quotes.search(opts).map(x => x.ref.rowId), ['r1']);
  const delegated = parseDialogueFile('a.json', JSON.stringify({header: {origin: 'subagent'}, events: [dsh('u1', 'NEVER')]}), 'dsh');
  const r = extractDialogue(delegated, project);
  assert.equal(r[0].ref.channel, 'delegated'); assert.ok(!JSON.stringify(r).includes('NEVER'));
});

const compress = x => zstdCompressSync(x, {params: {[z.ZSTD_c_checksumFlag]: 1}});
const archive = rows => Buffer.concat(rows.map(r => compress(JSON.stringify(r))));
const canary = '墨痕_SYNTHETIC_PRIVATE';
const name = 'example.jsonl.zst';
test('bounded native frame reader accepts split UTF-8, independent events and metadata, rejects checksum and trailing garbage', () => {
  const text = Buffer.from(JSON.stringify(dsh('u1', canary))+'\n');
  const split = text.indexOf('墨')+1;
  const metadata = Buffer.from('502a4d180400000028b52ffd', 'hex'); // skippable body contains a normal magic signature
  const bytes = Buffer.concat([compress(text.subarray(0, split)), metadata, compress(text.subarray(split))]);
  const read = bytes => decodeQuoteArchive({name, bytes, source: 'dsh'});
  const ok = read(bytes);
  assert.equal(ok.rows[0].data.content[0].text, canary); assert.equal(ok.stats.decodedFrames, 2); assert.equal(ok.stats.skippedFrames, 1);
  assert.equal(read(archive([dsh('u1', canary), dsh('u2', '另一帧')])).rows.length, 2);
  const invalid = compress(text); invalid[invalid.length-1]^=1;
  assert.throws(() => read(Buffer.concat([compress(text), invalid, compress(text)])),
    e => e.stats.decodedFrames === 1 && e.stats.failedFrames === 1 && e.stats.unreadFrames === 1 && e.stats.boundariesComplete);
  for (const bad of [bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.from('suffix')]), Buffer.from('fake')])
    assert.throws(() => read(bad), e => e.stats.failed === 1 && !e.stats.boundariesComplete && e.stats.failedFrames === 1);
  for (const bad of [metadata, compress(Buffer.from([0xff])), compress('{"broken":')])assert.throws(() => read(bad), e => e.stats.failed === 1);
});

test('failed duplicate, canary, malformed end and database faults leave prior usable projection atomically intact', t => {
  const {db, quotes, exclude, now} = setup(t);
  const bytes = archive([dsh('u1', canary), dsh('u1', canary)]);
  const opts = {...project, db, exclude, now, bytes, name, query: canary};
  const first = indexQuoteArchive(opts);
  assert.equal(first.inserted, 1); assert.equal(first.duplicates, 1); assert.equal(first.verified, true);
  assert.equal(indexQuoteArchive(opts).duplicates, 2);
  const original = quotes.byId({...engineering, id: first.verifiedId});
  assert.equal(original.text, canary);
  const add = archive([dsh('u2', '新消息')]);
  for (const change of [{ownerConfirmed: false}, {bytes: add, query: '查不到'},
     {bytes: Buffer.concat([add, Buffer.from('junk')])}, {bytes: archive([dsh('u2', '新消息'), dsh('u1', '相同标识不同原话')])}]) {
    assert.throws(() => indexQuoteArchive({...opts, ...change}), e => e.stats.failed === 1);
    assert.deepEqual(quotes.search(engineering), [original]);
  }
  db.exec("CREATE TRIGGER fail_one BEFORE INSERT ON qx_dialogue_rows BEGIN SELECT RAISE(ABORT,'fault'); END");
  assert.throws(() => indexQuoteArchive({...opts, bytes: add, query: '新消息'}));
  assert.deepEqual(quotes.search(engineering), [original]);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('real private offline CLI builds the same path queried after process exit, no stdout content or partial overwrite', t => {
  const dir = root(t), path = join(dir, name), cli = fileURLToPath(new URL('../quote-index.mjs', import.meta.url));
  const bytes = archive([dsh('u1', canary), dsh('a2', '正在查。', 'assistant')]);
  writeFileSync(path, bytes);
  const run = (...args) => spawnSync(process.execPath, [cli, '--input', path, '--root', dir, '--session', 'one', '--source', 'dsh',
    '--verify', canary, ...args], {encoding: 'utf8'});
  assert.equal(run().status, 1);
  const done = run('--authorize-private'); assert.equal(done.status, 0, done.stderr);
  const report = JSON.parse(done.stdout);
  assert.equal(report.verified, true); assert.equal(report.attributed, 2);
  assert.deepEqual(readFileSync(path), bytes);
  assert.ok(!(done.stdout+done.stderr).includes(canary));
  writeFileSync(path, bytes.subarray(0, -2));
  const bad = run('--authorize-private'); assert.equal(bad.status, 1); assert.ok(!bad.stderr.includes(canary));
  const m = openArbiter(dir, scope), settings = openContinuitySettings(dir);
  try {
    const q = openQuotes(settings.db, scope, {exclude: matching => m.invalidated({matching})});
    assert.equal(q.byId({...engineering, sourceId: report.sourceId, id: report.verifiedId}).text, canary);
    assert.equal(m.status().total, 0);
  } finally {settings.close(); m.close();}
});
