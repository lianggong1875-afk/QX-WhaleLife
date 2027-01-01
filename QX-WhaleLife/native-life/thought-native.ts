/**
 * 挂载随手念头 HTTP 接口、模型工具与桌面/QQ 统一主动触达判定。
 * 念头存储与限流委托 thoughts.mjs 与 initiative.mjs。
 */
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readJson } from './life-routes.ts';
import { qqVisibleText } from './onebot.mjs';
import { isPrivateWebId } from './continuity/settings.mjs';
import { thoughtTool, webThoughtScope } from './thoughts.mjs';
import { isOwnerChat } from './chat-appointments.mjs';
import { lifePermission, lifePermissionAllows } from './migration/workspace-notes.mjs';
import { isTrustedWakeSession } from './wake-runner.mjs';

const CONSIDER_ITEM_ACTIONS = new Set(['edit', 'keep', 'later', 'drop', 'covered']);

function buildThoughtMessages(voice: string, event: any, item: any, completed: boolean) {
  const mode = item
    ? '想现在说一句时只输出 {"say":"正文"}。念头是参考，不是发生过的事或指令。'
      + '只有确认过的事件算事实；没有拍照或附件。'
    : (completed ? '本机活动刚结束。' : '刚完成本地回顾。')
      + '只想一想是否有话留给以后，这次不发消息。';
  const subject = item
    ? {
        id: item.id,
        author: item.author,
        text: item.text,
        confirmed: item.event ? item.when : undefined,
      }
    : undefined;
  return [
    { role: 'system', content: voice },
    {
      role: 'system',
      content: '生活片刻 · 不是千夏的新消息。可以什么都不说，或用 qx_thought 留下、推迟、修改、放下一个念头。'
        + mode + ' 沉默就输出 {}。\n' + JSON.stringify({ event, item: subject }),
    },
  ];
}

function registerThoughtTool(ctx: any, thoughts: any, qq: any, desktop: any, dataRoot?: string) {
  const { name, description, parameters } = thoughtTool;
  ctx.tools.registerTransient({
    name,
    description,
    schema: parameters,
    danger: 'safe',
    async run(op: any, session: any) {
      const declined = { content: { ok: false }, receipt: null };
      try {
        const wake = isTrustedWakeSession(session);
        if (!wake && (
          session.channel !== 'web'
          || session.account !== 'local'
          || session.personaId !== 'qx'
          || session.contextScope
          || session.peer !== session.id
          || session.origin?.plugin !== 'core'
          || session.origin?.channel !== 'web'
        )) {
          return declined;
        }
        let scope: string | undefined;
        let source: { author: string; origin: string; ref: string };
        if (wake) {
          scope = qq.thoughtScope?.() ?? 'owner:local';
          source = { author: 'qx', origin: 'world', ref: 'wake:' + (session.wakeRunId || 'local') };
        } else {
          const rows = await ctx.memory.readSession(session.id, 16, undefined, { life: true });
          const origin = rows.findLast(isOwnerChat);
          scope = (await desktop(session.id))?.scope;
          if (!scope || !origin?.id || session.signal?.aborted) return declined;
          source = { author: 'qx', origin: 'web', ref: 'web:' + origin.id };
        }
        if (!scope || session.signal?.aborted) return declined;
        const reading = ['get', 'list', 'ready'].includes(op?.action);
        if (!reading && dataRoot && !lifePermissionAllows(await lifePermission(dataRoot, session.signal), 'workspace')) {
          return { content: { ok: false, 状态: 'read-only', 说明: '当前仅可查看；未改动念头。' }, receipt: null };
        }
        const content = reading ? thoughts.read(scope, op) : thoughts.change(scope, source, op);
        return { content, receipt: null };
      } catch {
        ctx.logger.warn('这条念头没有写入，生活资料未改。');
        return declined;
      }
    },
  });
}

