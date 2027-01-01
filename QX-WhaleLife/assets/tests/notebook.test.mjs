import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync, realpathSync} from 'node:fs';
import {openAssetVault} from '../vault.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {openNotebook} from '../notebook.mjs';
import {openRhythm} from '../rhythm.mjs';

const day = 86400000;
const start = Date.parse('2026-12-01T14:00:00+08:00');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const op = (book, item, action, params) => book.write({action, id: item.id, rev: item.rev, ...params});
function setup(t, extra = {}) {
  const db = new DatabaseSync(':memory:');
  const clock = {at: start}, now = () => clock.at;
  const book = openNotebook({db, now, ...extra}), rhythm = openRhythm({db, now});
  t.after(() => {book.close(); rhythm.close(); db.close();});
  return {book, rhythm, clock, db};
}

test('thoughts can fade, return, change and close without becoming tasks or writes during a read', t => {
  const {book, clock, db, rhythm} = setup(t);
  let a = book.write({action: 'create', kind: 'thought', title: '给窗外的晚霞画色卡'}).item;
  a = op(book, a, 'defer').item;
  const changes = () => db.prepare('SELECT total_changes() n').get().n, before = changes();
  clock.at += 30*day-1;
  assert.equal(book.view({kind: 'thought'}).items[0].status, 'deferred');
  clock.at++;
  assert.equal(book.view({kind: 'thought'}).items[0].status, 'faded');
  assert.equal(changes(), before);
  a = op(book, a, 'recall').item;
  a = op(book, a, 'edit', {body: '下次用水彩'}).item;
  assert.equal(a.body, '下次用水彩');
  a = op(book, a, 'abandon').item; assert.equal(a.status, 'abandoned');
  a = op(book, a, 'recall').item;
  a = op(book, a, 'complete').item; assert.equal(a.status, 'completed');
  clock.at += 300*day;
  assert.equal(book.view({kind: 'thought'}).items[0].status, 'completed');
  assert.equal(rhythm.view().activity, null);
  assert.deepEqual(rhythm.receipts(), []);
});

test('wish history preserves actual source and times; adoption and discussion never create agent work', t => {
  const {book, clock, rhythm, db} = setup(t);
  let a = book.write({action: 'create', kind: 'wish', title: '希望书桌多一盏阅读灯', source: '本人记录：小屋太暗'}).item;
  clock.at += day;
  assert.throws(() => op(book, a, 'edit', {source: 'replace', title: 'changed'}), {code: 'bad-input'});
  assert.throws(() => op(book, a, 'adopt', {agent: 'dev'}), {code: 'bad-input'});
  assert.throws(() => op(book, a, 'discuss', {note: ''}), {code: 'bad-input'});
  a = op(book, a, 'discuss', {note: '先试试暖色'}).item;
  assert.equal(a.createdAt, start);
  assert.deepEqual(a.discussion, [{note: '先试试暖色', at: start+day, rev: 2}]);
  a = op(book, a, 'defer').item;
  a = op(book, a, 'adopt').item;
  assert.equal(a.status, 'adopted'); assert.equal(a.source, '本人记录：小屋太暗');
  assert.equal(a.origin, 'owner');
  assert.deepEqual(rhythm.receipts(), []);
  op(book, a, 'delete', {confirm: true});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM qx_wish_reply').get().n, 0);
});

