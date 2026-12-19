// Disposable semantic index. Authoritative memory and scope decisions stay in
// the private ledger. No transcript, source path, or provider response is stored.
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { transaction } from '../assets/private-store.mjs';
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { vectorCosine } from './hybrid/providers.mjs';
import { matchesClaim } from '../migration/recall.mjs';
import {
  CLOUD_DEFAULTS, CLOUD_APP_ID, digest, integer, day, unsafeText,
  embeddingPayload, embeddings, vectorBytes, catalogue, compareIndex,
  auditCloudIndex, semanticExcerpt, recallValue, appendRecallItems,
} from './cloud-format.mjs';

export { CLOUD_DEFAULTS, auditCloudIndex, semanticExcerpt, recallValue, appendRecallItems };
const appId = CLOUD_APP_ID;
const errors = Object.freeze({
  limit: '今天的语义请求额度已用完，暂用本地检索。',
  unavailable: '服务无响应或返回格式不符，暂用本地检索。',
  uncertain: '部分向量请求结果不明，手动重试可能重复计费。',
  denied: '语义服务已暂停，本地记忆仍然有效。',
  credentials: '无法在当前系统账户下读取密钥，请重新配置。',
  rerank: '重排未及时完成，只保留高相似度结果。',
  rejected: '服务拒绝了请求，请检查地址、密钥、模型和额度。',
});
const errorCode = error => Object.hasOwn(errors, error?.message) ? error.message : 'unavailable';

function validated(input, previous, hasOldSecret) {
  const cfg = {};
  for (const key of Object.keys(CLOUD_DEFAULTS)) cfg[key] = input[key] ?? previous[key];
  cfg.fullChunks = cfg.fullChunks === true;
  if (![cfg.enabled, cfg.rerank, cfg.autoSync].every(value => typeof value === 'boolean') ||
      !integer(cfg.syncMinutes, 1, 10080) || !integer(cfg.dimensions, 1, 8192) ||
      !integer(cfg.dailyLimit, 0, 100000) ||
      ![cfg.embeddingModel, cfg.rerankModel].every(value =>
        typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9/:._-]{0,159}$/u.test(value))) {
    throw Error('请检查模型名称、向量维度、同步间隔和每日预算。');
  }
  let url;
  try {
    if (typeof cfg.baseUrl !== 'string' || cfg.baseUrl.length > 1024 || /[\s\\?#]/u.test(cfg.baseUrl)) {
      throw Error();
    }
    url = new URL(cfg.baseUrl);
    if (url.username || url.password || !/^[A-Za-z0-9/._~-]*$/u.test(url.pathname) ||
        (url.protocol !== 'https:' &&
         !(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port))) {
      throw Error();
    }
  } catch {
    throw Error('请填写 HTTPS 服务地址或本机环回地址，不要在网址中填写凭据。');
  }
  cfg.baseUrl = url.href.replace(/\/+$/u, '');
  if (input.apiKey != null && typeof input.apiKey !== 'string') throw Error('密钥格式无效。');
  const supplied = input.apiKey?.trim() || '';
  const keep = !supplied && hasOldSecret && previous.baseUrl === cfg.baseUrl;
  if ((supplied && !/^[!-~]{1,2048}$/u.test(supplied)) ||
      (cfg.enabled && url.protocol === 'https:' && !keep && !supplied) ||
      (hasOldSecret && previous.baseUrl !== cfg.baseUrl && !supplied)) {
    throw Error('新服务需要单独填写密钥，旧密钥不会转发。');
  }
  if (/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{8,}/u.test(
    [cfg.baseUrl, cfg.embeddingModel, cfg.rerankModel].join(' '),
  )) {
    throw Error('请只在密钥栏填写凭据。');
  }
  return { cfg, supplied, keep };
}

