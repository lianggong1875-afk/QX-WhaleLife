/** 时间线最小持久化层：在现有 qx-memory.sqlite 维护 qx_timeline_marks 叠加表，并复用权威 qx_memories 写入手动/千星补记事件。 */
import { randomUUID } from 'node:crypto';
import { bindOwnerLedger } from '../continuity/arbiter.mjs';
import { digest, folded, normalize } from '../migration/format.mjs';
import { UNSAFE_TEXT_RE as unsafe } from '../memory/core/select.mjs';
import { sqliteDataStamp } from './reader.mjs';
import { parseExplicitTime } from './time.mjs';

export const IMPORTANCE_LEVELS = Object.freeze(['milestone', 'important', 'normal', 'raw']);
const MEMORY_KINDS = new Set(['history', 'event', 'relationship', 'commitment', 'preference', 'identity', 'state']);
const SUBJECTS = new Set(['owner', 'persona', 'joint', 'third-party']);
const WORLDS = new Set(['real', 'virtual', 'dream', 'creative']);
const CERTAINTIES = new Set(['stated', 'uncertain']);
const ACTORS = new Set(['owner', 'persona']);

const MARKS_DDL = `
  CREATE TABLE IF NOT EXISTS qx_timeline_marks (
    owner TEXT NOT NULL,
    event_id TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1)),
    importance TEXT CHECK(importance IS NULL OR importance IN ('milestone', 'important', 'normal', 'raw')),
    note TEXT,
    actor TEXT NOT NULL CHECK(actor IN ('owner', 'persona')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(owner, event_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS qx_timeline_marks_pinned
    ON qx_timeline_marks(owner, pinned, updated_at DESC);
`;

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > maxLen || unsafe.test(trimmed)) return null;
  return trimmed;
}

function cleanOptionalNote(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw Error('感想备注必须是文字。');
  const trimmed = value.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > 600 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(trimmed)) {
    throw Error('感想备注过长或包含非法字符。');
  }
  return trimmed;
}

function validateMarkInput({ eventId, pinned, importance, note, actor, expectedUpdatedAt }) {
  if (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 200 || unsafe.test(eventId)) {
    throw Error('事件标识无效。');
  }
  if (!ACTORS.has(actor)) throw Error('操作者身份无效。');
  if (importance !== undefined && importance !== null && importance !== '' && !IMPORTANCE_LEVELS.includes(importance)) {
    throw Error('重要性级别无效。');
  }
  if (pinned !== undefined && typeof pinned !== 'boolean') {
    throw Error('收藏标记必须是布尔值。');
  }
  if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null && !Number.isSafeInteger(expectedUpdatedAt)) {
    throw Error('并发版本时间戳无效。');
  }
  return cleanOptionalNote(note);
}

function prepareRecordedEvent(owner, {
  text,
  title,
  kind = 'event',
  occurredAt = null,
  subject,
  world = 'real',
  certainty = 'stated',
  actor = 'owner',
  importance = null,
  pinned = false,
  note = null,
}) {
  if (!ACTORS.has(actor)) throw Error('操作者身份无效。');
  const resolvedSubject = subject ?? (actor === 'persona' ? 'persona' : 'joint');
  if (!MEMORY_KINDS.has(kind)) throw Error('事件记忆类型无效。');
  if (!SUBJECTS.has(resolvedSubject)) throw Error('主体归属无效。');
  if (!WORLDS.has(world)) throw Error('场景归属无效。');
  if (!CERTAINTIES.has(certainty)) throw Error('确定性标记无效。');

  const cleanedTitle = title ? cleanText(String(title).replace(/[\r\n\t]/gu, ' '), 120) : null;
  const rawBody = typeof text === 'string' && text.trim() ? text : cleanedTitle ?? '';
  const cleanedBody = cleanText(rawBody.replace(/[\r\n\t]+/gu, ' '), 512);
  if (!cleanedBody) throw Error('事件内容不能为空或包含非法字符。');
  const finalText = cleanedTitle && cleanedTitle !== cleanedBody && !cleanedBody.startsWith(cleanedTitle)
    ? `${cleanedTitle}：${cleanedBody}`.slice(0, 512)
    : cleanedBody;

  const parsedTime = parseExplicitTime(occurredAt);
  if (!parsedTime) throw Error('日期格式无效，请使用 YYYY-MM-DD、YYYY-MM 或精确时间。');
  if (importance !== null && importance !== '' && !IMPORTANCE_LEVELS.includes(importance)) {
    throw Error('重要性级别无效。');
  }
  const cleanedNote = cleanOptionalNote(note);

  const sourceLabel = actor === 'persona' ? '千星时间线自记' : '主人时间线补记';
  const evidenceLabel = actor === 'persona' ? 'persona-timeline' : 'owner-timeline';
  const fileLabel = actor === 'persona' ? '千星时间线' : '桌面时间线';
  const externalId = 'timeline-' + randomUUID();

  const { item } = normalize({
    id: externalId,
    kind,
    text: finalText,
    source: sourceLabel,
    evidence: evidenceLabel,
    status: 'current',
    ...(parsedTime.occurredAt && parsedTime.precision !== 'unknown'
      ? { observedAt: parsedTime.precision === 'month' ? `${parsedTime.occurredAt}-01` : parsedTime.occurredAt.split('..')[0] }
      : {}),
  }, { file: fileLabel, line: 1, scopeId: owner, automatic: false });

  return {
    item,
    finalText,
    parsedTime,
    resolvedSubject,
    world,
    certainty,
    kind,
    actor,
    importance,
    pinned,
    cleanedNote,
    sourceLabel,
  };
}