test('explicit letters only; sharing is a one-time local preview; diary is a single private reclassification', t => {
  const {book, rhythm, db} = setup(t);
  const data = {action: 'create', kind: 'letter', title: '未寄出的信', body: '私信 CANARY_129183\n第二行 🌻'};
  for (const extra of [{reasoning: 'hidden'}, {body: '<think>trace</think>'}, {body: '{"reasoning_content":"a"}'},
    {recipient: 'qq'}, {owner: 'another'}, {createdAt: 0}, {body: '\u0000'}, {body: ''}, {body: '\ud800'}])
    assert.throws(() => book.write({...data, ...extra}));
  let a = book.write(data).item;
  a = op(book, a, 'archive').item; assert.equal(a.status, 'archived');
  a = op(book, a, 'edit', {body: a.body+'\n续写'}).item; assert.equal(a.status, 'draft');
  for (const action of ['share', 'diary', 'delete'])assert.throws(() => op(book, a, action), {code: 'confirmation-required'});
  const before = db.prepare('SELECT total_changes() n').get().n;
  const result = op(book, a, 'share', {confirm: true});
  assert.deepEqual(result, {preview: {title: a.title, body: a.body}, sent: false});
  assert.equal(db.prepare('SELECT total_changes() n').get().n, before);
  assert.throws(() => book.view(), {code: 'bad-input'});
  assert.throws(() => book.view({kind: 'letter', owner: 'b'}), {code: 'bad-input'});
  assert.equal(book.view({kind: 'letter'}).items[0].body, a.body);
  assert.doesNotMatch(JSON.stringify([book.view({kind: 'wish'}), book.view({kind: 'thought'}), rhythm.view()]), /CANARY/);
  const b = op(book, a, 'diary', {confirm: true}).item;
  assert.equal(b.id, a.id); assert.equal(b.body, a.body);
  assert.deepEqual(book.diaryLinks({limit: 50}), [{id: a.id, title: a.title, createdAt: a.createdAt, updatedAt: b.updatedAt}]);
  assert.equal(book.view({kind: 'letter'}).total, 0); assert.equal(book.view({kind: 'diary'}).total, 1);
  assert.throws(() => op(book, a, 'share', {confirm: true}), {code: 'revision-conflict'});
  op(book, b, 'delete', {confirm: true});
  assert.equal(book.view({kind: 'diary'}).total, 0);
});

test('linked markdown stays single-copy and read-only; retraction, replacement and corruption fail closed', t => {
  let bytes = Buffer.from('VIRTUAL_CANARY 对应一份原档');
  const source = {id: hash('id'), batchId: 'v1', name: '私人档/冬至.md', kind: 'markdown', hash: hash(bytes), size: bytes.length};
  let active = true, reads = 0;
  const vault = {list: () => active ? [source] : [], read: () => {reads++; return bytes;}};
  const {book, db} = setup(t, {vault});
  const target = {id: source.id, kind: 'letter', confirm: true};
  assert.throws(() => book.inherit({...target, confirm: false}), {code: 'confirmation-required'});
  assert.equal(reads, 0);
  const {item} = book.inherit(target);
  assert.equal(reads, 1);
  assert.equal(item.title, '冬至.md');
  assert.equal(item.body, bytes.toString());
  assert.equal(item.readOnly, true);
  assert.equal(book.inherit(target).duplicate, true);
  assert.equal(book.view({kind: 'letter'}).total, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM qx_notebook_entry WHERE body!='' OR title!=''").get().n, 0);
  assert.throws(() => op(book, item, 'edit', {body: 'change'}), {code: 'read-only'});
  const original = bytes; bytes = Buffer.from('tampered');
  assert.throws(() => book.inherit({...target, kind: 'diary'}), {code: 'corrupt-object'});
  assert.equal(book.diaryIndex().length, 0);
  assert.throws(() => op(book, item, 'share', {confirm: true}), {code: 'corrupt-object'});
  const unavailable = book.view({kind: 'letter'}).items[0];
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.issue.code, 'corrupt-object');
  assert.equal(unavailable.title, item.title);
  bytes = original; active = false;
  assert.equal(book.view({kind: 'letter'}).total, 0);
  assert.throws(() => op(book, item, 'share', {confirm: true}), {code: 'missing-source'});
  active = true; source.batchId = 'v2';
  assert.equal(book.view({kind: 'letter'}).total, 0);
  const fresh = book.inherit(target).item;
  assert.notEqual(fresh.id, item.id);
  op(book, fresh, 'delete', {confirm: true});
  assert.equal(vault.list().length, 1);
  const d = book.inherit({...target, kind: 'diary'}).item;
  const before = reads;
  assert.deepEqual(book.diaryLinks(), [{id: d.id, title: d.title, createdAt: d.createdAt, updatedAt: d.updatedAt}]);
  assert.deepEqual(book.diaryIndex(), book.diaryLinks());
  assert.equal(before, reads);
  source.kind = 'config';
  assert.throws(() => book.inherit(target), {code: 'missing-source'});
});