// DPAPI CurrentUser. Secret bytes are piped, never placed in arguments, env,
// exception text, or a temporary file. Other OSes rely on file mode 0600.
function credential(bytes, encode) {
  if (!bytes?.length || process.platform !== 'win32') return Buffer.from(bytes || []);
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    '$a=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
    '$b=[Security.Cryptography.ProtectedData]::' + (encode ? 'Protect' : 'Unprotect') +
    '($a,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
    '[Console]::Out.Write([Convert]::ToBase64String($b))';
  const exe = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
  );
  const child = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: Buffer.from(bytes).toString('base64'),
    windowsHide: true,
    timeout: 10000,
    maxBuffer: 32768,
  });
  if (child.status !== 0 || !child.stdout?.length) throw Error('credentials');
  const result = Buffer.from(child.stdout.toString('ascii').trim(), 'base64');
  if (!result.length) throw Error('credentials');
  return result;
}

function database(dir) {
  if (!isAbsolute(dir)) throw Error('private-directory-required');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'qx-semantic.sqlite');
  if (!lstatSync(dir).isDirectory()) throw Error('private-directory-required');
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || (process.platform !== 'win32' && (info.mode & 0o077))) {
    throw Error('unsafe-semantic-file');
  }
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const extra = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (extra && (!extra.isFile() || extra.nlink !== 1)) throw Error('unsafe-semantic-journal');
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=2500; PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
    const id = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (id === appId ? version !== 1 : id || version || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      throw Error('unknown-semantic-file');
    }
    db.exec(`PRAGMA application_id=${appId}; PRAGMA user_version=1;
      CREATE TABLE IF NOT EXISTS settings (
        scope TEXT PRIMARY KEY, generation TEXT NOT NULL, cfg TEXT NOT NULL, secret BLOB NOT NULL,
        synced INTEGER, lastError TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS attempts (
        scope TEXT NOT NULL, day INTEGER NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(scope,day)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS vectors (
        scope TEXT NOT NULL, fingerprint TEXT NOT NULL, data BLOB,
        pendingSince INTEGER, ticket TEXT,
        PRIMARY KEY(scope,fingerprint)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS vector_sources (
        scope TEXT NOT NULL, source TEXT NOT NULL, part INTEGER NOT NULL,
        version INTEGER NOT NULL, locator TEXT NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(scope,source,part)
      ) STRICT, WITHOUT ROWID;
      COMMIT`);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

