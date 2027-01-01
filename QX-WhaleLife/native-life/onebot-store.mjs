/** 纯 OneBot v11 配置/事件校验及 SQLite 消息体、头像账本读写；不管理 WebSocket 连接或回执状态机，由 onebot.mjs 组合调用。 */
// Pure OneBot v11 config/event validation and SQLite body/avatar ledger helpers.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

const MODES = new Set(["mention", "listen"]);

function intId(value, pattern) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value);
  return pattern.test(text) ? text : null;
}

export const qqDisplayName = value => typeof value === 'string' ? value.trim().slice(0, 80) : '';
export const numeric = (value) => intId(value, /^[1-9][0-9]{0,19}$/);
export const actionId = (value) => intId(value, /^-?[1-9][0-9]{0,19}$/);

function partText(segments) {
  return segments.filter((s) => s?.type === "text" && typeof s.data?.text === "string")
    .map((s) => s.data.text).join("").trim();
}

function checkedIDs(list, label) {
  if (!Array.isArray(list) || list.length > 128 || list.some((id) => numeric(id) === null)) {
    throw Error("Invalid QQ " + label);
  }
  return new Set(list.map(numeric));
}

export function parseQQConfig(config) {
  if (config == null || config.enabled === false) return null;
  if (config.enabled !== true || !["observe", "reply"].includes(config.mode)) {
    throw Error("QQ access requires an explicit observe or reply mode");
  }
  const endpoint = new URL(config.url);
  const loopback = ["127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (endpoint.protocol !== "ws:" || !loopback || !endpoint.port ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw Error("QQ trial requires an explicit loopback WebSocket endpoint");
  }
  const account = numeric(config.account);
  if (!account) throw Error("QQ requires a fixed account ID");
  if (typeof config.accessToken !== "string" || !/^[!-~]{12,256}$/.test(config.accessToken)) {
    throw Error("QQ requires a separate test endpoint token");
  }
  const allowPrivate = checkedIDs(config.allowPrivate ?? [], "private allowlist");
  const groupList = config.groups ?? [];
  if (!Array.isArray(groupList) || groupList.length > 128) throw Error("Invalid QQ group allowlist");
  const groups = new Map();
  for (const scope of groupList) {
    const group = numeric(scope?.id);
    if (!group || groups.has(group) || !MODES.has(scope.mode)) throw Error("Invalid or duplicate QQ group scope");
    groups.set(group, scope.mode);
  }
  if (!allowPrivate.size && !groups.size) throw Error("QQ requires at least one allowlisted private chat or group");
  const reply = config.mode === "reply";
  if (reply && (config.confirmIsolatedTestAccount !== true || config.confirmFixedAccountEndpoint !== true)) {
    throw Error("QQ reply mode requires isolated test account and fixed-account endpoint acknowledgement");
  }
  const modelMode = config.modelMode ?? "offline";
  if (!["offline", "configured"].includes(modelMode) ||
      (modelMode === "configured" && config.confirmModelDataTransfer !== true)) {
    throw Error("QQ model data transfer requires separate explicit acknowledgement");
  }
  return { url: endpoint.href, account, accessToken: config.accessToken, allowPrivate, groups, reply, modelMode };
}

export function messageEvent(m, config) {
  if (m?.post_type !== "message" || numeric(m.self_id) !== config.account) return null;
  const sender = numeric(m.user_id), message = actionId(m.message_id);
  if (!sender || !message || sender === config.account) return null;
  const group = m.message_type === "group";
  if (!group && m.message_type !== "private") return null;
  if (!group && config.ownerOnly && (m.group_id != null || m.sub_type !== "friend")) return null;
  if (m.sender?.user_id != null && numeric(m.sender.user_id) !== sender) return null;
  const peer = group ? numeric(m.group_id) : sender;
  if (!peer || (group ? !config.groups.has(peer) : !config.allowPrivate.has(peer))) return null;
  // Never parse mention or reply metadata from someone’s visible text.
  if (!Array.isArray(m.message) || m.message.length > 96) return null;
  const addressed = !group || m.message.some((s) => s?.type === "at" && numeric(s.data?.qq) === config.account);
  const text = partText(m.message);
  // Keep only attachment kinds; OneBot URLs, names and local paths are not needed for a receipt.
  const media = ["image", "file"].filter((type) => m.message.some((segment) => segment?.type === type)).join(",") || null;
  if ((!text && !media) || text.length > 4000) return null;
  const kind = group ? "group" : "private";
  const quotes = m.message.filter((segment) => segment?.type === "reply");
  const replyTo = quotes.length === 1 ? actionId(quotes[0].data?.id) : null;
  // Names describe the UI only. They do not identify a sender or select a room.
  const nickname = (group && qqDisplayName(m.sender?.card)) || qqDisplayName(m.sender?.nickname);
  const roomName = group ? qqDisplayName(m.group_name) : nickname;
  const display = { ...(nickname && { nickname }), ...(roomName && { roomName }) };
  return { kind, sender, message, peer, text, replyTo, media, display,
    shouldReply: !!text && config.reply && (!group || (config.groups.get(peer) === "mention" && addressed)) };
}

