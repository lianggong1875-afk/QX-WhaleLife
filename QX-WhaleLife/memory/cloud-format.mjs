/** 云端语义记忆的目录指纹构建、索引差异比对、片段摘录与敏感文本过滤纯函数；不发起网络请求或持库写锁，依赖 hybrid/providers.mjs。 */
// Pure catalogue, index-diff, excerpt, and recall-value formatting helpers for cloud semantic memory.
import {createHash, randomUUID} from 'node:crypto';
import {normalizeVector, vectorCosine} from './hybrid/providers.mjs';

export const CLOUD_DEFAULTS = Object.freeze({
  enabled: false, baseUrl: 'https://api.siliconflow.cn/v1',
  embeddingModel: 'Qwen/Qwen3-Embedding-8B', rerankModel: 'Qwen/Qwen3-Reranker-8B',
  dimensions: 4096, rerank: false, autoSync: true, syncMinutes: 30, dailyLimit: 100, fullChunks: true,
});
export const CLOUD_APP_ID = 0x51584353;
const BLOCK_SIZE = 4000;
export const digest = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const integer = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
export const day = time => Math.floor(time / 86400000);
export const unsafeText = /(?:https?:\/\/[^\s/:@]+:[^\s/]+@|(?:\b(?:authorization|api[-_ ]?key|access[-_ ]?token|password|cookie|secret|token)|密钥|密码|令牌)\s*["']?\s*[:：=]|\b(?:sk-|ghp_|github_pat_)[\w-]{10,}|\bbearer\s+\S{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/iu;

export function embeddingPayload(cfg, input) {
  const payload = {model: cfg.embeddingModel, input, encoding_format: 'float'};
  // SiliconFlow supports dimensions for Qwen3, not all OpenAI-like providers.
  if (/^Qwen\/Qwen3-Embedding-/u.test(cfg.embeddingModel)) payload.dimensions = cfg.dimensions;
  return payload;
}
export function embeddings(result, count, dimensions) {
  if (!Array.isArray(result?.data) || result.data.length !== count) throw Error('unavailable');
  const ordered = [];
  for (const {index, embedding} of result.data) {
    if (!integer(index, 0, count-1) || ordered[index]) throw Error('unavailable');
    ordered[index] = normalizeVector(embedding, dimensions);
  }
  return ordered;
}
export function vectorBytes(values) {
  const bytes = Buffer.alloc(values.length * 4);
  for (let i = 0; i<values.length; i++) bytes.writeFloatLE(values[i], i*4);
  return bytes;
}

// Keep the original digest for each embedding. Multiple source revisions or
// chunks may point to it; those references are not themselves evidence.
const refKey = (source, part) => source+':'+part;
export function catalogue(scope, cfg, rows, time) {
  const sid = digest(scope), blocks = new Map(), refs = new Map(), withdrawn = new Set(), retired = new Set();
  let eligible = 0, excluded = 0, limited = 0, unlocated = 0;
  for (const row of rows) {
    if (!row || row.scope !== undefined && row.scope !== scope || row.owner !== undefined && row.owner !== scope)continue;
    const source = digest(sid, row.id);
    const gone = row.withdrawn || row.withdrawnAt != null || row.tombstoned;
    if (gone)withdrawn.add(source);
    const version = row.version === undefined ? row.rev ?? 1 : row.version;
    const invalid = !Number.isSafeInteger(version) || version<1 || row.unlocated;
    if (invalid)unlocated++;
    const omit = gone || invalid || row.kind === 'identity' || row.supersededBy ||
      row.status !== undefined && row.status !== 'current' || row.observedAt>time ||
      row.expiresAt != null && !(Number.isFinite(row.expiresAt) ? row.expiresAt>time : Date.parse(row.expiresAt)>time) ||
      typeof row.id !== 'string' || !row.id || typeof row.text !== 'string' || !row.text.trim() || unsafeText.test(row.text);
    if (omit) {excluded++; if (!gone || !row.text)continue;}
    const chars = row.text.length>BLOCK_SIZE ? [...row.text] : null;
    const parts = chars ? Math.ceil(chars.length/BLOCK_SIZE) : 1;
    const locator = digest(row.batchId, row.sourceId, row.file, row.line);
    if (!omit) {eligible++; if (parts>1 && !cfg.fullChunks)limited++;}
    for (let part = 0; part<(cfg.fullChunks ? parts : 1); part++) {
      const text = chars ? chars.slice(part*BLOCK_SIZE, (part+1)*BLOCK_SIZE).join('') : row.text;
      if (!text.trim())continue;
      const fingerprint = digest(sid, cfg.baseUrl, cfg.embeddingModel, cfg.dimensions, text);
      if (gone) {retired.add(fingerprint); continue;}
      const ref = {source, version, locator, part, fingerprint};
      refs.set(refKey(source, part), ref);
      let block = blocks.get(fingerprint);
      if (!block)blocks.set(fingerprint, block = {id: row.id, text, fingerprint, version, part, refs: []});
      block.refs.push(ref);
    }
  }
  return {sid, blocks, refs, withdrawn, retired, eligible, excluded, limited, unlocated};
}

// A single diff drives the settings view, the offline audit and incremental sync.
export function compareIndex(db, cat, cfg, time, {samples = false, verify = true} = {}) {
  const {sid, blocks, refs, withdrawn, retired, eligible, excluded, limited, unlocated} = cat;
  const ready = new Set(), known = new Set(), matched = new Set(), prune = new Set(), unlink = [], link = [];
  const counts = {eligible, excluded, limited, unlocated, parts: refs.size, unique: blocks.size,
    missing: 0, pending: 0, uncertain: 0, invalid: 0, orphan: 0, withdrawn: 0, staleVersion: 0,
    sourceChanged: 0, dangling: 0, unbound: 0};
  const examples = {}, salt = samples ? randomUUID() : null;
  function mark(kind, tag) {
    counts[kind]++;
    if (samples && counts[kind] <= 5)(examples[kind] ??= []).push(digest(salt, tag).slice(0, 12));
  }
  if (withdrawn.size && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vector_sources'").get()) {
    for (const old of db.prepare('SELECT source,fingerprint FROM vector_sources WHERE scope=?').iterate(sid)) {
      if (withdrawn.has(old.source))retired.add(old.fingerprint);
    }
  }
  const select = verify ? 'data' : 'length(data) AS bytes';
  for (const row of db.prepare('SELECT fingerprint,pendingSince,'+select+' FROM vectors WHERE scope=?').iterate(sid)) {
    const key = row.fingerprint;
    if (!blocks.has(key)) {
      mark(retired.has(key) ? 'withdrawn' : 'orphan', key);
      prune.add(key);
      continue;
    }
    if ((verify ? row.data : row.bytes) != null) {
      if (verify ? vectorCosine(row.data, null, cfg.dimensions)<0 : row.bytes !== 4*cfg.dimensions) {
        mark('invalid', key);
        prune.add(key);
        continue;
      }
      ready.add(key);
    } else mark(!row.pendingSince || row.pendingSince+35000<time ? 'uncertain' : 'pending', key);
    known.add(key);
  }
  for (const key of blocks.keys())if (!known.has(key) && !prune.has(key))mark('missing', key);
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='vector_sources'").get()) {
    for (const old of db.prepare('SELECT * FROM vector_sources WHERE scope=?').iterate(sid)) {
      const key = refKey(old.source, old.part), current = refs.get(key);
      if (!current) {
        if (withdrawn.has(old.source)) {
          if (blocks.has(old.fingerprint))mark('withdrawn', key);
        } else mark('dangling', key);
      } else if (!known.has(old.fingerprint) && old.fingerprint === current.fingerprint)mark('dangling', key);
      else {
        const changed = old.locator !== current.locator || old.fingerprint !== current.fingerprint;
        if (changed)mark('sourceChanged', key);
        if (old.version !== current.version)mark('staleVersion', key);
        if (!changed && old.version === current.version) {matched.add(key); continue;}
      }
      unlink.push(old);
    }
  }
  for (const [key, ref] of refs)if (known.has(ref.fingerprint) && !matched.has(key)) {
    mark('unbound', key);
    link.push(ref);
  }
  const indexed = ready.size, remaining = blocks.size-indexed;
  return {known, prune, unlink, link, summary: {indexed, remaining, uncertain: counts.uncertain, coverage: counts, ...(samples ? {examples} : {})}};
}

export function auditCloudIndex(db, scope, rows, time = Date.now()) {
  if (db.prepare('PRAGMA application_id').get().application_id !== CLOUD_APP_ID || db.prepare('PRAGMA user_version').get().user_version !== 1)
    throw Error('unknown-semantic-file');
  const record = db.prepare('SELECT cfg,synced,lastError FROM settings WHERE scope=?').get(digest(scope));
  const cfg = record ? JSON.parse(record.cfg) : CLOUD_DEFAULTS;
  const usedToday = db.prepare('SELECT count FROM attempts WHERE scope=? AND day=?').get(digest(scope), day(time))?.count ?? 0;
  return {enabled: cfg.enabled === true, autoSync: cfg.autoSync === true, fullChunks: cfg.fullChunks === true,
    dailyLimit: integer(cfg.dailyLimit, 0, 100000) ? cfg.dailyLimit : null, usedToday,
    lastSyncAt: Number.isSafeInteger(record?.synced) ? record.synced : null,
    failed: !!record?.lastError, ...compareIndex(db, catalogue(scope, cfg, rows, time), cfg, time, {samples: true}).summary};
}

export function semanticExcerpt(text, hit, limit) {
  const offset = (hit?.part ?? 0)*BLOCK_SIZE;
  const points = [...text];
  let excerpt = points.slice(offset, offset+limit).join('');
  // Lexical session notes use the exact historical prefix for reply attribution and withdrawal.
  if (hit && offset+limit<points.length) {
    // A clipped qualification can reverse a fact. Label a partial quote instead.
    const complete = excerpt.match(/^[\s\S]*[。！？!?；;\n]/u);
    excerpt = complete ? complete[0] : excerpt+'…（节选，后文未展开）';
  }
  return (offset ? '…' : '')+excerpt;
}

const subjects = {owner: '千夏', persona: '千星', joint: '千夏与千星', 'third-party': '第三方'};
const worlds = {real: '现实', virtual: '虚拟生活或游戏', dream: '梦境', creative: '创作'};
const historicalStates = {expired: '已过期', superseded: '已替代或失效', candidate: '待核对，不是事实'};
export function recallValue(row, {overview = false, hit, max = 230, originals = false, originalIds = row.originalIds, pendingAt} = {}) {
  const {claim, status} = row;
  const long = claim && [...row.text].length>max;
  const claimFields = {};
  if (claim) {
    claimFields.主体 = subjects[claim.subject];
    claimFields.环境 = worlds[claim.world];
    if (row.sourceEvicted) claimFields.依据 = '原文按留存规则移除';
    else if (claim.certainty === 'uncertain') claimFields.依据 = '有原话但未确定';
  }
  const phrasingFields = {};
  if (claim?.verbatim && row.evidence === 'owner-grounded-model') {
    phrasingFields.发言者 = '千夏';
    phrasingFields.表述 = '原话摘录';
  } else if (row.evidence === 'owner-grounded-model') {
    phrasingFields.表述 = '模型整理，非逐字原话';
  } else if (row.evidence === 'persona-timeline') {
    phrasingFields.表述 = '千星自己的笔记';
  }
  return {
    类别: overview ? '已生效的历史记忆选摘' : row.kind,
    状态: status === 'current' || status === undefined
      ? (row.kind === 'commitment' ? '截至这条记录仍是计划或约定，非完成事实' : '截至这条记录仍保留')
      : (row.reason === '对话中取消' ? '已取消' : historicalStates[status] ?? '非当前'),
    ...claimFields,
    ...phrasingFields,
    ...(claim && originals && originalIds?.length ? {原话引用: originalIds} : {}),
    ...(Number.isFinite(row.observedAt) ? {日期: new Date(row.observedAt).toISOString().slice(0, 10)} : {}),
    // A topical match schedules processing; only a semantic decision changes a fact.
    ...(status === 'current' && pendingAt > (row.observedAt ?? row.createdAt)
      ? { 整理进度: '后续相关对话尚未整理，没有新的事实结论。' } : {}),
    ...(long ? {条目: row.id, 记忆: '全文较长；用本条编号查正文。'} : {记忆: semanticExcerpt(row.text, hit, max)}),
  };
}

// The diagnostic uses the same selection, length gate and quotation as the plugin.
export function appendRecallItems(items, rows, {overview, mode, max, originals, pendingTargets, semanticHits = new Map(), stats} = {}) {
  const seen = new Set();
  const maxPoints = mode === 'ambient' ? 410 : 720;
  if (stats) {stats.added = 0; stats.duplicate = 0; stats.trimmed = 0;}
  for (const row of rows) {
    if (seen.has(row.id)) {if (stats)stats.duplicate++; continue;}
    const value = recallValue(row, {overview, max, originals, pendingAt: pendingTargets?.get(row.id), hit: semanticHits.get(row.id)});
    if ([...JSON.stringify([...items.map(i => i.value), value])].length>maxPoints) {if (stats)stats.trimmed++; continue;}
    seen.add(row.id);
    items.push({value, id: row.id, kind: row.kind, source: String(row.source ?? '').slice(0, 200),
      file: row.file, line: row.line, path: semanticHits.has(row.id) ? 'semantic' : 'local'});
    if (stats)stats.added++;
  }
  return items;
}
