/** DSH task-runner HTTP bridge, transient handoff tool, and public-lookup connection routes. */
import {randomBytes, randomUUID} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {lstatSync, openSync, closeSync} from 'node:fs';
import {openTaskExchange, readTaskReceipt, taskDraft} from './services/tasks/task-exchange.mjs';
import {startRunnerHttp} from './services/tasks/runner-http.mjs';
import {lifePermission} from './migration/workspace-notes.mjs';
import {sendJson as json} from './life-routes.ts';

const base = '/plugins/qx-life/';
const valid = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,96}$/u.test(id);
const handoffAborted = () => ({
  content: { 状态: '未执行', 说明: '本轮已结束或被中断。' },
  receipt: { status: 'aborted' },
});
const handoffInvalid = () => ({
  content: { status: 'invalid', 说明: '参数格式无效，请检查 action（prepare/submit/status）及字段格式。' },
  receipt: null,
});

function formatHandoffError(error: any, aborted: boolean, logger: any) {
  if (error?.message === 'invalid-or-sensitive-summary') {
    return {
      content: {
        status: 'invalid',
        说明: '标题需单行且不超过 160 字、正文不超过 1200 字，且不能包含密钥、Token、控制字符或本机绝对路径（如 C:\\、D:\\）。',
      },
      receipt: null,
    };
  }
  if (error?.message === 'invalid-id') return handoffInvalid();
  if (aborted || error?.name === 'AbortError') return handoffAborted();
  logger?.warn?.('DSH 工程委托工具执行失败。', { error: error?.message ?? String(error) });
  return {
    content: { 状态: '未执行', 说明: '工程委托暂时不可用，请检查连接或本机状态后重试。' },
    receipt: { status: 'error' },
  };
}

