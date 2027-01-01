import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';

// 仅用虚构标记模拟敏感内容，其余缺失的宿主能力不应被调用。
const ports = new Map([
  ['../memory/core/select.mjs', 'export const UNSAFE_TEXT_RE=/合成敏感标记/u'],
  ['../migration/format.mjs', 'export {unused as digest,unused as folded,unused as normalize,unused as readSelection}'],
  ['../migration/recall.mjs', 'export {unused as choose}'],
  ['./settings.mjs', 'export {unused as isPrivateWebId}'],
]);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (!ports.has(name))return next(name, context);
    const source = 'function unused(){throw Error("unexpected integration call")}'+ports.get(name);
    return {shortCircuit: true, url: 'data:text/javascript,'+encodeURIComponent(source)};
  },
});
const {memoryId, storedParents, prepareArbiterStore} = await import('./arbiter-schema.mjs');
const {createArbiterViews} = await import('./arbiter-views.mjs');
const {createArbiterOps} = await import('./arbiter-ops.mjs');
hooks.deregister();

const candidate = 'mem-'+'a'.repeat(40), first = 'mem-'+'b'.repeat(40), second = 'mem-'+'c'.repeat(40);
function imports(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE qx_batches(owner,batchId,origin,withdrawnAt);
    INSERT INTO qx_batches VALUES('demo','batch','import',NULL);
    CREATE TABLE qx_memories(owner,id,batchId,kind,text,status,observedAt,expiresAt,createdAt,
      source,sourceId,externalId,evidence,file,line,supersedes,PRIMARY KEY(owner,id));
    CREATE TABLE qx_memory_changes(seq INTEGER PRIMARY KEY,owner,id,action,at,successor);
  `);
  const run = fn => fn(), store = prepareArbiterStore({db, tx: run});
  function add(id, externalId, status, raw = '[]') {
    store.sql(`INSERT INTO qx_memories VALUES('demo',?,'batch','preference','合成样本',?,1,NULL,1,
      '合成','file-id',?,'owner-statement','demo',1,?)`).run(id, status, externalId, raw);
    store.sql("INSERT INTO qx_memory_changes VALUES(NULL,'demo',?,'created',1,NULL)").run(id);
  }
  // 只验证仲裁器能否将人工决策交给宿主，不模拟宿主落库。
  const calls = [];
  const api = {review: (...args) => calls.push(args), status: () => ({
    candidates: store.sql("SELECT id,supersedes FROM qx_memories WHERE status='candidate'").all(),
  })};
  const ctx = {db, owner: 'demo', now: () => 2, tx: run, read: run, api, ...store};
  const views = createArbiterViews(ctx);
  return {add, ...views.publicApi, review: createArbiterOps(ctx, views).publicApi.review, calls};
}

test('只有外部编号的导入候选可审核，同号记录无论唯一或歧义都不自动成为父项', t => {
  const f = imports(t), broken = 'mem-'+'d'.repeat(40);
  f.add(candidate, 'revision', 'candidate', '["choice"]');
  f.add(broken, 'broken', 'candidate', '[42,{}]');
  assert.deepEqual(f.status().candidates.map(row => row.id), [candidate]);
  assert.equal(f.status().counts.candidate, 1);
  assert.equal(f.history(broken), null);
  assert.throws(() => f.review(broken, true), /损坏/);
  assert.deepEqual(f.records(), []);
  for (const id of [first, second]) {
    f.add(id, 'choice', 'current');
    assert.deepEqual(f.status().candidates[0].supersedes, []);
    assert.deepEqual(f.history(candidate).predecessors, []);
    assert.equal(f.history('choice'), null);
  }
  f.review(candidate, true);
  assert.deepEqual(f.calls, [[candidate, true]]);
});

test('混合引用仅保留内部编号，父项仍须通过可见性检查', t => {
  const f = imports(t), raw = JSON.stringify(['选择/旧', second, 'choice', first]);
  f.add(first, 'original', 'current');
  f.add(second, 'choice', 'withdrawn');
  f.add(candidate, 'revision', 'candidate', raw);
  assert.deepEqual(storedParents(raw), [second, first]);
  assert.deepEqual(f.history(candidate).record.supersedes, [first]);
  assert.deepEqual(f.status().candidates[0].supersedes, [first]);
  f.add('mem-'+'d'.repeat(40), 'choice', 'current');
  assert.deepEqual(f.history(candidate).record.supersedes, [first]);
});

test('合法外部文本可独立成组，但不满足内部编号格式', () => {
  assert.equal(memoryId(first), true);
  assert.deepEqual(storedParents('[]'), []);
  assert.deepEqual(storedParents(JSON.stringify([first])), [first]);
  for (const id of ['choice', '偏好 甲/一:2', '17', 'a'.repeat(1024), 'mem-short', 'mem-'+'A'.repeat(40)]) {
    assert.equal(memoryId(id), false);
    assert.deepEqual(storedParents(JSON.stringify([id])), []);
  }
});

test('非数组、损坏 JSON 或任一非法元素均隔离整行', () => {
  for (const raw of [null, [], {}, '', '[', 'null', '{}', '"choice"', '[42,{}]'])
    assert.equal(storedParents(raw), null);
  for (const id of [null, 42, false, {}, [], '', ' ', ' choice', 'choice ', 'a'.repeat(1025), '合成敏感标记',
    'a\0b', 'a\tb', 'a\nb', 'a\u007fb', 'a\u0085b']) {
    assert.equal(storedParents(JSON.stringify([first, 'choice', id])), null);
  }
});

test('混合引用中的内部自环仍禁止审核', t => {
  const f = imports(t);
  f.add(candidate, 'revision', 'candidate', JSON.stringify(['choice', candidate]));
  assert.deepEqual(f.status().candidates, []);
  assert.throws(() => f.review(candidate, true), /损坏/);
  assert.deepEqual(f.calls, []);
});
