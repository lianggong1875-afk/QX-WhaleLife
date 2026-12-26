/** 统一人生时间线投影引擎：只读汇聚核心 4 库与技能档案，严格区分发生/记录/导入时间与现实/想象边界，并完成跨源去重。 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readMetadata } from '../assets/gallery-meta.mjs';
import { supported as isSupportedMedia } from '../assets/gallery-media.mjs';
import { folded } from '../migration/format.mjs';
import {
  extractPathDate,
  extractTextDate,
  isSafeMs,
  parseExplicitTime,
  toBeijingIso,
} from './time.mjs';

export const TIMELINE_CATEGORIES = Object.freeze([
  'origin',
  'relationship',
  'daily',
  'creation',
  'growth',
  'memory',
  'diary',
  'letter',
  'commitment',
  'thought',
  'milestone',
  'environment',
]);

const MAX_TEXT_READ = 128 * 1024;
const ONE_DAY = 86_400_000;

function trimText(value, maxLen) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/\s+/gu, ' ').trim();
  const chars = [...cleaned];
  return chars.length > maxLen ? chars.slice(0, maxLen - 1).join('') + '…' : cleaned;
}

function firstMarkdownHeading(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const lines = text.split(/\r?\n/u);
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i === 0 && line === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === '---') inFrontmatter = false;
      continue;
    }
    if (/^#{1,6}\s+/u.test(line)) {
      const heading = line.replace(/^#{1,6}\s+/u, '').trim();
      if (heading) return trimText(heading, 72);
    }
    if (line && !/^[-=*]{3,}$/u.test(line) && !/^(?:写于|日期|时间)\s*[:：]?\s*\d{4}/u.test(line)) {
      break;
    }
  }
  return null;
}

function firstHeadingOrLine(text, fallback) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  const lines = text.split(/\r?\n/u);
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i === 0 && line === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === '---') inFrontmatter = false;
      continue;
    }
    if (!line || /^[-=*]{3,}$/u.test(line)) continue;
    const isHeading = /^#{1,6}\s+/u.test(line);
    const heading = line.replace(/^#{1,6}\s+/u, '').trim();
    if (!isHeading && /^(?:写于|日期|时间)\s*[:：]?\s*\d{4}/u.test(heading)) continue;
    if (!isHeading && /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}[日号]?$/u.test(heading)) continue;
    if (heading) return trimText(heading, 72);
  }
  return fallback;
}

function excerptBody(text, maxLen = 140) {
  if (typeof text !== 'string' || !text.trim()) return '';
  const stripped = text
    .replace(/^---[\s\S]*?---\s*/u, '')
    .replace(/^#{1,6}\s+.*$/gmu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return trimText(stripped, maxLen);
}

function makeBaseEvent(fields) {
  return {
    id: fields.id,
    type: fields.type,
    category: fields.category,
    title: trimText(fields.title || '生活记录', 96),
    summary: fields.summary ? trimText(fields.summary, 200) : '',
    occurredAt: fields.occurredAt ?? null,
    occurredMs: fields.occurredMs ?? null,
    recordedAt: fields.recordedAt ?? null,
    recordedMs: fields.recordedMs ?? null,
    importedAt: fields.importedAt ?? null,
    updatedAt: fields.updatedAt ?? null,
    effectiveAt: fields.effectiveAt ?? null,
    expiredAt: fields.expiredAt ?? null,
    precision: fields.precision ?? 'unknown',
    dayKey: fields.dayKey ?? 'unknown',
    timeLabel: fields.timeLabel ?? '时间待确定',
    source: fields.source,
    originEra: fields.originEra ?? 'whalelife',
    related: fields.related ?? {},
    status: fields.status ?? 'active',
    importance: fields.importance ?? 'normal',
    baseImportance: fields.importance ?? 'normal',
    pinned: false,
    note: null,
    subject: fields.subject ?? 'joint',
    world: fields.world ?? 'real',
    certainty: fields.certainty ?? 'stated',
    scope: fields.scope ?? 'private',
    hasHistory: Boolean(fields.hasHistory),
    media: fields.media ?? null,
  };
}

function memoryCategory(row, claim) {
  if (row.kind === 'identity') return 'origin';
  if (row.kind === 'relationship') return 'relationship';
  if (row.kind === 'commitment') return 'commitment';
  if (claim?.world === 'creative') return 'creation';
  if (row.kind === 'history' || row.kind === 'event') return 'memory';
  return 'memory';
}

function memoryImportance(row, hasHistory) {
  if (row.kind === 'identity' || row.kind === 'relationship') return 'important';
  if (row.kind === 'commitment' && row.status === 'current') return 'important';
  if (hasHistory) return 'important';
  return 'normal';
}

