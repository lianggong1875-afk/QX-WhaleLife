/** 世界活动、QQ 聊天与技能档案投影模块：拆分生活事件层与按需加载的原始日志/聊天层。 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { excerptBody, firstHeadingOrLine, makeBaseEvent, MAX_TEXT_READ, trimText } from './event.mjs';
import { extractTextDate, parseExplicitTime, toBeijingIso } from './time.mjs';

export function projectWorldLife(world) {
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

export function projectWorldRaw(world) {
  if (!world || typeof world.snapshot !== 'function') return [];
  const snap = world.snapshot();
  const events = [];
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
  return events;
}

export function projectQQ(qqDbPath) {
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

export function projectSkills(dataRoot) {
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