export const QQ_HISTORY_LIMIT = 100;

const archiveKey = /^([0-9a-f]{64}):([1-9]\d{0,19}):(private|group):([1-9]\d{0,19})$/u;
const hasTable = (db, name) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const hasArchive = (db) => hasTable(db, "qq_bodies");
const bindingOf = (config) => createHash("sha256").update("onebot-v11\0" + config.url).digest("hex");
export const qqSavedRoomKey = (config, key) => [bindingOf(config), config.account, key].join(":");

function roomPictures(db, keys) {
  if (!keys.length || !hasTable(db, "qq_avatar")) return {};
  const get = db.prepare("SELECT webp FROM qq_avatar WHERE room=?");
  return Object.fromEntries(keys.flatMap((key) => {
    const bytes = get.get(key)?.webp;
    return bytes ? [[key, Buffer.from(bytes).toString("base64")]] : [];
  }));
}

export function readQQPictures(database, keys) {
  if (!keys.length || !existsSync(database)) return {};
  const db = new DatabaseSync(database, { readOnly: true });
  try { return roomPictures(db, keys); } finally { db.close(); }
}

function avatarBytes(value) {
  if (typeof value !== "string" || value.length > 12000 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) {
    throw Error("invalid QQ avatar");
  }
  const bytes = Buffer.from(value, "base64");
  // Chrome encodes the chosen crop as a small, opaque 96 × 96 WebP. No paths/URLs or metadata are stored.
  if (bytes.length < 30 || bytes.toString("base64") !== value || bytes.toString("ascii", 0, 4) !== "RIFF" ||
      bytes.readUInt32LE(4) !== bytes.length - 8 || bytes.toString("ascii", 8, 12) !== "WEBP") {
    throw Error("invalid QQ avatar");
  }
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = bytes.readUInt32LE(at + 4), end = at + 8 + size + (size % 2);
    if (end > bytes.length) break;
    if (size >= 10 && bytes.toString("ascii", at, at + 4) === "VP8 " && bytes.readUIntLE(at + 11, 3) === 0x2a019d &&
        (bytes.readUInt16LE(at + 14) & 0x3fff) === 96 && (bytes.readUInt16LE(at + 16) & 0x3fff) === 96) {
      const picture = Buffer.concat([bytes.subarray(0, 12), bytes.subarray(at, end)]);
      picture.writeUInt32LE(picture.length - 8, 4);
      return picture;
    }
    at = end;
  }
  throw Error("invalid QQ avatar");
}

export function writeQQPicture(database, key, image, archived) {
  const match = typeof key === "string" ? archiveKey.exec(key) : null;
  if (!match || !existsSync(database)) throw Error("unknown QQ room");
  const bytes = image === null ? null : avatarBytes(image);
  const db = new DatabaseSync(database);
  try {
    if (archived && (!hasArchive(db) || !db.prepare(
      "SELECT 1 FROM qq_bodies WHERE binding=? AND account=? AND kind=? AND peer=? LIMIT 1"
    ).get(...match.slice(1)))) throw Error("unknown saved QQ room");
    if (bytes) {
      db.exec("CREATE TABLE IF NOT EXISTS qq_avatar (room TEXT PRIMARY KEY,webp BLOB NOT NULL)");
      db.prepare("INSERT INTO qq_avatar VALUES (?,?) ON CONFLICT(room) DO UPDATE SET webp=excluded.webp").run(key, bytes);
    } else if (hasTable(db, "qq_avatar")) db.prepare("DELETE FROM qq_avatar WHERE room=?").run(key);
  } finally { db.close(); }
}