function insertRecordedEvent(db, owner, upsertMark, payload, at) {
  const {
    item, finalText, parsedTime, resolvedSubject, world, certainty,
    kind, actor, importance, pinned, cleanedNote, sourceLabel,
  } = payload;
  const observedMs = parsedTime.occurredMs ?? at;
  const batchId = 'note-' + item.id.slice(4);
  const existingBatch = db.prepare('SELECT 1 FROM qx_batches WHERE owner=? AND batchId=?').get(owner, batchId);
  if (existingBatch) {
    const prior = db.prepare('SELECT id, text, status FROM qx_memories WHERE owner=? AND id=?').get(owner, item.id);
    return { id: item.id, eventId: `mem:${item.id}`, inserted: false, text: prior?.text ?? finalText };
  }

  db.prepare('INSERT INTO qx_batches VALUES(?,?,?,?,?,NULL,1,1)')
    .run(owner, batchId, item.id, 'owner-note', at);
  db.prepare('INSERT INTO qx_memories VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(
      owner, item.id, batchId, item.externalId, item.kind, item.text, item.source,
      item.sourceId, item.file, item.line, item.evidence, observedMs, null,
      parsedTime.occurredAt ?? null, null, 'current', 'current', '[]', at,
    );
  const changeRes = db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at,successor) VALUES(?,?,'created',?,NULL)")
    .run(owner, item.id, at);
  db.prepare('INSERT INTO qx_rulings(seq,actor,reason,ref) VALUES(?,?,?,NULL)')
    .run(changeRes.lastInsertRowid, actor, sourceLabel);

  const hasFactTimes = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_fact_times'").get(),
  );
  if (hasFactTimes) {
    db.prepare('INSERT OR REPLACE INTO qx_fact_times VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(owner, item.id, at, parsedTime.occurredAt, parsedTime.precision, observedMs, null, at, null, at, at);
  }

  const hasClaims = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_semantic_claims'").get(),
  );
  if (hasClaims) {
    const receiptId = 'tl-' + digest([owner, item.id]).slice(0, 32);
    const claimBody = JSON.stringify({
      subject: resolvedSubject,
      world,
      certainty,
      evidenceIds: [receiptId],
      persistence: kind === 'state' ? 'temporary' : 'lasting',
      ...(parsedTime.occurredAt ? { eventAt: parsedTime.occurredAt } : {}),
    });
    db.prepare("INSERT OR IGNORE INTO qx_semantic_receipts VALUES(?,?,?,?,?,?,?,?,'applied')")
      .run(owner, receiptId, 'timeline', 'timeline', item.id, digest(folded(item.text)), receiptId, at);
    db.prepare('INSERT OR REPLACE INTO qx_semantic_claims VALUES(?,?,?,?)')
      .run(owner, item.id, receiptId, claimBody);
  }

  const eventId = `mem:${item.id}`;
  const markImportance = importance || null;
  if (pinned || markImportance || cleanedNote) {
    upsertMark().run(owner, eventId, pinned ? 1 : 0, markImportance, cleanedNote ?? null, actor, at);
  }
  return { id: item.id, eventId, inserted: true, text: item.text, at };
}

