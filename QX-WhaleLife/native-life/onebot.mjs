/** OneBot v11 WebSocket 传输、回执去重/不重放状态机与重连调度；不解析模型语义，仅依赖 node:* 与同目录 onebot-store.mjs。 */
// 部署时扁平拷入 plugins/qx-life/onebot.mjs，仅允许 node:* 与 ./onebot-store.mjs，禁止跨目录相对导入。
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  numeric, actionId, qqDisplayName, parseQQConfig, messageEvent, QQ_HISTORY_LIMIT, qqSavedRoomKey,
  readQQPictures, writeQQPicture, readSavedQQ, openBodyLedger, clearQQHistory,
} from "./onebot-store.mjs";

export {
  parseQQConfig, messageEvent, QQ_HISTORY_LIMIT, qqSavedRoomKey,
  readQQPictures, writeQQPicture, readSavedQQ, clearQQHistory,
};

const BYTES = 256 * 1024;
const MAX_JOBS = 32;
const MAX_RECEIPTS = 100_000;
const PRUNE_RECEIPT_BATCH = 1000;
const RECOVER_SQL =
  "UPDATE qq_receipts SET status = 'uncertain' WHERE status = 'submitting'; " +
  "UPDATE qq_receipts SET status = 'interrupted' WHERE status = 'accepted';";

const toPeerId = (peer) => {
  const value = Number(peer);
  return Number.isSafeInteger(value) ? value : peer;
};

const replyReceipt = (reply) =>
  reply.status === "ok" && reply.retcode === 0 ? actionId(reply.data?.message_id) : null;