test('scoped borrowing, malformed operations, paging, outer rollback and SQL fault do not leak or partially mutate', t => {
  const {db, book} = setup(t);
  const peer = openNotebook({db, owner: 'other-owner'}); t.after(() => peer.close());
  const a = book.write({action: 'create', kind: 'wish', title: '窗台'}).item;
  assert.equal(peer.view({kind: 'wish'}).total, 0);
  assert.throws(() => op(peer, a, 'discuss', {note: 'x'}), {code: 'not-found'});
  assert.throws(() => op(book, a, 'toString'), {code: 'invalid-state'});
  assert.throws(() => book.view({kind: 'wish', limit: 0}), {code: 'bad-input'});
  db.exec(`CREATE TRIGGER fail_update BEFORE UPDATE ON qx_notebook_entry BEGIN SELECT RAISE(ABORT,'disk-sim'); END`);
  assert.throws(() => op(book, a, 'discuss', {note: 'not committed'}), /disk-sim/);
  assert.deepEqual(book.view({kind: 'wish'}).items[0], a);
  db.exec('DROP TRIGGER fail_update; BEGIN IMMEDIATE');
  op(book, a, 'adopt');
  db.exec('ROLLBACK');
  assert.equal(book.view({kind: 'wish'}).items[0].status, 'open');
  for (let n = 0; n<5; n++)book.write({action: 'create', kind: 'thought', title: '想法'+n});
  const got = new Set();
  let offset = 0;
  do {
    const page = book.view({kind: 'thought', offset, limit: 2});
    page.items.forEach(r => got.add(r.id)); offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(got.size, 5);
  peer.close(); assert.equal(db.isOpen, true); assert.throws(() => peer.view({kind: 'wish'}), {code: 'closed'});
});

test('two live SQLite clients reject stale edits and preserve an explicit draft on restart', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-book-')), file = join(dir, '合成记录.sqlite');
  const a = openNotebook({file}), b = openNotebook({file});
  t.after(() => {a.close(); b.close(); rmSync(dir, {recursive: true, force: true});});
  const first = a.write({action: 'create', kind: 'letter', title: '切片', body: '第一稿'}).item;
  const old = b.view({kind: 'letter'}).items[0];
  op(a, first, 'edit', {body: '第二稿'});
  assert.throws(() => op(b, old, 'edit', {body: '第三稿'}), {code: 'revision-conflict'});
  a.close(); b.close();
  const c = openNotebook({file});
  try {assert.equal(c.view({kind: 'letter'}).items[0].body, '第二稿');} finally {c.close();}
});

test('real asset vault: scoped metadata, stale picker rejection, reversible overlapping batches and unlink cleanup', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-book-vault-'));
  const vault = openAssetVault(dir, 'owner-A');
  t.after(() => {vault.close(); rmSync(dir, {recursive: true, force: true});});
  assert.throws(() => openNotebook({vault, owner: 'owner-B'}), {code: 'wrong-vault'});
  const other = new DatabaseSync(':memory:');
  try {assert.throws(() => openNotebook({vault, db: other}), {code: 'wrong-vault'});} finally {other.close();}
  const book = openNotebook({vault});
  const commit = body => {
    const p = vault.previewFiles([{name: '旧资料/私人记录.md', bytes: Buffer.from(body)},
      {name: '其他.txt', bytes: Buffer.from('未关联')}, {name: 'cottage.json', bytes: Buffer.from('{}')}], '旧家');
    vault.confirm(p.batchId, p.digest);
    return p.batchId;
  };
  const first = commit('BEFORE_NOTE_01');
  assert.doesNotMatch(JSON.stringify(book.sources()), /BEFORE_NOTE_01|cottage/u);
  assert.equal(book.sources({limit: 1}).nextOffset, 1);
  const {id} = book.sources().items.find(x => x.name.endsWith('.md'));
  const selected = {id, batchId: first, kind: 'letter', confirm: true};
  const old = book.inherit(selected).item;
  assert.equal(old.body, 'BEFORE_NOTE_01');
  const second = commit('AFTER_NOTE_02');
  assert.equal(book.view({kind: 'letter'}).total, 0);
  assert.throws(() => book.inherit(selected), {code: 'source-changed'});
  assert.throws(() => op(book, old, 'share', {confirm: true}), {code: 'missing-source'});
  const changed = book.inherit({...selected, batchId: second}).item;
  assert.notEqual(changed.id, old.id);
  assert.equal(changed.body, 'AFTER_NOTE_02');
  vault.retract(second);
  assert.deepEqual(book.view({kind: 'letter'}).items, [old]);
  vault.retract(first);
  assert.equal(book.sources().total, 0);
  assert.equal(vault.db.prepare('SELECT count(*) n FROM qx_notebook_entry').get().n, 0);
});

