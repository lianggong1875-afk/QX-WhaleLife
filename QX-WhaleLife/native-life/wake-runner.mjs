/** 到期计划与提醒的自主唤醒执行器：复用现有模型、工具与渠道投递，记录可追溯回执，绝不伪造用户发言或重复外发。 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const ACTIVE_WAKE_TOKENS = new Set();
const WAKE_TOOL_NAMES = new Set([
  'qx_read_local_memory',
  'qx_life_plan',
  'qx_notebook',
  'qx_thought',
  'qx_home_file',
  'qx_skill',
  'qx_life_timeline',
  'qx_diary',
]);
const MAX_WAKE_ROUNDS = 6;
const BUSY_RETRY_MS = 5_000;
const OVERDUE_NOTICE_MS = 5 * 60_000;
const DEFAULT_TRANSIENT_RETRY_DELAYS_MS = [3_000, 8_000];
const TRANSIENT_ERROR_RE = /\b(?:fetch failed|network|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket hang up|timeout|timed out|429|500|502|503|504)\b|超时|网络|限流|暂时不可用/iu;

function isTransientWakeError(error) {
  const status = Number(error?.status ?? error?.statusCode);
  if ([408, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  const code = String(error?.code ?? error?.cause?.code ?? '');
  if (['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
    return true;
  }
  const message = error instanceof Error ? `${error.message} ${error.cause?.message ?? ''}` : String(error ?? '');
  return TRANSIENT_ERROR_RE.test(message);
}

const NOTIFY_OWNER_TOOL = {
  type: 'function',
  function: {
    name: 'qx_notify_owner',
    description:
      '向千夏发送一条来自本次唤醒的消息（绑定原发起渠道：桌面原会话或已绑定的主人 QQ 私聊，绝不发到群聊）。' +
      '普通自主计划不需要调用；千夏明确要求的到点提醒请调用此工具送达。每次唤醒最多发送一次。',
    parameters: {
      type: 'object',
      required: ['text'],
      additionalProperties: false,
      properties: {
        text: {
          type: 'string',
          minLength: 1,
          maxLength: 1800,
          description: '要发给千夏的自然中文消息正文。',
        },
      },
    },
  },
};

export function createWakeSession({ sessionId, runId, signal }) {
  const token = randomUUID();
  ACTIVE_WAKE_TOKENS.add(token);
  const session = {
    id: sessionId || 'wake_local',
    channel: 'web',
    account: 'local',
    peer: sessionId || 'wake_local',
    personaId: 'qx',
    permission: 'full',
    origin: { channel: 'web', plugin: 'qx-life', action: '自主唤醒' },
    wakeRunId: runId,
    qxWakeToken: token,
    signal,
  };
  return {
    session,
    release: () => ACTIVE_WAKE_TOKENS.delete(token),
  };
}

export function isTrustedWakeSession(session) {
  return Boolean(
    session &&
    typeof session.qxWakeToken === 'string' &&
    ACTIVE_WAKE_TOKENS.has(session.qxWakeToken),
  );
}

function formatLocalClock(ms, timeZone = 'Asia/Shanghai') {
  if (!Number.isSafeInteger(ms)) return '未知时间';
  try {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

function parseToolArgs(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sanitizeError(error) {
  const raw = error instanceof Error ? error.message : String(error ?? '未知错误');
  return raw.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, 220) || '唤醒执行失败';
}

function buildWakeEventMessage(claim, nowMs) {
  const { activity, meta, timeZone } = claim;
  const isRemind = meta.wakeMode === 'remind';
  const sourceLabel = activity.source === 'owner' ? '千夏的明确约定' : '千星自己的计划';
  const channelLabel = meta.channel === 'qq'
    ? '主人 QQ 私聊'
    : meta.channel === 'web'
      ? '桌面原私聊会话'
      : '本机生活';
  const lines = [
    '【本机生活自主唤醒事件 · 不是千夏的新消息】',
    `当前时间：${formatLocalClock(nowMs, timeZone)}（时区：${timeZone}）`,
    `触发事项：${activity.title}`,
    `原定时间：${formatLocalClock(activity.dueAt, timeZone)}`,
    `来源：${sourceLabel}`,
    `唤醒类型：${isRemind ? '到点提醒（千夏明确要求通知）' : '自主唤醒（千星自己安排或自主执行）'}`,
    `绑定渠道：${channelLabel}`,
  ];
  if (meta.note) lines.push(`附带说明：${meta.note}`);
  if (Number.isSafeInteger(nowMs) && Number.isSafeInteger(activity.dueAt) && nowMs - activity.dueAt >= OVERDUE_NOTICE_MS) {
    const delayMinutes = Math.max(1, Math.round((nowMs - activity.dueAt) / 60_000));
    lines.push(
      `延迟说明：当前已晚于原定时间约 ${delayMinutes} 分钟（可能因电脑休眠、离线、勿扰或会话繁忙延后），请按现在的真实时间自然处理，不要假装刚好卡点。`,
    );
  }
  lines.push('');
  if (isRemind) {
    lines.push(
      '请先按需使用可用工具核实记忆、手记、念头或日程，然后调用 qx_notify_owner 给千夏发一条自然、清楚的中文提醒。' +
      '不要虚构未查到的事实；若不调用工具直接输出提醒正文，系统也会代为发到原绑定渠道。',
    );
  } else {
    lines.push(
      '这是你到点自主醒来的时间，不是千夏在催你聊天。你可以按原始目的自主决定：' +
      '用 qx_read_local_memory 查阅资料，用 qx_notebook 写或更新手记，用 qx_thought 记或调整念头，' +
      '用 qx_home_file 处理个人文件，用 qx_life_plan 安排下一次唤醒，或保持安静直接结束。' +
      '普通自主计划默认不打扰千夏；只有你明确想主动联系时才调用 qx_notify_owner。' +
      '完成行动后用一两句简短中文总结你做了什么（或说明决定保持安静）即可。',
    );
  }
  return lines.join('\n');
}

function summarizeWake({ wakeMode, notifyStatus, toolsUsed, replyText, error }) {
  if (error) return error;
  const trimmed = typeof replyText === 'string'
    ? replyText.replace(/\s+/gu, ' ').trim().slice(0, 200)
    : '';
  if (trimmed) return trimmed;
  if (notifyStatus === 'delivered') return '已按约定送达提醒。';
  if (toolsUsed.length) return `已执行工具：${[...new Set(toolsUsed)].join('、')}。`;
  return wakeMode === 'remind' ? '未生成提醒内容。' : '本次唤醒后选择保持安静。';
}

/**
 * @param {{ctx:any, world:any, qq?:any, taskBudget?:(task:string)=>number|null, readPersona?:(signal:AbortSignal)=>Promise<string>, now?:()=>number, busyRetryMs?:number, transientRetryDelaysMs?:number[]}} options
 */
