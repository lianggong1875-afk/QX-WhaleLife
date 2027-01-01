/** NovelAI 绘画任务账本（SQLite）、配额门禁与请求执行器；provider 模式下锁定官方源禁止自定义 transport，依赖 novel-protocol.mjs。 */
import {randomUUID} from "node:crypto";
import {closeSync, lstatSync, openSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {extractNovelPng, MAX_ARCHIVE, novelWireBody, previewNovelArt, sha, validateNovelPng} from "./novel-protocol.mjs";

const check = (ok, message) => {if (!ok)throw Error(message);};
const ID = /^[a-zA-Z0-9_-]{1,128}$/u;
const token = /^[A-Za-z0-9._-]{30,200}$/u;
const nonce = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
function key(scope) {check(scope?.kind === "private" && typeof scope.id === "string" && ID.test(scope.id), "private-scope-required"); return scope.id;}
function asId(id) {check(typeof id === "string" && ID.test(id), "invalid-id"); return id;}
function limit(n) {return Number.isSafeInteger(n) && n>0 && n <= 1e8;}
function rowView(row) {
 if (!row)return null;
 return {id: row.id, requestHash: row.request_hash, model: row.model, quoteUnits: row.reserved_units, reservedUnits: row.state === "approved" ? null : row.reserved_units,
  billing: "not-observed", state: row.state, source: row.source ?? null, createdAt: row.created_at, expiresAt: row.expires_at,
  imageSha256: row.image_sha ?? null, failure: row.failure ?? null};
}
async function readZip(response) {
 const header = response?.headers?.get("content-type") ?? "";
 if (!/^(?:application\/(?:zip|x-zip-compressed|octet-stream)|binary\/octet-stream)(?:\s*;|$)/iu.test(header) || !response.body) {await response?.body?.cancel(); throw Error("provider-response-format");}
 if (Number(response.headers.get("content-length"))>MAX_ARCHIVE) {await response.body.cancel(); throw Error("provider-response-size");}
 const reader = response.body.getReader(), chunks = []; let bytes = 0;
 for (;;) {const {done, value} = await reader.read(); if (done)break; if ((bytes += value.byteLength)>MAX_ARCHIVE) {await reader.cancel(); throw Error("provider-response-size");}chunks.push(value);}
 return Buffer.concat(chunks, bytes);
}
async function readV5Stream(response, request) {
 const type = response.headers.get("content-type") ?? "";
 if (!/^text\/event-stream(?:\s*;|$)/iu.test(type) || !response.body) {
  await response.body?.cancel();
  throw Error("provider-response-format");
 }
 const eventLimit = Math.ceil(MAX_ARCHIVE/3)*4+4096, streamLimit = 64*1024*1024;
 if (Number(response.headers.get("content-length"))>streamLimit) {
  await response.body.cancel();
  throw Error("provider-response-size");
 }
 const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", {fatal: true});
 let bytes = 0, length = 0, eventLength = 0, lineParts = [], data = [], event = "";
 try {
  for (;;) {
   const {value, done} = await reader.read();
   if (done)break;
   check((bytes += value.byteLength) <= streamLimit, "provider-response-size");
   const lines = decoder.decode(value, {stream: true}).split("\n");
   for (let i = 0; i<lines.length; i++) {
    const piece = lines[i];
    check((length += piece.length) <= eventLimit, "provider-response-size");
    lineParts.push(piece);
    if (i === lines.length-1)break;
    const line = lineParts.join("").replace(/\r$/u, "");
    length = 0; lineParts = [];
    if (!line) {
     if (event === "error")throw Error("provider-http-unconfirmed");
     if (data.length && (!event || event === "message" || event === "final")) {
      let packet;
      try {packet = JSON.parse(data.join("\n"));} catch {throw Error("provider-response-format");}
      if (packet?.event_type === "error")throw Error("provider-http-unconfirmed");
      if (event === "final" || packet?.event_type === "final") {
       check(packet && (!packet.event_type || packet.event_type === "final") && (packet.samp_ix ?? 0) === 0, "provider-response-format");
       const encoded = packet.image;
       check(typeof encoded === "string" && encoded.length <= Math.ceil(MAX_ARCHIVE/3)*4 &&
         encoded.length%4 === 0 && !/[^a-z0-9+/=]/iu.test(encoded), "invalid-provider-image");
       const image = Buffer.from(encoded, "base64");
       check(image.toString("base64") === encoded, "invalid-provider-image");
       return validateNovelPng(image, request);
      }
     }
     event = ""; eventLength = 0; data = [];
     continue;
    }
    const field = line.indexOf(":");
    const name = field<0 ? line : line.slice(0, field);
    const content = field<0 ? "" : line.slice(field+1).replace(/^ /u, "");
    if (name === "event")event = content;
    if (name === "data") {
     check((eventLength += content.length+1) <= eventLimit, "provider-response-size");
     data.push(content);
    }
   }
  }
  throw Error("provider-response-format");
 } finally {
  // The final event is complete; close the stream rather than waiting for a
  // server that may leave the connection open. Never retry a charged request.
  await reader.cancel().catch(() => {});
  reader.releaseLock();
 }
}
export {previewNovelArt};
export function openNovelArt(path, {enabled = false, mode = "provider", getApiKey, transport, clock = Date.now, timeoutMs = 120000, limits = {}} = {}) {
 check(["fixture", "provider"].includes(mode) && typeof enabled === "boolean" && typeof clock === "function" &&
  Number.isInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 120000, "invalid-provider-config");
 check(mode !== "fixture" || typeof transport === "function", "fixture-transport-required");
 // provider 模式禁止注入自定义 transport，防止 API 密钥被重定向到非官方端点。
 check(mode !== "provider" || !transport, "provider-origin-fixed");
 check(!enabled || (limit(limits.perRequest) && limit(limits.perDay) && limit(limits.perMonth) && limits.perRequest <= limits.perDay && limits.perDay <= limits.perMonth), "invalid-cost-limits");
 const policy = {perRequest: limits.perRequest, perDay: limits.perDay, perMonth: limits.perMonth};
 if (path !== ":memory:") {
  try {closeSync(openSync(path, "wx", 0o600));} catch (e) {if (e.code !== "EEXIST")throw e;}
  const st = lstatSync(path); check(st.isFile() && !st.isSymbolicLink() && st.nlink === 1, "unsafe-art-db");
 }
 const db = new DatabaseSync(path);
 try {db.exec(`PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS qx08_novel_art (
  scope TEXT NOT NULL,id TEXT NOT NULL,request_hash TEXT NOT NULL,model TEXT NOT NULL,reserved_units INTEGER NOT NULL,
  created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN
  ('approved','submitted-unknown','fixture','provider-image','unconfirmed')), billing_day TEXT, billing_month TEXT,
  source TEXT,image BLOB,image_sha TEXT,failure TEXT,
  PRIMARY KEY(scope,id)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS qx08_novel_budget ON qx08_novel_art(billing_day,billing_month);
 `);} catch (e) {db.close(); throw e;}
 const get = db.prepare("SELECT scope,id,request_hash,model,reserved_units,created_at,expires_at,state,source,image_sha,failure FROM qx08_novel_art WHERE scope=? AND id=?");
 const recent = db.prepare("SELECT id,request_hash,model,reserved_units,created_at,expires_at,state,source,image_sha,failure FROM qx08_novel_art WHERE scope=? ORDER BY created_at DESC,id DESC LIMIT 12");
 const source = mode === "fixture" ? "local-transport-fixture" : "novelai-provider";
 const insert = db.prepare("INSERT INTO qx08_novel_art VALUES (?,?,?,?,?,?,?,'approved',NULL,NULL,?,NULL,NULL,NULL)");
 const reserve = db.prepare("UPDATE qx08_novel_art SET state='submitted-unknown',billing_day=?,billing_month=? WHERE scope=? AND id=? AND state='approved'");
 const finish = db.prepare("UPDATE qx08_novel_art SET state=?,image=?,image_sha=?,failure=? WHERE scope=? AND id=? AND state='submitted-unknown'");
 const art = db.prepare("SELECT image,source,image_sha FROM qx08_novel_art WHERE scope=? AND id=? AND state IN ('fixture','provider-image')");
 const usedDay = db.prepare("SELECT COALESCE(sum(reserved_units),0) AS n FROM qx08_novel_art WHERE billing_day=?");
 const usedMonth = db.prepare("SELECT COALESCE(sum(reserved_units),0) AS n FROM qx08_novel_art WHERE billing_month=?");
 const latestDay = db.prepare("SELECT max(billing_day) AS day FROM qx08_novel_art");
 const count = db.prepare("SELECT count(*) AS n FROM qx08_novel_art WHERE scope=?");
 const now = () => {const n = clock(); check(Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000-900000, "invalid-clock"); return n;};
 const tx = fn => {db.exec("BEGIN IMMEDIATE"); try {const v = fn(); db.exec("COMMIT"); return v;} catch (e) {db.exec("ROLLBACK"); throw e;}};
 const onlyEnabled = () => check(enabled, "novel-art-disabled");
 let closed = false;
 const active = new Map();
 function grant(scope, draft, confirmation) {
  onlyEnabled(); const s = key(scope), p = previewNovelArt(draft);
  const units = confirmation?.estimateUnits;
  check(confirmation?.approved === true && confirmation.acceptMaximumCharge === true &&
    confirmation.requestHash === p.requestHash &&
    limit(units) && units>p.referenceExtraAnlas && units <= policy.perRequest, "owner-confirmation-required");
  const t = now(), ttl = confirmation.ttlMs ?? 300000, id = confirmation.requestId ?? randomUUID();
  check(typeof id === "string" && nonce.test(id), "invalid-request-nonce");
  check(Number.isSafeInteger(ttl) && ttl >= 1000 && ttl <= 900000, "invalid-grant-expiry");
  return tx(() => {
   const existing = get.get(s, id);
   if (existing) {
    check(existing.request_hash === p.requestHash && existing.reserved_units === units, "grant-request-nonce-conflict");
    return rowView(existing); // replay does not recharge or extend expiry, even when completed
   }
   check(count.get(s).n<512, "art-ledger-full");
   insert.run(s, id, p.requestHash, p.model, units, t, t+ttl, source);
   return rowView(get.get(s, id));
  });
 }
 async function run(scope, id, draft, {signal, reference} = {}) {
  onlyEnabled(); const s = key(scope), gid = asId(id), p = previewNovelArt(draft);
  const wire = novelWireBody(p, reference);
  function permit(t) {
   const row = get.get(s, gid);
   check(row && row.request_hash === p.requestHash && row.source === source, "grant-request-mismatch");
   check(row.state === "approved" && row.created_at <= t && t<row.expires_at, "grant-used-or-expired");
   return row;
  }
  if (signal?.aborted)throw Error("generation-cancelled-before-submit");
  let credential;
  if (mode === "provider") {
   permit(now());
   try {credential = await getApiKey?.();} catch {throw Error("provider-credential-unavailable");}
   check(typeof credential === "string" && token.test(credential), "provider-credential-unavailable");
  }
  if (signal?.aborted)throw Error("generation-cancelled-before-submit");
  tx(() => {
   const t = now(), current = permit(t);
   const d = new Date(t).toISOString(), day = d.slice(0, 10), month = d.slice(0, 7);
   check(!(latestDay.get().day>day), "clock-regressed");
   check(current.reserved_units <= policy.perRequest &&
     usedDay.get(day).n+current.reserved_units <= policy.perDay &&
     usedMonth.get(month).n+current.reserved_units <= policy.perMonth, "insufficient-reserved-budget");
   check(reserve.run(day, month, s, gid).changes === 1, "grant-used-or-expired");
  });
  // Once submitted, retain the reservation and never retry automatically. A provider may
  // have charged before network failure, even if an image or actual invoice is unavailable.
  let bytes = null, failure = null;
  const runKey = s+"\0"+gid;
  const runAbort = new AbortController();
  active.set(runKey, {scope: s, id: gid, controller: runAbort});
  try {
   const timeout = AbortSignal.timeout(timeoutMs);
   const abort = signal ? AbortSignal.any([signal, timeout, runAbort.signal]) : AbortSignal.any([timeout, runAbort.signal]);
   const fn = mode === "fixture" ? transport : globalThis.fetch;
   const response = await fn(p.url, {method: "POST", redirect: "error", credentials: "omit", signal: abort, headers: {
    "content-type": "application/json", accept: p.streaming ? "text/event-stream" : "application/zip, application/octet-stream",
    ...(credential ? {Authorization: "Bearer "+credential} : {}),
   }, body: wire});
   if (!response.ok) {await response.body?.cancel(); throw Error("provider-http-unconfirmed");}
   if (p.streaming)bytes = await readV5Stream(response, p);
   else bytes = extractNovelPng(await readZip(response), p);
   abort.throwIfAborted();
  } catch (error) {
   bytes = null;
   failure = ["provider-http-unconfirmed", "provider-response-format", "provider-response-size", "invalid-provider-image"].includes(error?.message) ? error.message : "provider-network-or-cancelled";
  } finally {
   active.delete(runKey);
  }
  if (closed)return {id: gid, requestHash: p.requestHash, model: p.model, reservedUnits: null, state: "unconfirmed", source, imageSha: null, failure: failure ?? "provider-network-or-cancelled"};
  const state = failure ? "unconfirmed" : mode === "fixture" ? "fixture" : "provider-image";
  check(finish.run(state, bytes, bytes ? sha(bytes) : null, failure, s, gid).changes, "art-receipt-conflict");
  return rowView(get.get(s, gid));
 }
 return Object.freeze({grant, run, list: scope => recent.all(key(scope)).map(rowView), status: (scope, id) => rowView(get.get(key(scope), asId(id))),
  readArt(scope, id) {const r = art.get(key(scope), asId(id)); if (!r)return null;
    check(r.image && sha(r.image) === r.image_sha, "art-integrity-mismatch");
    return {data: Buffer.from(r.image), mime: "image/png", source: r.source, sha256: r.image_sha};},
  close() {
   if (closed)return;
   try {
    tx(() => {
     for (const entry of active.values()) {
      entry.controller.abort();
      finish.run("unconfirmed", null, null, "provider-network-or-cancelled", entry.scope, entry.id);
     }
    });
   } finally {closed = true; active.clear(); db.close();}
  },
 });
}