async function jsonResponse(res) {
  const max = 3 * 1024 * 1024;
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > max ||
      !res.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await res.body?.cancel();
    throw Error(res.status >= 400 && res.status < 500 ? 'rejected' : 'unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw Error('unavailable');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const sameSource = (a, b) => a?.id === b.id && a.version === b.version && a.part === b.part;

function prepareCloudStatements(db) {
  return {
    configRow: db.prepare('SELECT * FROM settings WHERE scope=?'),
    running: db.prepare('SELECT generation FROM settings WHERE scope=?'),
    used: db.prepare('SELECT count FROM attempts WHERE scope=? AND day=?'),
    bindSource: db.prepare('INSERT OR REPLACE INTO vector_sources VALUES(?,?,?,?,?,?)'),
    unlink: db.prepare('DELETE FROM vector_sources WHERE scope=? AND source=? AND part=?'),
    retryable: db.prepare(
      'SELECT fingerprint FROM vectors WHERE scope=? AND data IS NULL AND (pendingSince IS NULL OR pendingSince<?)',
    ),
    hasVectors: db.prepare('SELECT fingerprint FROM vectors WHERE scope=? AND data IS NOT NULL'),
    prune: db.prepare('DELETE FROM vectors WHERE scope=? AND fingerprint=?'),
    claim: db.prepare(
      'INSERT OR IGNORE INTO vectors(scope,fingerprint,pendingSince,ticket) VALUES(?,?,?,?)',
    ),
    store: db.prepare(
      'UPDATE vectors SET data=?,pendingSince=NULL,ticket=NULL WHERE scope=? AND fingerprint=? AND ticket=?',
    ),
    fail: db.prepare('UPDATE vectors SET pendingSince=0 WHERE scope=? AND ticket=?'),
    spend: db.prepare('INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(scope,day) DO UPDATE SET count=count+1'),
    update: db.prepare(
      'UPDATE settings SET lastError=?,synced=COALESCE(?,synced) WHERE scope=? AND generation=?',
    ),
    vectors: db.prepare('SELECT fingerprint,data FROM vectors WHERE scope=? AND data IS NOT NULL'),
    writeSettings: db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?,?,NULL,NULL)'),
    clearVectors: db.prepare('DELETE FROM vectors WHERE scope=?'),
    clearSources: db.prepare('DELETE FROM vector_sources WHERE scope=?'),
    pruneAttempts: db.prepare('DELETE FROM attempts WHERE scope=? AND day<?'),
    removeTicket: db.prepare('DELETE FROM vectors WHERE scope=? AND fingerprint=? AND ticket=?'),
    removeSources: db.prepare('DELETE FROM vector_sources WHERE scope=? AND fingerprint=?'),
  };
}

function createCloudContext({ dir, scope, readRecords, allow, now, fetchImpl, timeoutMs }) {
  const sid = digest(scope);
  const db = database(dir);
  return {
    sid,
    db,
    scope,
    readRecords,
    allow,
    now,
    fetchImpl,
    timeoutMs,
    statements: prepareCloudStatements(db),
    tx: fn => transaction(db, fn),
    controller: new AbortController(),
    closed: false,
    keyCache: undefined,
    job: undefined,
    lookups: new Map(),
  };
}

function cloudConfig(context) {
  const row = context.statements.configRow.get(context.sid);
  return row ? { ...row, cfg: JSON.parse(row.cfg) } : { cfg: CLOUD_DEFAULTS };
}

function cloudEnabled(context, auto = false) {
  if (context.closed) return false;
  const { cfg } = cloudConfig(context);
  return cfg.enabled && (!auto || cfg.autoSync) && context.allow(context.scope) === true;
}

function cloudCurrent(context, currentConfig) {
  return !context.closed && currentConfig.cfg.enabled &&
    context.statements.running.get(context.sid)?.generation === currentConfig.generation &&
    context.allow(context.scope) === true;
}

function cloudRotate(context) {
  context.keyCache = null;
  const old = context.controller;
  context.controller = new AbortController();
  context.lookups.clear();
  context.job = null;
  old.abort();
}

function cloudWrite(context, cfg, secret, previous, clear, knownKey) {
  const generation = randomUUID();
  const { statements } = context;
  context.tx(() => {
    if (statements.running.get(context.sid)?.generation !== previous.generation) {
      throw Error('配置已更改，请刷新。');
    }
    statements.writeSettings.run(context.sid, generation, JSON.stringify(cfg), secret);
    if (clear) {
      statements.clearVectors.run(context.sid);
      statements.clearSources.run(context.sid);
    }
  });
  cloudRotate(context);
  if (cfg.enabled && knownKey) context.keyCache = { generation, key: knownKey };
  return cloudStatus(context);
}

function cloudConfigure(context, input) {
  const previous = cloudConfig(context);
  const { cfg, supplied, keep } = validated(input, previous.cfg, previous.secret?.length);
  const cachedKey = keep && context.keyCache?.generation === previous.generation ? context.keyCache.key : null;
  const knownKey = supplied || cachedKey;
  if (knownKey?.length >= 8 && JSON.stringify(cfg).includes(JSON.stringify(knownKey).slice(1, -1))) {
    throw Error('请只在密钥栏填写凭据。');
  }
  const secret = keep ? previous.secret : credential(Buffer.from(supplied), true);
  const clear = ['baseUrl', 'embeddingModel', 'dimensions'].some(key => cfg[key] !== previous.cfg[key]);
  return cloudWrite(context, cfg, secret, previous, clear, knownKey);
}

function cloudRevoke(context) {
  const previous = cloudConfig(context);
  return cloudWrite(context, { ...previous.cfg, enabled: false }, Buffer.alloc(0), previous, true);
}

function cloudRecords(context, currentConfig, criteria) {
  const selected = criteria ?
    context.readRecords().filter(row => row && matchesClaim(row, criteria)) :
    context.readRecords();
  return catalogue(context.scope, currentConfig.cfg, selected, context.now()).blocks;
}

function cloudStatus(context, { verify = true } = {}) {
  const loaded = cloudConfig(context);
  const time = context.now();
  const { statements } = context;
  const snapshot = catalogue(context.scope, loaded.cfg, context.readRecords(), time);
  const diff = compareIndex(context.db, snapshot, loaded.cfg, time, { verify });
  const usedToday = statements.used.get(context.sid, day(time))?.count ?? 0;
  const changed = diff.summary.coverage.missing || diff.prune.size ||
    diff.link.length || diff.unlink.length;
  let next = null;
  if (loaded.cfg.enabled && loaded.cfg.autoSync) {
    if (!loaded.synced || (changed && !loaded.lastError)) next = 0;
    else next = loaded.synced + loaded.cfg.syncMinutes * 60000;
  }
  return {
    ...loaded.cfg,
    revision: loaded.generation ?? 0,
    hasKey: !!loaded.secret?.length,
    usedToday,
    ...diff.summary,
    lastErrorCode: loaded.lastError ?? null,
    lastSyncAt: loaded.synced ?? null,
    nextSyncAt: next,
    due: next !== null && next <= time && usedToday < loaded.cfg.dailyLimit &&
      cloudCurrent(context, loaded),
    lastError: errors[loaded.lastError] ?? (diff.summary.uncertain ? errors.uncertain : null),
  };
}

function cloudAuth(context, currentConfig) {
  if (!currentConfig.secret?.length) return {};
  if (context.keyCache?.generation !== currentConfig.generation) {
    context.keyCache = {
      generation: currentConfig.generation,
      key: credential(currentConfig.secret, false).toString('utf8'),
    };
  }
  if (!/^[!-~]{1,2048}$/u.test(context.keyCache.key)) throw Error('credentials');
  return { Authorization: 'Bearer ' + context.keyCache.key };
}

async function cloudRequest(context, currentConfig, endpoint, payload, signal, prepare = () => true) {
  signal.throwIfAborted();
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...cloudAuth(context, currentConfig),
  };
  const body = JSON.stringify(payload);
  if (context.keyCache?.generation === currentConfig.generation &&
      context.keyCache.key.length >= 8 &&
      body.includes(JSON.stringify(context.keyCache.key).slice(1, -1))) {
    throw Error('denied');
  }
  const { statements } = context;
  const reserved = context.tx(() => {
    if (!cloudCurrent(context, currentConfig)) throw Error('denied');
    const today = day(context.now());
    if ((statements.used.get(context.sid, today)?.count ?? 0) >= currentConfig.cfg.dailyLimit) {
      throw Error('limit');
    }
    if (!prepare()) return false;
    statements.spend.run(context.sid, today);
    statements.pruneAttempts.run(context.sid, today - 30);
    return true;
  });
  if (!reserved) return null;
  const res = await context.fetchImpl(currentConfig.cfg.baseUrl + '/' + endpoint, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(context.timeoutMs)]),
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  });
  const result = await jsonResponse(res);
  signal.throwIfAborted();
  if (!cloudCurrent(context, currentConfig)) throw Error('denied');
  return result;
}