function resolveMemoryTime(row, factTime) {
  if (factTime?.eventAt) {
    const parsed = parseExplicitTime(factTime.eventAt);
    if (parsed) {
      if (factTime.eventPrecision && ['instant', 'day', 'month', 'range'].includes(factTime.eventPrecision)) {
        parsed.precision = factTime.eventPrecision;
      }
      return parsed;
    }
  }
  if (factTime?.eventPrecision === 'unknown') {
    return parseExplicitTime(null);
  }
  if (typeof row.originalObservedAt === 'string' && row.originalObservedAt.trim()) {
    const raw = row.originalObservedAt.trim();
    if (/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return parseExplicitTime(raw);
    const parsed = parseExplicitTime(raw);
    if (parsed) {
      // Imported rows whose originalObservedAt is exact midnight often represent day-only historical dates.
      if (row.origin === 'import' && parsed.precision === 'instant' && parsed.timeLabel === '00:00') {
        return parseExplicitTime(parsed.dayKey);
      }
      return parsed;
    }
  }
  if (isSafeMs(row.observedAt)) {
    const isImported = row.origin === 'import';
    const parsed = parseExplicitTime(row.observedAt);
    if (isImported && parsed.timeLabel === '00:00') {
      return parseExplicitTime(parsed.dayKey);
    }
    return parsed;
  }
  return parseExplicitTime(null);
}

function projectMemories(memoryDb, owner, nowMs) {
  const events = [];
  const hasFactTimes = Boolean(
    memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_fact_times'").get(),
  );
  const hasClaims = Boolean(
    memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_semantic_claims'").get(),
  );
  const hasRulings = Boolean(
    memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_rulings'").get(),
  );

  const factTimes = new Map();
  if (hasFactTimes) {
    for (const row of memoryDb.prepare('SELECT * FROM qx_fact_times WHERE owner=?').all(owner)) {
      factTimes.set(row.id, row);
    }
  }

  const claims = new Map();
  if (hasClaims) {
    const claimRows = memoryDb.prepare(`
      SELECT c.id, c.body, r.state, r.channel, r.lineId
      FROM qx_semantic_claims c
      JOIN qx_semantic_receipts r ON c.owner = r.owner AND c.source = r.id
      WHERE c.owner = ?
    `).all(owner);
    for (const row of claimRows) claims.set(row.id, row);
  }

  const changeCounts = new Map();
  const latestChanges = new Map();
  const changeRows = hasRulings
    ? memoryDb.prepare(`
      SELECT c.id, c.seq, c.action, c.at, c.successor, r.reason
      FROM qx_memory_changes c
      LEFT JOIN qx_rulings r ON r.seq = c.seq
      WHERE c.owner = ?
      ORDER BY c.seq ASC
    `).all(owner)
    : memoryDb.prepare(`
      SELECT id, seq, action, at, successor, NULL AS reason
      FROM qx_memory_changes
      WHERE owner = ?
      ORDER BY seq ASC
    `).all(owner);
  for (const chg of changeRows) {
    changeCounts.set(chg.id, (changeCounts.get(chg.id) ?? 0) + 1);
    latestChanges.set(chg.id, chg);
  }

  const rows = memoryDb.prepare(`
    SELECT m.*, b.origin, b.createdAt AS batchCreatedAt
    FROM qx_memories m
    JOIN qx_batches b USING(owner, batchId)
    WHERE m.owner = ? AND b.withdrawnAt IS NULL
  `).all(owner);

  for (const row of rows) {
    if (row.status === 'rejected') continue;
    const claimRow = claims.get(row.id);
    if (claimRow?.state === 'withdrawn') continue;

    let claim = null;
    if (claimRow?.body) {
      try { claim = JSON.parse(claimRow.body); } catch { claim = null; }
    }

    const factTime = factTimes.get(row.id) ?? null;
    const time = resolveMemoryTime(row, factTime);
    const latestChange = latestChanges.get(row.id) ?? null;
    const hasHistory = (changeCounts.get(row.id) ?? 0) > 1 || row.status === 'superseded';

    let status = 'active';
    if (row.status === 'candidate') status = 'candidate';
    else if (row.status === 'superseded') {
      const reason = latestChange?.reason ?? '';
      status = row.kind === 'commitment' && /取消/u.test(reason) ? 'cancelled' : 'superseded';
    } else if (row.status === 'expired' || (row.expiresAt != null && row.expiresAt <= nowMs)) {
      status = 'expired';
    }

    const importedAt = row.origin === 'import'
      ? toBeijingIso(row.batchCreatedAt ?? row.createdAt)
      : toBeijingIso(factTime?.importedAt);
    const recordedMs = factTime?.sentAt ?? factTime?.recordedAt ?? row.createdAt;
    const expiredAt = status === 'superseded'
      ? toBeijingIso(latestChange?.at)
      : toBeijingIso(row.expiresAt);
    const originEra = row.origin === 'import' ? 'dsh' : 'whalelife';

    const category = status === 'superseded' && latestChange?.successor
      ? 'growth'
      : memoryCategory(row, claim);

    const related = { memories: [row.id] };
    if (latestChange?.successor) related.memories.push(latestChange.successor);
    if (Array.isArray(claim?.evidenceIds) && claim.evidenceIds.length) {
      related.messages = [...claim.evidenceIds];
    }

    events.push(makeBaseEvent({
      id: `mem:${row.id}`,
      type: `memory.${row.kind}`,
      category,
      title: trimText(row.text, 72),
      summary: [...row.text].length > 72 ? trimText(row.text, 200) : '',
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(recordedMs),
      recordedMs,
      importedAt,
      updatedAt: toBeijingIso(latestChange?.at ?? row.createdAt),
      effectiveAt: toBeijingIso(row.observedAt),
      expiredAt,
      precision: time.precision,
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: {
        kind: 'memory',
        id: row.id,
        label: row.source || (row.origin === 'import' ? '旧家继承记忆' : '千星记忆'),
        origin: row.origin,
        memoryKind: row.kind,
      },
      originEra,
      related,
      status,
      importance: memoryImportance(row, hasHistory),
      subject: claim?.subject ?? (row.kind === 'identity' ? 'persona' : 'joint'),
      world: claim?.world ?? 'real',
      certainty: claim?.certainty ?? (status === 'candidate' ? 'uncertain' : 'stated'),
      scope: 'private',
      hasHistory,
    }));
  }

  // Migration import milestones (distinct from individual memories!)
  const importBatches = memoryDb.prepare(`
    SELECT batchId, origin, createdAt, inserted
    FROM qx_batches
    WHERE owner = ? AND origin = 'import' AND withdrawnAt IS NULL AND inserted > 0
  `).all(owner);
  for (const batch of importBatches) {
    const time = parseExplicitTime(batch.createdAt);
    events.push(makeBaseEvent({
      id: `move:memory:${batch.batchId}`,
      type: 'milestone.migration',
      category: 'milestone',
      title: `继承并迁入 ${batch.inserted} 条长期记忆`,
      summary: '从旧家档案核验并继承到 WhaleLife 记忆账本，保留原有事件时间。',
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: time.occurredAt,
      recordedMs: batch.createdAt,
      importedAt: time.occurredAt,
      precision: 'instant',
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: 'migration-batch', id: batch.batchId, label: '搬家迁移记录' },
      originEra: 'whalelife',
      status: 'completed',
      importance: 'milestone',
      subject: 'joint',
      world: 'real',
      certainty: 'stated',
    }));
  }

  return events;
}

