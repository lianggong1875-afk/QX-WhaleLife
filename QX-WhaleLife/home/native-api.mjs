/** 小屋账本的本机 JSON POST HTTP 处理器；不自行签发认证，依赖调用方提供的 ledger 与 resolveOwnerSession 完成会话边界校验。 */
import {HomeError} from "./ledger.mjs";

const send = (res, status, data) => {
  if (res.writableEnded || res.destroyed)return;
  res.writeHead(status, {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"});
  res.end(JSON.stringify(data));
};
const codes = {"bad-input": 400, "forbidden": 403, "not-found": 404, "revision-conflict": 409,
  "invalid-state": 409, "confirmation-required": 409, "paused": 409, "queue-full": 409, "ledger-full": 409};

export function createHomeApi({ledger, resolveOwnerSession} = {}) {
  if (typeof ledger?.write !== "function" || typeof ledger?.get !== "function" || typeof resolveOwnerSession !== "function")
    throw Error("owner-session resolver and ledger are required");
  return async (req, res, {signal} = {}) => {
    try {
      if (req.method !== "POST")return send(res, 405, {error: "method-not-allowed"});
      if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"] ?? ""))return send(res, 415, {error: "json-required"});
      // Authentication must also reject untrusted cross-origin requests at the host boundary.
      const initial = await resolveOwnerSession(req);
      if (initial?.kind !== "private" || initial.ownerVerified !== true || !initial.ownerId || !initial.sessionId)return send(res, 403, {error: "forbidden"});
      const chunks = []; let length = 0;
      for await(const part of req) {
        length += part.length; if (length>8192)return send(res, 413, {error: "too-large"});
        chunks.push(part);
      }
      if (signal?.aborted)return;
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!body || typeof body !== "object" || Array.isArray(body))return send(res, 400, {error: "bad-input"});
      // 异步读取请求体后再次核对主人会话，防止传输期间会话切换导致跨房间写入。
      const current = await resolveOwnerSession(req);
      if (signal?.aborted)return;
      if (current?.kind !== "private" || current.ownerVerified !== true || current.ownerId !== initial.ownerId ||
        current.sessionId !== initial.sessionId)return send(res, 409, {error: "session-changed"});
      const {session, ...op} = body;
      if (op.action === "locate") {
        if (Object.keys(body).length !== 1)return send(res, 400, {error: "bad-input"});
        return send(res, 200, {session: current.sessionId});
      }
      if (session !== current.sessionId)return send(res, 409, {error: "session-changed"});
      if (op.action === "read") {
        if (Object.keys(op).some(k => !["action", "limit", "offset"].includes(k)))return send(res, 400, {error: "bad-input"});
        return send(res, 200, ledger.get(current, {limit: op.limit, offset: op.offset}));
      }
      return send(res, 200, ledger.write(current, op));
    } catch (e) {
      if (signal?.aborted)return;
      if (e instanceof SyntaxError)return send(res, 400, {error: "bad-input"});
      const status = e instanceof HomeError ? codes[e.code] : null;
      return send(res, status ?? 500, {error: status ? e.code : "local-store-failure"});
    }
  };
}