export function mountConnections(ctx: any, {owner, readJson, exchangePath, publicLookup, localSwitches, projectExperiences, turnUserText, dataRoot}: any) {
  type Draft = {id: string, title: string, summary: string};
  type Runner = {session: string, exchange: any, http: any, draft?: Draft};
  let runner:Runner|null = null, pendingStart:Promise<any>|null = null, closing = false;
  let standaloneDraft:{session: string, draft: Draft}|null = null;
  type Scope = {kind: string, id: string};
  async function ledgerFor(scope: Scope, signal: AbortSignal) {
    const info = await lstat(exchangePath).catch((error: any) => {if (error.code !== 'ENOENT')throw error; return null;});
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || await owner(ctx) !== scope.id))
      throw Error("交接数据不可用，或当前会话已变化。");
    signal.throwIfAborted();
    return info ? exchangePath : null;
  }
  function openExchangeFile(scope: Scope, token: string) {
    try {closeSync(openSync(exchangePath, 'wx', 0o600));} catch (e:any) {if (e.code !== 'EEXIST')throw e;}
    const file = lstatSync(exchangePath);
    if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1)throw Error('交换数据路径不可用。');
    return openTaskExchange(exchangePath, {scope, runnerToken: token, experiences: projectExperiences});
  }
  async function closeRunner(instance: Runner) {
    if (instance === runner)runner = null;
    try {await instance.http?.close();} finally {instance.exchange.close();}
  }
  async function startRunner(scope: Scope, signal: AbortSignal) {
    const token = randomBytes(32).toString('hex');
    const exchange = openExchangeFile(scope, token);
    const candidate:Runner = {session: scope.id, exchange, http: null,
      ...(standaloneDraft?.session === scope.id ? {draft: standaloneDraft.draft} : {})};
    try {
      candidate.http = await startRunnerHttp(exchange, {async projectScope() {
        const persona = await ctx.sessions.currentPersona();
        const route = await ctx.memory.localFacts(scope.id, {scopeOnly: true});
        return {binding: route.binding, current: route.current && persona === "qx" && !closing};
      }});
      if (scope.id !== await owner(ctx) || closing || signal.aborted)return null;
      runner = candidate;
      standaloneDraft = null;
      return {url: candidate.http.url, token};
    } finally {if (!runner)await closeRunner(candidate);}
  }
  const removeHandoffTool = ctx.tools?.registerTransient?.({
    name: 'qx_dsh_handoff',
    description: '给 DSH 工程后端派发或查询工程任务：submit 仅限主人本轮明确口头授权时直接写入工程队列（必须附带本轮主人原话片段 quote）；prepare 仅拟定草稿待主人确认；status 查询工单编号和状态。',
    schema: {type: 'object', required: ['action'], additionalProperties: false, properties: {
      action: {type: 'string', enum: ['prepare', 'submit', 'status']}, title: {type: 'string', maxLength: 160},
      summary: {type: 'string', maxLength: 1200}, id: {type: 'string', maxLength: 128}, quote: {type: 'string', maxLength: 200}}},
    danger: 'safe',
    async run(args: any, session: any) {
      // The pinned worker unloads a plugin if any error escapes a transient tool.
      try {
        if (session?.signal?.aborted) return handoffAborted();
        const currentOwner = await owner(ctx);
        const ownerOk = session.channel === 'web' && session.account === 'local' &&
          session.origin?.channel === 'web' && !session.contextScope &&
          session.personaId === 'qx' && Boolean(currentOwner) && session.id === currentOwner && !closing;
        if (!ownerOk) return { content: { status: 'unavailable' }, receipt: null };
        if (session.signal?.aborted) return handoffAborted();
        if (args?.action !== 'status' && await lifePermission(dataRoot, session.signal) !== 'full') {
          return { content: { status: 'permission-denied', 说明: '委托外部工程任务需完全权限。' }, receipt: null };
        }
        session.signal?.throwIfAborted();
        const scope: Scope = { kind: 'private', id: session.id };
        const activeRunner = runner?.session === session.id ? runner : null;
        const standalone = standaloneDraft?.session === session.id ? standaloneDraft : null;
        const currentDraft = activeRunner ? activeRunner.draft : standalone?.draft;

        if (args?.action === 'prepare') {
          const draft = taskDraft({ id: randomUUID(), title: args.title, summary: args.summary });
          if (activeRunner) activeRunner.draft = draft;
          else standaloneDraft = { session: session.id, draft };
          return {
            content: {
              id: draft.id,
              状态: '已拟定草稿，等待确认。如需直接入队请在主人明确授权后携带原话 quote 调用 submit，或在生活 → 设置 → DSH 工程委托中核对。',
            },
            receipt: { id: draft.id, status: 'draft' },
          };
        }
        if (args?.action === 'submit') {
          const quote = typeof args.quote === 'string' ? args.quote.trim() : '';
          const userText = typeof turnUserText === 'function' ? turnUserText(session.id) : null;
          if (!quote || typeof userText !== 'string' || !userText.includes(quote)) {
            return {
              content: {
                status: 'missing-quote',
                说明: '直接提交到 DSH 工程队列必须附带本轮主人明确口头授权的原话片段 quote；如尚未授权请先用 action="prepare" 拟定草稿。',
              },
              receipt: { status: 'missing-quote' },
            };
          }
          const draft = taskDraft({ id: randomUUID(), title: args.title, summary: args.summary });
          let queued: any;
          if (activeRunner) queued = activeRunner.exchange.submit(scope, draft);
          else {
            const handle = openExchangeFile(scope, randomBytes(32).toString('hex'));
            try { queued = handle.submit(scope, draft); } finally { handle.close(); }
          }
          if (activeRunner) activeRunner.draft = undefined;
          if (standaloneDraft?.session === session.id) standaloneDraft = null;
          return {
            content: {
              id: queued.id,
              status: queued.status,
              runnerAttached: Boolean(activeRunner),
              状态: activeRunner
                ? '已提交到 DSH 工程队列，当前已挂载的 DSH 执行端可立即认领。'
                : '已写入本地 DSH 工程队列，等待 DSH 执行端挂载后认领。',
            },
            receipt: { id: queued.id, status: queued.status, runnerAttached: Boolean(activeRunner) },
          };
        }
        if (args?.action === 'status') {
          const key = args.id === undefined ? currentDraft?.id : args.id;
          let result: any = null;
          if (activeRunner) result = activeRunner.exchange.status(scope, key);
          else {
            const filename = await ledgerFor(scope, session.signal ?? ctx.signal);
            if (filename) result = readTaskReceipt(filename, scope, key);
          }
          if (!result && key && key === currentDraft?.id) result = { id: key, status: 'draft' };
          return { content: result ?? { status: 'not-found' }, receipt: result };
        }
      } catch (error: any) {
        return formatHandoffError(error, Boolean(session?.signal?.aborted || ctx.signal?.aborted), ctx.logger);
      }
      return handoffInvalid();
    }
  });
  ctx.effect(() => async() => {
    closing = true;
    removeHandoffTool?.();
    try {await pendingStart;} finally {if (runner)await closeRunner(runner);}
  });
  // The pinned console checks its actual local route before forwarding this read.
  // No registration as a model tool or context provider.
  ctx.web.api(base+"local-dsh-progress", async(req: any, res: any, {signal}: any) => {
    try {
      const input = await readJson(req, signal, 1024), session = await owner(ctx);
      signal.throwIfAborted();
      if (!session || input.session !== session || req.headers["x-qx-checked-desktop"] !== session)return json(res, 409, {error: "会话已切换，请在当前桌面私聊重新查看。"});
      const active = runner?.session === session ? runner : null;
      const activeHttp = active?.http ?? null;
      activeHttp?.checkBinding(req.headers["x-qx-binding-epoch"]);
      const project = activeHttp?.project({kind: "private", id: session}, {includeExperiences: false}) ?? null;
      return json(res, 200, {result: project ? {label: project.label, note: project.note, activity: project.activity} : null});
    } catch {if (!signal.aborted && !res.writableEnded)json(res, 400, {error: "暂时无法查看工程进度。"});}
  });
  async function handleBiliAction(input: any, session: string, signal: AbortSignal, res: any) {
    const enabled = localSwitches?.(session);
    if (enabled && !enabled.bili)return json(res, 403, {error: "此会话已停用 B 站查询。"});
    if (input.action === "biliGrant")return json(res, 200, {result: publicLookup.status()});
    if (input.action === "biliConfigure") {
      try {return json(res, 200, {result: publicLookup.configure(input)});}
      catch {return json(res, 409, {error: "请刷新设置，并检查每日上限是否在 1 到 200 之间。"});}
    }
    const revision = publicLookup.status().revision;
    let result = await publicLookup.lookup(input, {signal});
    if (result.reason === "not-authorized")return json(res, 403, {error: "请授权本次公开查询，或开启持续授权。"});
    if (session !== await owner(ctx))return json(res, 409, {error: "会话已切换，查询结果未显示。"});
    if (publicLookup.status().revision !== revision || enabled?.revision !== localSwitches?.(session).revision)
      result = {ok: false, reason: "revoked"};
    if (!signal.aborted)return json(res, 200, {result});
  }
  function handleProjectAction(input: any, session: string, scope: Scope, projectAllowed: boolean, binding: any, res: any) {
    if (!projectAllowed)return json(res, 403, {error: "只在当前未绑定其他渠道的千星本机私聊管理工程进度。"});
    if (runner?.session !== session || !valid(input.key))return json(res, 409, {error: "请在此对话核对工程来源。"});
    if (input.action === "findExperiences")return json(res, 200, {result: runner.http.findExperiences(scope, input.key, input.query)});
    if (input.confirmOwner !== true)return json(res, 409, {error: "请确认工程操作。"});
    if (input.action === "shareExperience") {
      try {runner.http.shareExperience(scope, input.key, input);}
      catch {return json(res, 409, {error: "经历或分享范围已变化。请刷新后重新选择。"});}
    } else if (input.action === "approveProject")runner.http.approveProject(scope, input.key, binding);
    else if (input.action === "revokeProject")runner.http.revokeProject(scope, input.key);
    else {
      try {runner.http.editProject(scope, input.key, input.revision, input.note, input.share === true);}
      catch (e:any) {if (e.message === "project-changed")return json(res, 409, {error: "工程进度已更新，请刷新后再编辑。"}); throw e;}
    }
    return json(res, 200, {result: runner.http.project(scope)});
  }
  async function handleTaskAction(input: any, session: string, scope: Scope, projectAllowed: boolean, signal: AbortSignal, res: any) {
    if (runner && runner.session !== session)return json(res, 409, {error: "目前接收端绑定在不同的对话。"});
    const filename = await ledgerFor(scope, signal);
    const detail = input.action === "receipt";
    if (input.action === "status" || detail) {
      if (detail && !projectAllowed)return json(res, 403, {error: "请在当前本机私聊查看工程回执。"});
      return json(res, 200, {result: filename ? readTaskReceipt(filename, scope, input.id, {detail}) : null});
    }
    if (input.confirmOwner !== true)return json(res, 403, {error: "请明确确认取消或冻结。"});
    if (!filename)return json(res, 404, {result: null, error: "没有可管理的账本。"});
    const matching = runner?.session === session ? runner.exchange : null;
    const handle = matching ?? openTaskExchange(filename, {scope, runnerToken: randomBytes(32).toString('hex')});
    try {
      signal.throwIfAborted();
      return json(res, 200, {result: handle[input.action](scope, input.id)});
    } finally {if (matching !== handle)handle.close();}
  }
  ctx.web.api(base+"connections", async(req: any, res: any, {signal}: any) => {
    try {
      const input = await readJson(req, signal);
      const session = await owner(ctx);
      signal.throwIfAborted();
      if (!session)return json(res, 403, {error: "请选择千星的本机对话。"});
      if (input.action === "locate")return json(res, 200, {session});
      if (input.session !== session)return json(res, 409, {error: "会话已切换，请刷新。"});
      const scope = {kind: "private", id: session};
      const projectAllowed = req.headers["x-qx-checked-desktop"] === session, binding = req.headers["x-qx-binding-epoch"];
      const active = projectAllowed && runner?.session === session ? runner : null;
      active?.http.checkBinding(binding);
      if (["biliGrant", "biliConfigure", "biliMetadata", "biliSearch"].includes(input.action))
        return await handleBiliAction(input, session, signal, res);
      if (["approveProject", "editProject", "revokeProject", "findExperiences", "shareExperience"].includes(input.action))
        return handleProjectAction(input, session, scope, projectAllowed, binding, res);
      if (["status", "receipt", "cancel", "markUncertain"].includes(input.action))
        return await handleTaskAction(input, session, scope, projectAllowed, signal, res);
      let result:any;
      if (input.action === "read")result = {runner: runner?.session === session ? "ready" : "off"};
      else if (input.action === "dispatchView") {
        const filename = await ledgerFor(scope, signal);
        const activeRunner = runner?.session === session ? runner : null;
        const receiver = activeRunner?.http.receiver();
        result = {...(activeRunner ? {draft: activeRunner.draft, receiver: !projectAllowed && receiver?.project ? null : receiver,
          project: projectAllowed ? activeRunner.http.project(scope) : null} : {}), latest: filename ? readTaskReceipt(filename, scope) : null};
      } else if (input.action === "dispatch") {
        const activeRunner = runner?.session === session ? runner : null;
        const receiver = activeRunner?.http.receiver();
        if (input.confirmOwner !== true || !activeRunner?.draft || input.id !== activeRunner.draft.id ||
          input.key !== receiver?.key || !input.key || receiver?.project)
          return json(res, 409, {error: "草稿或目标工程会话已变化，请刷新后再核对。"});
        result = activeRunner.http.dispatch(scope, activeRunner.draft, input.key);
        activeRunner.draft = undefined;
      } else if (input.action === "startRunner") {
        if (input.confirmRunner !== true || runner || pendingStart || closing)return json(res, 409, {error: "启用失败，已有连接或未明确确认。"});
        pendingStart = startRunner(scope, signal);
        try {result = await pendingStart;} finally {pendingStart = null;}
        signal.throwIfAborted();
        if (!result)return json(res, 409, {error: "会话已变化，未启用接收端。"});
      } else if (input.action === "stopRunner") {
        const activeRunner = runner?.session === session ? runner : null;
        if (!activeRunner)return json(res, 409, {error: "此对话没有正在运行的连接。"});
        await closeRunner(activeRunner); result = {runner: "off"};
      } else if (input.action === "submit") {
        const activeRunner = runner?.session === session ? runner : null;
        if (!activeRunner)return json(res, 409, {error: "请先启用此对话的本机连接。"});
        result = activeRunner.exchange.submit(scope, {id: input.id || randomUUID(), title: input.title, summary: input.summary});
      } else return json(res, 400, {error: "无效请求"});
      if (!signal.aborted)return json(res, 200, {result});
    } catch {if (!signal.aborted && !res.writableEnded)json(res, 400, {error: "未能完成操作。请检查参数和连接状态。"});}
  });
}