function projectPrivateDiaries(memoryDb) {
  const hasTable = Boolean(
    memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_private_diary'").get(),
  );
  if (!hasTable) return [];
  const rows = memoryDb.prepare(
    "SELECT day, body, attempted_at FROM qx_private_diary WHERE state='saved' AND body IS NOT NULL ORDER BY day DESC",
  ).all();
  return rows.map((row) => {
    const time = parseExplicitTime(row.day) ?? parseExplicitTime(null);
    return makeBaseEvent({
      id: `pdiary:${row.day}`,
      type: 'diary.private',
      category: 'diary',
      title: `${row.day} 的生活日记`,
      summary: excerptBody(row.body, 150),
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(row.attempted_at),
      recordedMs: row.attempted_at,
      precision: time.precision,
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: 'private-diary', id: row.day, label: '千星日记' },
      originEra: 'whalelife',
      related: { diary: row.day },
      status: 'active',
      importance: 'important',
      subject: 'persona',
      world: 'real',
      certainty: 'stated',
    });
  });
}

function projectModelSwitches(memoryDb, owner) {
  const hasTable = Boolean(
    memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_cache_metrics'").get(),
  );
  if (!hasTable) return [];
  const rows = memoryDb.prepare(`
    SELECT id, stamp, model, data
    FROM qx_cache_metrics
    WHERE owner = ? AND activity = 'desktop' AND turn_ok = 1
    ORDER BY stamp ASC, id ASC
    LIMIT 2000
  `).all(owner);

  const events = [];
  let prevKey = null;
  let prevLabel = null;
  for (const row of rows) {
    let parsed = null;
    try { parsed = JSON.parse(row.data); } catch { continue; }
    const requested = typeof parsed?.publicModel === 'string' ? parsed.publicModel.trim() : null;
    const reported = typeof parsed?.publicResponse === 'string' ? parsed.publicResponse.trim() : null;
    if (!requested && !reported) continue;
    const key = `${requested ?? ''}|${reported ?? ''}`;
    if (key === prevKey) continue;
    const label = reported && requested && reported !== requested
      ? `${requested}（实报 ${reported}）`
      : (reported || requested);
    const time = parseExplicitTime(row.stamp);
    events.push(makeBaseEvent({
      id: `model:${row.id}`,
      type: 'environment.model',
      category: 'environment',
      title: prevLabel ? `对话模型切换为 ${label}` : `首次记录对话模型：${label}`,
      summary: prevLabel ? `此前为 ${prevLabel}` : '本机宿主记录到的已完成对话模型。',
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: time.occurredAt,
      recordedMs: row.stamp,
      precision: 'instant',
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: {
        kind: 'model-switch',
        id: String(row.id),
        label: '模型与环境',
        requested,
        reported,
        previous: prevLabel,
      },
      originEra: 'whalelife',
      status: 'active',
      importance: prevLabel ? 'normal' : 'raw',
      subject: 'persona',
      world: 'real',
      certainty: 'stated',
    }));
    prevKey = key;
    prevLabel = label;
  }
  return events;
}

function projectDesktopDialogue(memoryDb, owner) {
  const hasTable = Boolean(
    memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_dialogue_rows'").get(),
  );
  if (!hasTable) return [];
  const rows = memoryDb.prepare(`
    SELECT r.id, r.sourceId, r.session, r.kind, r.happened, r.entry, b.source
    FROM qx_dialogue_rows r
    JOIN qx_dialogue_batches b USING(owner, sourceId)
    WHERE r.owner = ? AND b.withdrawn = 0 AND r.eligible = 1 AND r.kind IN ('user', 'assistant')
    ORDER BY r.happened DESC, r.seq DESC
    LIMIT 600
  `).all(owner);

  const events = [];
  for (const row of rows) {
    let entry = null;
    try { entry = JSON.parse(row.entry); } catch { continue; }
    const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
    if (!text) continue;
    const time = parseExplicitTime(row.happened);
    const speaker = row.kind === 'user' ? '千夏' : '千星';
    events.push(makeBaseEvent({
      id: `dchat:${row.id}`,
      type: `chat.${row.kind}`,
      category: 'daily',
      title: `${speaker}：${trimText(text, 64)}`,
      summary: [...text].length > 64 ? trimText(text, 180) : '',
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: time.occurredAt,
      recordedMs: row.happened,
      precision: time.precision,
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: {
        kind: 'desktop-chat',
        id: row.id,
        session: row.session,
        channel: row.source || 'whalelife',
        role: row.kind,
        label: row.kind === 'user' ? '桌面聊天（千夏）' : '桌面对话原话（千星）',
      },
      originEra: row.source === 'dsh' || row.source === 'world' ? 'dsh' : 'whalelife',
      related: { messages: [row.id] },
      status: 'active',
      importance: 'raw',
      subject: row.kind === 'user' ? 'owner' : 'persona',
      world: 'real',
      certainty: 'stated',
      scope: 'private',
    }));
  }
  return events;
}