export function openTimelineStore({ memory, owner, now = Date.now, readOnly = false }) {
  const ledger = bindOwnerLedger(memory, owner);
  const { db, tx, read } = ledger;
  if (!readOnly) {
    tx(() => db.exec(MARKS_DDL));
  }
  const hasMarks = () => Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qx_timeline_marks'").get(),
  );

  const stmts = {
    allMarks: () => (hasMarks()
      ? db.prepare('SELECT event_id AS eventId, pinned, importance, note, actor, updated_at AS updatedAt FROM qx_timeline_marks WHERE owner=?').all(owner)
      : []),
    getMark: () => (hasMarks()
      ? db.prepare('SELECT event_id AS eventId, pinned, importance, note, actor, updated_at AS updatedAt FROM qx_timeline_marks WHERE owner=? AND event_id=?')
      : null),
    upsertMark: () => db.prepare(`
      INSERT INTO qx_timeline_marks(owner, event_id, pinned, importance, note, actor, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner, event_id) DO UPDATE SET
        pinned = excluded.pinned,
        importance = excluded.importance,
        note = excluded.note,
        actor = excluded.actor,
        updated_at = excluded.updated_at
    `),
    deleteMark: () => db.prepare('DELETE FROM qx_timeline_marks WHERE owner=? AND event_id=?'),
  };

  function listMarks() {
    return read(() => {
      const map = new Map();
      for (const row of stmts.allMarks()) {
        map.set(row.eventId, {
          eventId: row.eventId,
          pinned: row.pinned === 1,
          importance: row.importance ?? null,
          note: row.note ?? null,
          actor: row.actor,
          updatedAt: row.updatedAt,
        });
      }
      return map;
    });
  }

  function alignQQMarks(changes) {
    if (readOnly || !changes.size) return;
    tx(() => {
      const move = db.prepare('UPDATE qx_timeline_marks SET event_id=? WHERE owner=? AND event_id=?');
      for (const [oldId, id] of changes) move.run(id, owner, oldId);
    });
  }

  function setMark({ eventId, pinned, importance, note, actor = 'owner', expectedUpdatedAt = undefined }) {
    if (readOnly) throw Error('当前时间线为只读模式。');
    const cleanedNote = validateMarkInput({ eventId, pinned, importance, note, actor, expectedUpdatedAt });

    return tx(() => {
      const existing = stmts.getMark()?.get(owner, eventId) ?? null;
      const currentUpdatedAt = existing?.updatedAt ?? null;
      if (expectedUpdatedAt !== undefined && currentUpdatedAt !== expectedUpdatedAt) {
        throw Object.assign(Error('这条标记刚在其他地方被修改过，请刷新后再保存。'), {
          statusCode: 409,
          code: 'mark_conflict',
          currentUpdatedAt,
        });
      }
      const nextPinned = pinned !== undefined ? pinned : existing?.pinned === 1;
      const nextImportance = importance === undefined
        ? (existing?.importance ?? null)
        : (importance === '' || importance === null ? null : importance);
      const nextNote = cleanedNote === undefined ? (existing?.note ?? null) : cleanedNote;
      const at = now();

      if (!nextPinned && nextImportance === null && nextNote === null) {
        if (existing) stmts.deleteMark().run(owner, eventId);
        return { eventId, pinned: false, importance: null, note: null, actor, updatedAt: at, cleared: true };
      }

      stmts.upsertMark().run(owner, eventId, nextPinned ? 1 : 0, nextImportance, nextNote, actor, at);
      return { eventId, pinned: nextPinned, importance: nextImportance, note: nextNote, actor, updatedAt: at };
    });
  }

  /**
   * 通过权威 qx_memories + qx_fact_times + qx_semantic_claims 写入手动补记或千星自主记录的事件。
   * 绝不创建第二套记忆生命周期。
   */
  function recordEvent(input) {
    if (readOnly) throw Error('当前时间线为只读模式。');
    const payload = prepareRecordedEvent(owner, input);
    return tx(() => insertRecordedEvent(db, owner, stmts.upsertMark, payload, now()));
  }

  function dataStamp() {
    return read(() => sqliteDataStamp(db));
  }

  return Object.freeze({
    db,
    owner,
    listMarks, alignQQMarks,
    setMark,
    recordEvent,
    dataStamp,
  });
}
