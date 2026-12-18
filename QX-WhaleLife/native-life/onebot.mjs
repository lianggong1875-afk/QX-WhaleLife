import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  numeric,
  actionId,
  parseQQConfig,
  messageEvent,
  QQ_HISTORY_LIMIT,
  qqSavedRoomKey,
  readQQPictures,
  writeQQPicture,
  readSavedQQ,
  openBodyLedger,
  clearQQHistory,
} from "./onebot-store.mjs";

export {
  parseQQConfig,
  messageEvent,
  QQ_HISTORY_LIMIT,
  qqSavedRoomKey,
  readQQPictures,
  writeQQPicture,
  readSavedQQ,
  clearQQHistory,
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
  reply.status === "ok" && reply.retcode === 0
    ? actionId(reply.data?.message_id)
    : null;

export function mountQQ({
  WebSocket,
  config,
  database,
  runTurn,
  roomEvent,
  onReady,
  onRevoked,
  onRecall,
  onEvict,
  beforeDeliver,
  beforeReconnect,
  keepHistory = false,
  groupDrafts = false,
  retryOffline = false,
  timeout = 2500,
  reconnectDelay = 1000,
}) {
  const db = new DatabaseSync(database);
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

  let history;
  try {
    if (keepHistory) history = openBodyLedger(db, config);
  } catch (error) {
    db.close();
    throw error;
  }

  function atomic(fn) {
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

  const claim = db.prepare(
    "INSERT OR IGNORE INTO qq_receipts VALUES (?, ?, ?, ?, 'accepted', NULL, ?)"
  );
  const update = db.prepare(
    "UPDATE qq_receipts SET status = ?, receipt = ?, updated = ? " +
      "WHERE account = ? AND kind = ? AND peer = ? AND id = ?"
  );
  let receiptCount = db
    .prepare("SELECT COUNT(*) AS n FROM qq_receipts")
    .get().n;
  const hasBodiesTable = !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'qq_bodies'"
    )
    .get();

  // Prune oldest finished receipts first. Active statuses and rows still backed
  // by a body-ledger entry are protected so deduplication and outcomes stay intact.
  const pruneOldReceipts = db.prepare(
    hasBodiesTable
      ? `DELETE FROM qq_receipts WHERE rowid IN (
          SELECT r.rowid FROM qq_receipts r
          WHERE r.status NOT IN ('accepted', 'submitting', 'uncertain')
            AND NOT EXISTS (
              SELECT 1 FROM qq_bodies b
              WHERE b.account = r.account
                AND b.kind = r.kind
                AND b.peer = r.peer
                AND b.id = r.id
            )
          ORDER BY r.updated ASC, r.rowid ASC
          LIMIT ?
        )`
      : `DELETE FROM qq_receipts WHERE rowid IN (
          SELECT rowid FROM qq_receipts
          WHERE status NOT IN ('accepted', 'submitting', 'uncertain')
          ORDER BY updated ASC, rowid ASC
          LIMIT ?
        )`
  );

  function pruneReceipts(limit = PRUNE_RECEIPT_BATCH) {
    if (receiptCount < MAX_RECEIPTS) return 0;
    const removed = pruneOldReceipts.run(limit).changes;
    if (removed) receiptCount = Math.max(0, receiptCount - removed);
    return removed;
  }

  function ensureReceiptCapacity() {
    while (receiptCount >= MAX_RECEIPTS) {
      if (!pruneReceipts()) return false;
    }
    return true;
  }

  ensureReceiptCapacity();

  const tally = db.prepare(
    "SELECT status, COUNT(*) AS count FROM qq_receipts GROUP BY status"
  );
  let socket;
  let reconnectTimer;
  let closing = false;
  let paused = false;
  let state = "connecting";
  let reconnectAttempts = 0;
  const busy = new Set();
  const pending = new Map();
  const turns = new Map();

  const actions = () =>
    Object.fromEntries(
      tally.all().map(({ status, count }) => [status, count])
    );

  const stat = (msg, status, receipt = null, result = null) => {
    if (closing) return;
    function save() {
      update.run(
        status,
        receipt,
        Date.now(),
        config.account,
        msg.kind,
        msg.peer,
        msg.message
      );
      if (history && result) history.answer(msg, result);
    }
    try {
      if (history && result) atomic(save);
      else save();
    } catch {
      rejectBinding(socket, "storage-error");
      return;
    }
    roomEvent?.(msg, status);
  };

  function rpc(ws, action, params = {}) {
    if (closing || ws !== socket || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(Error("transport unavailable"));
    }
    const echo = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(null), timeout);
      function finish(result) {
        clearTimeout(timer);
        pending.delete(echo);
        if (result === null) reject(Error("no transport confirmation"));
        else resolve(result);
      }
      pending.set(echo, { ws, finish });
      try {
        ws.send(JSON.stringify({ action, params, echo }), (error) => {
          if (error) finish(null);
        });
      } catch {
        finish(null);
      }
    });
  }

  function scheduleReconnect(ws) {
    clearTimeout(reconnectTimer);
    state = "disconnected";
    const wait = Math.min(
      reconnectDelay * 2 ** Math.min(reconnectAttempts++, 3),
      5000
    );
    reconnectTimer = setTimeout(async () => {
      if (beforeReconnect) {
        let allowed = false;
        try {
          allowed = await beforeReconnect();
        } catch {
          allowed = false;
        }
        if (ws !== socket || closing) return;
        if (!allowed) {
          rejectBinding(ws, "local-config-changed");
          return;
        }
      }
      if (ws !== socket || closing) return;
      connect();
    }, wait);
    reconnectTimer.unref();
  }

  const failPending = (ws) => {
    for (const pendingRpc of [...pending.values()]) {
      if (!ws || pendingRpc.ws === ws) pendingRpc.finish(null);
    }
  };

  const isLiveSocket = (ws) =>
    !closing &&
    ws === socket &&
    state === "ready" &&
    ws.readyState === WebSocket.OPEN;

  function markDisconnected(ws) {
    failPending(ws);
    if (ws !== socket || closing) return;
    scheduleReconnect(ws);
  }

  function rejectBinding(ws, reason) {
    if (ws !== socket || closing) return;
    state = reason;
    clearTimeout(reconnectTimer);
    ws.removeAllListeners("close");
    failPending(ws);
    turns.clear();
    ws.terminate();
    onRevoked?.(reason);
  }

  function exactAccount(value) {
    return (
      value?.status === "ok" &&
      value.retcode === 0 &&
      numeric(value.data?.user_id) === config.account
    );
  }

  async function bindingFault(ws) {
    const statusCheck = config.ownerOnly
      ? rpc(ws, "get_status").catch((error) => {
          if (ws.readyState !== WebSocket.OPEN) throw error;
          return null;
        })
      : null;
    const [identity, status] = await Promise.all([
      rpc(ws, "get_login_info"),
      statusCheck,
    ]);
    if (!exactAccount(identity)) {
      const observed = numeric(identity?.data?.user_id);
      if (
        retryOffline &&
        config.ownerOnly &&
        (!identity ||
          identity.status !== "ok" ||
          identity.retcode !== 0 ||
          !observed)
      ) {
        return "status-unverified";
      }
      return "account-mismatch";
    }
    if (config.ownerOnly) {
      if (
        status?.status !== "ok" ||
        status.retcode !== 0 ||
        status.data?.online !== true ||
        status.data.good !== true
      ) {
        return status?.data?.online === false
          ? "offline"
          : "status-unverified";
      }
    }
    return null;
  }

  function handleFault(ws, fault) {
    if (retryOffline && (fault === "offline" || fault === "status-unverified")) {
      state = "disconnected";
      ws.terminate();
      return;
    }
    rejectBinding(ws, fault);
  }

  function admitMessage(ws, msg) {
    const at = Date.now();
    const admit = () => {
      if (
        !claim.run(config.account, msg.kind, msg.peer, msg.message, at).changes
      ) {
        return false;
      }
      return history ? history.add(msg, at) : [];
    };
    let evicted;
    try {
      if (!ensureReceiptCapacity()) return false;
      evicted = history ? atomic(admit) : admit();
      if (!evicted) return false;
    } catch {
      rejectBinding(ws, "storage-error");
      return false;
    }
    receiptCount++;
    try {
      if (evicted.length) onEvict?.(msg, evicted);
      roomEvent?.(msg, "accepted", at);
    } catch {
      rejectBinding(ws, "storage-error");
      return false;
    }
    return true;
  }

  function enqueueTurn(ws, msg) {
    const room = msg.kind + ":" + msg.peer;
    const task = (turns.get(room) ?? Promise.resolve()).then(() => {
      if (closing || ws !== socket || state !== "ready") {
        stat(msg, "not_sent");
        return;
      }
      return turn(ws, msg);
    });
    turns.set(room, task);
    busy.add(task);
    const finish = () => {
      busy.delete(task);
      if (turns.get(room) === task) turns.delete(room);
    };
    void task.then(finish, finish);
  }

  function onMessage(ws, raw, isBinary) {
    if (closing || ws !== socket || isBinary || raw.length > BYTES) return;
    let event;
    try {
      event = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }
    if (typeof event?.echo === "string") {
      const pendingRpc = pending.get(event.echo);
      if (pendingRpc?.ws === ws) pendingRpc.finish(event);
      return;
    }
    const observedAccount = numeric(event?.self_id);
    if (observedAccount && observedAccount !== config.account) {
      rejectBinding(ws, "account-mismatch");
      return;
    }
    if (
      config.ownerOnly &&
      observedAccount === config.account &&
      event.post_type === "meta_event" &&
      ((event.meta_event_type === "heartbeat" && event.status?.online === false) ||
        (event.meta_event_type === "lifecycle" && event.sub_type === "disable"))
    ) {
      handleFault(ws, "offline");
      return;
    }
    if (state !== "ready") return;
    if (
      onRecall &&
      event.post_type === "notice" &&
      event.notice_type === "friend_recall" &&
      observedAccount === config.account
    ) {
      const uid = numeric(event.user_id);
      const id = actionId(event.message_id);
      if (config.allowPrivate.has(uid) && id) {
        try {
          onRecall(id);
          update.run(
            "recalled",
            null,
            Date.now(),
            config.account,
            "private",
            uid,
            id
          );
        } catch {
          rejectBinding(ws, "storage-error");
        }
        return;
      }
    }
    const msg = messageEvent(event, config);
    if (!msg || busy.size >= MAX_JOBS) return;
    if (!admitMessage(ws, msg)) return;
    if (!msg.shouldReply || paused) {
      stat(msg, "observed");
      return;
    }
    enqueueTurn(ws, msg);
  }

  function connect() {
    if (closing) return;
    state = "connecting";
    const ws = new WebSocket(config.url, {
      headers: { Authorization: "Bearer " + config.accessToken },
      maxPayload: BYTES,
      handshakeTimeout: timeout,
      followRedirects: false,
      perMessageDeflate: false,
    });
    socket = ws;
    ws.on("error", () => {}); // close owns settlement and reconnect.
    ws.once("close", () => markDisconnected(ws));
    ws.once("open", async () => {
      try {
        const fault = await bindingFault(ws);
        if (ws !== socket || closing) return;
        if (fault) {
          handleFault(ws, fault);
          return;
        }
        state = "ready";
        reconnectAttempts = 0;
        try {
          onReady?.();
        } catch {
          rejectBinding(ws, "storage-error");
        }
      } catch {
        if (ws === socket && !closing) ws.terminate();
      }
    });
    ws.on("message", (raw, isBinary) => onMessage(ws, raw, isBinary));
  }

  async function turn(ws, msg) {
    let replyValue;
    try {
      replyValue = await runTurn(msg, config.account);
    } catch {
      stat(msg, "generation_failed");
      return;
    }
    if (closing) return;
    if (
      typeof replyValue?.text !== "string" ||
      (!replyValue.text.trim() &&
        !(msg.kind === "private" && replyValue.note)) ||
      replyValue.status !== "generated" ||
      replyValue.duplicate ||
      replyValue.text.length > 1800
    ) {
      stat(
        msg,
        replyValue?.status === "actions_only" ? "actions_only" : "not_sent"
      );
      return;
    }
    if (!isLiveSocket(ws) || paused) {
      stat(msg, paused ? "observed" : "not_sent");
      return;
    }
    if (groupDrafts && msg.kind === "group") {
      if (beforeDeliver && !beforeDeliver(msg, replyValue)) {
        stat(msg, "not_sent");
        return;
      }
      stat(msg, "draft", null, replyValue);
      return;
    }
    try {
      const fault = await bindingFault(ws);
      if (fault) {
        stat(msg, "not_sent");
        rejectBinding(ws, fault);
        return;
      }
    } catch {
      stat(msg, "not_sent");
      return;
    }
    if (!isLiveSocket(ws) || paused) {
      stat(msg, paused ? "observed" : "not_sent");
      return;
    }
    if (beforeDeliver && !beforeDeliver(msg, replyValue)) {
      stat(msg, "not_sent");
      return;
    }
    if (!replyValue.text.trim()) {
      stat(msg, "noted");
      return;
    }
    // The reply segment uses only the ID of the trusted incoming message in this peer.
    const idField = msg.kind === "group" ? "group_id" : "user_id";
    stat(msg, "submitting");
    if (closing || state !== "ready") return;
    try {
      const reply = await rpc(
        ws,
        msg.kind === "group" ? "send_group_msg" : "send_private_msg",
        {
          [idField]: toPeerId(msg.peer),
          message: [
            { type: "reply", data: { id: msg.message } },
            { type: "text", data: { text: replyValue.text } },
          ],
        }
      );
      const receipt = replyReceipt(reply);
      // Provider error after submission does not prove no delivery; there is no replay.
      stat(msg, receipt ? "sent" : "uncertain", receipt, receipt ? replyValue : null);
    } catch {
      stat(msg, "uncertain");
    }
  }

  // Use the already authenticated friend connection. A proactive turn has no inbound/reply segment.
  function ownerTarget() {
    if (
      !config.ownerOnly ||
      config.allowPrivate.size !== 1 ||
      !config.reply ||
      paused ||
      closing ||
      state !== "ready"
    ) {
      return null;
    }
    const [peer] = config.allowPrivate;
    const ws = socket;

    const available = () => {
      if (paused || !config.reply || !isLiveSocket(ws) || busy.size) return false;
      try {
        return ensureReceiptCapacity();
      } catch {
        rejectBinding(ws, "storage-error");
        return false;
      }
    };

    async function verify() {
      if (!available()) return false;
      const fault = await bindingFault(ws);
      if (fault) {
        rejectBinding(ws, fault);
        return false;
      }
      return available();
    }

    async function send(turnId, text, context, submit) {
      if (!text || text.length > 1800) return "changed";
      try {
        if (!ensureReceiptCapacity()) return "changed";
      } catch {
        rejectBinding(ws, "storage-error");
        return "changed";
      }
      if (!(await verify())) return "changed";
      const id = "life:" + turnId;
      const at = Date.now();
      const msg = {
        kind: "private",
        peer,
        message: id,
        text: "",
        sender: config.account,
        outbound: true,
      };
      if (!submit()) return "changed";
      try {
        if (!claim.run(config.account, "private", peer, id, at).changes) {
          return "unknown";
        }
        receiptCount++;
        update.run(
          "submitting",
          null,
          at,
          config.account,
          "private",
          peer,
          id
        );
        const reply = await rpc(ws, "send_private_msg", {
          user_id: toPeerId(peer),
          message: [{ type: "text", data: { text } }],
        });
        if (closing) return "unknown";
        const receipt = replyReceipt(reply);
        const result = { text, context };
        const evicted = atomic(() => {
          update.run(
            receipt ? "sent" : "uncertain",
            receipt,
            Date.now(),
            config.account,
            "private",
            peer,
            id
          );
          if (!receipt || !history) return [];
          const removed = history.add(msg, at);
          history.answer(msg, result);
          return removed;
        });
        if (!receipt) return "unknown";
        try {
          if (evicted.length) onEvict?.(msg, evicted);
          roomEvent?.({ ...msg, ...result }, "sent", at);
        } catch {
          rejectBinding(ws, "storage-error");
        }
        return "sent";
      } catch {
        if (!closing) stat(msg, "uncertain");
        return "unknown";
      }
    }

    return { verify, available, send };
  }

  try {
    connect();
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    ownerTarget,
    freeze() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    isPaused() {
      return paused;
    },
    reconnectNow() {
      if (
        closing ||
        !["disconnected", "offline", "status-unverified"].includes(state)
      ) {
        return false;
      }
      clearTimeout(reconnectTimer);
      connect();
      return true;
    },
    listen() {
      config.reply = false;
    },
    history(kind, peer) {
      return state === "ready" &&
        history &&
        (kind === "private"
          ? config.allowPrivate.has(peer)
          : kind === "group" && config.groups.has(peer))
        ? history.read(kind, peer)
        : [];
    },
    status({ counts = true } = {}) {
      if (counts && !closing) ensureReceiptCapacity();
      return {
        state,
        activeTurns: busy.size,
        mode: config.reply ? "reply" : "observe",
        ledgerFull: receiptCount >= MAX_RECEIPTS,
        counts: closing || !counts ? {} : actions(),
      };
    },
    close() {
      if (closing) return;
      // Closing while sending leaves a persisted unknown outcome. Never retry it on startup.
      closing = true;
      state = "stopped";
      clearTimeout(reconnectTimer);
      failPending(null);
      turns.clear();
      socket?.terminate();
      try {
        db.exec(RECOVER_SQL);
      } finally {
        db.close();
      }
    },
  };
}