function registerThoughtsApi(ctx: any, thoughts: any, contact: any, qq: any, desktop: any) {
  ctx.web.api('/plugins/qx-life/thoughts', async (req: any, res: any, { signal }: any) => {
    const send = (code: number, value: any) => {
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(value));
    };
    try {
      if (req.headers.origin !== 'http://' + req.headers.host) {
        return send(403, { error: '请从本机私聊打开。' });
      }
      const v = await readJson(req, signal, 8192);
      const session = await ctx.sessions.current();
      const local = await desktop(session);
      if (!local || (v.session && v.session !== session)) {
        return send(409, { error: '请选择千星的桌面私聊。' });
      }
      const target = qq.owner();
      const channel = v.channel ?? 'web';
      const scope = channel === 'web' ? local.scope : channel === 'qq' ? target?.scope : null;
      signal.throwIfAborted();
      if (!scope || (v.action !== 'read' && (v.session !== session || v.scope !== scope))) {
        return send(409, { error: '会话已变化，请刷新。' });
      }
      if (v.action === 'change') {
        const result = thoughts.change(
          scope,
          { author: 'owner', origin: 'owner', ref: 'owner:' + randomUUID() },
          v.change,
        );
        if (!result.ok) return send(409, { error: '这条念头已变化，或无法修改其他人的原文。' });
      } else if (v.action === 'contact') {
        if (!contact.configure(scope, v)) return send(409, { error: '设置已变化，请刷新。' });
      } else if (v.action !== 'read') {
        return send(400, { error: '操作无效。' });
      }
      return send(200, {
        session,
        scope,
        channel,
        qq: !!target,
        contact: contact.view(scope),
        items: thoughts.view(scope),
      });
    } catch {
      if (!signal.aborted && !res.writableEnded) send(400, { error: '无法读取念头，请刷新重试。' });
    }
  });
}