const bodyColumns = (db) => new Set(db.prepare("SELECT name FROM pragma_table_info('qq_bodies')").all()
  .map(({ name }) => name));

function parseDisplay(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const display = JSON.parse(value);
    return display && typeof display === "object" && !Array.isArray(display) ? display : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function readBodyRoom(db) {
  // Opening an older archive just to read it must not perform a migration.
  const columns = bodyColumns(db);
  const value = (name) => columns.has(name) ? "b." + name : "NULL";
  const query = db.prepare(`SELECT b.id,b.at,b.sender,b.text,b.answer,b.revision AS context,r.status,r.receipt AS answerId,
    ${value("replyTo")} AS replyTo,${value("display")} AS display,CASE WHEN r.status='recalled' THEN NULL ELSE ${value("media")} END AS media
    FROM qq_bodies b JOIN qq_receipts r USING(account,kind,peer,id)
    WHERE b.binding=? AND b.account=? AND b.kind=? AND b.peer=? ORDER BY b.rowid DESC LIMIT ?`);
  return (...params) => query.all(...params, QQ_HISTORY_LIMIT).reverse().map(({ display, ...row }) => {
    const metadata = parseDisplay(display);
    // Older archives may retain the payload after a successful receipt update.
    if (row.status === "recalled" || row.status === "answer_recalled") {
      row.answer = null;
      row.context = null;
      if (metadata) delete metadata.ranges;
    }
    if (metadata) row.display = metadata;
    return row;
  });
}

export function readSavedQQ(database, key) {
  const match = typeof key === "string" ? archiveKey.exec(key) : null;
  if (key != null && !match) throw Error("invalid saved QQ room");
  if (!existsSync(database)) return { archives: [] };
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    if (!hasArchive(db)) return { archives: [] };
    if (match) {
      const rows = readBodyRoom(db)(...match.slice(1)).map(({ context, ...row }) => row);
      return { savedRoom: { key, rows } };
    }
    const displayColumn = bodyColumns(db).has("display") ? "display" : "NULL";
    const archives = db.prepare(`SELECT binding,account,kind,peer,COUNT(*) AS count,MAX(at) AS at,${displayColumn} AS display
      FROM qq_bodies GROUP BY binding,account,kind,peer ORDER BY at DESC,peer`).all()
      .map(({ binding, account, kind, peer, count, at, display }) => {
        const name = parseDisplay(display)?.roomName;
        return { key: [binding, account, kind, peer].join(":"), account, kind, peer,
          name: typeof name === "string" ? name : null, source: binding.slice(0, 6), count, at };
      });
    const pictures = roomPictures(db, archives.map((room) => room.key));
    return { archives: archives.map((room) => ({ ...room, picture: pictures[room.key] })) };
  } finally { db.close(); }
}

