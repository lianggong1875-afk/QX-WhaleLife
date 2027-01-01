/** 挂载桌面私聊中枢，编排记忆仲裁、语义采集工具、日记周期与后台整理；HTTP 路由与上下文装配分别委托 private-api/context/tools。 */
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { openArbiter, bindOwnerLedger, admitOwnerTurn } from './continuity/arbiter.mjs';
import { ownerTurnId } from './continuity/arbiter-schema.mjs';
import { currentPrivateTurn } from './continuity/turn-scope.mjs';
import { QX_OWNER as owner, isPrivateWebId as webSession } from './continuity/settings.mjs';
import { openContinuity, attachContinuityRoutes, openContinuityStore } from './continuity-native.ts';
import { openPrivateCycle } from './life/private-cycle.mjs';
import { meaningDescription, meaningFrame, meaningFunction, meaningTool } from './continuity/semantic-memory.mjs';
import { openCloudMemory } from './memory/cloud.mjs';
import { whaleLifeLocalFactFile } from './migration/whalelife-import.mjs';
import { digest } from './migration/format.mjs';
import { openSelfCognition } from './self-cognition.mjs';
import { registerPrivateTools } from './private-tools.mjs';
import { isTrustedWakeSession } from './wake-runner.mjs';
import { openSkillLibrary } from './agent-skills.mjs';
import { registerAgentTools } from './agent-tools.mjs';
import { lifePermission, lifePermissionAllows } from './migration/workspace-notes.mjs';
import { createLetterPolicy, letterTurnAccess } from './migration/letter-access.mjs';
import { createBiliReader } from './services/tasks/bili.mjs';
import { registerPrivateApi } from './private-api.mjs';
import { createPrivateContext } from './private-context.mjs';
import { qqCancelledCommitment, qqEditableMemoryTargets, syncCancelledCommitments } from './chat-appointments.mjs';
import { readConsentedQQOwnerDay, readQQMeaningSources } from './onebot-store.mjs';
import { loadQQSettings } from './qq-settings.mjs';
import { openTimelineService } from './timeline/service.mjs';
import { registerTimelineTool } from './timeline/tool.mjs';
import { mountTimelineRoutes } from './timeline/routes.ts';

function isCommitmentTarget(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  if (item.kind === 'commitment' || item.type === 'commitment') return true;
  return !!(item.claim && (item.claim.kind === 'commitment' || item.claim.type === 'commitment'));
}

function enrichCommitmentTargets(targets: any[], source: any, originalIds: any): any[] {
  if (!Array.isArray(targets) || typeof originalIds !== 'function') return targets;
  return targets.map((item: any) => {
    if (!isCommitmentTarget(item) || !item?.claim) return item;
    const sourceIds = originalIds(item.claim, { channel: source?.channel, scope: source?.scope });
    if (!sourceIds || (Array.isArray(sourceIds) && !sourceIds.length)) return item;
    return { ...item, sourceIds };
  });
}

const briefText = (list: string[]): string[] =>
  list.filter((item) => typeof item === 'string' && item.trim()).slice(-2)
    .map((item) => [...item].slice(0, 150).join(''));