function cloudRememberError(context, currentConfig, error, syncTime = null) {
  if (context.closed) return;
  context.statements.update.run(error, syncTime, context.sid, currentConfig.generation);
}

function cloudBind(context, { source, part, version, locator, fingerprint }) {
  context.statements.bindSource.run(context.sid, source, part, version, locator, fingerprint);
}

async function cloudIndex(context, currentConfig, signal, manual) {
  if (!cloudCurrent(context, currentConfig)) return { indexed: 0, remaining: 0, disabled: true };
  let added = 0;
  let problem = null;
  const { statements } = context;
  try {
    // One claim per content digest, persisted BEFORE provider I/O. An
    // interrupted batch is not silently paid for twice on the next wake.
    const snapshot = catalogue(context.scope, currentConfig.cfg, context.readRecords(), context.now());
    const queue = context.tx(() => {
      if (!cloudCurrent(context, currentConfig)) throw Error('denied');
      const diff = compareIndex(context.db, snapshot, currentConfig.cfg, context.now());
      for (const { source, part } of diff.unlink) statements.unlink.run(context.sid, source, part);
      for (const key of diff.prune) statements.prune.run(context.sid, key);
      for (const ref of diff.link) cloudBind(context, ref);
      if (manual && diff.summary.uncertain) {
        for (const { fingerprint } of statements.retryable.all(context.sid, context.now() - 35000)) {
          statements.prune.run(context.sid, fingerprint);
          diff.known.delete(fingerprint);
        }
      }
      return [...snapshot.blocks.values()].filter(row => !diff.known.has(row.fingerprint));
    });
    while (queue.length) {
      signal.throwIfAborted();
      if (!cloudCurrent(context, currentConfig)) throw Error('denied');
      const fresh = cloudRecords(context, currentConfig);
      const batch = [];
      let chars = 0;
      while (queue.length && batch.length < 8 && chars + queue[0].text.length <= 16000) {
        const row = queue.shift();
        const currentBlock = fresh.get(row.fingerprint);
        if (currentBlock) {
          batch.push(currentBlock);
          chars += currentBlock.text.length;
        }
      }
      if (!batch.length) continue;
      const ticket = randomUUID();
      try {
        const response = await cloudRequest(
          context,
          currentConfig,
          'embeddings',
          embeddingPayload(currentConfig.cfg, batch.map(row => row.text)),
          signal,
          () => {
            for (const row of batch) {
              if (!statements.claim.run(context.sid, row.fingerprint, context.now(), ticket).changes) {
                throw Error('denied');
              }
              row.refs.forEach(ref => cloudBind(context, ref));
            }
            return true;
          },
        );
        const values = embeddings(response, batch.length, currentConfig.cfg.dimensions);
        const live = cloudRecords(context, currentConfig);
        context.tx(() => {
          if (!cloudCurrent(context, currentConfig)) throw Error('denied');
          for (const [index, row] of batch.entries()) {
            if (!live.has(row.fingerprint)) {
              const removed = statements.removeTicket.run(context.sid, row.fingerprint, ticket);
              if (removed.changes) statements.removeSources.run(context.sid, row.fingerprint);
            } else if (statements.store.run(
              vectorBytes(values[index]), context.sid, row.fingerprint, ticket,
            ).changes) {
              added++;
            }
          }
        });
      } catch (error) {
        if (!context.closed) statements.fail.run(context.sid, ticket);
        throw error;
      }
    }
  } catch (error) {
    problem = errorCode(error);
  }
  if (!cloudCurrent(context, currentConfig)) return { indexed: 0, remaining: 0, disabled: true };
  cloudRememberError(context, currentConfig, problem, context.now());
  const result = cloudStatus(context);
  return {
    indexed: result.indexed,
    added,
    remaining: result.remaining,
    uncertain: result.uncertain,
    lastError: result.lastError,
  };
}