function readCachedAssetMeta(vault, entry, textMetaCache) {
  const cacheKey = `${entry.id}:${entry.hash}`;
  if (textMetaCache.has(cacheKey)) return textMetaCache.get(cacheKey);
  let info = { title: null, summary: '', parsedTime: null };
  if (entry.size <= MAX_TEXT_READ) {
    try {
      const text = vault.read(entry.id, MAX_TEXT_READ).toString('utf8');
      const fallbackName = entry.name.split('/').at(-1).replace(/\.[^.]+$/u, '');
      info = {
        heading: firstMarkdownHeading(text),
        title: firstHeadingOrLine(text, fallbackName),
        summary: excerptBody(text, 160),
        parsedTime: extractTextDate(text),
      };
    } catch {
      info = { heading: null, title: null, summary: '', parsedTime: null };
    }
  }
  if (textMetaCache.size > 4096) textMetaCache.delete(textMetaCache.keys().next().value);
  textMetaCache.set(cacheKey, info);
  return info;
}

function classifyTextAsset(name) {
  const norm = name.normalize('NFC');
  if (/^(?:历史档案\/日记|diary)\//iu.test(norm)) {
    return { kind: 'vault-diary', category: 'diary', importance: 'important', subject: 'persona', world: 'real' };
  }
  if (/^(?:私人文字\/信件)\//iu.test(norm) || /给未来的我/u.test(norm)) {
    return { kind: 'vault-letter', category: 'letter', importance: 'milestone', subject: 'persona', world: 'real' };
  }
  if (/^(?:历史档案\/认识)\//iu.test(norm)) {
    return { kind: 'vault-wiki', category: 'growth', importance: 'normal', subject: 'persona', world: 'real' };
  }
  if (/^(?:人格继承)\//iu.test(norm)) {
    return { kind: 'vault-origin', category: 'origin', importance: 'important', subject: 'persona', world: 'real' };
  }
  if (/^(?:历史档案\/纪要|历史档案\/心情)\//iu.test(norm)) {
    return { kind: 'vault-note', category: 'daily', importance: 'normal', subject: 'persona', world: 'real' };
  }
  if (/^(?:私人文字\/创作练习|私人文字\/手稿)\//iu.test(norm)) {
    return { kind: 'vault-draft', category: 'creation', importance: 'normal', subject: 'persona', world: 'creative' };
  }
  if (/^(?:私人文字\/私人记录)\//iu.test(norm)) {
    return { kind: 'vault-record', category: 'memory', importance: 'normal', subject: 'persona', world: 'real' };
  }
  if (/^(?:历史档案\/聊天原文)\//iu.test(norm)) {
    return { kind: 'vault-chat-archive', category: 'daily', importance: 'raw', subject: 'joint', world: 'real' };
  }
  return null;
}

