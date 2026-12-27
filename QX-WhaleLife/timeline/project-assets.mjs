/** qx-assets.sqlite 投影模块：投影搬家批次、私人手记/信件、旧家日记与认识页、相册画作/音频去重与日期恢复、小屋与节律事件。 */
import { readMetadata } from '../assets/gallery-meta.mjs';
import { supported as isSupportedMedia } from '../assets/gallery-media.mjs';
import {
  excerptBody,
  firstHeadingOrLine,
  firstMarkdownHeading,
  makeBaseEvent,
  MAX_TEXT_READ,
  trimText,
} from './event.mjs';
import { extractPathDate, extractTextDate, parseExplicitTime, toBeijingIso } from './time.mjs';

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function leafName(path) {
  return path.split('/').at(-1).replace(/\.[^.]+$/u, '');
}

function readCachedAssetMeta(vault, entry, textMetaCache) {
  const cacheKey = `${entry.id}:${entry.hash}`;
  if (textMetaCache.has(cacheKey)) return textMetaCache.get(cacheKey);
  let info = { heading: null, title: null, summary: '', parsedTime: null };
  if (entry.size <= MAX_TEXT_READ) {
    try {
      const text = vault.read(entry.id, MAX_TEXT_READ).toString('utf8');
      const fallbackName = leafName(entry.name);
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

function projectMoveBatches(db, owner, batchRows, events) {
  const labels = new Map();
  if (hasTable(db, 'qx_asset_origin_label')) {
    for (const row of db.prepare('SELECT sourceId, label FROM qx_asset_origin_label WHERE owner=?').all(owner)) {
      labels.set(row.sourceId, row.label);
    }
  }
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
}

function projectNotebookEntries(db, owner, vault, activeById, batchById, textMetaCache, events) {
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
      const leaf = leafName(ref.name);
      const isLetter = row.kind === 'letter';
      events.push(makeBaseEvent({
        id: isLetter ? `letter:${ref.id}` : `note:${row.id}`,
        type: isLetter ? 'letter.vault' : `notebook.${row.kind}`,
        category: isLetter ? 'letter' : row.kind === 'diary' ? 'diary' : 'thought',
        title: isLetter ? leaf : (meta.title || leaf),
        summary: isLetter ? '' : meta.summary,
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
    const time = fromOldHome ? (extracted ?? parseExplicitTime(null)) : parseExplicitTime(row.createdAt);
    const category = row.kind === 'letter' ? 'letter' : row.kind === 'diary' ? 'diary' : 'thought';
    const label = row.kind === 'wish'
      ? '愿望信箱'
      : row.kind === 'letter'
        ? '私人信匣'
        : row.kind === 'diary'
          ? '私人日记'
          : '念头池';
    events.push(makeBaseEvent({
      id: `note:${row.id}`,
      type: `notebook.${row.kind}`,
      category,
      title: row.title,
      summary: row.kind === 'letter' ? '' : excerptBody(row.body, 150),
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: toBeijingIso(row.createdAt),
      recordedMs: row.createdAt,
      importedAt: fromOldHome ? toBeijingIso(row.createdAt) : null,
      updatedAt: toBeijingIso(row.updatedAt),
      precision: time.precision,
      dayKey: time.dayKey,
      timeLabel: time.timeLabel,
      source: { kind: row.kind === 'letter' ? 'letter' : 'notebook', id: row.id, notebookKind: row.kind, label },
      originEra: fromOldHome ? 'dsh' : 'whalelife',
      status: row.status,
      importance: row.kind === 'letter' || row.kind === 'diary' ? 'important' : 'normal',
      subject: 'persona',
      world: 'real',
      certainty: 'stated',
    }));
  }
  return referencedVaultIds;
}

function projectTextAssets(vault, active, referencedVaultIds, batchById, textMetaCache, events) {
  const vaultDiaryByDay = new Map();
  for (const item of active) {
    if (referencedVaultIds.has(item.id)) continue;
    if (item.kind !== 'markdown' && item.kind !== 'text') continue;
    const spec = classifyTextAsset(item.name);
    if (!spec) continue;
    const batch = batchById.get(item.batchId);
    const meta = readCachedAssetMeta(vault, item, textMetaCache);
    const time = extractPathDate(item.name) ?? meta.parsedTime ?? parseExplicitTime(null);
    const leaf = leafName(item.name);

    if (spec.kind === 'vault-diary' && time.dayKey !== 'unknown') {
      const existing = vaultDiaryByDay.get(time.dayKey);
      if (existing) {
        if (!existing.related.assets.includes(item.id)) existing.related.assets.push(item.id);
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

    const id = spec.kind === 'vault-letter'
      ? `letter:${item.id}`
      : spec.kind === 'vault-wiki'
        ? `wiki:${item.id}`
        : `doc:${item.id}`;
    events.push(makeBaseEvent({
      id,
      type: spec.kind,
      category: spec.category,
      title: spec.kind === 'vault-letter' ? leaf : (meta.title || leaf),
      summary: spec.kind === 'vault-letter' ? '' : meta.summary,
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
}

function recoverMediaTime(refs, merged) {
  let time = merged.created ? parseExplicitTime(merged.created) : null;
  if (!time || time.precision === 'unknown') {
    for (const r of refs) {
      const fromPath = extractPathDate(r.name);
      if (fromPath) {
        time = fromPath;
        break;
      }
    }
  }
  if ((!time || time.precision === 'unknown') && merged.saved) {
    time = parseExplicitTime(merged.saved);
  }
  return time ?? parseExplicitTime(null);
}

function projectMediaAssets(db, owner, vault, active, batchById, events) {
  const mediaEntries = active.filter(isSupportedMedia);
  const { inherited } = readMetadata(vault, active, mediaEntries);
  const galleryOverlays = new Map();
  if (hasTable(db, 'qx_asset_gallery')) {
    for (const row of db.prepare('SELECT digest, edits FROM qx_asset_gallery WHERE owner=?').all(owner)) {
      try { galleryOverlays.set(row.digest, JSON.parse(row.edits)); } catch { /* skip invalid overlay json */ }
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

    const recoveredTime = recoverMediaTime(refs, merged);
    const earliestImportMs = Math.min(...refs.map((r) => batchById.get(r.batchId)?.createdAt ?? Infinity));
    const importedAt = Number.isFinite(earliestImportMs) ? toBeijingIso(earliestImportMs) : null;
    const isFeatured = merged.collection === 'featured' || merged.favorite === true || refs.some((r) => /精选画/u.test(r.name));
    const isImage = first.kind === 'image';
    const rawTitle = merged.title || leafName(first.name);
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
      media: { kind: isImage ? 'image' : 'audio', id: hash, ref: first.id, mime: first.mime, size: first.size },
    }));
  }
}

function projectCottageEvents(db, owner, events) {
  if (!hasTable(db, 'qx_cottage_event')) return;
  const rows = db.prepare('SELECT world, base, n, at, title FROM qx_cottage_event WHERE owner=? ORDER BY at DESC LIMIT 500').all(owner);
  for (const row of rows) {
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

function projectRhythmReceipts(db, owner, events) {
  if (!hasTable(db, 'qx_rhythm_receipt')) return;
  const rows = db.prepare('SELECT rev, event, at, title, note, evidence FROM qx_rhythm_receipt WHERE owner=? ORDER BY rev DESC LIMIT 200').all(owner);
  for (const row of rows) {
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

export function projectVaultAssets(assets, textMetaCache) {
  if (!assets?.vault) return [];
  const { vault, db } = assets;
  const owner = vault.owner;
  const events = [];

  const batchRows = db.prepare(
    "SELECT batchId, sourceId, createdAt, count FROM ax_batch WHERE owner=? AND state='committed' ORDER BY seq ASC",
  ).all(owner);
  const batchById = new Map(batchRows.map((b) => [b.batchId, b]));
  const active = vault.list();
  const activeById = new Map(active.map((item) => [item.id, item]));

  projectMoveBatches(db, owner, batchRows, events);
  const referencedVaultIds = projectNotebookEntries(db, owner, vault, activeById, batchById, textMetaCache, events);
  projectTextAssets(vault, active, referencedVaultIds, batchById, textMetaCache, events);
  projectMediaAssets(db, owner, vault, active, batchById, events);
  projectCottageEvents(db, owner, events);
  projectRhythmReceipts(db, owner, events);

  return events;
}