test('restart letter selection does not substitute a vault version reactivated after the past reading request', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-book-restore-'));
  let at = start;
  const now = () => at, vault = openAssetVault(dir, 'owner-A', {now}), book = openNotebook({vault, now});
  t.after(() => {book.close(); vault.close(); rmSync(dir, {recursive: true, force: true});});
  const add = (name, text, source) => {
    at++;
    const preview = vault.previewFiles([{name, bytes: Buffer.from(text)}], source);
    vault.confirm(preview.batchId, preview.digest);
    return preview;
  };
  const link = preview => book.inherit({id: preview.items[0].id, batchId: preview.batchId, kind: 'letter', confirm: true}).item;
  const old = link(add('first.md', 'ORIGINAL_HIDDEN_WHEN_AUTHORIZED', 'letters-source'));
  link(add('separate.md', 'SECOND_APPROVED_LETTER', 'separate-source'));
  const changed = add('first.md', 'ACTUALLY_AUTHORIZED_REVISION', 'letters-source');
  const read = link(changed);
  const previous = {id: read.id, rev: read.rev}, query = {kind: 'letter', limit: 1};
  assert.deepEqual(book.letterShelf(1), {count: 2, ref: previous});
  assert.equal(book.letterShelf().ref, undefined);
  assert.equal(book.view(query, previous).items[0].id, read.id);
  const unrelated = add('other.md', 'UNLINKED_TEXT', 'irrelevant-source'); at++;
  vault.retract(unrelated.batchId);
  assert.equal(book.view(query, previous).items[0].id, read.id);
  at++;
  vault.retract(changed.batchId);
  const restored = book.view({kind: 'letter'}).items;
  assert.ok(restored.some(row => row.id === old.id) && !restored.some(row => row.id === read.id));
  assert.throws(() => book.view(query, previous), {code: 'stale-letter'});
  const ordinal = restored.findIndex(row => row.id === old.id);
  assert.throws(() => book.view({...query, offset: ordinal}, previous), {code: 'stale-letter'});
  assert.equal(book.view({...query, offset: ordinal}, {id: old.id, rev: old.rev}).items[0].id, old.id);
});
test('a full shelf can follow the same archive into a new batch and back without taking another slot', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-book-full-'));
  const vault = openAssetVault(dir), book = openNotebook({vault});
  t.after(() => {book.close(); vault.close(); rmSync(dir, {recursive: true, force: true});});
  vault.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<4095)
    INSERT INTO qx_notebook_entry(owner,id,kind,title,body,source,status,created_at,updated_at,revision)
    SELECT ?,printf('00000000-0000-4000-8000-%012d',i),'diary','本地','日记','fixture','saved',1,1,1 FROM n`).run(vault.owner);
  const commit = (name, body) => {
    const p = vault.previewFiles([{name, bytes: Buffer.from(body)}], '旧家');
    vault.confirm(p.batchId, p.digest);
    return {id: p.items[0].id, batchId: p.batchId, kind: 'diary', confirm: true};
  };
  const first = commit('晚霞.md', '原稿'), old = book.inherit(first).item;
  const other = commit('另一篇.md', '另稿');
  const shelf = () => book.view({kind: 'diary', limit: 1});
  assert.equal(shelf().total, 4096);
  const next = commit('晚霞.md', '改稿');
  assert.equal(shelf().total, 4095);
  assert.throws(() => book.inherit(first), {code: 'source-changed'});
  assert.throws(() => book.inherit(other), {code: 'shelf-full'});
  const current = book.inherit(next).item;
  assert.equal(current.body, '改稿');
  assert.equal(shelf().total, 4096);
  assert.equal(book.inherit(next).duplicate, true);
  assert.throws(() => book.write({action: 'create', kind: 'diary', title: '额外', body: '第4097篇'}), {code: 'shelf-full'});
  vault.retract(next.batchId);
  assert.deepEqual(shelf().items, [old]);
  vault.retract(first.batchId);
  assert.equal(book.inherit(other).item.body, '另稿');
  assert.equal(shelf().total, 4096);
});