function buildMeaningFrame({ channel, scope, nativeId, text, recent = [], captureMeaning, openSource,
  semanticTargets, applySemantics, originalIds, world, warn, changed }: any) {
  if (!captureMeaning()) return null;
  const source = openSource(channel, scope, nativeId, text);
  if (!source) return null;
  const prior = briefText(recent);
  const selected = semanticTargets(source.text, prior, channel === 'qq');
  const targets = channel === 'qq'
    ? qqEditableMemoryTargets(world, source, enrichCommitmentTargets(selected, source, originalIds))
    : selected;
  const avoidsActiveCalendar = targets.length < selected.length;
  let prompt = meaningFrame(source, targets, prior);
  while (targets.length && [...prompt.content].length > 1000) {
    targets.pop();
    prompt = meaningFrame(source, targets, prior);
  }
  if ([...prompt.content].length > 1000) return null;
  return {
    source, prompt, tool: meaningFunction,
    refs: channel === 'qq' ? targets.map(({ id, version, status }: any) => ({ id, version, status })) : [],
    apply(args: any, signal?: AbortSignal) {
      if (signal?.aborted || !captureMeaning()) return { status: 'pending', changed: false };
      const result = applySemantics(source, targets, args);
      if (channel === 'qq') {
        if (result.changed) {
          changed();
          return result;
        }
        const blocked = avoidsActiveCalendar && result.rejection?.code === 'target'
          ? args.operations[result.rejection.operation] : null;
        return blocked && !targets[blocked.target] && ['cancel', 'revise', 'retire'].includes(blocked.action)
          ? { ...result, scheduleUnchanged: true } : result;
      }
      if (!result.changed) return result;
      const worldSync = syncCancelledCommitments(world, source, enrichCommitmentTargets(targets, source, originalIds), args, warn);
      changed();
      return worldSync.synced || worldSync.failed ? { ...result, worldSync } : result;
    },
  };
}

async function readMeaningSources({ session, signal, recheck, excluded, ctx, dataRoot, captureMeaning,
  semanticQueue, isLegacySource, stage, openSource }: any) {
  if (!captureMeaning()) return [];
  // Backfill only prior entries whose original ID once produced a claim.
  // Unreviewed import batches or unrelated sessions are not new assertions.
  if (!recheck && session && !semanticQueue('web', 1, excluded).length) {
    for (const row of await ctx.memory.meaningSources(session)) {
      const source = admitOwnerTurn(row, owner, Date.now());
      if (source && isLegacySource(source.id)) stage(source);
    }
  }
  const queue = recheck ?? semanticQueue(['web', 'qq'], 12, excluded);
  const webScopes = new Map<string, string[]>();
  const qqScopes = new Map<string, string[]>();
  for (const row of queue) {
    const bucket = (row.channel ?? 'web') === 'qq' ? qqScopes : webScopes;
    const scopeIds = bucket.get(row.scope);
    if (scopeIds) scopeIds.push(row.nativeId);
    else bucket.set(row.scope, [row.nativeId]);
  }
  const ready = new Map<string, any>();
  for (const [scope, scopeIds] of webScopes) {
    signal.throwIfAborted();
    if (!captureMeaning()) return [];
    const rows = await ctx.memory.meaningSources(scope, scopeIds);
    const prior: string[] = [];
    for (const row of rows) {
      const source = admitOwnerTurn(row, owner, Date.now());
      if (!source) continue;
      if (scopeIds.includes(row.id)) {
        const saved = openSource('web', scope, row.id, source.text);
        if (saved) ready.set(saved.id, { ...saved, recent: briefText(prior) });
      }
      prior.push(source.text);
    }
  }
  const qqDatabase = dataRoot ? join(dataRoot, 'qx-qq-receipts.sqlite') : null;
  if (qqDatabase && qqScopes.size) {
    for (const [scope, scopeIds] of qqScopes) {
      signal.throwIfAborted();
      if (!captureMeaning()) return [];
      for (const row of readQQMeaningSources(qqDatabase, scope, scopeIds)) {
        const saved = openSource('qq', scope, row.id, row.text);
        if (saved) ready.set(saved.id, { ...saved, recent: briefText(row.prior) });
      }
    }
  }
  signal.throwIfAborted();
  return queue.flatMap((row: any) => {
    const saved = ready.get(row.id);
    return saved ? [saved] : [];
  });
}