function cloudSync(context, { signal, manual = false } = {}) {
  if (context.job) return context.job;
  const combined = AbortSignal.any([
    context.controller.signal,
    ...(signal ? [signal] : []),
  ]);
  const promise = cloudIndex(context, cloudConfig(context), combined, manual === true)
    .finally(() => {
      if (context.job === promise) context.job = null;
    });
  context.job = promise;
  return promise;
}

async function cloudRerank(context, currentConfig, ordered, text, signal, deadlineAt, report) {
  const documents = ordered.map(row => [...row.text].slice(0, 2000).join(''));
  // deadlineAt is the host's soft limit; the outer abort always wins.
  // Do not spend a second request when too little useful time remains.
  const available = Math.floor(Math.min(context.timeoutMs, deadlineAt - Date.now()));
  let result;
  let warning = null;
  if (available >= 55) {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(available)]);
    let onAbort;
    try {
      const abort = new Promise((_, reject) => {
        onAbort = () => reject(Error('unavailable'));
        if (stop.aborted) onAbort();
        else stop.addEventListener('abort', onAbort, { once: true });
      });
      result = await Promise.race([
        cloudRequest(context, currentConfig, 'rerank', {
          model: currentConfig.cfg.rerankModel,
          query: text,
          documents,
          return_documents: false,
          top_n: documents.length,
        }, stop),
        abort,
      ]);
    } catch (error) {
      // A revoked grant, caller cancellation or unavailable credential is
      // not a basis for a fallback. No model call is ever retried here.
      if (signal.aborted || !cloudCurrent(context, currentConfig) ||
          ['denied', 'credentials'].includes(error?.message)) {
        throw error;
      }
      warning = error?.message === 'limit' ? 'limit' : 'rerank';
      report.rerank = stop.aborted && stop.reason?.name === 'TimeoutError' ? 'timeout' : 'failed';
    } finally {
      stop.removeEventListener('abort', onAbort);
    }
  } else {
    warning = 'rerank';
    report.rerank = 'skipped';
  }
  if (warning) return { warning, ordered: ordered.filter(item => item.score >= 0.65) };
  if (!Array.isArray(result?.results) || !result.results.length ||
      result.results.length > documents.length) {
    throw Error('unavailable');
  }
  const seen = new Set();
  const reranked = result.results.map(({ index, relevance_score: score }) => {
    if (!integer(index, 0, documents.length - 1) || seen.has(index) || !Number.isFinite(score)) {
      throw Error('unavailable');
    }
    seen.add(index);
    return { ...ordered[index], score };
  }).filter(item => item.score >= 0.25)
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
  report.rerank = 'used';
  return { warning, ordered: reranked };
}

