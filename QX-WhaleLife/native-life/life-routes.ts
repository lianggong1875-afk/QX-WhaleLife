/** Core HTTP page, shared JSON/owner helpers, and life/world/specialties/memory API routes for qx-life. */
import {readFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {validId} from "./memory/core/select.mjs";
import {isPrivateWebId} from "./continuity/settings.mjs";

const base = "/plugins/qx-life/";
export const headers = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"};
export const sendJson = (res: any, status: number, data: unknown) => {
  if (res.destroyed || res.writableEnded)return;
  res.writeHead(status, {...headers, "Content-Type": "application/json; charset=utf-8"});
  res.end(JSON.stringify(data));
};
const send = sendJson;

export const sameOrigin = (req: any) => !req.headers.origin || req.headers.origin === "http://" + req.headers.host;

export async function readJson(req: any, signal: AbortSignal, maxBytes = 10000) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type'] ?? '')) {
    throw Object.assign(Error('只接受 JSON'), { status: 415 });
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const buf = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += buf.length;
    if (size > maxBytes) throw Object.assign(Error('请求太大'), { status: 413 });
    parts.push(buf);
  }
  signal.throwIfAborted();
  const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('无效操作');
  return value;
}

export async function readBoundedJson(req: any, res: any, signal: AbortSignal, maxBytes: number) {
  try {
    return await readJson(req, signal, maxBytes);
  } catch (error: any) {
    signal.throwIfAborted();
    send(res, error.status ?? 400, { error: error.status ? error.message : '无效操作' });
    return null;
  }
}

export async function ownerSession(ctx: any) {
  const [session, persona] = await Promise.all([ctx.sessions.current(), ctx.sessions.currentPersona()]);
  return persona === "qx" && isPrivateWebId(session) ? session : null;
}

export function registerLifePages(ctx: any, isolatedMove: boolean) {
  const assets:[string, string][] = [
    ["life.html", "text/html"], ["life.js", "text/javascript"], ["thought-ui.js", "text/javascript"],
    ["dispatch-ui.js", "text/javascript"], ["life-page-ui.js", "text/javascript"], ["studio-ui.js", "text/javascript"],
    ["private-ui.js", "text/javascript"], ["novel-ui.js", "text/javascript"], ["life.css", "text/css"],
    ["registry-ui.js", "text/javascript"], ["continuity-ui.js", "text/javascript"], ["continuity-tools-ui.js", "text/javascript"],
    ["insights.html", "text/html"], ["insights.css", "text/css"], ["insights.js", "text/javascript"], ["pager-ui.js", "text/javascript"],
  ];
  for (const [part, type] of assets) {
    const nav = part === "life.html"
      ? { title: "千星生活", navigation: true }
      : part === "insights.html"
        ? { title: "上下文洞察", navigation: true }
        : undefined;
    ctx.web.page(base+part, async (_req: any, res: any) => {
      const content = await readFile(new URL(part, import.meta.url));
      res.writeHead(200, {...headers, "Content-Type": type+"; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"});
      res.end(content);
    }, nav);
  }
  ctx.web.page(base + "capabilities", (_req: any, res: any) => {
    res.writeHead(302, { ...headers, Location: base + "life.html#registry-detail" }).end();
  }, { title: "能力与插件", navigation: true });
  if (!isolatedMove)ctx.web.page(base+"private-memory", (_req: any, res: any) => {
    res.writeHead(302, {...headers, Location: base+"life.html#memory"}).end();
  }, {title: "千星·私人记忆"});
}

// Only callers holding a committed local operation supply these fixed descriptions.
export function worldReceiptWriter(ctx: any, ledger: any, normal: any) {
  return (session: string, id: string, at: number, description: string) => {
    const when = new Date(at).toISOString().slice(0, 16);
    const source = { type: 'activity-completed', id: 'world-' + id };
    try {
      ledger.record({ kind: 'private', scopeId: session, persona: 'qx' }, {
        id, text: description + '（' + when + ' UTC）。', occurredAt: at,
        tier: 'daily', classification: 'experience', importance: 2,
      }, source);
      return Boolean(normal?.registerWorldReceipt(source.id));
    } catch (error) {
      ctx.logger?.warn?.('保存生活凭据失败', error instanceof Error ? error.message : String(error));
      return false;
    }
  };
}