async function runMeaningTool({ ctx, dataRoot, liveMeaning, warn }: any, args: any, session: any) {
  const frame = liveMeaning.get(session.id);
  let result = { status: 'pending', changed: false };
  const isCurrentScope = frame?.source.nativeId === session.qxMemoryTurn && !session.contextScope &&
    session.channel === 'web' && session.account === 'local' && session.personaId === 'qx';
  if (isCurrentScope) {
    try {
      if (!lifePermissionAllows(await lifePermission(dataRoot, session.signal), 'workspace')) {
        return { content: { status: 'read-only', changed: false }, receipt: { status: 'read-only' } };
      }
      const rows = await ctx.memory.readSession(session.id, 100, undefined, { life: true });
      const origin = rows.find((row: any) => row.id === frame.source.nativeId);
      const current = admitOwnerTurn(origin, owner, Date.now());
      const stillCurrent = !session.signal?.aborted && liveMeaning.get(session.id) === frame &&
        current?.signature === frame.source.signature;
      if (stillCurrent && (await ctx.memory.localFacts(session.id, { scopeOnly: true })).binding != null &&
        !session.signal?.aborted && liveMeaning.get(session.id) === frame) {
        result = frame.apply(args, session.signal);
      }
    } catch (error) {
      const reason = '这次记忆整理的结果未能核实，原话仍保留。';
      warn(reason + (error instanceof Error ? ' (' + error.name + ')' : ''));
      return { content: { status: 'unconfirmed', reason }, receipt: { status: 'unconfirmed' } };
    }
  }
  return { content: result, receipt: { status: result.status } };
}

function createMeaningToolRefresher({ ctx, dataRoot, liveMeaning, captureMeaning, warn }: any) {
  let removeMeaning: (() => void) | undefined;
  return function refreshMeaningTool() {
    if (!captureMeaning()) {
      removeMeaning?.();
      removeMeaning = undefined;
      liveMeaning.clear();
      return;
    }
    if (removeMeaning) return;
    const toolDeps = { ctx, dataRoot, liveMeaning, warn };
    removeMeaning = ctx.tools.registerTransient({
      name: meaningTool, description: meaningDescription, schema: meaningFunction.parameters, danger: 'safe',
      async run(args: any, session: any) { return runMeaningTool(toolDeps, args, session); },
    });
  };
}

function createWebPromptHandler({ ctx, toolTurns, liveMeaning, frameFor }: any) {
  return async function webPrompt(input: any) {
    if (input.channel !== 'web' || input.personaId !== 'qx' || input.contextScope || !input.qxMessageId) return null;
    if (input.refresh === true) {
      const turn = toolTurns.get(input.sessionId);
      if (turn?.messageId !== input.qxMessageId || !turn.reproject) return null;
      const route = await ctx.memory.localFacts(input.sessionId, { scopeOnly: true });
      if (input.signal?.aborted || route.binding !== turn.binding || toolTurns.get(input.sessionId) !== turn) {
        return null;
      }
      return turn.reproject();
    }
    const prior = (input.prior ?? []).flatMap((row: any) => {
      const accepted = admitOwnerTurn(row, owner, Date.now());
      return !accepted || accepted.scope !== input.sessionId ? [] : [accepted.text];
    });
    const frame = frameFor('web', input.sessionId, input.qxMessageId, input.text, prior);
    if (!frame) return null;
    liveMeaning.delete(input.sessionId);
    liveMeaning.set(input.sessionId, frame);
    if (liveMeaning.size > 32) liveMeaning.delete(liveMeaning.keys().next().value!);
    return frame.prompt.content;
  };
}

function stageQQMessage({ key, id, at, text, takeMeaning, stage }: any) {
  if (!takeMeaning() || typeof text !== 'string' || !text.trim() || text.length > 2400 ||
    !Number.isSafeInteger(at) || at < 0 || at > Date.now()) return null;
  const original = 'qq-' + digest([key, id]);
  return stage({
    id: original, scope: key, nativeId: id, lineId: original, channel: 'qq', actor: 'owner', at,
    text: text.trim(), signature: digest(text.trim()),
  });
}

