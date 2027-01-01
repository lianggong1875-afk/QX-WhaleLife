/** 操作员 CLI 与 DSH 人工命令共用的本机 127.0.0.1 交接 HTTP 客户端；不含执行器、自动轮询或外发逻辑，依赖 task-exchange.mjs 敏感词规则。 */
// Shared operator CLI + DSH human command transport. There is no executor,
// automatic polling, generic URL parameter or external sender in this module.
import {TASK_SENSITIVE_RE as sensitive} from '../tasks/task-exchange.mjs';
const fields = new Map([["receive", ["worker", "claimId", "directory", "preset", "sandbox", "approval"]], ["claim", ["worker", "claimId"]], ["complete", ["id", "worker", "claimId", "status", "summary", "archiveRef"]],
  ["watch", ["worker", "claimId", "directory", "preset", "sandbox", "approval", "source", "label"]], ["progress", ["worker", "grant", "sequence", "status"]], ["decision", ["worker", "grant"]], ["experiences", ["worker", "grant"]]]);
const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const fail = (code, status) => ({ok: false, code, ...(status ? {status} : {})});
export function validRunner(endpoint, token) {
  const port = typeof endpoint === "string" && /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(endpoint);
  return !!port && Number(port[1]) <= 65535 && typeof token === "string" && /^[A-Za-z0-9_-]{32,128}$/u.test(token);
}
export async function callRunner({endpoint, token, action, request, signal}) {
  const keys = fields.get(action);
  if (!keys || !validRunner(endpoint, token))return fail("usage-or-config");
  if (!request || Object.getPrototypeOf(request) !== Object.prototype || Object.keys(request).some(k => !keys.includes(k)) ||
    !validId(request.worker) || !validId(keys.includes("grant") ? request.grant : request.claimId))return fail("invalid-request");
  if (action === "watch" && (!validId(request.source) || typeof request.label !== "string" || !request.label.trim() ||
    request.label.length>120 || sensitive.test(request.label)))return fail("invalid-request");
  if (action === "progress" && (!Number.isSafeInteger(request.sequence) || request.sequence<1 ||
    !["ended", "failed", "stopped"].includes(request.status)))return fail("invalid-request");
  if (action === "complete" && (!validId(request.id) || !["succeeded", "failed", "uncertain"].includes(request.status) ||
    typeof request.summary !== "string" || !request.summary.trim() || request.summary.length>1200 || sensitive.test(request.summary) ||
    (request.archiveRef != null && !validId(request.archiveRef))))return fail("invalid-request");
  try {
    const body = JSON.stringify(request);
    if (body.includes(token) || Buffer.byteLength(body)>8192)return fail("invalid-request");
    const timer = AbortSignal.timeout(action === "receive" || action === "watch" ? 95000 : 5000);
    const guard = signal ? AbortSignal.any([signal, timer]) : timer;
    guard.throwIfAborted();
    const response = await fetch(endpoint+"/qx/v1/"+action, {method: "POST", redirect: "error", credentials: "omit", signal: guard,
      headers: {"content-type": "application/json", authorization: "Bearer "+token}, body});
    if (!response.ok) {await response.body?.cancel(); return fail("runner-request-rejected", response.status);}
    if (!/^application\/json(?:\s*;|$)/iu.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel(); return fail("runner-response-format");
    }
    const reader = response.body.getReader(), data = []; let n = 0;
    while (true) {
      const {value, done} = await reader.read(); if (done)break;
      if ((n += value.byteLength)>8192) {await reader.cancel(); return fail("runner-response-size");}
      data.push(value);
    }
    guard.throwIfAborted();
    let parsed;
    try {parsed = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(Buffer.concat(data)));}
    catch {return fail("runner-response-format");}
    // 拒绝回显 Bearer 令牌的异常响应，防止凭据被带入上游日志或界面。
    if (JSON.stringify(parsed).includes(token))return fail("runner-response-format");
    const cell = parsed?.value;
    if (action === "watch") {
      if (cell === null)return {ok: true, value: null};
      return validId(cell?.grant) ? {ok: true, value: {grant: cell.grant}} : fail("runner-response-format");
    }
    const readable = text => typeof text === "string" && text.length <= 240 && !sensitive.test(text) && !/[\p{Cc}\p{Cf}]/u.test(text);
    if (action === "decision")return cell === null || readable(cell) ? {ok: true, value: cell} : fail("runner-response-format");
    if (action === "experiences")return Array.isArray(cell) && cell.length <= 3 && cell.every(readable) ?
      {ok: true, value: cell} : fail("runner-response-format");
    if (action === "progress")return cell?.sequence === request.sequence && cell?.status === request.status ?
      {ok: true, value: {sequence: cell.sequence, status: cell.status}} : fail("runner-response-format");
    if (action === "claim" || action === "receive") {
      if (cell === null)return {ok: true, value: null};
      const task = cell?.task;
      if (typeof cell?.isReplay !== "boolean" || !validId(task?.id) || typeof task.title !== "string" || task.title.length>160 ||
        typeof task.summary !== "string" || task.summary.length>1200 || /[\p{Cc}\p{Cf}]/u.test(task.title+task.summary) ||
        !["claimed", "succeeded", "failed", "uncertain"].includes(task.status))return fail("runner-response-format");
      return {ok: true, value: {isReplay: cell.isReplay, task: {id: task.id, title: task.title, summary: task.summary, status: task.status}}};
    }
    if (!cell || cell.id !== request.id || cell.status !== request.status || cell.provenance !== "runner-reported")return fail("runner-response-format");
    return {ok: true, value: {id: cell.id, status: cell.status, provenance: cell.provenance}};
  } catch {return fail("runner-network-or-timeout");}
}
