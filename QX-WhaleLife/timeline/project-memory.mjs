/** qx-memory.sqlite 投影模块：投影长期记忆、搬家导入里程碑、私密日记、模型切换与桌面原始对话。 */
import { dialogueVisibleSQL } from '../continuity/extract-store.mjs';
import { EMPTY_RELATED, excerptBody, makeBaseEvent, trimText } from './event.mjs';
import { isSafeMs, parseExplicitTime, toBeijingIso } from './time.mjs';

function memoryCategory(row, claim) {
  if (row.kind === 'identity') return 'origin';
  if (row.kind === 'relationship') return 'relationship';
  if (row.kind === 'commitment') return 'commitment';
  if (claim?.world === 'creative') return 'creation';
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
      if (row.origin === 'import' && parsed.precision === 'instant' && parsed.timeLabel === '00:00') {
        return parseExplicitTime(parsed.dayKey);
      }
      return parsed;
    }
  }
  if (isSafeMs(row.observedAt)) {
    const parsed = parseExplicitTime(row.observedAt);
    if (row.origin === 'import' && parsed.timeLabel === '00:00') {
      return parseExplicitTime(parsed.dayKey);
    }
    return parsed;
  }
  return parseExplicitTime(null);
}

function loadMemorySideTables(memoryDb, owner) {
  const tables = new Set(
    memoryDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name),
  );

  let factTimes = null;
  if (tables.has('qx_fact_times')) {
    const ftRows = memoryDb.prepare('SELECT id, eventAt, eventPrecision, importedAt FROM qx_fact_times WHERE owner=?').all(owner);
    if (ftRows.length) {
      factTimes = new Map();
      for (const row of ftRows) factTimes.set(row.id, row);
    }
  }

  let claims = null;
  if (tables.has('qx_semantic_claims') && tables.has('qx_semantic_receipts')) {
    const claimRows = memoryDb.prepare(`
      SELECT c.id, c.body, r.state
      FROM qx_semantic_claims c
      JOIN qx_semantic_receipts r ON c.owner = r.owner AND c.source = r.id
      WHERE c.owner = ?
    `).all(owner);
    if (claimRows.length) {
      claims = new Map();
      for (const row of claimRows) claims.set(row.id, row);
    }
  }

  // Only load non-trivial change rows (revisions, superseding, expiry, rulings) instead of 100k plain 'created' rows.
  let latestChanges = null;
  const changeRows = tables.has('qx_rulings')
    ? memoryDb.prepare(`
      SELECT c.id, c.seq, c.action, c.at, c.successor, r.reason
      FROM qx_memory_changes c
      LEFT JOIN qx_rulings r ON r.seq = c.seq
      WHERE c.owner = ? AND (c.action <> 'created' OR c.successor IS NOT NULL)
      ORDER BY c.seq ASC
    `).all(owner)
    : memoryDb.prepare(`
      SELECT id, seq, action, at, successor, NULL AS reason
      FROM qx_memory_changes
      WHERE owner = ? AND (action <> 'created' OR successor IS NOT NULL)
      ORDER BY seq ASC
    `).all(owner);
  if (changeRows.length) {
    latestChanges = new Map();
    for (const chg of changeRows) latestChanges.set(chg.id, chg);
  }

  return { factTimes, claims, latestChanges };
}

function resolveMemoryStatus(row, latestChange, nowMs) {
  if (row.status === 'superseded') return 'superseded';
  if (row.status === 'candidate') return 'candidate';
  if (isSafeMs(row.expiresAt) && row.expiresAt <= nowMs) return 'expired';
  if (row.kind === 'commitment' && latestChange?.action === 'superseded') return 'superseded';
  return 'active';
}