function createSemanticBridge({ ctx, dataRoot, world, cycle, hip, toolTurns, liveMeaning, changed, warn, ledger }: any) {
  const { stage, openSource, semanticQueue, semanticTargets, applySemantics, semanticStatus, retract,
    evictQQ, clearSemanticQQ, isLegacySource, originalIds } = ledger;
  const takeMeaning = () => cycle.shouldCapture() && !ctx.signal.aborted;
  const captureMeaning = () => takeMeaning() && !cycle.recallPaused() && hip.currentConfig().enabled;
  const frameFor = (channel: string, scope: string, nativeId: string, text: string, recent: string[] = []) =>
    buildMeaningFrame({ channel, scope, nativeId, text, recent, captureMeaning, openSource, semanticTargets,
      applySemantics, originalIds, world, warn, changed });
  const readMeaning = (args: any) => readMeaningSources({
    ...args, ctx, dataRoot, captureMeaning, semanticQueue, isLegacySource, stage, openSource,
  });
  const refreshMeaningTool = createMeaningToolRefresher({ ctx, dataRoot, liveMeaning, captureMeaning, warn });
  const semantic = {
    webPrompt: createWebPromptHandler({ ctx, toolTurns, liveMeaning, frameFor }),
    stageQQ: (input: any) => stageQQMessage({ ...input, takeMeaning, stage }),
    qqFrame: ({ key, id, text, recent }: any) => frameFor('qq', key, id, text, recent),
    cancelQQAppointment({ key, id, text, activity }: any) {
      if (!captureMeaning()) return;
      const source = openSource('qq', key, id, text);
      if (!source) return;
      const candidates = enrichCommitmentTargets(semanticTargets(activity.title), source, originalIds);
      const target = qqCancelledCommitment(world, source, candidates, activity);
      if (!target) return;
      const result = applySemantics(source, [target], {
        operations: [{ action: 'cancel', target: 0, quote: source.text }],
      });
      if (result.changed) changed();
      else if (result.status !== 'applied') warn('QQ 日程已取消，关联记忆未能同步。');
    },
    retractQQ: ({ key, id }: any) => { if (retract('qq', key, id)) changed(); },
    clearQQ: () => { if (clearSemanticQQ()) changed(); },
    evictQQ: ({ key, ids }: any) => { if (evictQQ(key, ids)) changed(); },
    status: semanticStatus,
  };
  return { takeMeaning, readMeaning, refreshMeaningTool, semantic };
}

function createTrustedSession(ctx: any) {
  return async () => {
    const [persona, session] = await Promise.all([ctx.sessions.currentPersona(), ctx.sessions.current()]);
    return persona === 'qx' && webSession(session) ? session : null;
  };
}

function createArchivePreview({ ctx, trusted }: any) {
  return async function localArchivePreview(session: string, signal: AbortSignal):
    Promise<{ file: { name: string; text: string } } | { status: number; error: string }> {
    let file;
    try {
      const snapshot = await ctx.memory.localFacts(session);
      if (snapshot?.qxPrivateArchive !== true) {
        return { status: 409, error: '请在千星桌面程序的记忆管理中查看旧事实。' };
      }
      file = whaleLifeLocalFactFile(session, snapshot);
    } catch (error: any) {
      signal.throwIfAborted();
      if (error?.message === 'qx-unverified-native-fact-source') {
        return { status: 403, error: '此会话包含其他渠道或已删除，不能作为私人旧事实来源。' };
      }
      return { status: 503, error: '暂时无法读取此会话的旧事实；原档没有改动。' };
    }
    const current = await trusted();
    signal.throwIfAborted();
    if (session !== current) return { status: 409, error: '会话已切换，请重新查看。' };
    return file ? { file } : { status: 404, error: '当前会话没有旧的独立事实。' };
  };
}

type DiaryRange = { since: number; at: number };

async function readDiaryTranscripts({ ctx, dataRoot, trusted }: any, { since, at }: DiaryRange) {
  const combined: any[] = [];
  if (typeof ctx.memory?.readSession === 'function') {
    const session = await trusted();
    if (session) {
      try {
        const rows = await ctx.memory.readSession(session, 100, undefined, { life: true });
        if (Array.isArray(rows)) combined.push(...rows);
      } catch {
        ctx.logger?.warn('今天的桌面聊天原话未能读取；本次日记继续使用其他已授权生活材料。');
      }
    }
  }
  if (existsSync(join(dataRoot, 'qx-qq-settings.json'))) {
    try {
      const qqSettings = await loadQQSettings(dataRoot);
      if (qqSettings?.keepHistory === true && qqSettings?.recall === true && qqSettings?.owner) {
        const qqLines = readConsentedQQOwnerDay(join(dataRoot, 'qx-qq-receipts.sqlite'), {
          owner: qqSettings.owner,
          since,
          at,
        });
        combined.push(...qqLines);
      }
    } catch {
      ctx.logger?.warn('今天的获准 QQ 私聊记录未能读取；本次日记继续使用其他生活材料。');
    }
  }
  return combined;
}

