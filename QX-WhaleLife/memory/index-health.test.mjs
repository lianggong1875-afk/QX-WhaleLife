import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openArbiter} from '../continuity/arbiter.mjs';
import {QX_OWNER as scope} from '../continuity/settings.mjs';
import {openCloudMemory, auditCloudIndex, semanticExcerpt, appendRecallItems} from './cloud.mjs';

const prefix = '🌱'.repeat(4000);
const enabled = {enabled: true, baseUrl: 'http://127.0.0.1:1/v1', dimensions: 2, rerank: false};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qx-synthetic-index-'));
  const path = join(dir, 'qx-semantic.sqlite');
  writeFileSync(path, '', {mode: 0o600});
  const db = new DatabaseSync(path);
  let clock = Date.UTC(2026, 11, 16);
  const now = () => clock;
  const owner = openArbiter(dir, scope, {now});
  const readRecords = () => owner.indexable({audit: true});
  const calls = [], clients = [];
  const send = async(_, {body}) => {
    const {input} = JSON.parse(body);
    calls.push(input);
    return Response.json({data: input.map((s, index) => ({index, embedding: s.includes('木槿') ? [0, 1] : [1, 0]}))});
  };
  function open(opts = {}) {
    const cloud = openCloudMemory({dir, scope, readRecords, now, fetchImpl: send, ...opts});
    clients.push(cloud); return cloud;
  }
  function load(rows) {
    const files = [{name: '示例.jsonl', text: rows.map(r => JSON.stringify({kind: 'history', ...r})).join('\n')}];
    const preview = owner.preview(files);
    assert.equal(preview.skipped.length, 0);
    return owner.import(files, preview.digest);
  }
  t.after(() => {for (const c of clients)c.close(); owner.close(); db.close(); rmSync(dir, {recursive: true, force: true});});
  return {db, path, owner, readRecords, open, load, calls, send, now, advance: n => {clock += n;}};
}

test('source versions, unicode parts and same-text deduplication; only a damaged block is re-embedded', async t => {
  const {db, owner, open, load, calls, readRecords, now, path} = fixture(t);
  load([{id: 's1', text: prefix+'木槿'}, {id: 's2', text: prefix+'白蜡'},
    {id: 's3', text: '同一段中文'}, {id: 's4', text: '同一段中文'},
    {id: 's5', text: '待确认内容', status: 'candidate'}, {id: 's6', text: '身份不上传', kind: 'identity'},
    {id: 's7', text: '过期内容', expiresAt: now()-1}]);
  const cloud = open();
  const {coverage} = cloud.configure(enabled);
  assert.deepEqual([coverage.eligible, coverage.excluded, coverage.parts, coverage.missing], [4, 3, 6, 4]);
  assert.equal((await cloud.sync()).added, 4);
  assert.deepEqual(calls, [[prefix, '木槿', '白蜡', '同一段中文']]);
  const [hit] = await cloud.search('木槿');
  assert.equal(hit.part, 1);
  assert.equal(semanticExcerpt(owner.current(hit.id).text, hit, 230), '…木槿');
  assert.equal(semanticExcerpt('这一句确定。下一句不能只读一半。', {part: 0}, 10), '这一句确定。');
  assert.equal(db.prepare('SELECT count(*) n FROM vector_sources').get().n, 6);
  db.exec('UPDATE vectors SET data=zeroblob(8) WHERE fingerprint=(SELECT fingerprint FROM vector_sources WHERE part=1 LIMIT 1)');
  const bad = auditCloudIndex(db, scope, readRecords(), now());
  assert.equal(bad.coverage.invalid, 1);
  assert.equal(bad.indexed, 3);
  assert.equal(cloud.status().due, true);
  assert.equal((await cloud.sync()).added, 1);
  assert.equal(calls.at(-1).length, 1);
  assert.ok(['木槿', '白蜡'].includes(calls.at(-1)[0]));
  assert.equal(cloud.status().coverage.invalid, 0);
  assert.equal((await cloud.sync()).added, 0);
  assert.doesNotMatch(JSON.stringify(bad), /木槿|示例|mem-|native-desktop|127\.0\.0|同一段/u);
  assert.doesNotMatch(readFileSync(path).toString('utf8'), /木槿|示例|mem-|native-desktop|同一段/u);
});

test('a scoped lexical note keeps the exact prefix used by host reply attribution', () => {
  const text = '墨蓝色蔷薇折扇。'+'去年暮春我们在湖边买下它。'.repeat(25);
  const [note] = appendRecallItems([], [{id: 'local-note', kind: 'history', text}], {mode: 'ambient'});
  assert.equal(note.value.记忆, [...text].slice(0, 230).join(''));
});