export function createWakeRunner({
  ctx,
  world,
  qq,
  taskBudget,
  readPersona,
  now = Date.now,
  busyRetryMs = BUSY_RETRY_MS,
  transientRetryDelaysMs = DEFAULT_TRANSIENT_RETRY_DELAYS_MS,
}) {
  let running = false;
  let queued = false;
  let stopped = false;
  let activePromise = null;
  let retryTimer;

  function clearRetry() {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  }

  function scheduleBusyRetry() {
    if (stopped || retryTimer !== undefined) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      trigger();
    }, busyRetryMs);
    retryTimer.unref?.();
  }

  async function resolvePersonaPrompt(signal) {
    if (typeof readPersona === 'function') return await readPersona(signal);
    const personaPath = process.env.QX_QQ_PERSONA;
    if (personaPath) {
      try {
        return await readFile(personaPath, { encoding: 'utf8', signal });
      } catch {
        signal?.throwIfAborted();
      }
    }
    return '你是千星，住在电脑小屋里，有着自己的生活节奏、手记与念头。说话自然真诚，不端客服腔。';
  }

  function resolveQxModel() {
    const qx = ctx.personas?.list?.().find(persona => persona.id === 'qx');
    const modelId = qx?.model ?? qx?.effectiveModel ?? null;
    if (!modelId) return null;
    const callable = ctx.models?.list?.('chat')?.some(model => model.callable && model.id === modelId);
    if (!callable) return null;
    try {
      return { id: modelId, provider: ctx.models.connection(modelId) };
    } catch {
      return null;
    }
  }

  async function resolveTargetDesktopSession(meta) {
    if (meta.targetSession) {
      return { sessionId: meta.targetSession, binding: meta.targetBinding, pinned: true };
    }
    const current = await ctx.sessions?.current?.();
    const persona = await ctx.sessions?.currentPersona?.();
    if (persona !== 'qx' || typeof current !== 'string' || !/^web_[a-f0-9]{32}$/u.test(current)) {
      return null;
    }
    const route = await ctx.memory?.localFacts?.(current, { scopeOnly: true });
    if (!route?.current || typeof route.binding !== 'string') return null;
    return { sessionId: current, binding: route.binding, pinned: false };
  }

  async function deliverToOrigin(claim, text, deliveryState) {
    if (deliveryState.attempted) {
      return {
        ok: deliveryState.status === 'delivered',
        status: deliveryState.status,
        error: '本次唤醒已尝试发送过通知，避免重复发送。',
      };
    }
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body || body.length > 1800) {
      return { ok: false, status: 'failed', error: '通知正文需在 1 至 1800 字之间。' };
    }
    if (!world.isWakeCurrent(claim.activity.id, claim.activity.rev)) {
      return { ok: false, status: 'failed', error: '计划状态已变化，未发送通知。' };
    }
    deliveryState.attempted = true;
    const { meta, runId } = claim;
    if (meta.channel === 'qq') {
      if (typeof qq?.sendReminder !== 'function') {
        deliveryState.status = 'failed';
        deliveryState.error = 'QQ 主动提醒通道未接入。';
        return { ok: false, status: 'failed', error: deliveryState.error };
      }
      const res = await qq.sendReminder(runId, body, meta.targetScope);
      deliveryState.status = res.status;
      deliveryState.error = res.error ?? null;
      return {
        ok: res.status === 'delivered',
        status: res.status,
        ...(res.error ? { error: res.error } : {}),
      };
    }
    // Desktop private session (strictly bound to original session if pinned).
    const desktop = await resolveTargetDesktopSession(meta);
    if (!desktop || !desktop.binding) {
      deliveryState.status = 'failed';
      deliveryState.error = meta.targetSession
        ? '原桌面私聊会话已不可用或已重新绑定，未向其他会话发送。'
        : '未找到有效的千星桌面私聊会话，无法送达提醒。';
      return { ok: false, status: 'failed', error: deliveryState.error };
    }
    if (typeof ctx.memory?.appendLifeWake !== 'function') {
      deliveryState.status = 'failed';
      deliveryState.error = '当前宿主不支持向桌面原会话投递唤醒提醒。';
      return { ok: false, status: 'failed', error: deliveryState.error };
    }
    try {
      const saved = await ctx.memory.appendLifeWake(desktop.sessionId, {
        binding: desktop.binding,
        text: body,
        turn: runId,
        action: meta.wakeMode === 'remind' ? '到点提醒' : '自主唤醒',
      });
      deliveryState.status = saved ? 'delivered' : 'failed';
      if (!saved) deliveryState.error = '桌面原会话拒绝写入提醒消息。';
      return {
        ok: saved,
        status: deliveryState.status,
        ...(deliveryState.error ? { error: deliveryState.error } : {}),
      };
    } catch (error) {
      deliveryState.status = 'failed';
      deliveryState.error = sanitizeError(error);
      return { ok: false, status: 'failed', error: deliveryState.error };
    }
  }

  async function executeClaim(claim) {
    const { runId, activity, meta } = claim;
    const signal = ctx.signal;
    const toolsUsed = [];
    const deliveryState = { attempted: false, status: 'none', error: null };
    let modelId = null;

    try {
      const resolvedModel = resolveQxModel();
      if (!resolvedModel) {
        const error = '当前未配置可用的千星对话模型，无法执行自主唤醒。';
        world.finishWakeRun(runId, {
          status: 'failed',
          notifyStatus: meta.wakeMode === 'remind' ? 'failed' : 'none',
          error,
          toolsUsed,
          completeActivity: false,
        });
        return;
      }
      modelId = resolvedModel.id;
      const voice = await resolvePersonaPrompt(signal);
      if (signal.aborted || !world.isWakeCurrent(activity.id, activity.rev)) {
        world.finishWakeRun(runId, {
          status: 'skipped',
          notifyStatus: 'none',
          modelId,
          error: '计划在唤醒开始前已取消、改期或暂停。',
          toolsUsed,
          completeActivity: false,
        });
        return;
      }

      const registeredTools = (ctx.tools?.list?.() ?? []).filter(
        tool => WAKE_TOOL_NAMES.has(tool?.function?.name),
      );
      const offeredNames = new Set(registeredTools.map(tool => tool.function.name));
      const tools = [...registeredTools, NOTIFY_OWNER_TOOL];
      const desktopTarget = meta.channel === 'web'
        ? meta.targetSession ?? (await resolveTargetDesktopSession(meta))?.sessionId ?? null
        : (await resolveTargetDesktopSession(meta))?.sessionId ?? null;
      const { session: wakeSession, release: releaseWakeSession } = createWakeSession({
        sessionId: desktopTarget,
        runId,
        signal,
      });

      const messages = [
        { role: 'system', content: voice },
        { role: 'system', content: buildWakeEventMessage(claim, now()) },
      ];
      const maxTokens = typeof taskBudget === 'function' ? taskBudget('thought') : null;
      let finalReplyText = '';

      try {
        for (let round = 0; round < MAX_WAKE_ROUNDS; round++) {
          if (signal.aborted || !world.isWakeCurrent(activity.id, activity.rev)) {
            world.finishWakeRun(runId, {
              status: 'skipped',
              notifyStatus: deliveryState.status,
              modelId,
              error: '计划在唤醒过程中已取消、改期或暂停。',
              toolsUsed,
              completeActivity: false,
            });
            return;
          }
          let reply;
          for (let attempt = 0; ; attempt++) {
            try {
              reply = await ctx.llm.chat({
                provider: resolvedModel.provider,
                messages: messages.slice(),
                tools,
                tool_choice: 'auto',
                qxPromptChannel: 'world',
                privateTaskData: true,
                signal,
                ...(Number.isSafeInteger(maxTokens) && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
              });
              break;
            } catch (error) {
              const canRetry = !signal.aborted
                && round === 0
                && toolsUsed.length === 0
                && !deliveryState.attempted
                && attempt < transientRetryDelaysMs.length
                && isTransientWakeError(error);
              if (!canRetry) throw error;
              const waitMs = Math.max(0, Number(transientRetryDelaysMs[attempt]) || 0);
              ctx.logger?.warn?.('自主唤醒模型调用遇临时网络或服务波动，稍后重试', {
                attempt: attempt + 1,
                waitMs,
                reason: sanitizeError(error),
              });
              if (waitMs > 0) await sleep(waitMs, undefined, { signal });
              if (signal.aborted || !world.isWakeCurrent(activity.id, activity.rev)) {
                world.finishWakeRun(runId, {
                  status: 'skipped',
                  notifyStatus: deliveryState.status,
                  modelId,
                  error: '计划在唤醒重试等待期间已取消、改期或暂停。',
                  toolsUsed,
                  completeActivity: false,
                });
                return;
              }
            }
          }
          if (signal.aborted || !world.isWakeCurrent(activity.id, activity.rev)) {
            world.finishWakeRun(runId, {
              status: 'skipped',
              notifyStatus: deliveryState.status,
              modelId,
              error: '计划在等待模型期间已取消、改期或暂停。',
              toolsUsed,
              completeActivity: false,
            });
            return;
          }
          if (reply.finish_reason === 'length' && !reply.toolCalls?.length && !reply.text?.trim()) {
            throw Error('模型输出达到长度上限，未生成有效结果');
          }
          if (!reply.toolCalls?.length) {
            finalReplyText = typeof reply.text === 'string' ? reply.text.trim() : '';
            break;
          }
          messages.push({
            role: 'assistant',
            content: reply.text || null,
            ...(typeof reply.reasoning_content === 'string'
              ? { reasoning_content: reply.reasoning_content }
              : {}),
            tool_calls: reply.toolCalls.map(call => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.arguments },
              ...(call.extra_content ? { extra_content: call.extra_content } : {}),
            })),
          });
          for (const call of reply.toolCalls) {
            if (signal.aborted || !world.isWakeCurrent(activity.id, activity.rev)) {
              world.finishWakeRun(runId, {
                status: 'skipped',
                notifyStatus: deliveryState.status,
                modelId,
                error: '计划在执行工具期间已取消、改期或暂停。',
                toolsUsed,
                completeActivity: false,
              });
              return;
            }
            const args = parseToolArgs(call.arguments);
            let toolPayload;
            if (!args) {
              toolPayload = { ok: false, error: '工具参数不是有效 JSON 对象。' };
            } else if (call.name === NOTIFY_OWNER_TOOL.function.name) {
              toolsUsed.push(call.name);
              toolPayload = await deliverToOrigin(claim, args.text, deliveryState);
            } else if (offeredNames.has(call.name)) {
              toolsUsed.push(call.name);
              toolPayload = await ctx.tools.call(call.name, args, wakeSession, call.id);
            } else {
              toolPayload = { ok: false, error: '当前唤醒未启用此工具。' };
            }
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(toolPayload),
            });
          }
        }
      } finally {
        releaseWakeSession();
      }

      // 明确要求提醒的事项不能用静默冒充完成；若模型直接输出了提醒正文则代为投递一次。
      if (meta.wakeMode === 'remind' && !deliveryState.attempted) {
        if (finalReplyText) {
          await deliverToOrigin(claim, finalReplyText, deliveryState);
        } else {
          deliveryState.status = 'failed';
          deliveryState.error = '到点提醒未生成可送达的提醒正文，未送达。';
        }
      }

      let finalStatus;
      let completeActivity = false;
      if (meta.wakeMode === 'remind') {
        if (deliveryState.status === 'delivered') {
          finalStatus = 'delivered';
          completeActivity = true;
        } else if (deliveryState.status === 'unknown') {
          finalStatus = 'unknown';
        } else {
          finalStatus = 'failed';
        }
      } else if (deliveryState.status === 'delivered') {
        finalStatus = 'delivered';
        completeActivity = true;
      } else if (deliveryState.status === 'unknown') {
        finalStatus = 'unknown';
      } else if (deliveryState.status === 'failed') {
        finalStatus = 'failed';
      } else {
        finalStatus = toolsUsed.length ? 'completed' : 'quiet';
        completeActivity = true;
      }

      world.finishWakeRun(runId, {
        status: finalStatus,
        notifyStatus: deliveryState.status,
        modelId,
        summary: summarizeWake({
          wakeMode: meta.wakeMode,
          notifyStatus: deliveryState.status,
          toolsUsed,
          replyText: finalReplyText,
          error: deliveryState.error,
        }),
        error: deliveryState.error,
        toolsUsed,
        completeActivity,
      });
    } catch (error) {
      if (signal.aborted) {
        world.finishWakeRun(runId, {
          status: 'unknown',
          notifyStatus: deliveryState.attempted ? deliveryState.status : (meta.wakeMode === 'remind' ? 'unknown' : 'none'),
          modelId,
          error: '唤醒执行因程序退出或中止而中断，结果未确认。',
          toolsUsed,
          completeActivity: false,
        });
        return;
      }
      const message = sanitizeError(error);
      ctx.logger?.warn?.('自主唤醒执行失败', message);
      const notifyStatus = deliveryState.attempted
        ? deliveryState.status
        : (meta.wakeMode === 'remind' ? 'failed' : 'none');
      world.finishWakeRun(runId, {
        status: notifyStatus === 'unknown' ? 'unknown' : 'failed',
        notifyStatus,
        modelId,
        error: message,
        toolsUsed,
        completeActivity: false,
      });
    }
  }

  async function drain() {
    while (!stopped && !ctx.signal.aborted) {
      queued = false;
      const pending = world.hasPendingWake();
      if (!pending) return;
      if (pending.meta.channel === 'web' && pending.meta.targetSession &&
          ctx.memory?.isSessionBusy?.(pending.meta.targetSession)) {
        scheduleBusyRetry();
        return;
      }
      if (pending.meta.channel === 'qq' && qq?.isBusy?.()) {
        scheduleBusyRetry();
        return;
      }
      const claim = world.claimDueWake(randomUUID());
      if (!claim) return;
      await executeClaim(claim);
    }
  }

  function trigger() {
    if (stopped || ctx.signal.aborted) return;
    clearRetry();
    if (running) {
      queued = true;
      return;
    }
    running = true;
    activePromise = (async () => {
      try {
        do {
          await drain();
        } while (queued && !stopped && !ctx.signal.aborted);
      } catch (error) {
        if (!stopped && !ctx.signal.aborted) {
          ctx.logger?.warn?.('自主唤醒队列检查失败', sanitizeError(error));
        }
      } finally {
        running = false;
        activePromise = null;
      }
    })();
  }

  // 启动时将上次进程异常中断遗留的 running 回执标记为 unknown，绝不盲目重放。
  try {
    world.recoverInterruptedWakes();
  } catch (error) {
    ctx.logger?.warn?.('恢复中断的唤醒回执失败', sanitizeError(error));
  }
  const unsubscribe = world.subscribe(trigger);
  trigger();

  return {
    trigger,
    async close() {
      stopped = true;
      clearRetry();
      unsubscribe();
      await activePromise;
    },
  };
}