export function registerLifeApis(ctx: any, {review, world, ledger, tools, semantic, normal, isolatedMove, scheduler, getWorldMeta, considerContact}: any) {
  const recordActivity = worldReceiptWriter(ctx, ledger, normal);
  ctx.web.api(base+"memory", async (req: any, res: any, {signal}: any) => {
    try {
      const v = await readBoundedJson(req, res, signal, 8192);
      if (!v)return;
      if (Object.keys(v).some(k => !["action", "session", "text", "origin", "importance", "id", "rev"].includes(k)))
        return send(res, 400, {error: "无效操作"});
      const session = await ctx.sessions.current();
      const persona = await ctx.sessions.currentPersona();
      if (persona !== "qx" || !validId(session))return send(res, 403, {error: "请先在原生聊天里选择千星会话。"});
      const spec = {kind: "private", persona, scopeId: session};
      const opening = v.action === "read" && v.session === undefined;
      let room:{session: string, name: string, trial?: boolean}|undefined;
      if (opening || v.action === "locate") {
        const sessions = await ctx.sessions.list();
        if (session !== await ctx.sessions.current() || persona !== await ctx.sessions.currentPersona())
          return send(res, 409, {error: "当前会话已变更，请刷新后再操作。"});
        signal.throwIfAborted();
        room = {session, name: sessions.find((item: any) => item.id === session)?.name ?? "当前私聊"};
        if (!opening)return send(res, 200, room);
        room.trial = isolatedMove;
      }
      if (!opening && v.session !== session)return send(res, 409, {error: "当前会话已变更，请刷新后再操作。"});
      if (normal) {
        const route = await ctx.memory.localFacts(session, {scopeOnly: true});
        signal.throwIfAborted();
        if (!route.current || route.binding == null)return send(res, 403, {error: "请选择千星桌面私聊。"});
      }
      if (v.action === "read") {
        const derived = ledger.snapshot({kind: "private", id: session, persona}).records
          .filter((row: any) => row.state === "approved" && row.text)
          .map((row: any) => ({...row, derived: true,
            origin: row.id.startsWith('garden-') ? '菜圃操作凭据' : '本机约定完成凭据'}));
        const archive = review.list(spec);
        const notes = normal ? normal.sessionNotes(session, archive) : archive;
        return send(res, 200, {...room, notes: [...notes, ...derived]});
      }
      signal.throwIfAborted();
      let withdrawnRevision;
      if (v.action === "forgetEvidence")withdrawnRevision = ledger.withdraw(spec, v).rev;
      else if (normal)normal.editSessionNote(session, review.list(spec), v);
      else if (v.action === "candidate")review.candidate(spec, {id: randomUUID(), text: v.text, origin: v.origin, importance: v.importance});
      else if (["approve", "reject", "forget"].includes(v.action))review.review(spec, v);
      else return send(res, 400, {error: "无效操作"});
      if (v.action === "forgetEvidence" || v.action === "forget") {
        try {semantic?.forget({kind: "private", id: session, persona}, v.id, withdrawnRevision ?? v.rev+1);}
        catch {ctx.logger.warn("补记已撤回，本机索引清理未完成。");}
      }
      return send(res, 200, {ok: true});
    } catch (error:any) {
      if (signal.aborted || res.writableEnded)return;
      send(res, error instanceof SyntaxError ? 400 : 409, {error: "审核未保存。请检查内容、会话或记录版本后重试。"});
    }
  });
  ctx.web.api(base+"world", async (req: any, res: any, {signal}: any) => {
    try {
      if (req.headers.origin && req.headers.origin !== "http://"+req.headers.host)return send(res, 403, {error: "只接受本机控制台请求。"});
      const v = await readBoundedJson(req, res, signal, 8192);
      if (!v)return;
      if (await ctx.sessions.currentPersona() !== "qx")return send(res, 403, {error: "请先在原生对话里切换到千星。"});
      const session = await ctx.sessions.current();
      signal.throwIfAborted();
      const allowed:any = {read: ["session"], plan: ["title", "dueAt", "nextAction", "wakeMode", "note", "session"], reschedule: ["id", "title", "dueAt", "wakeMode", "note", "rev", "session"], cancel: ["id", "rev", "session"],
        complete: ["id", "rev", "session"], policy: ["paused", "quietStart", "quietEnd", "rev", "session"], review: ["session"], withdraw: ["date", "session"]};
      if (!Object.hasOwn(allowed, v.action) || Object.keys(v).some(k => k !== "action" && !allowed[v.action].includes(k)))
        return send(res, 400, {error: "无效操作"});
      if (v.session !== undefined && v.session !== session)return send(res, 409, {error: "当前会话已变化，请刷新后再操作。"});
      if (v.action === "plan") {
        const wakeMode = v.nextAction ? "record" : (v.wakeMode ?? "record");
        let origin: any = {};
        if (v.session === session && isPrivateWebId(session)) {
          const route = await ctx.memory.localFacts(session, { scopeOnly: true });
          signal.throwIfAborted();
          if (route?.current && route.binding) {
            origin = { channel: "web", targetSession: session, targetBinding: route.binding };
          }
        }
        if (wakeMode !== "record" && !origin.targetBinding) {
          return send(res, 409, {error: "请在原桌面私聊中重新打开日程后设置唤醒。"});
        }
        world.schedule({
          title: v.title,
          dueAt: v.dueAt,
          kind: "appointment",
          source: "owner",
          nextAction: v.nextAction,
          wakeMode,
          note: v.note,
          ...origin,
        });
      }
      if (v.action === "reschedule") {
        if (v.wakeMode === "remind" && v.session !== session) {
          return send(res, 409, {error: "请重新打开日程后设置提醒。"});
        }
        world.reschedule(v.id, {
          title: v.title,
          dueAt: v.dueAt,
          rev: v.rev,
          ...(v.wakeMode !== undefined ? { wakeMode: v.wakeMode } : {}),
          ...(v.note !== undefined ? { note: v.note } : {}),
        });
      }
      if (v.action === "cancel")world.cancel(v.id, v.rev);
      let evidenceSaved:null|boolean = null;
      if (v.action === "complete") {
        if (!validId(session) || v.session !== session)return send(res, 409, {error: "当前会话已变化，请刷新后再确认完成。"});
        const entry = world.complete(v.id, v.rev);
        evidenceSaved = recordActivity(session, 'completion-' + entry.id, entry.updatedAt, '你确认完成了一项本机约定');
      }
      if (v.action === "policy")world.policy({paused: v.paused, quietStart: v.quietStart, quietEnd: v.quietEnd, rev: v.rev});
      if (v.action === "review")world.tick({reviewNow: true});
      if (v.action === "plan" || v.action === "reschedule")world.tick();
      if (v.action === "withdraw")world.revokeDiary(v.date);
      if (v.action === "complete" || v.action === "review")considerContact?.();
      const {lastChatActionOutcome} = getWorldMeta();
      const schedulerState = scheduler.status();
      const schedulerFault = schedulerState.state === "retrying";
      return send(res, 200, {world: world.snapshot(), lastChatActionOutcome, scheduler: schedulerState, schedulerFault, evidenceSaved, session});
    } catch (error:any) {
      if (signal.aborted || res.writableEnded)return;
      if (error?.code === "missing-reminder-origin") return send(res, 409, {error: error.message});
      const code = [400, 403, 404, 409].includes(error?.statusCode) ? error.statusCode : error instanceof SyntaxError ? 400 : 500;
      const errorMessages: Record<number, string> = {
        409: "状态已变化，请刷新后重试。",
        404: "该项目已不存在。",
        500: "此时不能处理生活记录。",
      };
      return send(res, code, {error: errorMessages[code] ?? "请检查输入和约定时间。"});
    }
  });
  ctx.web.api(base+"specialties", async(req: any, res: any, {signal}: any) => {
    try {
      const v = await readBoundedJson(req, res, signal, 20000);
      if (!v)return;
      const session = await ctx.sessions.current();
      if (await ctx.sessions.currentPersona() !== "qx" || !validId(session) || !/^web_[a-f0-9]{32}$/u.test(session))return send(res, 403, {error: "请选择千星的本机私聊。"});
      const current = {kind: "private", id: session};
      signal.throwIfAborted();
      if (v.action === "locate")return send(res, 200, {session, switches: tools.switches(current)});
      if (v.session !== session)return send(res, 409, {error: "会话已切换，请刷新后重试。"});
      const x = v.input;
      let value;
      switch (v.action) {
        case "read":value = tools.snapshot(current); break;
        case "switches":value = tools.configure(current, x); break;
        case "lookup":value = tools.lookup(current, {query: x?.query, limit: 5}); break;
        case "addTerm":value = tools.putTerms(current, [{term: x?.term, definition: x?.meaning, source: x?.source, ...(x?.context ? {context: x.context} : {})}]); break;
        case "termPackPreview":value = tools.previewTermPack(current, tools.parseLocalTermPack(x?.text)); break;
        case "termPackImport":value = tools.importTermPack(current, {pack: tools.parseLocalTermPack(x?.text), fingerprint: x?.fingerprint, confirmed: x?.confirmed}); break;
        case "reading":value = tools.recordReading(current, {videoId: x?.videoId, title: x?.title, material: x?.material, text: x?.text, candidate: x?.candidate === true}); break;
        case "planArt":value = tools.planArt(current, {id: randomUUID(), prompt: x?.prompt, model: x?.model, styleTags: x?.styleTags, characterTags: x?.characterTags}); break;
        case "simulateArt":value = tools.renderFixture(current, {id: x?.id}); break;
        case "previewArt":{
          const preview = tools.readArt(current, x?.id);
          if (!preview)return send(res, 404, {error: "没有本机测试图。"});
          value = {image: "data:image/png;base64,"+preview.data.toString("base64"), kind: "local-fixture"};
          break;
        }
        case "createHandoff":value = tools.createHandoff(current, {id: randomUUID(), title: x?.title, summary: x?.summary}); break;
        case "returnHandoff":value = tools.returnHandoff(current, {id: x?.id, summary: x?.summary, archiveRef: x?.archiveRef}); break;
        default:return send(res, 400, {error: "无效操作"});
      }
      return send(res, 200, {value});
    } catch {
      if (signal.aborted || res.writableEnded)return;
      return send(res, 400, {error: "未保存。请检查输入、会话与记录状态。"});
    }
  });
}