async function readDiaryMaterials({ ctx, dataRoot, world, notebookRead, galleryList }: any, { since, at }: DiaryRange) {
  const inDay = (stamp: number) => Number.isSafeInteger(stamp) && stamp >= since && stamp <= at;
  const wakes = typeof world.wakeRunsInRange === 'function'
    ? world.wakeRunsInRange(since, at)
    : [];
  const notebooks: any[] = [];
  if (typeof notebookRead === 'function') {
    for (const kind of ['thought', 'wish']) {
      try {
        const page = notebookRead({ kind, offset: 0, limit: 12 });
        for (const item of page?.items ?? []) {
          if (item.readOnly || item.status === 'unavailable') continue;
          const stamp = item.updatedAt ?? item.createdAt;
          if (inDay(stamp)) {
            notebooks.push({ kind: item.kind, title: item.title, body: item.body, at: stamp });
          }
        }
      } catch {
        ctx.logger?.warn('本次日记未能读取部分手记或愿望。');
      }
    }
  }
  const thoughts: any[] = [];
  try {
    const qqSettings = existsSync(join(dataRoot, 'qx-qq-settings.json'))
      ? await loadQQSettings(dataRoot).catch(() => {
        ctx.logger?.warn('无法核对 QQ 主人，本次日记只读取本机念头。');
        return null;
      })
      : null;
    const scopes = new Set(['owner:local', ...(qqSettings?.owner ? ['owner:' + qqSettings.owner] : [])]);
    for (const scope of scopes) {
      for (const item of world.thoughts?.view?.(scope) ?? []) {
        if (item.status === 'withdrawn' || !item.text) continue;
        if (inDay(item.updated)) {
          thoughts.push({ author: item.author, text: item.text, at: item.updated });
        }
      }
    }
  } catch {
    ctx.logger?.warn('本次日记未能读取部分念头。');
  }
  const works: any[] = [];
  if (typeof galleryList === 'function') {
    try {
      const result = galleryList({ offset: 0, limit: 8 });
      for (const item of result?.items ?? []) {
        const stamp = item.createdAt ?? item.updatedAt;
        if (inDay(stamp)) {
          works.push({ title: item.title || item.name || '未命名作品', at: stamp });
        }
      }
    } catch {
      ctx.logger?.warn('本次日记未能读取作品列表。');
    }
  }
  return { wakes, notebooks, thoughts, works };
}

function openPrivateDiaryCycle({
  ctx,
  dataRoot,
  world,
  memory,
  record,
  trusted,
  outputBudget,
  notebookRead,
  galleryList,
}: any) {
  const cycle = openPrivateCycle(join(dataRoot, 'qx-memory.sqlite'), {
    models: () => ctx.models.list('chat'),
    connection: (id: string) => ctx.models.connection(id),
    mainModel: () => {
      const qx = ctx.personas?.list?.().find((persona: any) => persona.id === 'qx');
      return qx?.model ?? qx?.effectiveModel ?? null;
    },
    chat: (input: any) => ctx.llm.chat({
      ...input,
      privateTaskData: true,
      qxPromptChannel: 'diary',
    }),
    events: () => world.recentEvents(),
    activities: () => world.snapshot()?.activities ?? [],
    transcripts: (range: DiaryRange) => readDiaryTranscripts({ ctx, dataRoot, trusted }, range),
    lifeMaterials: (range: DiaryRange) => readDiaryMaterials({ ctx, dataRoot, world, notebookRead, galleryList }, range),
    memories: () => memory.records().filter((row: any) => String(row.batchId).startsWith('event-')),
    onSaved: (day: string) => record('diary', 'private-diary-' + day, 'diary'),
    outputBudget,
    active: (manual: boolean) => {
      const state = world.state();
      return state === 'available' || (manual && state === 'quiet');
    },
  });
  ctx.effect(() => () => cycle.close());
  return cycle;
}