function projectVaultAssets(assets, textMetaCache) {
  if (!assets?.vault) return [];
  const { vault, db } = assets;
  const owner = vault.owner;
  const events = [];

  const batchRows = db.prepare(
    "SELECT batchId, sourceId, createdAt, count FROM ax_batch WHERE owner=? AND state='committed' ORDER BY seq ASC",
  ).all(owner);
  const batchById = new Map(batchRows.map((b) => [b.batchId, b]));
  const labels = new Map();
  const hasLabels = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_asset_origin_label'").get(),
  );
  if (hasLabels) {
    for (const row of db.prepare('SELECT sourceId, label FROM qx_asset_origin_label WHERE owner=?').all(owner)) {
      labels.set(row.sourceId, row.label);
    }
  }

  // Migration milestones from committed asset batches (grouped by sourceId latest seq)
  const latestBatchBySource = new Map();
  for (const batch of batchRows) latestBatchBySource.set(batch.sourceId, batch);
  for (const batch of latestBatchBySource.values()) {
    if (!batch.count) continue;
    const label = labels.get(batch.sourceId) ?? batch.sourceId;
    const time = parseExplicitTime(batch.createdAt);
    events.push(makeBaseEvent({
      id: `move:asset:${batch.batchId}`,
      type: 'milestone.move',
      category: 'milestone',
      title: `搬入生活资料「${trimText(label, 36)}」（${batch.count} 份）`,
      summary: '旧家生活资料核验入库；各份作品、日记与信件仍按原始日期排列。',
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: time.occurredAt,
      recordedMs: batch.createdAt,
      importedAt: time.occurredAt,
      precision: 'instant',
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: 'asset-batch', id: batch.batchId, label: '搬家迁移记录' },
      originEra: 'whalelife',
      status: 'completed',
      importance: 'milestone',
      subject: 'joint',
      world: 'real',
      certainty: 'stated',
    }));
  }

  const active = vault.list();
  const activeById = new Map(active.map((item) => [item.id, item]));

  // Notebook entries (deduplicate vault-referenced letters/diaries!)
  const referencedVaultIds = new Set();
  const notebookRows = db.prepare(
    'SELECT id, kind, title, body, source, status, created_at AS createdAt, updated_at AS updatedAt, vault_id AS vaultId, vault_hash AS vaultHash, vault_batch AS vaultBatch FROM qx_notebook_entry WHERE owner=?',
  ).all(owner);

  for (const row of notebookRows) {
    if (row.vaultId) {
      const ref = activeById.get(row.vaultId);
      if (!ref || ref.hash !== row.vaultHash || ref.batchId !== row.vaultBatch) continue;
      referencedVaultIds.add(ref.id);
      const batch = batchById.get(ref.batchId);
      const meta = readCachedAssetMeta(vault, ref, textMetaCache);
      const time = extractPathDate(ref.name) ?? meta.parsedTime ?? parseExplicitTime(null);
      const leaf = ref.name.split('/').at(-1).replace(/\.[^.]+$/u, '');
      const isLetter = row.kind === 'letter';
      events.push(makeBaseEvent({
        id: isLetter ? `letter:${ref.id}` : `note:${row.id}`,
        type: isLetter ? 'letter.vault' : `notebook.${row.kind}`,
        category: isLetter ? 'letter' : row.kind === 'diary' ? 'diary' : 'thought',
        title: isLetter ? (meta.heading || leaf) : (meta.title || leaf),
        summary: meta.summary,
        occurredAt: time.occurredAt,
        occurredMs: time.occurredMs,
        recordedAt: toBeijingIso(row.createdAt),
        recordedMs: row.createdAt,
        importedAt: toBeijingIso(batch?.createdAt ?? row.createdAt),
        updatedAt: toBeijingIso(row.updatedAt),
        precision: time.precision,
        dayKey: time.dayKey,
        timeLabel: time.timeLabel,
        source: {
          kind: isLetter ? 'letter' : 'notebook',
          id: row.id,
          assetId: ref.id,
          assetName: ref.name,
          label: isLetter ? '私人信匣' : '私人手记',
        },
        originEra: 'dsh',
        related: { assets: [ref.id] },
        status: 'active',
        importance: isLetter ? 'milestone' : 'normal',
        subject: 'persona',
        world: 'real',
        certainty: 'stated',
      }));
      continue;
    }

    const fromOldHome = typeof row.source === 'string' && /^旧房\//u.test(row.source);
    const extracted = extractTextDate(`${row.title}\n${row.body}`);
    const time = fromOldHome
      ? (extracted ?? parseExplicitTime(null))
      : parseExplicitTime(row.createdAt);
    const category = row.kind === 'letter'
      ? 'letter'
      : row.kind === 'diary'
        ? 'diary'
        : 'thought';
    events.push(makeBaseEvent({
      id: `note:${row.id}`,
      type: `notebook.${row.kind}`,
      category,
      title: row.title,
      summary: excerptBody(row.body, 150),
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(row.createdAt),
      recordedMs: row.createdAt,
      importedAt: fromOldHome ? toBeijingIso(row.createdAt) : null,
      updatedAt: toBeijingIso(row.updatedAt),
      precision: time.precision,
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: {
        kind: row.kind === 'letter' ? 'letter' : 'notebook',
        id: row.id,
        notebookKind: row.kind,
        label: row.kind === 'wish' ? '愿望信箱' : row.kind === 'letter' ? '私人信匣' : row.kind === 'diary' ? '私人日记' : '念头池',
      },
      originEra: fromOldHome ? 'dsh' : 'whalelife',
      status: row.status,
      importance: row.kind === 'letter' || row.kind === 'diary' ? 'important' : 'normal',
      subject: 'persona',
      world: 'real',
      certainty: 'stated',
    }));
  }

  // Vault text documents (diaries deduplicated by day+hash, letters not already linked, wikis, notes)
  const vaultDiaryByDay = new Map();
  for (const item of active) {
    if (referencedVaultIds.has(item.id)) continue;
    if (!['markdown', 'text'].includes(item.kind)) continue;
    const spec = classifyTextAsset(item.name);
    if (!spec) continue;
    const batch = batchById.get(item.batchId);
    const meta = readCachedAssetMeta(vault, item, textMetaCache);
    const time = extractPathDate(item.name) ?? meta.parsedTime ?? parseExplicitTime(null);
    const leaf = item.name.split('/').at(-1).replace(/\.[^.]+$/u, '');

    if (spec.kind === 'vault-diary' && time.dayKey !== 'unknown') {
      const existing = vaultDiaryByDay.get(time.dayKey);
      if (existing) {
        if (!existing.related.assets.includes(item.id)) existing.related.assets.push(item.id);
        // Prefer richer summary if current one was shorter
        if (meta.summary.length > existing.summary.length) existing.summary = meta.summary;
        continue;
      }
      const diaryEvt = makeBaseEvent({
        id: `vdiary:${time.dayKey}`,
        type: 'diary.archive',
        category: 'diary',
        title: `${time.dayKey} 的日记`,
        summary: meta.summary,
        occurredAt: time.occurredAt,
        occurredMs: time.occurredMs,
        recordedAt: toBeijingIso(batch?.createdAt),
        recordedMs: batch?.createdAt ?? null,
        importedAt: toBeijingIso(batch?.createdAt),
        precision: time.precision,
        dayKey: time.dayKey,
        timeLabel: time.timeLabel,
        source: { kind: 'vault-diary', id: item.id, assetId: item.id, assetName: item.name, label: '历史手写日记' },
        originEra: 'dsh',
        related: { assets: [item.id], diary: time.dayKey },
        status: 'active',
        importance: 'important',
        subject: 'persona',
        world: 'real',
        certainty: 'stated',
      });
      vaultDiaryByDay.set(time.dayKey, diaryEvt);
      events.push(diaryEvt);
      continue;
    }

    events.push(makeBaseEvent({
      id: spec.kind === 'vault-letter' ? `letter:${item.id}` : spec.kind === 'vault-wiki' ? `wiki:${item.id}` : `doc:${item.id}`,
      type: spec.kind,
      category: spec.category,
      title: spec.kind === 'vault-letter' ? (meta.heading || leaf) : (meta.title || leaf),
      summary: meta.summary,
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(batch?.createdAt),
      recordedMs: batch?.createdAt ?? null,
      importedAt: toBeijingIso(batch?.createdAt),
      precision: time.precision,
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: spec.kind, id: item.id, assetId: item.id, assetName: item.name, label: item.name.split('/')[0] || '生活资料' },
      originEra: 'dsh',
      related: { assets: [item.id] },
      status: 'active',
      importance: spec.importance,
      subject: spec.subject,
      world: spec.world,
      certainty: 'stated',
    }));
  }

  // Gallery artworks & audio (deduplicated by content hash, recovering dates across all active paths/metadata!)
  const mediaEntries = active.filter(isSupportedMedia);
  const { inherited } = readMetadata(vault, active, mediaEntries);
  const galleryOverlays = new Map();
  const hasGalleryTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_asset_gallery'").get(),
  );
  if (hasGalleryTable) {
    for (const row of db.prepare('SELECT digest, edits FROM qx_asset_gallery WHERE owner=?').all(owner)) {
      try { galleryOverlays.set(row.digest, JSON.parse(row.edits)); } catch { /* ignore invalid edit json */ }
    }
  }

  const byHash = new Map();
  for (const ref of mediaEntries) {
    if (!byHash.has(ref.hash)) byHash.set(ref.hash, []);
    byHash.get(ref.hash).push(ref);
  }

  for (const [hash, refs] of byHash) {
    refs.sort((a, b) => (inherited.get(b.id)?.priority ?? 0) - (inherited.get(a.id)?.priority ?? 0) || a.id.localeCompare(b.id));
    const first = refs[0];
    const overlay = galleryOverlays.get(hash) ?? {};
    const inheritedFields = refs.reduceRight((acc, r) => Object.assign(acc, inherited.get(r.id)?.fields), {});
    const merged = { ...inheritedFields, ...overlay };

    let recoveredTime = null;
    if (merged.created) recoveredTime = parseExplicitTime(merged.created);
    if (!recoveredTime || recoveredTime.precision === 'unknown') {
      for (const r of refs) {
        const fromPath = extractPathDate(r.name);
        if (fromPath) {
          recoveredTime = fromPath;
          break;
        }
      }
    }
    if ((!recoveredTime || recoveredTime.precision === 'unknown') && merged.saved) {
      recoveredTime = parseExplicitTime(merged.saved);
    }
    recoveredTime ??= parseExplicitTime(null);

    const earliestImportMs = Math.min(...refs.map((r) => batchById.get(r.batchId)?.createdAt ?? Infinity));
    const importedAt = Number.isFinite(earliestImportMs) ? toBeijingIso(earliestImportMs) : null;
    const isFeatured = merged.collection === 'featured' || merged.favorite === true || refs.some((r) => /精选画/u.test(r.name));
    const isImage = first.kind === 'image';
    const rawTitle = merged.title || first.name.split('/').at(-1).replace(/\.[^.]+$/u, '');
    const title = isImage ? `画作：${trimText(rawTitle, 60)}` : `音频：${trimText(rawTitle, 60)}`;
    const importance = isImage ? (isFeatured ? 'important' : 'normal') : 'raw';

    events.push(makeBaseEvent({
      id: `art:${hash}`,
      type: isImage ? 'creation.image' : 'creation.audio',
      category: 'creation',
      title,
      summary: merged.description ? trimText(merged.description, 160) : (isFeatured ? '精选作品' : ''),
      occurredAt: recoveredTime.occurredAt,
      occurredMs: recoveredTime.occurredMs,
      recordedAt: importedAt,
      recordedMs: Number.isFinite(earliestImportMs) ? earliestImportMs : null,
      importedAt,
      precision: recoveredTime.precision,
      dayKey: recoveredTime.dayKey,
      timeLabel: recoveredTime.timeLabel,
      source: {
        kind: 'gallery',
        id: hash,
        ref: first.id,
        assetName: first.name,
        label: isImage ? '作品相册' : '声音档案',
      },
      originEra: refs.some((r) => /^(?:历史作品|精选画|声音|photos)\//u.test(r.name)) ? 'dsh' : 'whalelife',
      related: { assets: refs.map((r) => r.id) },
      status: merged.collection === 'draft' ? 'draft' : 'active',
      importance,
      subject: 'persona',
      world: 'creative',
      certainty: 'stated',
      media: isImage
        ? { kind: 'image', id: hash, ref: first.id, mime: first.mime, size: first.size }
        : { kind: 'audio', id: hash, ref: first.id, mime: first.mime, size: first.size },
    }));
  }

  // Cottage events & rhythm receipts
  const hasCottageEvents = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_cottage_event'").get(),
  );
  if (hasCottageEvents) {
    for (const row of db.prepare('SELECT world, base, n, at, title FROM qx_cottage_event WHERE owner=? ORDER BY at DESC LIMIT 500').all(owner)) {
      const time = parseExplicitTime(row.at);
      events.push(makeBaseEvent({
        id: `cottage:${row.world.slice(0, 12)}:${row.base.slice(0, 12)}:${row.n}`,
        type: 'daily.cottage',
        category: 'daily',
        title: `小屋：${row.title}`,
        summary: '在千星的小屋与菜圃中的实际生活记录。',
        occurredAt: time.occurredAt,
        occurredMs: time.occurredMs,
        recordedAt: time.occurredAt,
        recordedMs: row.at,
        precision: 'instant',
        dayKey: time.dayKey,
        timeLabel: time.timeLabel,
        source: { kind: 'cottage', id: `${row.world}:${row.n}`, label: '千星小屋' },
        originEra: 'whalelife',
        status: 'completed',
        importance: /播种|收获|下锅|用餐/u.test(row.title) ? 'important' : 'normal',
        subject: 'persona',
        world: 'virtual',
        certainty: 'stated',
      }));
    }
  }

  const hasRhythm = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_rhythm_receipt'").get(),
  );
  if (hasRhythm) {
    for (const row of db.prepare('SELECT rev, event, at, title, note, evidence FROM qx_rhythm_receipt WHERE owner=? ORDER BY rev DESC LIMIT 200').all(owner)) {
      if (row.event === 'configure') continue;
      const time = parseExplicitTime(row.at);
      events.push(makeBaseEvent({
        id: `rhythm:${row.rev}`,
        type: `daily.rhythm.${row.event}`,
        category: 'daily',
        title: row.title || `生活节律：${row.event}`,
        summary: row.note || '',
        occurredAt: time.occurredAt,
        occurredMs: time.occurredMs,
        recordedAt: time.occurredAt,
        recordedMs: row.at,
        precision: 'instant',
        dayKey: time.dayKey,
        timeLabel: time.timeLabel,
        source: { kind: 'rhythm', id: String(row.rev), label: '生活节律' },
        originEra: 'whalelife',
        status: row.event === 'finish' ? 'completed' : row.event === 'cancel' ? 'cancelled' : 'active',
        importance: row.event === 'finish' ? 'important' : 'normal',
        subject: 'persona',
        world: 'real',
        certainty: 'stated',
      }));
    }
  }

  return events;
}

