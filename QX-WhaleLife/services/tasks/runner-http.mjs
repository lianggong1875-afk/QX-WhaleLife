/** 仅监听本机回环地址的工程任务交接 HTTP 服务，校验 Bearer 令牌与同源头后委托 exchange 处理；不直接执行外部命令。 */
import {createServer} from "node:http";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
const METHODS = new Map([["/qx/v1/receive", "receive"], ["/qx/v1/claim", "claim"], ["/qx/v1/complete", "complete"], ["/qx/v1/watch", "watch"], ["/qx/v1/progress", "progress"], ["/qx/v1/decision", "decision"], ["/qx/v1/experiences", "experiences"]]);
const AUTH = /^Bearer ([A-Za-z0-9_-]{32,128})$/u;
/** @param {any} exchange @param {{port?: number, projectScope?: () => Promise<any>}} [options] */
export async function startRunnerHttp(exchange, {port = 0, projectScope} = {}) {
  if (!Number.isInteger(port) || port<0 || port>65535)throw Error("invalid-port");
  let waiting, project, closing = false;
  const server = createServer({headersTimeout: 3000, requestTimeout: 5000, keepAliveTimeout: 1000}, async(req, res) => {
    const send = (status, value) => {if (!res.writableEnded && !res.destroyed) {res.writeHead(status, {
      "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff",
    }); res.end(JSON.stringify(value));}};
    const address = "127.0.0.1:"+server.address()?.port;
    const method = METHODS.get(req.url);
    // 严格校验回环来源、Host 与 Origin，阻断跨站请求与 DNS 重绑定访问本机交接接口。
    if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== address ||
      req.headers.origin && req.headers.origin !== "http://"+address)return send(403, {error: "loopback-required"});
    if (req.method !== "POST" || !method)return send(404, {error: "route-not-found"});
    const auth = AUTH.exec(req.headers.authorization ?? "");
    if (!auth)return send(401, {error: "runner-auth-required"});
    if (!/^application\/json(?:\s*;|$)/iu.test(req.headers["content-type"] ?? ""))return send(415, {error: "json-required"});
    if (Number(req.headers["content-length"])>8192)return send(413, {error: "request-size"});
    const timer = setTimeout(() => req.destroy(), 4000); timer.unref();
    try {
      const chunks = []; let size = 0;
      for await(const chunk of req) {if ((size += chunk.length)>8192)return send(413, {error: "request-size"}); chunks.push(chunk);}
      let body; try {body = JSON.parse(Buffer.concat(chunks).toString("utf8"));} catch {return send(400, {error: "invalid-json"});}
      if (!body || typeof body !== "object" || Array.isArray(body))return send(400, {error: "invalid-json"});
      if (closing)return send(503, {error: "runner-closed"});
      try {
        if (method === "decision" || method === "experiences" || method === "progress") {
          const active = project;
          exchange.projectPeer(auth[1], active, body);
          const refs = active.refs;
          const scope = await projectScope();
          if (active !== project)throw Error("project-changed");
          checkBinding(scope.binding);
          if (active !== project || method !== "progress" && !scope.current || method === "experiences" && active.refs !== refs)
            throw Error("project-changed");
          return send(200, {value: method === "progress" ? exchange.projectProgress(active, body) : exchange.projectRead(active, method, body)});
        }
        if (method !== "receive" && method !== "watch")return send(200, {value: exchange[method](auth[1], body)});
        const peer = method === "watch" ? exchange.projectOffer(auth[1], body) : exchange.receiver(auth[1], body);
        if (waiting || method === "watch" && project)return send(409, {error: "receiver-busy"});
        const until = Date.now()+90000;
        const expiry = setTimeout(() => finish(null), 90000);
        expiry.unref();
        function finish(value) {
          clearTimeout(expiry);
          if (waiting?.finish === finish)waiting = undefined;
          send(200, {value});
        }
        waiting = {method, peer, until, finish, res, key: randomUUID()};
        res.once("close", () => finish(null));
      }
      catch (e) {return send(e?.message === "runner-auth-required" ? 401 : 409, {error: e?.message === "runner-auth-required" ? "runner-auth-required" : "operation-rejected"});}
    } catch {if (!req.destroyed)send(400, {error: "request-failed"});} finally {clearTimeout(timer);}
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  function waitingFor(method, key) {
    if (!waiting || waiting.method !== method || key !== waiting.key || waiting.res.destroyed || Date.now() >= waiting.until)
      throw Error("no-matching-receiver");
    return waiting;
  }
  function checkBinding(binding) {
    if (project && project.binding !== binding)project = undefined;
  }
  function selected(key) {
    if (!project || key !== project.key)throw Error("project-not-selected");
    return project;
  }
  return {
    url: "http://127.0.0.1:"+server.address().port,
    receiver() {
      if (!waiting)return null;
      const {worker, directory, preset, sandbox, approval} = waiting.peer;
      return {key: waiting.key, until: waiting.until, worker, directory, preset, sandbox, approval,
        ...(waiting.method === "watch" ? {project: {label: waiting.peer.label}} : {})};
    },
    dispatch(scope, input, key) {
      const pending = waitingFor("receive", key), result = exchange.assign(scope, input, pending.peer);
      pending.finish(result);
      return result.task;
    },
    project(s, options) {
      if (!project)return null;
      const {key, directory, label} = project;
      return {key, directory, label, sessionHint: project.worker.slice(-8), shared: project.shared === true, ...exchange.project(s, project, options)};
    },
    checkBinding,
    approveProject(s, key, binding) {
      if (!projectScope || typeof binding !== "string")throw Error("project-scope-required");
      const pending = waitingFor("watch", key);
      if (project)throw Error("project-already-selected");
      const next = {...pending.peer, key, binding};
      exchange.approveProject(s, next); project = next;
      pending.finish({grant: key});
    },
    editProject(s, key, revision, note, share = false) {
      const current = selected(key);
      exchange.editProject(s, current, revision, note);
      current.shared = share === true && typeof note === "string" && note.length>0;
    },
    findExperiences(s, key, query) {return exchange.findExperiences(s, selected(key), query);},
    shareExperience(s, key, input) {exchange.shareExperience(s, selected(key), input);},
    revokeProject(s, key) {exchange.project(s, selected(key), {includeExperiences: false}); project = undefined;},
    close: () => new Promise((resolve, reject) => {
      closing = true; project = undefined; waiting?.finish(null);
      server.close(err => err ? reject(err) : resolve()); server.closeAllConnections();
    })
  };
}