function openReceiptDatabase(database) {
  // A concurrent archive read can briefly hold the lock needed to commit a recall.
  const db = new DatabaseSync(database, { timeout: 1000 });
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS qq_receipts (
      account TEXT NOT NULL,
      kind TEXT NOT NULL,
      peer TEXT NOT NULL,
      id TEXT NOT NULL,
      status TEXT NOT NULL,
      receipt TEXT,
      updated INTEGER NOT NULL,
      PRIMARY KEY(account, kind, peer, id)
    );
    ${RECOVER_SQL}`);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

function atomic(db, fn) {
  db.exec("BEGIN");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function prepareReceiptStore(db) {
  const claim = db.prepare("INSERT OR IGNORE INTO qq_receipts VALUES (?, ?, ?, ?, 'accepted', NULL, ?)");
  const update = db.prepare("UPDATE qq_receipts SET status = ?, receipt = ?, updated = ? " +
    "WHERE account = ? AND kind = ? AND peer = ? AND id = ? AND status NOT IN ('recalled','answer_recalled')");
  // A send already in flight can still be confirmed after withdrawal. Keep only its IDs.
  const withdrawnIds = db.prepare("UPDATE qq_receipts SET receipt=? WHERE account=? AND kind=? AND peer=? AND id=?" +
    " AND status IN ('recalled','answer_recalled') RETURNING status");
  const hasStatus = db.prepare("SELECT 1 FROM qq_receipts WHERE account=? AND kind=? AND peer=? AND id=? AND status=?");
  // A repeated answer notice must not also withdraw an inbound message that reused its ID.
  const withdrawAnswer = db.prepare(`UPDATE qq_receipts
    SET status=CASE WHEN status='recalled' THEN status ELSE 'answer_recalled' END, updated=?
    WHERE rowid=(SELECT rowid FROM qq_receipts WHERE account=? AND kind=? AND peer=?
      AND instr(',' || receipt || ',', ',' || ? || ',') > 0 ORDER BY rowid DESC LIMIT 1)
    RETURNING id,status,1 AS isAnswer`);
  const withdrawIncoming = db.prepare(`UPDATE qq_receipts SET status='recalled', updated=?
    WHERE account=? AND kind=? AND peer=? AND id=? RETURNING id,status`);
  const earlyRecall = db.prepare("INSERT INTO qq_receipts VALUES (?, ?, ?, ?, 'recalled', NULL, ?)");
  let count = db.prepare("SELECT COUNT(*) AS n FROM qq_receipts").get().n;
  const hasBodies = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'qq_bodies'").get();
  // Archives predating display metadata can also be mounted without history retention.
  const hasDisplay = hasBodies && db.prepare("SELECT 1 FROM pragma_table_info('qq_bodies') WHERE name='display'").get();
  const clearReply = hasBodies ? db.prepare("UPDATE qq_bodies SET answer=NULL,revision=NULL" +
    (hasDisplay ? ",display=CASE WHEN json_valid(display) THEN json_remove(display,'$.ranges') END" : "") +
    " WHERE account=? AND kind=? AND peer=? AND id=?") : null;
  function recall(account, kind, peer, message) {
    let inserted = false;
    const row = atomic(db, () => {
      const at = Date.now();
      const match = withdrawAnswer.get(at, account, kind, peer, message) ??
        withdrawIncoming.get(at, account, kind, peer, message);
      if (match) {
        clearReply?.run(account, kind, peer, match.id);
      } else if (ensureCapacity()) {
        // Reserve the inbound key without a body. A known answer ID must never reserve this key.
        earlyRecall.run(account, kind, peer, message, at);
        inserted = true;
      }
      return match;
    });
    if (inserted) count++;
    return row;
  }

  // Prune oldest finished receipts first. Active statuses and rows still backed
  // by a body-ledger entry are protected so deduplication and outcomes stay intact.
  const pruneOldReceipts = db.prepare(hasBodies ? `DELETE FROM qq_receipts WHERE rowid IN (
      SELECT r.rowid FROM qq_receipts r
      WHERE r.status NOT IN ('accepted', 'submitting', 'uncertain')
        AND NOT EXISTS (
          SELECT 1 FROM qq_bodies b
          WHERE b.account = r.account AND b.kind = r.kind AND b.peer = r.peer AND b.id = r.id
        )
      ORDER BY r.updated ASC, r.rowid ASC LIMIT ?
    )` : `DELETE FROM qq_receipts WHERE rowid IN (
      SELECT rowid FROM qq_receipts WHERE status NOT IN ('accepted', 'submitting', 'uncertain')
      ORDER BY updated ASC, rowid ASC LIMIT ?
    )`);
  const tally = db.prepare("SELECT status, COUNT(*) AS count FROM qq_receipts GROUP BY status");

  function prune(limit = PRUNE_RECEIPT_BATCH) {
    if (count < MAX_RECEIPTS) return 0;
    const removed = pruneOldReceipts.run(limit).changes;
    if (removed) count = Math.max(0, count - removed);
    return removed;
  }

  function ensureCapacity() {
    while (count >= MAX_RECEIPTS) if (!prune()) return false;
    return true;
  }

  function actions() {
    return Object.fromEntries(tally.all().map(({ status, count: statusCount }) => [status, statusCount]));
  }

  return {
    db, claim, update, withdrawnIds, hasStatus, recall, prune, ensureCapacity, actions,
    increment() { count++; },
    get count() { return count; },
  };
}

function transportHelpers(rt, WebSocket) {
  return {
    isLiveSocket: (ws) => !rt.closing && ws === rt.socket && rt.state === "ready" && ws.readyState === WebSocket.OPEN,
    failPending: (ws) => {
      for (const pending of [...rt.pending.values()]) if (!ws || pending.ws === ws) pending.finish(null);
    },
  };
}

function rejectBinding(rt, ws, reason, onRevoked, failPending) {
  if (ws !== rt.socket || rt.closing) return;
  rt.state = reason;
  clearTimeout(rt.reconnectTimer);
  ws.removeAllListeners("close");
  failPending(ws);
  rt.turns.clear();
  ws.terminate();
  onRevoked?.(reason);
}

function rpc(rt, WebSocket, timeout, ws, action, params = {}, onReply) {
  if (rt.closing || ws !== rt.socket || ws.readyState !== WebSocket.OPEN) {
    return Promise.reject(Error("transport unavailable"));
  }
  const echo = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(null), timeout);
    function finish(result) {
      clearTimeout(timer);
      rt.pending.delete(echo);
      if (result === null) reject(Error("no transport confirmation"));
      else if (!onReply) resolve(result);
      else {
        // The socket can dispatch a recall in the same tick, before an await resumes.
        try { resolve(onReply(result)); }
        catch (error) { reject(error); }
      }
    }
    rt.pending.set(echo, { ws, finish });
    try {
      ws.send(JSON.stringify({ action, params, echo }), (error) => { if (error) finish(null); });
    } catch {
      finish(null);
    }
  });
}

const exactAccount = (value, account) =>
  value?.status === "ok" && value.retcode === 0 && numeric(value.data?.user_id) === account;

async function bindingFault(rt, WebSocket, timeout, config, retryOffline, ws) {
  const statusCheck = config.ownerOnly ? rpc(rt, WebSocket, timeout, ws, "get_status").catch((error) => {
    if (ws.readyState !== WebSocket.OPEN) throw error;
    return null;
  }) : null;
  const [identity, status] = await Promise.all([
    rpc(rt, WebSocket, timeout, ws, "get_login_info"), statusCheck,
  ]);
  if (!exactAccount(identity, config.account)) {
    const observed = numeric(identity?.data?.user_id);
    if (retryOffline && config.ownerOnly && (!identity || identity.status !== "ok" || identity.retcode !== 0 || !observed)) {
      return "status-unverified";
    }
    return "account-mismatch";
  }
  if (config.ownerOnly) {
    if (status?.status !== "ok" || status.retcode !== 0 || status.data?.online !== true || status.data.good !== true) {
      return status?.data?.online === false ? "offline" : "status-unverified";
    }
  }
  rt.accountName = qqDisplayName(identity.data.nickname);
  return null;
}

function handleFault(rt, ws, fault, retryOffline, reject) {
  if (retryOffline && (fault === "offline" || fault === "status-unverified")) {
    rt.state = "disconnected";
    ws.terminate();
    return;
  }
  reject(ws, fault);
}

function scheduleReconnect(rt, ws, deps) {
  clearTimeout(rt.reconnectTimer);
  rt.state = "disconnected";
  const wait = Math.min(deps.reconnectDelay * 2 ** Math.min(rt.reconnectAttempts++, 3), 5000);
  rt.reconnectTimer = setTimeout(async () => {
    if (deps.beforeReconnect) {
      let allowed = false;
      try { allowed = await deps.beforeReconnect(); } catch { allowed = false; }
      if (ws !== rt.socket || rt.closing) return;
      if (!allowed) {
        deps.reject(ws, "local-config-changed");
        return;
      }
    }
    if (ws !== rt.socket || rt.closing) return;
    deps.connect();
  }, wait);
  rt.reconnectTimer.unref();
}

function recordStatus(msg, status, receipt = null, result = null, context) {
  const { rt, store, config, history, db, onEvict, roomEvent, reject } = context;
  if (rt.closing) return false;
  let evicted, withdrawn;
  const writeBody = history && (status !== "observed" || msg.display.reason);
  function save() {
    const key = [config.account, msg.kind, msg.peer, msg.message];
    const changed = store.update.run(status, receipt, Date.now(), ...key).changes;
    if (!changed && receipt && (status === "submitting" || status === "sent")) {
      withdrawn = store.withdrawnIds.get(receipt, ...key);
    }
    if (changed && writeBody) {
      if (msg.outbound && result) evicted = history.add(msg, msg.at);
      history.update(msg, result);
    }
    return changed;
  }
  try {
    if (!(writeBody ? atomic(db, save) : save())) {
      // Mirror only the committed IDs. A late ACK must neither restore the reply nor resume delivery.
      if (withdrawn) roomEvent?.({
        kind: msg.kind, peer: msg.peer, message: msg.message, answerId: receipt,
      }, withdrawn.status);
      return false;
    }
    if (evicted?.length) onEvict?.(msg, evicted);
    roomEvent?.({
      ...msg, display: { ...msg.display }, ...(receipt && { answerId: receipt }),
      ...(result && { answer: result.text, context: result.context }),
    }, status, msg.at);
    return true;
  } catch {
    reject(rt.socket, "storage-error");
    return false;
  }
}

function admitMessage(ws, msg, context) {
  const { rt, store, config, history, db, onEvict, roomEvent, reject } = context;
  const at = Date.now();
  const admit = () => {
    if (!store.claim.run(config.account, msg.kind, msg.peer, msg.message, at).changes) return false;
    return history ? history.add(msg, at) : [];
  };
  let evicted;
  try {
    if (!store.ensureCapacity()) return false;
    evicted = history ? atomic(db, admit) : admit();
    if (!evicted) return false;
  } catch {
    reject(ws, "storage-error");
    return false;
  }
  store.increment();
  try {
    if (evicted.length) onEvict?.(msg, evicted);
    roomEvent?.(msg, "accepted", at);
  } catch {
    reject(ws, "storage-error");
    return false;
  }
  return true;
}

function enqueueTurn(rt, ws, msg, context) {
  const { turn, stat, store, config, reject } = context;
  const room = msg.kind + ":" + msg.peer;
  const task = (rt.turns.get(room) ?? Promise.resolve()).then(() => {
    if (rt.closing || ws !== rt.socket || rt.state !== "ready") {
      stat(msg, "not_sent");
      return;
    }
    // A recall can arrive while a previous turn in this room is still running.
    try {
      if (!store.hasStatus.get(config.account, msg.kind, msg.peer, msg.message, "accepted")) return;
    } catch {
      reject(ws, "storage-error");
      return;
    }
    return turn(ws, msg);
  });
  rt.turns.set(room, task);
  rt.busy.add(task);
  const finish = () => {
    rt.busy.delete(task);
    if (rt.turns.get(room) === task) rt.turns.delete(room);
  };
  void task.then(finish, finish);
}

const codeSpan = /```[\s\S]*?(?:```|$)|`[^`\r\n]*`/u.source;
const qqOutputTokens = new RegExp([
  '(?<code>' + codeSpan + ')',
  /<\s*(?<close>\/?)\s*[｜|]+\s*DSML\s*[｜|]+\s*(?<tag>[a-z][\w-]*)[^<>]*(?:>|(?=<)|$)/iu.source,
  /<\|(?<legacy>tool_calls?_(?:begin|end)|tool_call|function_call|im_end|end_of_turn)(?:\|>|$)/i.source,
].join('|'), 'giu');

// The provider's structured toolCalls own execution. Text markers are only presentation.
export function qqVisibleText(text, { plainText = false } = {}) {
  const outsideCode = value => plainText
    ? value.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^ {0,3}#{1,6} +/gm, '').replace(/\n{3,}/g, '\n\n')
    : value;
  const open = [];
  let start = 0, visible = '';
  for (const match of text.matchAll(qqOutputTokens)) {
    const { code, close, tag, legacy } = match.groups;
    if (!open.length) visible += outsideCode(text.slice(start, match.index));
    if (code) {
      if (!open.length) visible += code;
    } else if (tag) {
      if (close) {
        const index = open.lastIndexOf(tag.toLowerCase());
        if (index >= 0) open.length = index;
      } else if (!match[0].endsWith('/>')) open.push(tag.toLowerCase());
    } else if (legacy.toLowerCase().endsWith('_end') || legacy.toLowerCase() === 'end_of_turn') {
      open.length = 0;
    } else open.push('legacy');
    start = match.index + match[0].length;
  }
  if (!open.length) visible += outsideCode(text.slice(start));
  return visible.trim();
}

const qqBubbleUnits = new RegExp(
  '(' + codeSpan + '|' + /!?\[[^\]\r\n]*\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s，。！？]+/u.source + ')', 'gu',
);
const characters = new Intl.Segmenter('zh', { granularity: 'grapheme' });

function bubbleBreak(units, start, size) {
  const target = start + size;
  const end = Math.min(target + 16, units.length - 12);
  // Keep a short lead-in with its sentence. Prefer a paragraph break near the midpoint.
  const min = start + Math.ceil(size / 2);
  for (const marks of ['\r\n', '。！？!?…', '，、；,; ']) {
    let best;
    for (let i = min; i < end; i++) {
      if (!marks.includes(units[i])) continue;
      if (best === undefined || Math.abs(i + 1 - target) < Math.abs(best - target)) best = i + 1;
    }
    if (best !== undefined) return best;
  }
  return target;
}

// 气泡只影响发送。归档、去重和记忆仍按原始回合处理。
export function qqBubbles(text) {
  if (text.length <= 72) return [text];
  const units = [];
  for (const [index, part] of text.split(qqBubbleUnits).entries()) {
    if (index % 2) units.push(part);
    else for (const { segment } of characters.segment(part)) units.push(segment);
  }
  const bubbles = [];
  let start = 0;
  while (bubbles.length < 5 && units.length - start > 72) {
    const remaining = units.length - start;
    const size = Math.ceil(remaining / Math.min(6 - bubbles.length, Math.ceil(remaining / 72)));
    let cut = bubbleBreak(units, start, size);
    const tail = Math.min(cut + 4, units.length);
    while (cut < tail && '，。、！？；：!?…」』”）】》'.includes(units[cut])) cut++;
    bubbles.push(units.slice(start, cut).join('').trim());
    start = cut;
  }
  bubbles.push(units.slice(start).join('').trim());
  return bubbles.filter(Boolean);
}

async function sendBubbles(context, ws, msg, result, valid) {
  const { rt, WebSocket, timeout, deliveryTimeout, config, isLiveSocket, store, stat, retryOffline, reject,
    beforeReconnect: checkLocalBinding } = context;
  const group = msg.kind === 'group';
  const action = group ? 'send_group_msg' : 'send_private_msg';
  const peer = group ? 'group_id' : 'user_id';
  const parts = qqBubbles(result.text), ids = [], ranges = [];
  const allowed = () => !rt.paused && config.reply && isLiveSocket(ws) &&
    !!store.hasStatus.get(config.account, msg.kind, msg.peer, msg.message, 'submitting') && (!ids.length || !valid || valid());
  function uncertain(reason, fault) {
    msg.display.reason = reason;
    // Each ACK already saved its visible prefix. Only the outcome and display changed.
    stat(msg, 'uncertain', ids.join(',') || null);
    if (fault) reject(ws, fault);
    return 'unknown';
  }
  function acknowledge(response) {
    const receipt = replyReceipt(response);
    if (!receipt || ids.includes(receipt)) {
      // A negative acknowledgement is not the same as losing confirmation.
      if (response.status === 'failed' && Number.isInteger(response.retcode) && response.retcode !== 0) {
        msg.display.code = response.retcode;
        if (ids.length) return uncertain('bridge_rejected');
        msg.display.reason = 'bridge_rejected';
        stat(msg, 'send_rejected');
        return 'unknown';
      }
      return uncertain('invalid_receipt');
    }
    // Advance through the original text so equal paragraphs keep distinct, stable ranges.
    const part = parts[ids.length];
    const start = result.text.indexOf(part, ranges.at(-1)?.[1] ?? 0);
    const end = start + part.length;
    ids.push(receipt);
    ranges.push([start, end]);
    const complete = ids.length === parts.length;
    const visible = complete ? result : { text: result.text.slice(0, end), context: null };
    msg.display.ranges = ranges.slice();
    msg.display.acknowledged = Date.now();
    if (!stat(msg, complete ? 'sent' : 'submitting', ids.join(','), visible)) return 'unknown';
    if (complete) return 'sent';
  }
  try {
    for (const part of parts) {
      if (ids.length) {
        await delay(450);
        if (!allowed()) return uncertain(rt.paused ? 'paused' : 'delivery_changed');
        // Acknowledging an earlier bubble does not authorize the next one after a changed account or token.
        const fault = checkLocalBinding && !(await checkLocalBinding()) ? 'local-config-changed'
          : await bindingFault(rt, WebSocket, timeout, config, retryOffline, ws);
        if (fault) return uncertain(fault, fault);
      }
      if (!allowed()) return uncertain(rt.paused ? 'paused' : 'delivery_changed');
      const message = [{ type: 'text', data: { text: part } }];
      if (!ids.length && !msg.outbound) message.unshift({ type: 'reply', data: { id: msg.message } });
      msg.display.submitted ??= Date.now();
      const outcome = await rpc(rt, WebSocket, deliveryTimeout, ws, action,
        { [peer]: toPeerId(msg.peer), message }, acknowledge);
      if (outcome) return outcome;
    }
  } catch {
    return uncertain('no_confirmation');
  }
  return uncertain('no_confirmation');
}

async function deliverTurn(rt, WebSocket, timeout, ws, msg, context) {
  const { config, runTurn, stat, reject, groupDrafts, beforeDeliver, retryOffline, isLiveSocket } = context;
  msg.display.processing = Date.now();
  context.roomEvent?.(msg, 'generating');
  let replyValue;
  try { replyValue = await runTurn(msg, config.account); }
  catch (error) {
    msg.display.reason = error?.name === 'TimeoutError' ? 'generation_timeout'
      : error?.name === 'AbortError' ? 'generation_cancelled' : 'generation_error';
    if (Number.isInteger(error?.status)) msg.display.code = error.status;
    stat(msg, "generation_failed");
    return;
  }
  if (rt.closing) return;
  const invalid = typeof replyValue?.text !== "string" ||
    (!replyValue.text.trim() && !(msg.kind === "private" && replyValue.note)) ||
    replyValue.status !== "generated" || replyValue.duplicate;
  if (invalid) {
    const status = replyValue?.status;
    if (rt.paused) msg.display.reason = 'paused';
    stat(msg, status === "actions_only" || status === "no_visible_reply" ? status : "not_sent");
    return;
  }
  const abortIfUnavailable = () => {
    if (isLiveSocket(ws) && !rt.paused) return false;
    msg.display.reason = rt.paused ? 'paused' : 'transport_unavailable';
    stat(msg, rt.paused ? "observed" : "not_sent");
    return true;
  };
  const abortIfTurnChanged = () => {
    if (!beforeDeliver || beforeDeliver(msg, replyValue)) return false;
    msg.display.reason = 'turn_changed';
    stat(msg, "not_sent");
    return true;
  };
  if (abortIfUnavailable()) return;
  msg.display.prepared = Date.now();
  if (groupDrafts && msg.kind === "group") {
    if (abortIfTurnChanged()) return;
    stat(msg, "draft", null, replyValue);
    return;
  }
  context.roomEvent?.(msg, 'waiting_send');
  try {
    const fault = await bindingFault(rt, WebSocket, timeout, config, retryOffline, ws);
    if (fault) {
      msg.display.reason = fault;
      stat(msg, "not_sent");
      reject(ws, fault);
      return;
    }
  } catch {
    msg.display.reason = 'binding_unverified';
    stat(msg, "not_sent");
    return;
  }
  if (abortIfUnavailable() || abortIfTurnChanged()) return;
  if (!replyValue.text.trim()) {
    stat(msg, "noted");
    return;
  }
  if (stat(msg, 'submitting')) {
    await sendBubbles(context, ws, msg, replyValue, replyValue.continueDelivery ?? replyValue.recallCurrent);
  }
}

function handleSocketMessage(rt, WebSocket, timeout, ws, raw, isBinary, context) {
  const { config, store, onRecall, roomEvent, stat, reject, retryOffline } = context;
  if (rt.closing || ws !== rt.socket || isBinary || raw.length > BYTES) return;
  let event;
  try { event = JSON.parse(raw.toString("utf8")); }
  catch { return; }
  if (typeof event?.echo === "string") {
    const pendingRpc = rt.pending.get(event.echo);
    if (pendingRpc?.ws !== ws) return;
    // Action responses may omit self_id. Check it only for a live request on this socket.
    if (Object.hasOwn(event, "self_id") && numeric(event.self_id) !== config.account) {
      reject(ws, "account-mismatch");
      return;
    }
    pendingRpc.finish(event);
    return;
  }
  const observedAccount = numeric(event?.self_id);
  if (observedAccount && observedAccount !== config.account) {
    reject(ws, "account-mismatch");
    return;
  }
  if (config.ownerOnly && observedAccount === config.account && event.post_type === "meta_event" &&
      ((event.meta_event_type === "heartbeat" && event.status?.online === false) ||
       (event.meta_event_type === "lifecycle" && event.sub_type === "disable"))) {
    handleFault(rt, ws, "offline", retryOffline, reject);
    return;
  }
  if (rt.state !== "ready") return;
  if (event.post_type === "notice" && observedAccount === config.account) {
    const kind = event.notice_type === "friend_recall" ? "private" : event.notice_type === "group_recall" ? "group" : null;
    const peer = numeric(kind === "group" ? event.group_id : event.user_id), message = actionId(event.message_id);
    if (kind && message && (kind === "group" ? config.groups.has(peer) : config.allowPrivate.has(peer))) {
      try {
        const row = store.recall(config.account, kind, peer, message);
        if (row) roomEvent?.({ kind, peer, message: row.id }, row.status);
        if (kind === "private" && !row?.isAnswer) onRecall?.(message, peer);
      } catch {
        reject(ws, "storage-error");
      }
    }
    return;
  }
  const msg = messageEvent(event, config);
  if (!msg || rt.busy.size >= MAX_JOBS) return;
  if (!admitMessage(ws, msg, context)) return;
  if (!msg.shouldReply || rt.paused) {
    stat(msg, "observed");
    return;
  }
  enqueueTurn(rt, ws, msg, context);
}

function createOwnerTarget(rt, WebSocket, timeout, context) {
  const { config, store, stat, reject, retryOffline, isLiveSocket } = context;
  if (!config.ownerOnly || config.allowPrivate.size !== 1 || !config.reply ||
      rt.paused || rt.closing || rt.state !== "ready") return null;
  const [peer] = config.allowPrivate, ws = rt.socket, room = "private:" + peer;

  const canSend = () => {
    if (rt.paused || !config.reply || !isLiveSocket(ws) || rt.busy.size) return false;
    try { return store.ensureCapacity(); }
    catch { reject(ws, "storage-error"); return false; }
  };
  // The host synchronously rechecks this target during submit. Its own reservation
  // must not block that check. Other targets still see the room as busy.
  let checkingSubmission = false;
  const available = () => (checkingSubmission || !rt.ownerTurns.has(room)) && canSend();

  async function verify(check) {
    if (!check()) return false;
    const fault = await bindingFault(rt, WebSocket, timeout, config, retryOffline, ws);
    if (fault) {
      reject(ws, fault);
      return false;
    }
    return check();
  }

  async function sendNow(turnId, text, stamp, submit) {
    if (!(await verify(canSend))) return "changed";
    const id = "life:" + turnId, at = Date.now();
    const msg = { kind: "private", peer, message: id, text: "", sender: config.account, outbound: true, at, display: { prepared: at } };
    checkingSubmission = true;
    try {
      if (!submit()) return "changed";
    } finally {
      checkingSubmission = false;
    }
    try {
      if (!store.claim.run(config.account, "private", peer, id, at).changes) return "unknown";
      store.increment();
      if (!stat(msg, 'submitting')) return 'unknown';
      return await sendBubbles(context, ws, msg, { text, context: stamp }, canSend);
    } catch {
      if (!rt.closing) stat(msg, "uncertain");
      return "unknown";
    }
  }

  async function send(turnId, text, stamp, submit) {
    if (!text || text.length > 1800 || !canSend()) return "changed";
    const previous = rt.ownerTurns.get(room) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(() => sendNow(turnId, text, stamp, submit));
    rt.ownerTurns.set(room, task);
    try { return await task; }
    finally { if (rt.ownerTurns.get(room) === task) rt.ownerTurns.delete(room); }
  }

  return { verify: () => verify(available), available, send };
}

function connectQQ(rt, deps) {
  if (rt.closing) return;
  const { WebSocket, config, timeout } = deps;
  rt.state = "connecting";
  const ws = new WebSocket(config.url, {
    headers: { Authorization: "Bearer " + config.accessToken }, maxPayload: BYTES, handshakeTimeout: timeout,
    followRedirects: false, perMessageDeflate: false,
  });
  rt.socket = ws;
  ws.on("error", () => {}); // close owns settlement and reconnect.
  ws.once("close", () => markDisconnected(rt, ws, deps));
  ws.once("open", async () => {
    try {
      const fault = await bindingFault(rt, WebSocket, timeout, config, deps.retryOffline, ws);
      if (ws !== rt.socket || rt.closing) return;
      if (fault) {
        handleFault(rt, ws, fault, deps.retryOffline, deps.reject);
        return;
      }
      rt.state = "ready";
      rt.reconnectAttempts = 0;
      try { deps.onReady?.(); }
      catch { rejectBinding(rt, ws, "storage-error", deps.onRevoked, deps.failPending); }
    } catch {
      if (ws === rt.socket && !rt.closing) ws.terminate();
    }
  });
  ws.on("message", (raw, isBinary) => deps.onMessage(ws, raw, isBinary));
}

function markDisconnected(rt, ws, deps) {
  deps.failPending(ws);
  if (ws !== rt.socket || rt.closing) return;
  scheduleReconnect(rt, ws, {
    reconnectDelay: deps.reconnectDelay,
    beforeReconnect: deps.beforeReconnect,
    reject: deps.reject,
    connect: () => connectQQ(rt, deps),
  });
}

export function mountQQ({
  WebSocket, config, database, runTurn, roomEvent, onReady, onRevoked, onRecall, onEvict,
  beforeDeliver, beforeReconnect, keepHistory = false, groupDrafts = false, retryOffline = false,
  timeout = 2500, deliveryTimeout = timeout, reconnectDelay = 1000,
}) {
  const db = openReceiptDatabase(database);
  let history;
  try {
    if (keepHistory) history = openBodyLedger(db, config);
  } catch (error) {
    db.close();
    throw error;
  }
  const store = prepareReceiptStore(db);
  store.ensureCapacity();
  const rt = {
    socket: undefined, reconnectTimer: undefined, closing: false, paused: false, state: "connecting",
    reconnectAttempts: 0, busy: new Set(), pending: new Map(), turns: new Map(), ownerTurns: new Map(),
  };
  const helpers = transportHelpers(rt, WebSocket);
  const context = {
    rt, WebSocket, timeout, config, store, history, db, onEvict, roomEvent, onRecall, onReady, onRevoked,
    beforeDeliver, beforeReconnect, retryOffline, groupDrafts, reconnectDelay, deliveryTimeout, runTurn,
    isLiveSocket: helpers.isLiveSocket, failPending: helpers.failPending,
    stat: null, reject: null, onMessage: null, turn: null,
  };

  function reject(ws, reason) { rejectBinding(rt, ws, reason, onRevoked, helpers.failPending); }
  function stat(msg, status, receipt = null, result = null) {
    return recordStatus(msg, status, receipt, result, context);
  }

  context.reject = reject;
  context.stat = stat;
  context.turn = (ws, msg) => deliverTurn(rt, WebSocket, timeout, ws, msg, context);
  context.onMessage = (ws, raw, isBinary) => handleSocketMessage(rt, WebSocket, timeout, ws, raw, isBinary, context);
  try {
    connectQQ(rt, context);
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    upgradeContexts(peer, upgrades) {
      return atomic(db, () => history.upgradeContexts(peer, upgrades));
    },
    ownerTarget() { return createOwnerTarget(rt, WebSocket, timeout, context); },
    freeze() { rt.paused = true; },
    resume() { rt.paused = false; },
    isPaused() { return rt.paused; },
    reconnectNow() {
      if (rt.closing || !["disconnected", "offline", "status-unverified"].includes(rt.state)) return false;
      clearTimeout(rt.reconnectTimer);
      connectQQ(rt, context);
      return true;
    },
    listen() { config.reply = false; },
    history(kind, peer) {
      const allowed = kind === "private" ? config.allowPrivate.has(peer) : kind === "group" && config.groups.has(peer);
      return rt.state === "ready" && history && allowed ? history.read(kind, peer) : [];
    },
    status({ counts = true } = {}) {
      if (counts && !rt.closing) store.ensureCapacity();
      return {
        state: rt.state, accountName: rt.accountName,
        activeTurns: rt.busy.size,
        mode: config.reply ? "reply" : "observe",
        ledgerFull: store.count >= MAX_RECEIPTS,
        counts: rt.closing || !counts ? {} : store.actions(),
      };
    },
    close() {
      if (rt.closing) return;
      // Closing while sending leaves a persisted unknown outcome. Never retry it on startup.
      rt.closing = true;
      rt.state = "stopped";
      clearTimeout(rt.reconnectTimer);
      helpers.failPending(null);
      rt.turns.clear();
      rt.ownerTurns.clear();
      rt.socket?.terminate();
      try {
        db.exec(RECOVER_SQL);
      } finally {
        db.close();
      }
    },
  };
}