async function cloudLookup(context, currentConfig, text, signal, limit, deadlineAt, criteria, report = {}) {
  const { statements } = context;
  if (!cloudCurrent(context, currentConfig) ||
      (statements.used.get(context.sid, day(context.now()))?.count ?? 0) >= currentConfig.cfg.dailyLimit) {
    report.semantic = 'skipped';
    return [];
  }
  try {
    const before = cloudRecords(context, currentConfig, criteria);
    if (!before.size || !statements.hasVectors.all(context.sid)
      .some(vector => before.has(vector.fingerprint))) {
      report.semantic = 'skipped';
      return [];
    }
    report.semantic = 'attempted';
    const response = await cloudRequest(
      context,
      currentConfig,
      'embeddings',
      embeddingPayload(currentConfig.cfg, [text]),
      signal,
    );
    const [queryVector] = embeddings(response, 1, currentConfig.cfg.dimensions);
    report.semantic = 'used';
    const live = cloudRecords(context, currentConfig, criteria);
    const hits = [];
    for (const { fingerprint, data } of statements.vectors.iterate(context.sid)) {
      const row = live.get(fingerprint);
      if (!row || !sameSource(before.get(fingerprint), row)) continue;
      const score = vectorCosine(data, queryVector);
      if (score >= 0.40) hits.push({ ...row, score });
    }
    hits.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
    const seenIds = new Set();
    let ordered = hits.filter(hit => !seenIds.has(hit.id) && seenIds.add(hit.id)).slice(0, 8);
    let warning = null;
    if (currentConfig.cfg.rerank && ordered.length) {
      const reranked = await cloudRerank(
        context, currentConfig, ordered, text, signal, deadlineAt, report,
      );
      ordered = reranked.ordered;
      warning = reranked.warning;
    }
    signal.throwIfAborted();
    if (!cloudCurrent(context, currentConfig)) return [];
    const latest = cloudRecords(context, currentConfig, criteria);
    cloudRememberError(context, currentConfig, warning);
    return ordered
      .filter(item => sameSource(latest.get(item.fingerprint), item))
      .slice(0, limit)
      .map(({ id, score, part }) => part ? { id, score, part } : { id, score });
  } catch (error) {
    const code = errorCode(error);
    report.semantic = code === 'limit' || code === 'denied' ? 'skipped' : 'failed';
    cloudRememberError(context, currentConfig, code);
    return [];
  }
}