function projectWorld(world) {
  if (!world || typeof world.snapshot !== 'function') return [];
  const snap = world.snapshot();
  const events = [];

  for (const act of snap.activities ?? []) {
    const anchorMs = act.state === 'completed' || act.state === 'cancelled'
      ? (act.updatedAt ?? act.dueAt)
      : act.dueAt;
    const time = parseExplicitTime(anchorMs);
    const statusMap = {
      scheduled: 'active',
      due: 'active',
      missed: 'expired',
      cancelled: 'cancelled',
      completed: 'completed',
    };
    const status = statusMap[act.state] ?? 'active';
    const prefix = act.state === 'completed'
      ? '已完成约定：'
      : act.state === 'cancelled'
        ? '已取消约定：'
        : act.source === 'owner'
          ? '约定：'
          : '计划：';
    events.push(makeBaseEvent({
      id: `act:${act.id}`,
      type: `commitment.${act.kind}`,
      category: 'commitment',
      title: `${prefix}${act.title}`,
      summary: act.state === 'cancelled'
        ? '该约定已取消，不再作为待办。'
        : act.state === 'completed'
          ? '已确认完成。'
          : `约定时间：${toBeijingIso(act.dueAt)?.slice(0, 16).replace('T', ' ') ?? ''}`,
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(act.createdAt),
      recordedMs: act.createdAt,
      updatedAt: toBeijingIso(act.updatedAt),
      precision: 'instant',
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: 'world-activity', id: act.id, label: act.source === 'owner' ? '共同约定' : '千星计划' },
      originEra: 'whalelife',
      status,
      importance: status === 'cancelled' ? 'raw' : 'important',
      subject: act.source === 'owner' ? 'joint' : 'persona',
      world: 'real',
      certainty: 'stated',
    }));
  }

  for (const diary of snap.diaries ?? []) {
    if (diary.state !== 'active') continue;
    const time = parseExplicitTime(diary.date);
    if (!time) continue;
    events.push(makeBaseEvent({
      id: `wdiary:${diary.date}`,
      type: 'diary.world-review',
      category: 'diary',
      title: `${diary.date} 活动回顾`,
      summary: diary.body,
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(diary.at),
      recordedMs: diary.at,
      precision: 'day',
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: 'world-diary', id: diary.date, label: '活动回顾' },
      originEra: 'whalelife',
      related: { diary: diary.date },
      status: 'active',
      importance: 'normal',
      subject: 'persona',
      world: 'real',
      certainty: 'stated',
    }));
  }

  for (const ev of snap.events ?? []) {
    const time = parseExplicitTime(ev.at);
    events.push(makeBaseEvent({
      id: `wevt:${ev.id}`,
      type: `world.${ev.type}`,
      category: 'daily',
      title: `调度事件：${ev.type}`,
      summary: `来源：${ev.source}`,
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: time.occurredAt,
      recordedMs: ev.at,
      precision: 'instant',
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: 'world-event', id: ev.id, label: '本地生活调度' },
      originEra: 'whalelife',
      status: 'active',
      importance: 'raw',
      subject: 'persona',
      world: 'real',
      certainty: 'stated',
    }));
  }

  if (typeof world.thoughts?.list === 'function') {
    for (const scope of ['web', 'qq']) {
      let items = [];
      try { items = world.thoughts.list(scope, { includeClosed: true }) ?? []; } catch { items = []; }
      for (const item of items) {
        if (!item?.id || !item.body) continue;
        const time = parseExplicitTime(item.created ?? item.updated);
        events.push(makeBaseEvent({
          id: `wthought:${item.id}`,
          type: 'thought.world',
          category: 'thought',
          title: trimText(item.body, 72),
          summary: [...item.body].length > 72 ? trimText(item.body, 180) : '',
          occurredAt: time.occurredAt,
          occurredMs: time.occurredMs,
          recordedAt: time.occurredAt,
          recordedMs: item.created ?? item.updated,
          updatedAt: toBeijingIso(item.updated),
          precision: time.precision,
          dayKey: time.dayKey,
          timeLabel: time.timeLabel,
          source: { kind: 'world-thought', id: item.id, label: item.author === 'owner' ? '千夏留言' : '千星念头' },
          originEra: 'whalelife',
          status: item.status || 'active',
          importance: 'normal',
          subject: item.author === 'owner' ? 'owner' : 'persona',
          world: 'real',
          certainty: 'stated',
        }));
      }
    }
  }

  return events;
}

