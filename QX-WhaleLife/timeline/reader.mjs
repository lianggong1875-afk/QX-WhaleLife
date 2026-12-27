/** 人生时间线事件正文与上下文读取器：按来源类型按需读取记忆修订史、日记原文、生活资料、相册详情与桌面/QQ 原始对话上下文。 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dialogueVisibleSQL } from '../continuity/extract-store.mjs';
import { qqDelivery } from './project-world.mjs';
import { letterRestriction } from '../migration/letter-access.mjs';
import { toBeijingIso } from './time.mjs';

const MAX_READ_CHARS = 16_000;

export function sqliteDataStamp(db) {
  if (!db) return '0';
  try {
    const ver = db.prepare('PRAGMA data_version').get().data_version;
    const chg = db.prepare('SELECT total_changes() AS n').get().n;
    return `${ver}:${chg}`;
  } catch {
    return '0';
  }
}

function readQQMessageDetail(qqDbPath, sourceId) {
  if (!qqDbPath || !existsSync(qqDbPath) || typeof sourceId !== 'string') return null;
  const parts = sourceId.split(':');
  if (parts.length < 4) return null;
  const [account, kind, peer, ...idParts] = parts;
  const id = idParts.join(':');
  let db;
  try {
    db = new DatabaseSync(qqDbPath, { open: true, readOnly: true, timeout: 1000 });
    const row = db.prepare(`
      SELECT b.at, b.sender, b.text, b.answer, b.display, r.status, r.receipt
      FROM qq_bodies b
      JOIN qq_receipts r USING(account, kind, peer, id)
      WHERE b.account=? AND b.kind=? AND b.peer=? AND b.id=? AND r.status <> 'recalled'
    `).get(account, kind, peer, id);
    if (!row) return null;
    const context = db.prepare(`
      SELECT b.id, b.at, b.sender, b.text, b.answer, r.status, r.receipt
      FROM qq_bodies b
      JOIN qq_receipts r USING(account, kind, peer, id)
      WHERE b.account=? AND b.kind=? AND b.peer=? AND r.status <> 'recalled' AND b.at BETWEEN ? AND ?
      ORDER BY b.at ASC
      LIMIT 12
    `).all(account, kind, peer, row.at - 1800_000, row.at + 1800_000);
    return { row, context };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    db?.close();
  }
}

function readMemoryDetail(memory, src, result) {
  const hist = memory.history(src.id);
  if (hist) {
    result.body = hist.record.text;
    result.history = {
      version: hist.record.version,
      changes: hist.changes.map((c) => ({
        version: c.version,
        action: c.action,
        at: toBeijingIso(c.at),
        actor: c.actor,
        reason: c.reason,
        successor: c.successor ? `mem:${c.successor}` : null,
      })),
      predecessors: (hist.predecessors ?? []).map((pid) => {
        const p = memory.history(pid)?.record;
        return { id: `mem:${pid}`, text: p?.text ?? '', status: p?.status ?? 'superseded' };
      }),
      successors: (hist.successors ?? []).map((sid) => {
        const s = memory.history(sid)?.record;
        return { id: `mem:${sid}`, text: s?.text ?? '', status: s?.status ?? 'current' };
      }),
    };
  }
  result.links.starmap = `../starmap/starmap.html#focus=${encodeURIComponent(src.id)}`;
  result.links.memory = '../life.html#memory';
  return result;
}

function readPrivateDiaryDetail(db, ev, src, result) {
  const row = db.prepare(
    "SELECT day, body, attempted_at FROM qx_private_diary WHERE day=? AND state='saved' AND body IS NOT NULL",
  ).get(src.id);
  result.body = row?.body ?? ev.summary;
  result.links.diary = `../life.html#journal-day=${encodeURIComponent(src.id)}`;
  result.links.starmap = `../starmap/starmap.html#focus=${encodeURIComponent('private-diary-' + src.id)}`;
  return result;
}

function readVaultDetail(vault, ev, src, result) {
  try {
    const text = vault.read(src.assetId, 128 * 1024).toString('utf8');
    result.body = text.length > MAX_READ_CHARS
      ? text.slice(0, MAX_READ_CHARS) + '\n\n（原文较长，已截断展示前 16000 字。）'
      : text;
  } catch {
    result.body = ev.summary || '该原档暂时不可读。';
  }
  if (src.kind === 'vault-diary') {
    result.links.diary = `../life.html#journal-day=${encodeURIComponent(ev.dayKey)}`;
  }
  result.links.starmap = `../starmap/starmap.html#focus=${encodeURIComponent(ev.title)}`;
  return result;
}

function readDesktopChatDetail(db, owner, ev, src, result) {
  const row = db.prepare(`
    SELECT r.seq, r.session, r.kind, r.happened, r.entry
    ${dialogueVisibleSQL} AND r.id = ?
  `).get(owner, src.id);
  if (row) {
    try {
      result.body = JSON.parse(row.entry).text ?? ev.title;
    } catch {
      result.body = ev.title;
    }
    const around = db.prepare(`
      SELECT r.id, r.kind, r.happened, r.entry
      ${dialogueVisibleSQL}
        AND r.session = ? AND r.eligible = 1 AND r.kind IN ('user', 'assistant')
        AND r.seq BETWEEN ? AND ?
      ORDER BY r.seq ASC
      LIMIT 10
    `).all(owner, row.session, Math.max(0, row.seq - 4), row.seq + 4);
    result.chatContext = around.map((item) => {
      let text = '';
      try { text = JSON.parse(item.entry)?.text ?? ''; } catch { text = ''; }
      return {
        id: item.id,
        speaker: item.kind === 'user' ? '千夏' : '千星',
        at: toBeijingIso(item.happened),
        text,
        current: item.id === src.id,
      };
    });
  }
  result.links.chat = '/#chat';
  return result;
}

function readQQChatDetail(qqDbPath, ev, src, result) {
  const detail = readQQMessageDetail(qqDbPath, src.id);
  if (!detail || detail.error) {
    result.restricted = '这条 QQ 记录已撤回或暂时不可用。';
    return result;
  }
  const { row } = detail;
  result.body = row.status === 'sent' && row.answer
    ? `对方：${row.text}\n\n千星已发送：${row.answer}`
    : `对方：${row.text}\n\n${qqDelivery(row)}`;
  result.chatContext = detail.context.map((item) => ({
    id: item.id,
    speaker: ev.scope === 'group' ? `群成员 ${item.sender}` : '千夏',
    at: toBeijingIso(item.at),
    text: item.text,
    answer: item.status === 'sent' ? item.answer : null,
    delivery: qqDelivery(item),
  }));
  result.links.qq = '../qq.html';
  return result;
}

export function readTimelineEventDetail(
  ev,
  { memory, storeDb, owner, assets, world, resolvedQqDb, skillsDir, related },
  { letterAccess = null, recallPaused = false } = {},
) {
  const result = {
    event: ev,
    body: null,
    history: null,
    chatContext: null,
    galleryItem: null,
    links: {},
    related,
    restricted: null,
  };

  const src = ev.source;
  if (ev.category === 'letter') {
    const ordinal = !letterAccess?.ordinals && (letterAccess?.blocked?.size || letterAccess?.allowed)
      ? assets?.notebook?.letterShelf().items.find(row => row.id === src.id)?.ordinal : undefined;
    result.restricted = recallPaused ? '记忆召回当前已暂停，暂不展开信件正文。'
      : letterRestriction(letterAccess, src.id, ordinal)?.[1] ?? null;
    if (result.restricted) return result;
    result.links.letters = '../assets.html#letters';
  }

  if (src.kind === 'memory') return readMemoryDetail(memory, src, result);
  if (src.kind === 'private-diary') return readPrivateDiaryDetail(storeDb, ev, src, result);

  if (src.kind === 'world-diary') {
    const diary = world?.snapshot?.()?.diaries?.find((d) => d.date === src.id && d.state === 'active');
    result.body = diary?.body ?? ev.summary;
    result.links.diary = `../life.html#journal-day=${encodeURIComponent(src.id)}`;
    return result;
  }

  if (src.assetId && assets?.vault) return readVaultDetail(assets.vault, ev, src, result);

  if ((src.kind === 'notebook' || src.kind === 'letter') && assets?.notebook) {
    const kind = src.notebookKind || (src.kind === 'letter' ? 'letter' : 'thought');
    try {
      const entry = assets.notebook.findEntry(kind, src.id, () => true);
      if (entry) result.body = entry.body || entry.title;
    } catch {
      result.body = ev.summary;
    }
    result.links.notebook = kind === 'letter' ? '../assets.html#letters' : '../assets.html#notebook';
    return result;
  }

  if (src.kind === 'gallery' && assets?.gallery) {
    try {
      result.galleryItem = assets.gallery.get(src.id);
      result.body = result.galleryItem?.description || ev.summary || '';
    } catch {
      result.body = ev.summary;
    }
    result.links.gallery = `../assets.html#art=${src.id}.${src.ref}`;
    return result;
  }

  if (src.kind === 'desktop-chat') return readDesktopChatDetail(storeDb, owner, ev, src, result);
  if (src.kind === 'qq-chat') return readQQChatDetail(resolvedQqDb, ev, src, result);

  if (src.kind === 'skill' && skillsDir) {
    const full = join(skillsDir, `${src.id}.md`);
    if (existsSync(full)) {
      try {
        result.body = readFileSync(full, 'utf8').slice(0, MAX_READ_CHARS);
      } catch {
        result.body = ev.summary;
      }
    }
    return result;
  }

  if (src.kind === 'cottage') {
    result.body = ev.title + (ev.summary ? '\n' + ev.summary : '');
    result.links.room = '../assets.html#room';
    return result;
  }

  result.body = ev.summary || ev.title;
  return result;
}