// Keep the receipt table unchanged: rolling back the program must still recognize its receipts.
export function openBodyLedger(db, config) {
  db.exec("PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS qq_bodies (" +
    "binding TEXT NOT NULL, account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL," +
    "at INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL, answer TEXT, revision TEXT, replyTo TEXT, media TEXT, display TEXT," +
    "PRIMARY KEY(account,kind,peer,id), FOREIGN KEY(account,kind,peer,id) REFERENCES qq_receipts(account,kind,peer,id));" +
    "CREATE INDEX IF NOT EXISTS qq_body_room ON qq_bodies(binding,account,kind,peer)");
  const columns = bodyColumns(db);
  for (const name of ["replyTo", "media", "display"]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE qq_bodies ADD COLUMN ${name} TEXT`);
  }
  const binding = bindingOf(config), prefix = [binding, config.account];
  const room = "binding=? AND account=? AND kind=? AND peer=?";
  const insert = db.prepare("INSERT INTO qq_bodies(binding,account,kind,peer,id,at,sender,text,replyTo,media,display)" +
    " VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account,kind,peer,id) DO NOTHING");
  const displayOnly = db.prepare("UPDATE qq_bodies SET display=? WHERE " + room + " AND id=?");
  const answer = db.prepare("UPDATE qq_bodies SET display=?,answer=?,revision=? WHERE " + room + " AND id=?");
  const trim = db.prepare("DELETE FROM qq_bodies WHERE rowid IN (SELECT rowid FROM qq_bodies WHERE " + room +
    " ORDER BY rowid DESC LIMIT -1 OFFSET ?) RETURNING id,sender,length(text)>0 AS hadText");
  const read = readBodyRoom(db);
  return {
    add(msg, at) {
      const scope = [...prefix, msg.kind, msg.peer];
      const inserted = insert.run(...scope, msg.message, at, msg.sender, msg.text, msg.replyTo ?? null,
        msg.media ?? null, JSON.stringify(msg.display));
      if (!inserted.changes) return [];
      return trim.all(...scope, QQ_HISTORY_LIMIT).filter(({ hadText }) => hadText);
    },
    update(msg, result) {
      const scope = [...prefix, msg.kind, msg.peer, msg.message];
      const display = JSON.stringify(msg.display);
      if (result) answer.run(display, result.text, result.context ?? null, ...scope);
      else displayOnly.run(display, ...scope);
    },
    upgradeContexts(peer, upgrades) {
      const update = db.prepare("UPDATE qq_bodies SET revision=? WHERE " + room + " AND id=? AND revision=?");
      const changed = [];
      for (const item of upgrades) {
        if (update.run(item.next, ...prefix, "private", peer, item.row.id, item.row.context).changes) changed.push(item);
      }
      return changed;
    },
    read: (kind, peer) => read(...prefix, kind, peer),
  };
}

export function readQQMeaningSources(database, scopeKey, nativeIds) {
  const match = typeof scopeKey === "string" ? archiveKey.exec(scopeKey) : null;
  if (!match || !nativeIds?.length || !existsSync(database)) return [];
  const wanted = new Set(nativeIds);
  const db = new DatabaseSync(database, { readOnly: true, timeout: 1000 });
  try {
    if (!hasArchive(db)) return [];
    const rows = readBodyRoom(db)(...match.slice(1));
    const prior = [];
    const out = [];
    for (const row of rows) {
      if (row.status === "recalled" || row.id.startsWith("life:") || typeof row.text !== "string") continue;
      const text = row.text.trim();
      if (!text) continue;
      if (wanted.has(row.id)) out.push({ id: row.id, text, prior: prior.slice(-2) });
      prior.push(text);
    }
    return out;
  } finally { db.close(); }
}

/**
 * @param {string} database
 * @param {{owner?:string|number, since?:number, at?:number, limit?:number}} [options]
 */
export function readConsentedQQOwnerDay(database, { owner, since, at, limit = 64 } = {}) {
  const peer = numeric(owner);
  if (!peer || !Number.isSafeInteger(since) || !Number.isSafeInteger(at) || at < since || !existsSync(database)) {
    return [];
  }
  const db = new DatabaseSync(database, { readOnly: true, timeout: 1000 });
  try {
    if (!hasArchive(db)) return [];
    const rows = db.prepare(
      "SELECT b.id,b.at,b.text,b.answer,r.status FROM qq_bodies b " +
      "JOIN qq_receipts r USING(account,kind,peer,id) " +
      "WHERE b.kind='private' AND b.peer=? AND b.at>=? AND b.at<=? " +
      "AND r.status NOT IN('recalled','answer_recalled') " +
      "ORDER BY b.at DESC,b.rowid DESC LIMIT ?",
    ).all(peer, since, at, Math.min(100, Math.max(1, limit)));
    const lines = [];
    for (const row of rows.reverse()) {
      const isProactive = typeof row.id === 'string' && row.id.startsWith('life:');
      if (!isProactive && typeof row.text === 'string' && row.text.trim()) {
        lines.push({ role: 'user', at: row.at, text: row.text.trim(), channel: 'qq' });
      }
      if (row.status === 'sent' && typeof row.answer === 'string' && row.answer.trim()) {
        lines.push({ role: 'assistant', at: Math.min(at, row.at + 1), text: row.answer.trim(), channel: 'qq' });
      }
    }
    return lines;
  } finally {
    db.close();
  }
}

export function clearQQHistory(database) {
  if (!existsSync(database)) return;
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA secure_delete=ON;");
    if (hasArchive(db)) db.exec("DELETE FROM qq_bodies;");
    if (hasTable(db, "qq_avatar")) db.exec("DELETE FROM qq_avatar;");
  } finally { db.close(); }
}