function projectQQ(qqDbPath) {
  if (!qqDbPath || !existsSync(qqDbPath)) return [];
  let db;
  try {
    db = new DatabaseSync(qqDbPath, { open: true, readOnly: true, timeout: 1000 });
    const hasBodies = Boolean(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qq_bodies'").get(),
    );
    if (!hasBodies) return [];
    const rows = db.prepare(`
      SELECT b.account, b.kind, b.peer, b.id, b.at, b.sender, b.text, b.answer, r.status
      FROM qq_bodies b
      JOIN qq_receipts r USING(account, kind, peer, id)
      WHERE r.status <> 'recalled'
      ORDER BY b.at DESC
      LIMIT 400
    `).all();

    const events = [];
    for (const row of rows) {
      const text = typeof row.text === 'string' ? row.text.trim() : '';
      if (!text) continue;
      const isGroup = row.kind === 'group';
      const time = parseExplicitTime(row.at);
      events.push(makeBaseEvent({
        id: `qq:${row.kind}:${row.peer}:${row.id}`,
        type: isGroup ? 'chat.qq.group' : 'chat.qq.private',
        category: 'daily',
        title: `${isGroup ? 'QQ 群聊' : 'QQ 私聊'}：${trimText(text, 60)}`,
        summary: row.answer ? `千星回复：${trimText(row.answer, 140)}` : '',
        occurredAt: time.occurredAt,
        occurredMs: time.occurredMs,
        recordedAt: time.occurredAt,
        recordedMs: row.at,
        precision: 'instant',
        dayKey: time.dayKey,
        timeLabel: time.timeLabel,
        source: {
          kind: 'qq-chat',
          id: `${row.account}:${row.kind}:${row.peer}:${row.id}`,
          chatKind: row.kind,
          label: isGroup ? 'QQ 群聊记录' : 'QQ 私聊记录',
        },
        originEra: 'whalelife',
        related: { messages: [`qq:${row.kind}:${row.peer}:${row.id}`] },
        status: 'active',
        importance: 'raw',
        subject: isGroup ? 'third-party' : 'joint',
        world: 'real',
        certainty: 'stated',
        scope: isGroup ? 'group' : 'private',
      }));
    }
    return events;
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

function projectSkills(dataRoot) {
  if (!dataRoot) return [];
  const dir = join(dataRoot, 'skills');
  if (!existsSync(dir)) return [];
  const events = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  for (const name of names) {
    if (!name.endsWith('.md')) continue;
    const full = join(dir, name);
    let stat;
    try { stat = statSync(full); } catch { continue; }
    if (!stat.isFile() || stat.size > MAX_TEXT_READ) continue;
    let body;
    try { body = readFileSync(full, 'utf8'); } catch { continue; }
    if (/^retired\s*:\s*true\b/imu.test(body.slice(0, 400))) continue;
    const stem = name.replace(/\.md$/u, '');
    const title = firstHeadingOrLine(body, stem);
    const time = extractTextDate(body) ?? parseExplicitTime(null);
    events.push(makeBaseEvent({
      id: `skill:${stem}`,
      type: 'growth.skill',
      category: 'growth',
      title: `沉淀经验：${title}`,
      summary: excerptBody(body, 140),
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(Math.floor(stat.mtimeMs)),
      recordedMs: Math.floor(stat.mtimeMs),
      precision: time.precision,
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: 'skill', id: stem, label: '经验与技能' },
      originEra: /^\d{2}-/u.test(stem) ? 'dsh' : 'whalelife',
      status: 'active',
      importance: 'normal',
      subject: 'persona',
      world: 'real',
      certainty: 'stated',
    }));
  }
  return events;
}

/**
 * 跨源去重与置顶叠加：
 * - 同一天出现相同正文的记录（例如手工记忆与同一手记）合并关联，不重复显示。
 * - 将 qx_timeline_marks 叠加到当前合法事件上；已被撤回的事件不在事件集中，绝不会因存在 mark 而复活。
 */
function deduplicateAndApplyMarks(events, marks) {
  const byId = new Map();
  const textDedup = new Map();
  const out = [];

  for (const ev of events) {
    if (byId.has(ev.id)) continue;
    // Deduplicate same-day exact same text across memory + notebook/diary sources
    if (ev.dayKey !== 'unknown' && (ev.source.kind === 'memory' || ev.source.kind === 'notebook')) {
      const fp = `${ev.dayKey}|${ev.category}|${folded(ev.title)}`;
      const existing = textDedup.get(fp);
      if (existing && existing.source.kind !== ev.source.kind) {
        if (ev.source.kind === 'memory') {
          existing.related.memories = [...new Set([...(existing.related.memories ?? []), ev.source.id])];
        }
        continue;
      }
      textDedup.set(fp, ev);
    }

    const mark = marks?.get(ev.id);
    if (mark) {
      ev.pinned = mark.pinned;
      if (mark.importance) ev.importance = mark.importance;
      if (mark.note) ev.note = mark.note;
    }
    byId.set(ev.id, ev);
    out.push(ev);
  }

  // Detect earliest dated non-raw event as an origin anchor if none marked milestone yet
  let earliest = null;
  for (const ev of out) {
    if (ev.dayKey === 'unknown' || ev.importance === 'raw' || ev.source.kind === 'asset-batch' || ev.source.kind === 'migration-batch') {
      continue;
    }
    if (!earliest || ev.dayKey < earliest.dayKey) earliest = ev;
  }
  if (earliest && earliest.importance === 'normal' && !marks?.has(earliest.id)) {
    earliest.importance = 'important';
  }

  return out;
}

export function projectTimeline({
  memoryDb,
  owner,
  assets = null,
  world = null,
  qqDbPath = null,
  dataRoot = null,
  marks = new Map(),
  textMetaCache = new Map(),
  now = Date.now,
}) {
  const nowMs = now();
  const raw = [
    ...(memoryDb ? projectMemories(memoryDb, owner, nowMs) : []),
    ...(memoryDb ? projectPrivateDiaries(memoryDb) : []),
    ...(memoryDb ? projectModelSwitches(memoryDb, owner) : []),
    ...(memoryDb ? projectDesktopDialogue(memoryDb, owner) : []),
    ...projectVaultAssets(assets, textMetaCache),
    ...projectWorld(world),
    ...projectQQ(qqDbPath),
    ...projectSkills(dataRoot),
  ];
  return deduplicateAndApplyMarks(raw, marks);
}

export { ONE_DAY };
