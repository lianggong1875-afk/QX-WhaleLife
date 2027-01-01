/** 连续性模式、样本与缓存策略配置（qx_continuity_policy）的 SQLite 持久化及私聊会话标识校验；不管理记忆正文，依赖受管 qx-memory.sqlite。 */
import {DatabaseSync} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';

export const QX_OWNER = 'native-desktop-owner';
export const modes = Object.freeze(['native', 'third', 'first', 'quotes', 'guarded']);
export const isPrivateWebId = id => typeof id === 'string' && /^web_[a-f0-9]{32}$/u.test(id);

export function isUnboundSession(meta) {
  const bindings = meta?.channel_bindings;
  return !!meta && !meta.deleted && (bindings === undefined ||
    !!bindings && typeof bindings === 'object' && !Array.isArray(bindings) && !Object.keys(bindings).length);
}

export function openContinuitySettings(dataRoot) {
  const file = join(dataRoot, 'qx-memory.sqlite');
  const stat = lstatSync(file);
  // 打开策略表前拒绝符号链接与多重硬链接，防止读写数据目录外的任意 SQLite 文件。
  if (!stat.isFile() || stat.nlink !== 1 || stat.isSymbolicLink())throw Error('not a managed memory database');
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=1500;
      CREATE TABLE IF NOT EXISTS qx_continuity_policy(
        owner TEXT PRIMARY KEY, revision INTEGER NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('native','third','first','quotes','guarded')),
        samples INTEGER NOT NULL CHECK(samples IN (0,1)),
        cache INTEGER NOT NULL CHECK(cache IN (0,1)),
        lean INTEGER NOT NULL CHECK(lean IN (0,1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS qx_continuity_full_first(
        session TEXT PRIMARY KEY
      ) STRICT;`);
    const get = db.prepare('SELECT revision,mode,samples,cache,lean FROM qx_continuity_policy WHERE owner=?');
    const fullFirst = db.prepare('SELECT 1 FROM qx_continuity_full_first WHERE session=?');
    const chooseFirst = db.prepare('INSERT OR IGNORE INTO qx_continuity_full_first VALUES(?)');
    const chooseNative = db.prepare('DELETE FROM qx_continuity_full_first WHERE session=?');
    const change = db.prepare(`INSERT INTO qx_continuity_policy(owner,revision,mode,samples,cache,lean)
      VALUES(?,1,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET
      mode=excluded.mode,samples=excluded.samples,cache=excluded.cache,lean=excluded.lean,revision=revision+1 WHERE revision=?`);
    const read = () => {
      const row = get.get(QX_OWNER);
      return row ? {revision: row.revision, mode: row.mode, samples: row.samples === 1, cache: row.cache === 1, lean: row.lean === 1} :
        {revision: 0, mode: 'native', samples: false, cache: false, lean: false};
    };
    return {db, read,
      fullFirst: session => Boolean(fullFirst.get(session)),
      setFullFirst(session, enabled) {
        if (!isPrivateWebId(session) || typeof enabled !== 'boolean')throw Error('invalid full-history preference');
        (enabled ? chooseFirst : chooseNative).run(session);
        return enabled;
      },
      update(input) {
      if (!input || Object.getPrototypeOf(input) !== Object.prototype ||
        Object.keys(input).some(k => !['revision', 'mode', 'samples', 'cache', 'lean'].includes(k)) ||
        !Number.isSafeInteger(input.revision) || input.revision<0 || !modes.includes(input.mode) ||
        typeof input.samples !== 'boolean' || typeof input.cache !== 'boolean' || typeof input.lean !== 'boolean')throw Error('invalid policy');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (read().revision !== input.revision)throw Error('policy changed');
        change.run(QX_OWNER, input.mode, Number(input.samples), Number(input.cache), Number(input.lean), input.revision);
        const row = read();
        db.exec('COMMIT');
        return row;
      } catch (error) {db.exec('ROLLBACK'); throw error;}
    }, close: () => db.close()};
  } catch (error) {db.close(); throw error;}
}