function wirePrivateEvents({ ctx, stage, toolTurns, liveMeaning, turnSources, takeMeaning, letterPolicy, warn }: any) {
  ctx.on('channel/reply', (row: any) => {
    if (row.role === 'assistant') {
      toolTurns.delete(row.session);
      turnSources.delete(row.session);
    }
    if (liveMeaning.get(row.session)?.source.nativeId === row.qx_turn) liveMeaning.delete(row.session);
  });
  ctx.on('channel/message', (row: any) => {
    toolTurns.delete(row.session);
    if (row.type === 'message' && row.role === 'user' && row.channel === 'web' && row.account === 'local' &&
        row.persona_id === 'qx' && !row.context_scope && webSession(row.session) && row.peer === row.session &&
        row.origin?.plugin === 'core' && row.origin?.channel === 'web') {
      letterPolicy.record(row.session, letterTurnAccess(row.text).changes);
    }
    const admitted = admitOwnerTurn(row, owner, Date.now());
    if (admitted?.id) {
      turnSources.set(row.session, admitted.id);
      if (turnSources.size > 32) turnSources.delete(turnSources.keys().next().value);
    }
    if (!takeMeaning()) return;
    try { stage(admitted); }
    catch { warn('原始消息已保留，未能排入记忆整理。'); }
  });
}

function startPrivateReview({ ctx, world, cycle, hip, reviewPending, onIdleCycle, background, warn }: any) {
  async function review() {
    background();
    await cycle.run({ signal: ctx.signal });
    if (ctx.signal.aborted) return;
    const snapshot = world.snapshot();
    if (snapshot.state === 'available') {
      await reviewPending(ctx.signal);
      if (!ctx.signal.aborted) await hip.run({ manual: false, world: snapshot, diary: cycle.latestDiary() });
    }
  }
  let reviewing: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (ctx.signal.aborted) return;
    try { onIdleCycle(world.snapshot()); } catch { warn('本次作息检查未完成。'); }
    if (!reviewing) {
      reviewing = review().catch(() => warn('本次日记或记忆整理未完成。')).finally(() => { reviewing = null; });
    }
  }, 60_000);
  timer.unref?.();
  return { stop: async () => { clearInterval(timer); await reviewing; } };
}

function createPrivateFacade({
  semantic,
  memory,
  selection,
  cycle,
  selfKnowledge,
  qqRecall,
  qqShareAllowed,
  recallRefsValid,
  ownerRead,
  context,
  turnUserText,
  registerWebLookup,
  taskBudget,
  startIdleCycle,
}: any) {
  return {
    semantic,
    taskBudget,
    registerWebLookup,
    sessionNotes: memory.sessionNotes,
    editSessionNote(session: string, archive: any[], version: any) {
      memory.editSessionNote(session, archive, version);
      selection.delete(session);
    },
    projectExperiences: { current: memory.current, search: memory.searchOwnerNotes },
    recallPaused: () => cycle.recallPaused(),
    memoryOverview() {
      const { total, active, counts } = memory.status();
      return { total, active, pending: counts.candidate, paused: cycle.recallPaused() };
    },
    starReview() { return { memories: memory.records(), journal: cycle.journal() }; },
    invalidateSelf() { selfKnowledge.invalidate(); },
    qqRecall,
    qqShareAllowed,
    recallRefsValid,
    ownerRead,
    turnUserText,
    registerWorldReceipt(id: string) {
      return memory.contribute('world', { id, kind: 'owner-confirmed-completion' });
    },
    context,
    startIdleCycle,
  };
}

