/** 旧家（World）只读归档导入与“旧家原话”查询桥接；原始 World 数据库全程以只读方式打开，依赖 sqlite-snapshot.mjs、extract.mjs 与 quote.mjs。 */
// Explicit local selection only. The original World database stays read-only.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync, lstatSync} from 'node:fs';
import {basename, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {localDirectory, localFile, assertSeparate, sameFile, unchanged} from '../assets/sqlite-snapshot.mjs';
import {openDialogue, extractDialogue, isWorldHomeSource} from './extract.mjs';
import {parseQuoteAsk} from './quote.mjs';

export {isWorldHomeSource};

export function parseWorldHomeQuote(text) {
  const match = typeof text === 'string' && /^(?:旧家|旧世界|旧 World)\s*[：:]?\s*(.+)$/u.exec(text.trim());
  const quote = match && parseQuoteAsk(match[1]);
  return quote && !quote.engineering ? {...quote, kind: 'world-home-quote'} : null;
}

export function worldHomeAnswer(ask, {dialogue, quotes}) {
  const selections = dialogue.importedSources().filter(x => x.source === 'world' && isWorldHomeSource(x.sourceId));
  const hits = [];
  for (const {sourceId} of selections) {
    const source = {source: 'world', sourceId, channel: 'world-private'};
    for (const session of quotes.sessions(source)) {
      const answer = quotes.answer({...ask, ...source, session, engineering: false, budget: ask.id ? 64000 : 7500});
      if (answer.status !== 'not-found')hits.push(answer);
    }
  }
  return hits.length === 1 ? hits[0] : {status: 'not-found', results: [], text: hits.length ? '有多个旧家档案匹配，请在原话检索里选来源。' : '没在已接入的旧家私人档案中找到这句原话。'};
}

const key = /^[\p{L}\p{N}_][\p{L}\p{N}_.:@-]{0,191}$/u;

const present = path => Boolean(lstatSync(path, {throwIfNoEntry: false}));
export function importWorldHome({directory, dataRoot, db, scope, ownerConfirmed}) {
  if (ownerConfirmed !== true)throw Error('需要本人明确接入旧家的私人原话');
  const root = localDirectory(directory);
  if (dataRoot !== undefined)assertSeparate(root, localDirectory(dataRoot));
  const worldId = basename(root), lifeFile = join(root, 'life.json'), archiveFile = join(root, 'archive.sqlite');
  const lifeInfo = localFile(lifeFile), archiveInfo = localFile(archiveFile);
  if (!key.test(worldId) || lifeInfo.size>65536n || archiveInfo.size>268435456n)throw Error('旧 World 原档目录不适用');
  const {version, homeSessionId:session} = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(readFileSync(lifeFile)));
  if (version !== 1 || typeof session !== 'string' || !key.test(session))throw Error('旧 World 尚未配置可核对的家会话');
  const wal = archiveFile+'-wal', shm = archiveFile+'-shm', journal = archiveFile+'-journal';
  if (present(journal) || present(wal) !== present(shm))throw Error('旧 World 正在变更，无法一致读取');
  const log = present(wal) ? localFile(wal) : null, index = log ? localFile(shm) : null;
  if (log?.size>268435456n)throw Error('旧 World 日志过大，请关闭旧程序后重试');
  // 存在活动 WAL 时不能加 immutable=1，否则会漏读最新日志页；静态单文件则用 immutable 只读锁定。
  const uri = pathToFileURL(archiveFile).href+(log ? '?mode=ro' : '?mode=ro&immutable=1');
  const archive = new DatabaseSync(uri, {readOnly: true, allowExtension: false, timeout: 1000}), rows = [];
  try {
    archive.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN;');
    if (!archive.prepare('SELECT 1 FROM sourceAdmissions WHERE sessionId=?').get(session) ||
       archive.prepare('SELECT 1 FROM channelSessions WHERE sessionId=?').get(session))
      throw Error('未找到独立的本机家会话，或该会话被其他渠道绑定');
    let bytes = 0;
    for (const row of archive.prepare(`SELECT body FROM records
      WHERE json_extract(body,'$.worldId')=? AND json_extract(body,'$.sourceSessionId')=?
      ORDER BY sequence LIMIT 20001`).iterate(worldId, session)) {
      if (rows.length === 20000 || (bytes += Buffer.byteLength(row.body))>32*1024*1024)
        throw Error('旧家原话超过本机单次接入范围，未写入索引');
      rows.push(JSON.parse(row.body));
    }
    archive.exec('ROLLBACK;');
  } finally {archive.close();}
  if (!unchanged(lifeInfo, localFile(lifeFile)) || present(journal) ||
     (log ? !sameFile(log, localFile(wal)) || !sameFile(index, localFile(shm)) || !sameFile(archiveInfo, localFile(archiveFile)) :
       present(wal) || present(shm) || !unchanged(archiveInfo, localFile(archiveFile))))
    throw Error('旧 World 原档已变化，未写入索引');
  if (!rows.length)throw Error('指定 World 私人会话未找到');
  const sourceId = 'world-home-'+createHash('sha256').update(JSON.stringify([worldId, session])).digest('hex');
  const opts = {source: 'world', scope, sourceId, session, ownerConfirmed, purpose: 'life'};
  const projected = extractDialogue(rows, opts);
  if (!projected.some(row => row.eligible && row.role === 'user'))throw Error('指定会话没有可核对的私人原话');
  const result = openDialogue(db, scope).ingest(rows, opts);
  return {sourceId, read: rows.length, inserted: result.inserted, eligible: result.eligible};
}