test('retired sources, stale version, dangling reference, moved location, orphan, disabled retry stay distinct', async t => {
  const {db, open, load, calls, readRecords, owner} = fixture(t);
  const initial = load([{id: '1', text: '撤回这一段'}, {id: '2', text: '共用同文'}]);
  load([{id: '3', text: '共用同文'}, {id: '4', text: '保留记录'}]);
  const cloud = open();
  cloud.configure(enabled);
  await cloud.sync();
  const active = owner.records().find(x => x.externalId === '4');
  owner.retire(active.id); owner.restore(active.id);
  assert.equal(cloud.status().coverage.staleVersion, 1);
  assert.equal((await cloud.sync()).added, 0);
  assert.equal(cloud.status().coverage.staleVersion, 0);
  owner.withdraw(initial.batchId);
  const lost = cloud.status().coverage;
  assert.equal(lost.withdrawn, 2);
  assert.equal(lost.eligible, 2);
  assert.equal((await cloud.sync()).added, 0);
  assert.equal(cloud.status().coverage.withdrawn, 0);
  db.exec("UPDATE vector_sources SET locator='moved'; INSERT INTO vectors(scope,fingerprint,data) SELECT scope,'unclaimed',data FROM vectors LIMIT 1");
  const changed = cloud.status().coverage;
  assert.equal(changed.sourceChanged, 2);
  assert.equal(changed.orphan, 1);
  assert.equal((await cloud.sync()).added, 0);
  assert.equal(calls.length, 1);
  db.exec('DELETE FROM vectors WHERE fingerprint=(SELECT fingerprint FROM vector_sources LIMIT 1)');
  assert.equal(cloud.status().coverage.dangling, 1);
  assert.equal(cloud.status().coverage.missing, 1);
  assert.equal((await cloud.sync()).added, 1);
  assert.equal(calls.length, 2);
  const other = open({scope: 'another', readRecords: () => [{text: '不同范围', id: 'other'}]});
  other.configure(enabled);
  assert.equal(other.status().coverage.orphan, 0);
  assert.equal(other.status().coverage.missing, 1);
  await other.sync();
  const raw = readRecords();
  const broken = open({readRecords: () => raw.map(row => row.id === active.id ? {...row, version: null} : row)});
  assert.equal(broken.status().coverage.unlocated, 1);
  cloud.revoke();
  assert.equal(db.prepare('SELECT count(*) n FROM vector_sources').get().n, 1);
  assert.equal(other.status().indexed, 1);
});

test('older installations keep their source limit and paid vector, rebuild only missing source links offline', async t => {
  const {db, open, load, calls, readRecords, now} = fixture(t);
  load([{id: 'old', text: prefix+'木槿'}]);
  const old = open();
  old.configure({...enabled, fullChunks: false});
  await old.sync(); old.close();
  db.exec("DROP TABLE vector_sources; UPDATE settings SET cfg=json_remove(cfg,'$.fullChunks')");
  const audit = auditCloudIndex(db, scope, readRecords(), now());
  assert.equal(audit.coverage.limited, 1);
  assert.equal(audit.coverage.unbound, 1);
  assert.equal(audit.indexed, 1);
  const upgrade = open();
  assert.equal((await upgrade.sync()).added, 0);
  assert.equal(upgrade.status().coverage.unbound, 0);
  assert.equal(calls.length, 1);
  upgrade.configure({fullChunks: true});
  assert.equal((await upgrade.sync()).added, 1);
  assert.deepEqual(calls, [[prefix], ['木槿']]);
});

test('reserved, uncertain and missing are exclusive across requests, restarts and manual repair', async t => {
  const {open, load, advance, send, calls} = fixture(t);
  load([{id: 'a', text: '正在等第一批结果'}]);
  const gate = Promise.withResolvers();
  const slow = open({fetchImpl: async(...args) => {await gate.promise; return send(...args);}});
  slow.configure(enabled);
  const inflight = slow.sync();
  try {
    load([{id: 'b', text: '后来才新增的记忆'}]);
    const queued = slow.status().coverage;
    assert.deepEqual([queued.pending, queued.uncertain, queued.missing], [1, 0, 1]);
    advance(36000);
    const restarted = open();
    const old = restarted.status().coverage;
    assert.deepEqual([old.pending, old.uncertain, old.missing], [0, 1, 1]);
    assert.equal((await restarted.sync()).added, 1);
    assert.deepEqual(calls, [['后来才新增的记忆']]);
  } finally {gate.resolve(); await inflight;}
  assert.equal(slow.status().indexed, 2);
});