function registerAllPrivateTools({
  ctx,
  dataRoot,
  world,
  memory,
  settings,
  cycle,
  hip,
  selfKnowledge,
  recallLimit,
  pendingTargets,
  originalIds,
  toolTurns,
  liveMeaning,
  turnSources,
  trusted,
  warn,
  letterPolicy,
  letterShelf,
  readLetter,
  notebookRead,
  notebookWrite,
  changed,
  galleryList,
  galleryRead,
  galleryOriginal,
  modelIdentity,
  modelHistory,
  timeline,
  background,
}: any) {
  const skills = openSkillLibrary(dataRoot);
  registerPrivateTools({
    ctx,
    dataRoot,
    world,
    memory,
    settings,
    cycle,
    hip,
    selfKnowledge,
    recallLimit,
    pendingTargets,
    originalIds,
    toolTurns,
    trusted,
    webSession,
    warn,
    letterPolicy,
    letterShelf,
    readLetter,
    notebookRead,
    notebookWrite,
    onNotebookChanged: changed,
    galleryList,
    galleryRead,
    galleryOriginal,
    modelIdentity,
    modelHistory,
  });
  registerTimelineTool({
    ctx,
    dataRoot,
    timeline,
    cycle,
    toolTurns,
    trusted,
    webSession,
    letterPolicy,
    warn,
    allowWake: isTrustedWakeSession,
  });
  const turnUserText = (sessionId: string) => toolTurns.get(sessionId)?.userText ?? null;
  const registerWebLookup = registerAgentTools({
    ctx,
    dataRoot,
    memory,
    cycle,
    skills,
    trusted,
    webSession,
    permits: async (required: string, signal?: AbortSignal) =>
      lifePermissionAllows(await lifePermission(dataRoot, signal), required),
    // 轮中加入工具时不清理 selection，保持正在使用的中断续写槽位有效。
    changed: () => {
      selfKnowledge.invalidate();
      background();
    },
    turnSourceId: (sessionId: string) =>
      liveMeaning.get(sessionId)?.source?.id ?? turnSources.get(sessionId) ?? null,
    turnUserText,
    biliReader: createBiliReader({ enabled: true, timeoutMs: 8000 }),
  });
  return { turnUserText, registerWebLookup };
}

/**
 * 所有私密网页会话使用同一个经本机控制台认证的主人身份。
 * 导入文本、调用方选择的范围或插件/QQ 流量都不能选择记忆存储。
 */