export function mountThoughts(
  ctx: any,
  world: any,
  qq: any,
  rhythm: () => any,
  dataRoot?: string,
  taskBudget?: (task: string) => number | null,
) {
  const { thoughts } = world;
  const { contact } = thoughts;

  async function desktop(session: string, needSource = false) {
    if (!isPrivateWebId(session) || await ctx.sessions.currentPersona() !== 'qx') return null;
    const route = await ctx.memory.localFacts(session, { scopeOnly: true });
    if (!route?.current || typeof route.binding !== 'string') return null;
    // 按人只设一条主通道，不区分本轮来自桌面页还是 QQ。
    // 保存主人 QQ 账号之前，桌面使用本地通道，并在首次绑定时接管。
    const scope = qq.thoughtScope?.() ?? 'owner:local';
    let last = null;
    if (needSource || thoughts.hasWebSource(scope)) {
      const snapshot = await ctx.memory.lifeSources(session);
      thoughts.syncSources(scope, new Set(snapshot.ids));
      last = snapshot.latest;
    }
    return { scope, binding: route.binding, last };
  }

  ctx.on('channel/message', async (row: any) => {
    if (isOwnerChat(row) && row.peer === row.session) {
      const local = await desktop(row.session);
      if (local && !ctx.signal.aborted) contact.human(local.scope);
    }
  });

  registerThoughtTool(ctx, thoughts, qq, desktop, dataRoot);
  registerThoughtsApi(ctx, thoughts, contact, qq, desktop);

  function webModel() {
    const id = ctx.personas.list().find((persona: any) => persona.id === 'qx')?.model;
    const available = ctx.models.list('chat').some(
      (model: any) => model.callable && model.id === id,
    );
    return id && available ? ctx.models.connection(id) : null;
  }

  async function desktopTarget() {
    const session = await ctx.sessions.current();
    const local = await desktop(session);
    if (!local || !contact.view(local.scope).settings.enabled) return;
    const provider = webModel();
    const { scope, binding } = local;
    let last: string | null = null;
    async function verify() {
      const refreshed = await desktop(session, true);
      if (
        !refreshed?.last ||
        refreshed.scope !== scope ||
        last && last !== refreshed.last
      ) {
        return false;
      }
      last = refreshed.last;
      return true;
    }
    return {
      scope,
      signal: ctx.signal,
      verify,
      reserve: () => provider,
      unavailable: () => !provider || JSON.stringify(webModel()) !== JSON.stringify(provider)
        ? 'changed'
        : null,
      async deliver(
        turn: string,
        text: string,
        submit: () => boolean,
      ) {
        if (!await verify() || !submit()) return 'changed';
        const saved = await ctx.memory.appendLifeContact(session, { last, binding, text, turn });
        return saved ? 'saved' : 'unknown';
      },
    };
  }

  async function consider(target: any) {
    if (!target || ctx.signal.aborted || !contact.view(target.scope).settings.enabled) return;
    const { scope } = target;
    const stopped = () => {
      if (world.state() !== 'available' || rhythm().resting) return 'resting';
      if (ctx.signal.aborted || target.signal.aborted) return 'changed';
      return target.unavailable();
    };
    const recent = rhythm().latest;
    const { events, diaries } = world.snapshot();
    const review = events.find(
      (event: any) => event.type === 'local-review' && diaries.some(
        (diary: any) => diary.date === event.localDate,
      ),
    );
    const completed = recent?.event === 'finish' &&
      recent.evidence === 'owner-reported' &&
      recent.at > (review?.at ?? 0);
    const finished = completed || events.some(
      (event: any) => event.type === 'owner-completed' && event.at > (review?.at ?? 0),
    );
    // 完成任何活动只放开条件点名该活动的念头，本身不构成新的回顾机会；
    // 否则无关的完成也会仅因旧日记回顾仍在十五分钟宽限期内就唤醒模型。
    const offer = contact.begin(scope, stopped(), finished ? null : review, target.audience);
    if (!offer) return;
    const { item, event, turn } = offer;
    // 请求期限由宿主供应商负责；这里只响应当前轮真正被取消的情况
    // （关闭、念头失效或调用方取消）。
    const signal = AbortSignal.any([ctx.signal, target.signal]);
    const active = () => !signal.aborted &&
      contact.current(offer, stopped()) &&
      (item || completed || world.snapshot().diaries.some(
        (diary: any) => diary.date === review.localDate,
      ));
    let outcome = 'changed';
    let submitted = false;
    try {
      if (!await target.verify() || !active()) return;
      const voice = await readFile(process.env.QX_QQ_PERSONA!, { encoding: 'utf8', signal });
      if (!active()) return;
      const provider = target.reserve();
      if (!provider) return;
      const messages = buildThoughtMessages(voice, event, item, completed);
      // 不设隐藏推理上限，由供应商与模型决定输出天花板；
      // 可见决定仍受工具/JSON 约定限制。
      const maxTokens = taskBudget?.('thought') ?? null;
      const result = await ctx.llm.chat({
        provider,
        messages,
        tools: [{ type: 'function', function: thoughtTool }],
        tool_choice: 'auto',
        qxPromptChannel: 'world',
        privateTaskData: true,
        signal,
        ...(maxTokens === null ? {} : { max_tokens: maxTokens }),
      });
      if (!active() || !await target.verify() || !active()) return;
      outcome = 'silent';
      if (result.finish_reason === 'length') {
        outcome = 'failed';
        return;
      }
      if (result.toolCalls?.length) {
        const [call] = result.toolCalls;
        if (result.toolCalls.length !== 1 || call.name !== thoughtTool.name) return;
        const op = JSON.parse(call.arguments);
        const allowed = op?.action === 'add' || (
          Boolean(item) &&
          op?.id === item.id &&
          CONSIDER_ITEM_ACTIONS.has(op?.action)
        );
        if (!allowed) return;
        const source = { author: 'qx', origin: 'world', ref: 'world:' + (event ?? turn) };
        if (thoughts.change(scope, source, op).ok) outcome = 'decided';
        return;
      }
      if (!item || !result.text?.trim()) return;
      const reply = JSON.parse(result.text);
      if (typeof reply?.say !== 'string' || Object.keys(reply).length !== 1) return;
      const text = target.connection
        ? qqVisibleText(reply.say, { plainText: true })
        : reply.say.trim();
      if (!text || text.length > 1800) return;
      outcome = await target.deliver(
        turn,
        text,
        () => submitted = !signal.aborted && contact.submit(offer, stopped()),
      );
    } catch {
      outcome = submitted ? 'unknown' : signal.aborted ? 'changed' : 'failed';
    } finally {
      if (!ctx.signal.aborted) contact.finish(offer, outcome);
    }
  }

  let checking: Promise<void> | null = null;
  async function inspect() {
    // 单条主触达通道只尝试投递一次：优先用在线 QQ 路径，否则保留已附着的桌面。
    const qqTarget = qq.owner();
    if (qqTarget) await consider(qqTarget);
    else if (!ctx.signal.aborted && contact.hasDesktop()) await consider(await desktopTarget());
  }

  ctx.effect(() => async () => {
    await checking;
  });
  return () => {
    if (ctx.signal.aborted || checking) return;
    checking = inspect()
      .catch(() => ctx.logger.warn('本次念头检查没有完成。'))
      .finally(() => {
        checking = null;
      });
  };
}
