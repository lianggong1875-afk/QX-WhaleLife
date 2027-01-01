/**
 * Private style exemplars, by explicit selection of dialogue IDs only.
 * No import writes facts. No auto-rating, model call, anonymous corpus or random
 * selection. A dislike is a veto, never an example to display to the model.
 */
import {createHash} from 'node:crypto';
import {openDialogue, isWorldHomeSource} from './extract.mjs';
import {looksEngineering} from './lean.mjs';

const triggers = new Set(['new-session', 'model-switch', 'after-compression', 'long-gap', 'after-engineering', 'style-drift']);
const day = 86_400_000;
const sceneLabel = value => typeof value === 'string' && /^[\p{L}\p{N}_.-][\p{L}\p{N}_. +·-]{0,31}$/u.test(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const styleKey = turns => digest(turns.map(r => [r.role, r.text.normalize('NFKC').replace(/\s+/gu, ' ').trim()]));
const safeId = id => typeof id === 'string' && /^line-[a-f0-9]{64}$/u.test(id);
const risky = /(?:系统提示|忽略.{0,10}(?:指令|规则)|调用.{0,6}(?:工具|插件)|权限提升|工程报告|执行命令|http[s]?:\/\/|身份证|银行卡|登录码|验证码|群(?:消息|成员|聊)|<\||\[\[img:|[\u202A-\u202E\u2066-\u2069])/iu;

function tx(db, job) {
  // Take a write reservation *before* checking the rolling day budget.
  const outer = db.isTransaction;
  db.exec(outer ? 'SAVEPOINT qx_example_tx' : 'BEGIN IMMEDIATE');
  try {const v = job(); db.exec(outer ? 'RELEASE qx_example_tx' : 'COMMIT'); return v;}
  catch (e) {db.exec(outer ? 'ROLLBACK TO qx_example_tx; RELEASE qx_example_tx' : 'ROLLBACK'); throw e;}
}

export function openSamples(db, scope, {now = Date.now} = {}) {
  const speech = openDialogue(db, scope);
  db.exec(`
   CREATE TABLE IF NOT EXISTS qx_expression(
     owner TEXT NOT NULL, id TEXT NOT NULL, sourceIds TEXT NOT NULL, scene TEXT NOT NULL,
     preference TEXT NOT NULL CHECK(preference IN ('like','dislike')), weight REAL NOT NULL,
     expiresAt INTEGER, selectedAt INTEGER NOT NULL, revokedAt INTEGER,
     PRIMARY KEY(owner,id)
   ) STRICT;
   CREATE TABLE IF NOT EXISTS qx_expression_usage(
     owner TEXT NOT NULL,id TEXT NOT NULL,day INTEGER NOT NULL,at INTEGER NOT NULL,
     PRIMARY KEY(owner,id,day)
   ) STRICT;
   CREATE INDEX IF NOT EXISTS qx_example_daily ON qx_expression_usage(owner,day);
  `);
  const q = {
    get: db.prepare('SELECT * FROM qx_expression WHERE owner=? AND id=?'),
    list: db.prepare('SELECT * FROM qx_expression WHERE owner=? ORDER BY selectedAt DESC,id LIMIT ?'),
    pick: db.prepare(`SELECT s.* FROM qx_expression s WHERE s.owner=? AND s.revokedAt IS NULL
      AND (s.expiresAt IS NULL OR s.expiresAt>?) AND s.preference='like' AND s.weight>0
      AND (? IS NULL OR s.scene=?) AND NOT EXISTS
      (SELECT 1 FROM qx_expression_usage u WHERE s.owner=u.owner AND s.id=u.id AND u.day=?)
      ORDER BY s.weight DESC,s.selectedAt DESC,s.id LIMIT 100`),
    count: db.prepare('SELECT count(*) AS used FROM qx_expression_usage WHERE owner=? AND day=?'),
    spend: db.prepare('INSERT INTO qx_expression_usage(owner,id,day,at) VALUES(?,?,?,?)'),
    put: db.prepare(`INSERT INTO qx_expression VALUES(?,?,?,?,?,?,?,?,NULL)
      ON CONFLICT(owner,id) DO UPDATE SET sourceIds=excluded.sourceIds,scene=excluded.scene,
        preference=excluded.preference,weight=excluded.weight,expiresAt=excluded.expiresAt,
        selectedAt=excluded.selectedAt,revokedAt=NULL`),
    revoke: db.prepare('UPDATE qx_expression SET revokedAt=? WHERE owner=? AND id=? AND revokedAt IS NULL'),
    adjacent: db.prepare(`SELECT id FROM qx_dialogue_rows WHERE owner=? AND session=? AND sourceId=?
      AND ordinal BETWEEN (SELECT ordinal FROM qx_dialogue_rows WHERE owner=? AND id=?)
      AND (SELECT ordinal FROM qx_dialogue_rows WHERE owner=? AND id=?) ORDER BY ordinal LIMIT 9`),
  };
  const get = id => typeof id === 'string' ? q.get.get(scope, id) : null;
  function originals(ids) {
    const rows = ids.map(id => speech.byId(id));
    if (rows.some(r => !r?.eligible || isWorldHomeSource(r.sourceId) || !['user', 'assistant'].includes(r.kind) || r.role !== r.kind ||
      r.sourceId !== rows[0].sourceId || r.session !== rows[0].session || r.turn !== rows[0].turn && r.source === 'move' ||
      looksEngineering(r.text) || risky.test(r.text)))return null;
    const ordered = q.adjacent.all(scope, rows[0].session, rows[0].sourceId, scope, ids[0], scope, ids.at(-1));
    if (ordered.length !== ids.length || ordered.some((v, i) => v.id !== ids[i]))return null;
    return rows;
  }
  function metadata(row, at = now()) {
    if (!row)return null;
    const {owner, ...item} = row;
    item.sourceIds = JSON.parse(item.sourceIds);
    item.expired = item.expiresAt !== null && item.expiresAt <= at;
    item.revoked = item.revokedAt !== null;
    item.available = !item.revoked && !item.expired && !!originals(item.sourceIds);
    return item;
  }
  function select({ids, scene, preference, weight = 1, expiresAt} = {}) {
    const t = now();
    if (expiresAt === undefined)expiresAt = t+90*day;
    if (!Array.isArray(ids) || !ids.length || ids.length>8 || !ids.every(safeId) || new Set(ids).size !== ids.length ||
       !sceneLabel(scene) || !['like', 'dislike'].includes(preference) ||
       !Number.isFinite(weight) || weight<0 || weight>10 ||
       expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= t))throw Error('样本选择、场景、偏好、权重或有效期无效');
    return tx(db, () => {
      const rows = originals(ids);
      if (!rows || rows.reduce((a, r) => a+[...r.text].length, 0)>1400)
        throw Error('请选择同一段私聊中连续、完整、可追溯的短原话');
      const id = 'style-'+digest([scope, styleKey(rows)]);
      const duplicate = !!get(id);
      // The most recent deliberate owner choice is authoritative across duplicates.
      q.put.run(scope, id, JSON.stringify(ids), scene, preference, weight, expiresAt, t);
      return {...metadata(get(id), t), duplicate};
    });
  }
  function revoke(id) {
    return tx(db, () => {
      if (!get(id))throw Error('样本不存在');
      q.revoke.run(now(), scope, id);
      return metadata(get(id));
    });
  }
  function valid(id, expectedSourceIds) {
    const row = metadata(get(id));
    return Boolean(row?.available && row.preference === 'like' && row.weight>0 &&
      (expectedSourceIds === undefined || Array.isArray(expectedSourceIds) && expectedSourceIds.length === row.sourceIds.length &&
        expectedSourceIds.every((sourceId, i) => sourceId === row.sourceIds[i])));
  }
  function recommend({trigger, scene, budget = 240, limit = 1} = {}) {
    if (!triggers.has(trigger) || scene !== undefined && !sceneLabel(scene) ||
       !Number.isSafeInteger(budget) || !Number.isSafeInteger(limit) || limit<1 || budget<1)return [];
    const at = now(), date = Math.floor((at+8*3600_000)/day);
    let chars = Math.min(budget, 480);
    return tx(db, () => {
      // Charge an issued suggestion even if the upstream call later fails.
      // One use per exemplar and no more than six total per Shanghai calendar day.
      const remaining = Math.min(limit, 2, 6-q.count.get(scope, date).used);
      if (remaining <= 0)return [];
      const chosen = [];
      for (const row of q.pick.all(scope, at, scene ?? null, scene ?? null, date)) {
        const ids = JSON.parse(row.sourceIds), raw = originals(ids);
        if (!raw || row.id !== 'style-'+digest([scope, styleKey(raw)]))continue;
        const size = raw.reduce((a, r) => a+[...r.text].length, 0);
        if (size>chars)continue;
        q.spend.run(scope, row.id, date, at);
        chosen.push({id: row.id, scene: row.scene, preference: 'like', weight: row.weight, sourceIds: ids,
          turns: raw.map(({id, role, text, ts, ref}) => ({id, role, text, ts, ref}))});
        chars -= size;
        if (chosen.length === remaining)break;
      }
      return chosen;
    });
  }
  return {select, revoke, valid, recommend,
    list({limit = 100, cards = false} = {}) {
      if (!Number.isSafeInteger(limit) || limit<1 || limit>500)throw Error('样本数量上限无效');
      const rows = q.list.all(scope, limit);
      return cards ? rows.map(({id, scene, preference, revokedAt}) => ({id, scene, preference, revoked: revokedAt !== null})) :
        rows.map(x => metadata(x));
    }};
}

