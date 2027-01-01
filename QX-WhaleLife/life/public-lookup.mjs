/** 仅由用户显式搜索框触发的 B 站公开信息查询与每日配额门禁；绝不消费聊天上下文、记忆或后台定时任务，依赖 services/tasks/bili.mjs。 */
import {createBiliReader} from '../services/tasks/bili.mjs';

// Local public lookup only. Source is always the user's explicit search field,
// never chat, memory, plugin output, credentials or scheduled background work.
const DAY = 86_400_000;
const day = ms => Math.floor((ms+8*3_600_000)/DAY);
const scope = 'native-desktop-owner';
const fail = reason => ({ok: false, reason});

export function openPublicLookup(db, {now = Date.now, transport = globalThis.fetch} = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS qx_public_bili_grant (
      owner TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      dailyLimit INTEGER NOT NULL CHECK(dailyLimit BETWEEN 1 AND 200),
      used INTEGER NOT NULL CHECK(used >= 0),
      usageDay INTEGER NOT NULL,
      revision INTEGER NOT NULL CHECK(revision >= 0)
    ) STRICT
  `);
  db.prepare('INSERT OR IGNORE INTO qx_public_bili_grant VALUES(?,0,20,0,?,0)').run(scope, day(now()));
  const select = db.prepare('SELECT * FROM qx_public_bili_grant WHERE owner=?');
  const update = db.prepare(`UPDATE qx_public_bili_grant SET enabled=?,dailyLimit=?,revision=revision+1
    WHERE owner=? AND revision=?`);
  // No clock rollback or grant edits can reset today's spent quota. Debit
  // atomically before network I/O; lost replies and provider errors still count.
  const debit = db.prepare(`UPDATE qx_public_bili_grant SET
    used=CASE WHEN usageDay<? THEN 1 ELSE used+1 END,usageDay=max(usageDay,?)
    WHERE owner=? AND revision=? AND (enabled=1 OR ?=1)
      AND (usageDay<? OR used<dailyLimit) RETURNING revision`);
  let generation = new AbortController(), closed = false;
  const active = () => {if (closed)throw Error('lookup-closed');};
  function status() {
    active();
    const row = select.get(scope);
    return {enabled: Boolean(row.enabled), dailyLimit: row.dailyLimit,
      usedToday: row.usageDay<day(now()) ? 0 : row.used, revision: row.revision};
  }
  function configure({enabled, dailyLimit, revision} = {}) {
    active();
    if (typeof enabled !== 'boolean' || !Number.isSafeInteger(dailyLimit) || dailyLimit<1 || dailyLimit>200 ||
      !Number.isSafeInteger(revision) || revision<0)throw Error('invalid-public-grant');
    if (!update.run(Number(enabled), dailyLimit, scope, revision).changes)throw Error('stale-public-grant');
    const old = generation;
    generation = new AbortController();
    old.abort();
    return status();
  }
  async function lookup({action, query, videoId, confirmPublic = false}, {signal} = {}) {
    active();
    if (action !== 'biliSearch' && action !== 'biliMetadata')throw Error('invalid-lookup-kind');
    const grant = status();
    if (!grant.enabled && confirmPublic !== true)return fail('not-authorized');
    const local = generation.signal;
    const combined = signal ? AbortSignal.any([signal, local]) : local;
    if (combined.aborted)return fail('cancelled');
    let denied;
    // BiliReader validates the user input before this transport wrapper runs.
    const reader = createBiliReader({enabled: true, transport: (url, options) => {
      const stamp = day(now());
      if (closed || combined.aborted || !debit.get(stamp, stamp, scope, grant.revision, Number(confirmPublic === true), stamp)) {
        denied = closed || combined.aborted || status().revision !== grant.revision ? 'revoked' : 'budget-exhausted';
        throw Error(denied);
      }
      return transport(url, options);
    }});
    const result = action === 'biliSearch' ? await reader.search(query, {signal: combined}) : await reader.metadata(videoId, {signal: combined});
    if (local.aborted || closed || status().revision !== grant.revision)return fail('revoked');
    return signal?.aborted ? fail('cancelled') : denied ? fail(denied) : result;
  }
  return Object.freeze({status, configure, lookup, close() {closed = true; generation.abort();}});
}