function buildMemoryEvent(row, { claim, factTime, latestChange, nowMs }) {
  const time = resolveMemoryTime(row, factTime);
  const hasHistory = Boolean(latestChange) || row.status === 'superseded';
  const status = resolveMemoryStatus(row, latestChange, nowMs);

  const recordedMs = row.createdAt;
  const createdIso = toBeijingIso(recordedMs);
  const importedAt = row.origin === 'import'
    ? createdIso
    : (factTime?.importedAt ? toBeijingIso(factTime.importedAt) : null);
  const updatedAt = latestChange?.at && latestChange.at !== recordedMs
    ? toBeijingIso(latestChange.at)
    : createdIso;
  const effectiveAt = row.observedAt === recordedMs
    ? createdIso
    : (row.observedAt === time.occurredMs && time.precision === 'instant'
      ? time.occurredAt
      : toBeijingIso(row.observedAt));
  const expiredAt = status === 'superseded' && latestChange?.at
    ? updatedAt
    : (row.expiresAt != null ? toBeijingIso(row.expiresAt) : null);

  const category = status === 'superseded' && latestChange?.successor
    ? 'growth'
    : memoryCategory(row, claim);
  const hasSuccessor = Boolean(latestChange?.successor);
  const hasEvidence = Array.isArray(claim?.evidenceIds) && claim.evidenceIds.length > 0;
  const related = hasSuccessor || hasEvidence
    ? {
      memories: hasSuccessor ? [row.id, latestChange.successor] : [row.id],
      ...(hasEvidence ? { messages: [...claim.evidenceIds] } : {}),
    }
    : EMPTY_RELATED;

  const textLen = row.text.length;
  return makeBaseEvent({
    id: `mem:${row.id}`,
    type: `memory.${row.kind}`,
    category,
    title: textLen <= 72 ? row.text.trim() : trimText(row.text, 72),
    summary: textLen > 72 ? trimText(row.text, 200) : '',
    occurredAt: time.occurredAt,
    occurredMs: time.occurredMs,
    recordedAt: createdIso,
    recordedMs,
    importedAt,
    updatedAt,
    effectiveAt,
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
    originEra: row.origin === 'import' ? 'dsh' : 'whalelife',
    related,
    status,
    importance: memoryImportance(row, hasHistory),
    subject: claim?.subject ?? (row.kind === 'identity' ? 'persona' : 'joint'),
    world: claim?.world ?? 'real',
    certainty: claim?.certainty ?? (status === 'candidate' ? 'uncertain' : 'stated'),
    scope: 'private',
    hasHistory,
  });
}

function projectImportBatches(memoryDb, owner, events) {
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
}

export function projectMemories(memoryDb, owner, nowMs) {
  let nextExpiry = Infinity;
  const events = [];
  const { factTimes, claims, latestChanges } = loadMemorySideTables(memoryDb, owner);

  const rows = memoryDb.prepare(`
    SELECT m.id, m.kind, m.text, m.source, m.observedAt, m.expiresAt, m.originalObservedAt, m.status, m.createdAt,
           b.origin
    FROM qx_memories m
    JOIN qx_batches b USING(owner, batchId)
    WHERE m.owner = ? AND b.withdrawnAt IS NULL AND m.status <> 'rejected'
  `).all(owner);

  for (const row of rows) {
    const claimRow = claims?.get(row.id) ?? null;
    if (claimRow?.state === 'withdrawn') continue;
    let claim = null;
    if (claimRow?.body) {
      try { claim = JSON.parse(claimRow.body); } catch { claim = null; }
    }
    if (row.status === 'current' && row.expiresAt > nowMs) nextExpiry = Math.min(nextExpiry, row.expiresAt);
    events.push(buildMemoryEvent(row, {
      claim,
      factTime: factTimes?.get(row.id) ?? null,
      latestChange: latestChanges?.get(row.id) ?? null,
      nowMs,
    }));
  }

  projectImportBatches(memoryDb, owner, events);
  return { events, nextExpiry };
}

export function projectPrivateDiaries(memoryDb) {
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

export function projectModelSwitches(memoryDb, owner) {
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

export function projectDesktopDialogue(memoryDb, owner) {
  const hasTable = Boolean(
    memoryDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_dialogue_rows'").get(),
  );
  if (!hasTable) return [];
  const rows = memoryDb.prepare(`
    SELECT r.id, r.sourceId, r.session, r.kind, r.happened, r.entry, b.source
    ${dialogueVisibleSQL}
      AND r.eligible = 1
      AND r.kind IN ('user', 'assistant')
    ORDER BY r.happened DESC
    LIMIT 600
  `).all(owner);

  const events = [];
  for (const row of rows) {
    let entry = null;
    try { entry = JSON.parse(row.entry); } catch { continue; }
    const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
    if (!text) continue;
    const time = parseExplicitTime(row.happened);
    const speaker = row.kind === 'user' ? '千夏说' : '千星回应';
    events.push(makeBaseEvent({
      id: `chat:${row.id}`,
      type: `chat.desktop.${row.kind}`,
      category: 'daily',
      title: `${speaker}：${trimText(text, 64)}`,
      summary: text.length > 64 ? trimText(text, 160) : '',
      occurredAt: time.occurredAt,
      occurredMs: time.occurredMs,
      recordedAt: time.occurredAt,
      recordedMs: row.happened,
      precision: 'instant',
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