export function mountPrivate(
  ctx: any,
  dataRoot: string,
  world: any,
  {
    rankSessionNotes,
    assetSummary,
    letterShelf,
    readLetter,
    notebookRead,
    notebookWrite,
    notebookSources,
    galleryList,
    galleryRead,
    galleryOriginal,
    selfModel,
    memory: openedMemory,
    assets,
  }: any = {},
) {
  const memory = openedMemory ?? openArbiter(dataRoot, owner);
  if (!openedMemory) ctx.effect(() => () => memory.close());
  const selfKnowledge = selfModel ?? openSelfCognition({ memory, assets: assetSummary });
  const warn = (message: string) => ctx.logger?.warn(message);
  const record = (producer: string, id: string, kind: string) => {
    try { memory.contribute(producer, { id, kind }); }
    catch { warn('原记录已保留，但未能关联到私人记忆。'); }
  };
  const trusted = createTrustedSession(ctx);
  const localArchivePreview = createArchivePreview({ ctx, trusted });
  const settings = openCloudMemory({
    dir: join(dataRoot, 'qx-cloud-memory'),
    scope: owner,
    readRecords: () => memory.indexable({ audit: true }),
  });
  ctx.effect(() => () => settings.close());
  const continuityStore = openContinuityStore(dataRoot);
  ctx.effect(() => () => continuityStore.close());
  const taskBudget = (task: string): number | null => continuityStore.budgets.resolve(task);
  const cycle = openPrivateDiaryCycle({
    ctx, dataRoot, world, memory, record, trusted,
    outputBudget: () => taskBudget('diary'), notebookRead, galleryList,
  });
  const previews = new Map<string, any>();
  const selection = new Map<string, unknown>();
  const toolTurns = new Map<string, any>();
  const letterPolicy = createLetterPolicy({ memory: ctx.memory, letterShelf, warn });
  const liveMeaning = new Map<string, any>();
  const turnSources = new Map<string, string>();
  const background = () => {
    if (!ctx.signal.aborted && settings.enabled(true) && settings.status({ verify: false }).due) {
      void settings.sync({ signal: ctx.signal }).catch(() => warn('语义索引后台同步未完成。'));
    }
  };
  const changed = () => {
    selfKnowledge.invalidate();
    timeline.invalidate();
    selection.clear();
    background();
  };
  const timeline = openTimelineService({ memory, owner, assets, world, cycle, dataRoot, onChanged: changed, warn });
  mountTimelineRoutes(ctx, { trusted, timeline, cycle });
  const ledger = bindOwnerLedger(memory, owner);
  const continuity = openContinuity(ctx, {
    dataRoot, store: continuityStore, memory, world, cycle, trusted, changed,
    onSemanticsApplied: ({ source, targets, args }: any) => {
      const enrichedTargets = enrichCommitmentTargets(targets, source, ledger.originalIds);
      syncCancelledCommitments(world, source, enrichedTargets, args, warn);
    },
  });
  const { hip, cachePolicy, modelIdentity, modelHistory } = continuity;
  const recallLimit = () => {
    const limits = cachePolicy();
    return limits.revision === 0 ? 5 : limits.recallCount;
  };
  const { takeMeaning, readMeaning, refreshMeaningTool, semantic } = createSemanticBridge({
    ctx, dataRoot, world, cycle, hip, toolTurns, liveMeaning, changed, warn, ledger,
  });
  const { reviewPending } = attachContinuityRoutes(continuity.env, { readMeaning, refreshMeaningTool });
  refreshMeaningTool();
  ctx.effect(() => ctx.memory.registerMeaning(semantic.webPrompt));
  const { stage, originalIds, pendingTargets } = ledger;
  const { turnUserText, registerWebLookup } = registerAllPrivateTools({
    ctx, dataRoot, world, memory, settings, cycle, hip, selfKnowledge, recallLimit,
    pendingTargets, originalIds, toolTurns, liveMeaning, turnSources, trusted, warn,
    letterPolicy, letterShelf, readLetter, notebookRead, notebookWrite, changed,
    galleryList, galleryRead, galleryOriginal, modelIdentity, modelHistory, timeline, background,
  });
  wirePrivateEvents({ ctx, stage, toolTurns, liveMeaning, turnSources, takeMeaning, letterPolicy, warn });
  function startIdleCycle(onIdleCycle: (snapshot: any) => void) {
    const reviewLoop = startPrivateReview({
      ctx, world, cycle, hip, reviewPending, onIdleCycle, background, warn,
    });
    ctx.effect(() => () => reviewLoop.stop());
  }
  ctx.effect(() => async () => {
    previews.clear();
    selection.clear();
    toolTurns.clear();
    liveMeaning.clear();
  });
  registerPrivateApi({
    ctx, dataRoot, memory, settings, cycle, previews, selection, toolTurns, trusted, changed,
    budgets: continuityStore.budgets, background, refreshMeaningTool, localArchivePreview,
  });
  const { qqRecall, qqShareAllowed, recallRefsValid, ownerRead, context } = createPrivateContext({
    ctx, dataRoot, world, memory, settings, rankSessionNotes, cycle, hip, selfKnowledge,
    selection, toolTurns, recallLimit, pendingTargets, trusted, webSession, warn, letterPolicy,
    assetSummary, letterShelf, readLetter, notebookRead, notebookWrite, onNotebookChanged: changed,
    galleryList, galleryRead, galleryOriginal, modelIdentity,
  });
  return createPrivateFacade({
    semantic, memory, selection, cycle, selfKnowledge, qqRecall, qqShareAllowed,
    recallRefsValid, ownerRead, context, turnUserText, registerWebLookup, taskBudget, startIdleCycle,
  });
}