function cloudSearch(
  context,
  text,
  { signal, limit = 4, deadlineAt = Infinity, criteria = {}, report = {} } = {},
) {
  if (signal?.aborted ||
      !(deadlineAt === Infinity || (Number.isFinite(deadlineAt) && deadlineAt > Date.now())) ||
      typeof text !== 'string' || !text.trim() || text.length > 8000 ||
      unsafeText.test(text) || !integer(limit, 1, 8)) {
    report.semantic = 'skipped';
    return Promise.resolve([]);
  }
  const currentConfig = cloudConfig(context);
  const hash = digest(
    currentConfig.generation, text, limit,
    criteria.subject, criteria.world, criteria.certainty,
  );
  if (context.lookups.has(hash)) {
    return context.lookups.get(hash).promise.then(rows => {
      Object.assign(report, context.lookups.get(hash)?.report ?? {});
      return signal?.aborted || !cloudCurrent(context, currentConfig) ? [] : rows;
    });
  }
  const combined = AbortSignal.any([
    context.controller.signal,
    ...(signal ? [signal] : []),
  ]);
  const outcome = {};
  let entry;
  const promise = cloudLookup(
    context, currentConfig, text, combined, limit, deadlineAt, criteria, outcome,
  ).finally(() => {
    if (context.lookups.get(hash) === entry) context.lookups.delete(hash);
  });
  entry = { promise, report: outcome };
  context.lookups.set(hash, entry);
  return promise.then(rows => {
    Object.assign(report, outcome);
    return rows;
  });
}

function cloudClose(context) {
  if (context.closed) return;
  context.closed = true;
  cloudRotate(context);
  context.db.close();
}

function preloadCloudCredentials(context) {
  if (process.platform !== 'win32') return;
  // Never put the first Windows DPAPI process on the host's 500ms recall path.
  const loaded = cloudConfig(context);
  if (!loaded.cfg.enabled || !loaded.secret?.length) return;
  try {
    cloudAuth(context, loaded);
  } catch {
    cloudRememberError(context, loaded, 'credentials');
  }
}

/**
 * All inputs except configure() and search text come from the private host.
 * readRecords is a synchronous AUTHORITATIVE snapshot, NOT an upload array.
 * The host's one scheduler calls sync() when status().due or on new memories.
 */
export function openCloudMemory({
  dir, scope, readRecords, allow = () => true, now = Date.now,
  fetchImpl = globalThis.fetch, timeoutMs = 8000,
}) {
  if (typeof scope !== 'string' || !scope.trim() || typeof readRecords !== 'function' ||
      typeof allow !== 'function' || !integer(timeoutMs, 50, 30000)) {
    throw Error('invalid-semantic-binding');
  }
  const context = createCloudContext({
    dir, scope, readRecords, allow, now, fetchImpl, timeoutMs,
  });
  preloadCloudCredentials(context);
  return Object.freeze({
    enabled: auto => cloudEnabled(context, auto),
    status: options => cloudStatus(context, options),
    configure: input => cloudConfigure(context, input),
    revoke: () => cloudRevoke(context),
    sync: options => cloudSync(context, options),
    search: (text, options) => cloudSearch(context, text, options),
    close: () => cloudClose(context),
    revision: () => context.statements.running.get(context.sid)?.generation ?? 0,
  });
}
