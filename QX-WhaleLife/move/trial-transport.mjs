/** 隔离试验环境下受限的宿主 fetch 传输封装，仅放行已绑定端点的单次准入对话与模型列表请求；不是操作系统沙箱，依赖 trial-gate.mjs。 */
import {AsyncLocalStorage} from "node:async_hooks";
import {readTrialBinding} from "./trial-gate.mjs";

// Process-local protection for the pinned host's fetch transport. This is not an
// OS sandbox; the native launcher refuses extra executable plugins in this trial.
export function createTrialTransport({data, agent, fetcher = globalThis.fetch} = {}) {
 const admission = new AsyncLocalStorage();
 if (typeof fetcher !== "function" || !agent)throw Error("missing trial HTTP transport");
 const decline = () => {throw Error("试验环境阻止了未授权的模型访问。");};
 function fetch(url, init = {}) {
  if (typeof url !== "string" && !(url instanceof URL))return decline();
  const provided = new URL(url);
  const endpoint = readTrialBinding(data).endpoint;
  if (provided.username || provided.password || provided.search || provided.hash || init.dispatcher)return decline();
  const method = String(init.method ?? "GET").toUpperCase();
  const modelList = provided.href === endpoint+"/models" && method === "GET" && init.body == null;
  const ticket = admission.getStore();
  const chat = provided.href === endpoint+"/chat/completions" && method === "POST" && ticket && !ticket.consumed;
  if (!modelList && !chat)return decline();
  const headers = new Headers();
  headers.set("Content-Type", "application/json");
  // No bearer token, cookies, caller dispatcher or redirects cross the trial transport.
  // 每次 run() 准入票据仅允许消耗一次 /chat/completions POST，防止插件在单轮内偷发额外模型请求。
  if (chat)ticket.consumed = true;
  return fetcher(provided.href, {method, headers, redirect: "error", credentials: "omit", dispatcher: agent,
    ...(chat ? {body: init.body} : {}), signal: init.signal});
 }
 const run = fn => admission.run({consumed: false}, fn);
 return {fetch, run, close: () => agent.close?.()};
}
