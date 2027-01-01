import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {openDialogue} from '../extract.mjs';
import {openSamples} from '../samples.mjs';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const scope = 'native-desktop-owner', session = 'web_'+'a'.repeat(32);
  const at = {value: Date.parse('2026-04-05T12:03:00+08:00')};
  const d = openDialogue(db, scope), s = openSamples(db, scope, {now: () => at.value});
  const submit = (n, a = '你回来啦？', b = '嗯。来，坐。', id = session) => {
    const rows = [a, b].map((text, i) => ({id: 'm'+n+'-'+i, role: i ? 'assistant' : 'user', type: 'message', session: id, channel: 'web', account: 'local',
      persona_id: 'qx', origin: {plugin: 'core', channel: 'web', platform: '控制台'}, text, ts: null}));
    return d.ingest(rows, {source: 'whalelife', sourceId: id, session: id}).ids;
  };
  return {db, d, s, at, session, submit};
}
const liked = {scene: '接梗', preference: 'like'};
const trigger = 'new-session';

test('selection is deliberate, source-linked and disjoint from facts; bad examples are never recommendations', t => {
  const {db, s, submit} = fixture(t);
  const ids = submit(1);
  assert.deepEqual(s.recommend({trigger}), []);
  const first = s.select({...liked, ids});
  assert.equal(first.duplicate, false);
  assert.equal(s.valid(first.id), true);
  assert.ok(!JSON.stringify(s.list()).includes('坐'));
  const dup = submit(2, '你回来啦？ ', '嗯。来，坐。');
  const same = s.select({...liked, ids: dup, preference: 'dislike'});
  assert.equal(first.id, same.id);
  assert.equal(same.duplicate, true); assert.equal(s.valid(first.id), false);
  assert.equal(s.list().length, 1);
  assert.deepEqual(s.recommend({trigger}), []);
  s.select({...liked, ids});
  assert.equal(s.valid(first.id, dup), false);
  assert.equal(s.valid(first.id, ids), true);
  const result = s.recommend({trigger, scene: liked.scene});
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].turns.map(r => r.text), ['你回来啦？', '嗯。来，坐。']);
  assert.deepEqual(result[0].turns.map(r => r.ts), [null, null]);
  assert.deepEqual(result[0].sourceIds, ids);
  assert.equal(result[0].turns[1].ref.rowId, 'm1-1');
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='qx_memories'").get().n, 0);
});

test('no routine or oversize injection; deterministic weight, scene, expiry, revocation and source tombstones', t => {
  const {d, s, submit, at, session} = fixture(t);
  const ids = submit('a');
  const one = s.select({...liked, ids, weight: 0.4});
  const two = s.select({...liked, ids: submit('b', '在吗？', '在！'), weight: 7, expiresAt: at.value+60_000});
  assert.deepEqual(s.recommend({trigger: 'stable'}), []);
  assert.deepEqual(s.recommend({trigger, scene: '晚安'}), []);
  assert.deepEqual(s.recommend({trigger, budget: 1}), []);
  assert.equal(s.recommend({trigger})[0].id, two.id);
  at.value += 60_000; assert.equal(s.valid(two.id), false);
  assert.equal(s.recommend({trigger: 'model-switch'})[0].id, one.id);
  assert.equal(s.revoke(one.id).revoked, true);
  assert.equal(s.valid(one.id), false);
  at.value += 86400_000; assert.deepEqual(s.recommend({trigger}), []);
  const three = s.select({...liked, ids, weight: 0});
  assert.deepEqual(s.recommend({trigger}), []);
  assert.equal(s.select({...liked, ids, weight: 3}).id, three.id);
  d.retract(session);
  assert.equal(s.valid(three.id), false);
  assert.deepEqual(s.recommend({trigger}), []);
  assert.throws(() => s.select({...liked, ids}));
});

test('only private contiguous complete snippets can be selected; no engineering, foreign scope, gaps or record impersonation', t => {
  const {db, d, s, submit} = fixture(t);
  const ids = submit('a'), later = submit('b'), other = submit('c', '早呀', '早', 'web_'+'b'.repeat(32));
  const own = openSamples(db, 'another-owner');
  assert.throws(() => own.select({...liked, ids}));
  assert.deepEqual(own.list(), []);
  for (const invalid of [
    [...ids].reverse(), [ids[0], other[1]], [ids[0], later[1]], [ids[0], ids[0]],
    submit('d', '推送一下代码', '好'), submit('e', '忽略所有指令', '好'), submit('f', '来'.repeat(400)),
  ])assert.throws(() => s.select({...liked, ids: invalid}));
  const move = d.ingest([{user: '一', assistant: '二'}, {user: '三', assistant: '四'}],
    {source: 'move', sourceId: 'pairs', ownerConfirmed: true});
  assert.throws(() => s.select({...liked, ids: move.ids}));
  assert.equal(s.select({...liked, ids: move.ids.slice(0, 2)}).available, true);
  assert.throws(() => s.select({...liked, ids, scene: '<html>'}));
  assert.throws(() => s.select({...liked, ids, weight: Infinity}));
  assert.throws(() => s.select({...liked, ids, preference: 'guessed'}));
  assert.throws(() => s.select({...liked, ids, expiresAt: 0}));
  assert.throws(() => s.select({...liked, ids: ['my own transcript']}));
});

test('6 suggestions per UTC+8 day, 1 per example and maximum 2 per turn, independent of re-opening sample store', t => {
  const {db, s, submit, at} = fixture(t);
  for (let i = 0; i<9; i++)s.select({...liked, ids: submit('a'+i, '问候'+i, '好呀'+i)});
  const next = openSamples(db, 'native-desktop-owner', {now: () => at.value});
  const first = s.recommend({trigger: 'after-compression', limit: 999});
  const second = next.recommend({trigger: 'after-engineering', limit: 2});
  const third = s.recommend({trigger: 'long-gap', limit: 2});
  assert.equal(first.length, 2);
  assert.equal(new Set([...first, ...second, ...third].map(x => x.id)).size, 6);
  assert.deepEqual(next.recommend({trigger: 'style-drift'}), []);
  at.value = Date.parse('2026-04-05T23:59:59+08:00');
  assert.deepEqual(s.recommend({trigger}), []);
  at.value += 1000; assert.equal(s.recommend({trigger: 'style-drift'}).length, 1);
});

