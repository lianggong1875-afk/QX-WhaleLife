/** 挂载连续性设置、交接预览、原话检索、海马体整理与缓存看板的 HTTP 路由；不负责对话主链路，底层委托 continuity/* 模块。 */
import {createHash} from 'node:crypto';
import {bindOwnerLedger} from './continuity/arbiter.mjs';
import {openContinuitySettings, QX_OWNER} from './continuity/settings.mjs';
import {openDialogue, parseDialogueFile} from './continuity/extract.mjs';
import {openSamples} from './continuity/samples.mjs';
import {openHandoffs} from './continuity/handoff.mjs';
import {openQuotes} from './continuity/quote.mjs';
import {importWorldHome, isWorldHomeSource} from './continuity/world-home.mjs';
import {openHippocampus} from './continuity/hippocampus.mjs';
import {openCacheDashboard} from './continuity/cache-dashboard.mjs';
import {openModelBudgets} from './continuity/model-budgets.mjs';
import {sendJson as send, readBoundedJson, sameOrigin} from './life-routes.ts';

const actions:Record<string, string[]> = {read: [], setup: ['policy'], setFullFirst: ['enabled'], refresh: [], importExamples: ['name', 'text', 'source'], retractExamples: ['sourceId'], importQuoteArchive: ['name', 'text', 'source'], importWorldHome: ['directory', 'confirmed'], quote: ['query', 'id', 'role', 'engineering', 'source', 'sourceId', 'archiveSession'], quoteSessions: ['source', 'sourceId'], revokeQuote: ['id', 'source', 'sourceId', 'archiveSession'], hipRead: [], hipRun: [], hipExplain: ['id'], hipRevise: ['id', 'change'], hipReflect: ['thought'], hipConfig: ['config'], hipModels: [], hipPlan: ['modelId', 'revision', 'confirmed'], cacheView: ['period', 'activity', 'model', 'page', 'pageSize'], cachePolicy: ['policy'], select: ['ids', 'scene', 'preference'],
  removeSample: ['id'], preview: [], revokeHandoff: ['id'], restoreHandoff: ['id'],
  recordHistory: ['id'], correct: ['id', 'text', 'reason', 'expectedVersion'], retire: ['id', 'reason', 'expectedVersion'], restore: ['id', 'reason', 'expectedVersion']};

type ContinuityEnv = {
  ctx: any;
  dataRoot: string;
  settings: any;
  memory: any;
  world: any;
  cycle: any;
  trusted: any;
  changed: any;
  semanticStatus: any;
  dialogue: any;
  samples: any;
  handoffs: any;
  quotes: any;
  hip: any;
  dashboard: any;
  budgets: any;
};
type ContinuityHooks = { readMeaning: any; refreshMeaningTool: () => void };
type Handler = (
  value: any,
  session: string,
  signal: AbortSignal,
  origin: string | undefined,
  response: any,
) => unknown;

async function sessionRows(env: ContinuityEnv, session: string, signal: AbortSignal, limit = 96) {
  const rows = await env.ctx.memory.readSession(session, limit, undefined, {life: true});
  signal.throwIfAborted();
  if (session !== await env.trusted())throw Error('session changed');
  return rows;
}
const recent = (env: ContinuityEnv, session: string) => env.dialogue.recent({session, limit: 24});
function status(env: ContinuityEnv, session: string, parsed = recent(env, session)) {
  const layers = env.memory.layers({world: env.world.snapshot(), diary: env.cycle.latestDiary(), continuity: parsed, archives: []});
  return {session, policy: env.settings.read(), fullFirst: env.settings.fullFirst(session), counts: layers.counts, importedSources: env.dialogue.importedSources()};
}
function visible(env: ContinuityEnv, recentRows: any[]) {
  const rows = [...recentRows, ...env.dialogue.list({limit: 32, eligible: true, imported: true, forSamples: true}).reverse()];
  const excluded = new Set(env.quotes.exclude(rows).map((row: any) => row.id));
  return rows.filter(row => !excluded.has(row.id));
}
function candidates(rows: any[]) {
  return rows.filter((r: any) => !isWorldHomeSource(r.sourceId) && typeof r.text === 'string' && [...r.text].length <= 310)
    .map(({id, role, source, sourceId, text, ts}: any) => ({id, role, source, sourceId, text, ts}));
}
const lists = (env: ContinuityEnv, session: string, cards = false) => ({samples: env.samples.list({cards}), handoffs: env.handoffs.list({session, limit: 12, cards})});
const sourceUpdate = (env: ContinuityEnv, session: string) => ({rows: candidates(visible(env, recent(env, session))), importedSources: env.dialogue.importedSources(), preview: null});

function reviewChoice(id: string, label: string, provider: any) {
  let uri:URL;
  try {uri = new URL(provider?.base_url);} catch {return null;}
  if (uri.username || uri.password || uri.search || uri.hash || provider.proxy_url || provider.protocol !== 'openai-compatible')return null;
  const loopback = uri.protocol === 'http:' && uri.hostname === '127.0.0.1' && /^(?:\/v1\/?)?$/u.test(uri.pathname);
  const paid = uri.origin === 'https://api.deepseek.com' && /^\/(?:v1\/?)?$/u.test(uri.pathname) && provider.model === 'deepseek-flash';
  if (!loopback && !paid)return null;
  const revision = createHash('sha256').update(JSON.stringify([id, provider.provider_id, provider.base_url,
    provider.model, provider.protocol, paid])).digest('hex');
  return {id, label, paid, revision, provider};
}

async function runPending(
  env: ContinuityEnv,
  hooks: ContinuityHooks,
  selected: any,
  session: string,
  signal: AbortSignal,
) {
  const maxCost = 0.08;
  const reserve = env.dashboard.budget({
    activity: 'memory',
    currency: 'CNY',
    maxCalls: 2,
    maxCost,
    session,
  });
  const provider = selected.provider;
  const pinned = {
    ...provider,
    parameters: {
      ...provider.parameters,
      response_format: { type: 'json_object' },
      ...(selected.paid ? { thinking: { type: 'disabled' } } : {}),
    },
  };
  const result = await env.hip.plan({
    authorize: true,
    maxCost,
    signal,
    maxTokens: env.budgets.resolve('memory'),
    readSources: async (recheck: any, excluded?: string[]) => {
      if (env.cycle.recallPaused() || session !== await env.trusted()) return [];
      const current = reviewChoice(selected.id, selected.label, env.ctx.models.connection(selected.id));
      if (current?.revision !== selected.revision) return [];
      return hooks.readMeaning({ session, signal, recheck, excluded });
    },
    budget: {
      reserve: reserve.reserve,
      settle: (ticket: string, evidence: any) => reserve.settle(ticket, { ...evidence, provider }),
    },
    provider: (input: any) => env.ctx.llm.chat({
      ...input,
      provider: pinned,
      tools: [],
      tool_choice: 'none',
      privateTaskData: true,
      qxPromptChannel: 'memory',
    }),
  });
  if (result.changed) env.changed();
  return result;
}

async function reviewPending(env: ContinuityEnv, hooks: ContinuityHooks, signal: AbortSignal) {
  const provider = env.cycle.reviewConnection();
  const selected = provider && reviewChoice(provider.id, provider.name, provider);
  const session = selected && await env.trusted();
  if (session && !signal.aborted)return runPending(env, hooks, selected, session, signal);
  return null;
}

async function parseActionBody(req: any, res: any, signal: AbortSignal) {
  if (req.method !== 'POST') {send(res, 405, {error: '请从千星生活面板操作。'}); return null;}
  const origin = req.headers.origin;
  if (!sameOrigin(req)) {send(res, 403, {error: '只接受本机控制台请求。'}); return null;}
  const v = await readBoundedJson(req, res, signal, 1048576);
  if (!v)return null;
  if (typeof v.action !== 'string' || !Object.hasOwn(actions, v.action) ||
    Object.keys(v).some(k => !['action', 'session', ...actions[v.action]].includes(k))) {
    send(res, 400, {error: '不支持此操作。'}); return null;
  }
  return {v, origin};
}

async function handleHipModelAction(env: ContinuityEnv, hooks: ContinuityHooks, v: any, session: string, signal: AbortSignal, res: any) {
  const approved = [];
  for (const m of await env.ctx.models.list('chat')) {
    if (!m.callable || !m.id || v.action === 'hipPlan' && m.id !== v.modelId)continue;
    let connected; try {connected = await env.ctx.models.connection(m.id);} catch {continue;}
    const choice = reviewChoice(m.id, m.name, connected?.provider ?? connected);
    if (choice)approved.push(choice);
  }
  signal.throwIfAborted();
  if (session !== await env.trusted())return send(res, 409, {error: '会话已变化。'});
  if (v.action === 'hipModels')return send(res, 200, {choices: approved.map(({id, label, paid, revision}) => ({id, label, paid, revision}))});
  const [selected] = approved;
  if (!selected || v.confirmed !== true)return send(res, 400, {error: '请选择本机或官方 DeepSeek Flash，并明确确认本次整理。'});
  if (v.revision !== selected.revision)return send(res, 409, {error: '模型配置已变化，请重新选择后再确认。'});
  if (env.world.snapshot().state === 'paused' || env.cycle.recallPaused())return send(res, 409, {error: '生活或记忆已暂停。'});
  return send(res, 200, {result: await runPending(env, hooks, selected, session, signal), semantic: env.semanticStatus()});
}

function handleQuoteAction(env: ContinuityEnv, v: any, res: any) {
  const source = v.source;
  if (!['dsh', 'world'].includes(source) || typeof v.sourceId !== 'string' || !(/^source-[a-f0-9]{64}$/u.test(v.sourceId) || source === 'world' && isWorldHomeSource(v.sourceId)))
    return send(res, 400, {error: '请选择已授权的工程档案和有效批次。'});
  const selection = {source, sourceId: v.sourceId, channel: source === 'dsh' ? 'dsh-private' : 'world-private'};
  const sessions = env.quotes.sessions(selection);
  if (v.action === 'quoteSessions')return send(res, 200, {sessions});
  const archiveSession = v.archiveSession ?? (sessions.length === 1 ? sessions[0] : undefined);
  if (!archiveSession || !sessions.includes(archiveSession))return send(res, 200, {results: [], sessions});
  const base = {...selection, session: archiveSession};
  if (v.action === 'revokeQuote') {
    const found = env.quotes.search({...base, id: v.id, engineering: true, role: 'user', limit: 1}).length ||
      env.quotes.search({...base, id: v.id, engineering: true, role: 'assistant', limit: 1}).length;
    return found ? send(res, 200, {receipt: env.quotes.revoke(v.id)}) : send(res, 404, {error: '未找到这条当前可见的原话。'});
  }
  return send(res, 200, {results: env.quotes.search({...base, query: v.query, id: v.id, role: v.role, engineering: v.engineering === true, limit: 8, budget: v.id ? 64000 : 8500})});
}

function handleImportAction(env: ContinuityEnv, v: any, session: string, res: any) {
  if (!['move', 'dsh', 'world', 'diary'].includes(v.source) || typeof v.name !== 'string' ||
    !/^[^\/\\\u0000-\u001f]{1,160}$/u.test(v.name) || typeof v.text !== 'string' || !v.text.trim())
    return send(res, 400, {error: '请选择有权使用的本机私人资料文件。'});
  const engineering = v.action === 'importQuoteArchive';
  if (engineering && !['dsh', 'world'].includes(v.source))return send(res, 400, {error: '只接受 DSH 或 World 的已授权私人工程导出。'});
  const sourceId = 'source-'+createHash('sha256').update(JSON.stringify([v.source, v.text, ...(engineering ? ['engineering'] : [])])).digest('hex');
  const receipt = env.dialogue.ingest(parseDialogueFile(v.name, v.text, v.source), {source: v.source, scope: QX_OWNER, sourceId, ownerConfirmed: true, purpose: engineering ? 'engineering' : 'life'});
  if (engineering)return send(res, 200, {receipt, sourceId, sessions: env.quotes.sessions({source: v.source, sourceId, channel: v.source === 'dsh' ? 'dsh-private' : 'world-private'})});
  return send(res, 200, {receipt, sourceId, ...sourceUpdate(env, session)});
}

async function handleRefreshAction(env: ContinuityEnv, v: any, session: string, signal: AbortSignal, res: any) {
  const raw = await sessionRows(env, session, signal);
  signal.throwIfAborted();
  env.dialogue.ingest(raw, {source: 'whalelife', scope: QX_OWNER, sourceId: session, session});
  const currentIds = new Set(raw.map((row: any) => row.id));
  const parsed = recent(env, session).filter((row: any) => currentIds.has(row.ref.rowId));
  const current = status(env, session, parsed), rows = visible(env, parsed);
  const mode = current.policy.mode === 'native' && current.fullFirst ? 'first' : current.policy.mode;
  const preview = v.action === 'preview' ? env.handoffs.preview({
    session, rows: rows.filter(row => row.source === 'whalelife'), mode, invalidated: mode === 'guarded' ? env.memory.invalidated({days: 7, limit: 4}) : [],
    exclude: (items: any[]) => env.quotes.exclude(items), budget: 300,
  }) : null;
  return send(res, 200, {...current, rows: candidates(rows), ...lists(env, session), preview});
}

function handleRevisionAction(env: ContinuityEnv, v: any, res: any) {
  const revision = Number.isSafeInteger(v.expectedVersion) ? v.expectedVersion : null;
  if (revision === null)return send(res, 400, {error: '需要当前修订版本；请重新查找记忆。'});
  const options = {expectedVersion: revision, ...(v.reason ? {reason: v.reason} : {})};
  const record = v.action === 'correct' ? env.memory.correct(v.id, {...options, text: v.text}) :
    v.action === 'retire' ? env.memory.retire(v.id, options) : env.memory.restore(v.id, options);
  env.changed();
  return send(res, 200, {record});
}

function buildHandlers(env: ContinuityEnv, hooks: ContinuityHooks):Record<string, Handler>{
  return {
    read: (_v, s, _sig, _o, res) => send(res, 200, {...status(env, s), ...lists(env, s, true)}),
    setup: (v, _s, _sig, _o, res) => send(res, 200, {policy: env.settings.update(v.policy)}),
    setFullFirst: (v, s, _sig, _o, res) => send(res, 200, {fullFirst: env.settings.setFullFirst(s, v.enabled)}),
    hipRead: (_v, _s, _sig, _o, res) => send(res, 200, {memory: env.hip.view({limit: 20, world: env.world.snapshot(), diary: env.cycle.latestDiary()}), semantic: env.semanticStatus()}),
    hipModels: (v, s, sig, _o, res) => handleHipModelAction(env, hooks, v, s, sig, res),
    hipPlan: (v, s, sig, _o, res) => handleHipModelAction(env, hooks, v, s, sig, res),
    hipExplain: (v, _s, _sig, _o, res) => send(res, 200, {trace: env.hip.explain(v.id)}),
    hipRevise: (v, _s, _sig, _o, res) => {const record = env.hip.revise(v.id, v.change); env.changed(); return send(res, 200, {record});},
    hipReflect: (v, _s, _sig, _o, res) => send(res, 200, {record: env.hip.reflect(v.thought)}),
    hipConfig: (v, _s, _sig, _o, res) => {const config = env.hip.configure(v.config); hooks.refreshMeaningTool(); return send(res, 200, {config});},
    hipRun: async(_v, _s, _sig, _o, res) => send(res, 200, {result: await env.hip.run({manual: true, world: env.world.snapshot(), diary: env.cycle.latestDiary()})}),
    cacheView: (v, s, _sig, _o, res) => send(res, 200, {cache: env.dashboard.view({period: v.period, nativeSessionId: s, activity: v.activity, model: v.model, ...(v.page !== undefined ? {page: v.page} : {}), ...(v.pageSize !== undefined ? {pageSize: v.pageSize} : {})})}),
    cachePolicy: (v, _s, _sig, _o, res) => send(res, 200, {policy: env.dashboard.updatePolicy(v.policy)}),
    quote: (v, _s, _sig, _o, res) => handleQuoteAction(env, v, res),
    revokeQuote: (v, _s, _sig, _o, res) => handleQuoteAction(env, v, res),
    quoteSessions: (v, _s, _sig, _o, res) => handleQuoteAction(env, v, res),
    importWorldHome: (v, _s, _sig, origin, res) => {
      if (!origin || v.confirmed !== true || typeof v.directory !== 'string' || v.directory.length>4096)
        return send(res, 400, {error: '请在千星的私人原话页选择本机旧 World 目录，再明确接入。'});
      try {return send(res, 200, {receipt: importWorldHome({directory: v.directory, dataRoot: env.dataRoot, db: env.settings.db, scope: QX_OWNER, ownerConfirmed: true}), importedSources: env.dialogue.importedSources()});}
      catch {return send(res, 409, {error: '未接入。请选择原名称的旧 World 目录（内有 life.json、archive.sqlite），核对本机家会话未绑定其他渠道；若旧程序正在写入，请先关闭它再重试。已经撤回的档案不会自动恢复。'});}
    },
    importExamples: (v, s, _sig, _o, res) => handleImportAction(env, v, s, res),
    importQuoteArchive: (v, s, _sig, _o, res) => handleImportAction(env, v, s, res),
    retractExamples: (v, s, _sig, _o, res) => {
      if (typeof v.sourceId !== 'string' || !(/^source-[a-f0-9]{64}$/u.test(v.sourceId) || isWorldHomeSource(v.sourceId)))return send(res, 400, {error: '无效来源。'});
      return send(res, 200, {receipt: env.dialogue.retract(v.sourceId), ...sourceUpdate(env, s), samples: env.samples.list({cards: true})});
    },
    refresh: (v, s, sig, _o, res) => handleRefreshAction(env, v, s, sig, res),
    preview: (v, s, sig, _o, res) => handleRefreshAction(env, v, s, sig, res),
    select: (v, s, _sig, _o, res) => {
      if (!Array.isArray(v.ids) || !v.ids.length || v.ids.length>6 || v.ids.some((id: unknown) => {
        const row = env.dialogue.byId(id);
        return !row?.eligible || isWorldHomeSource(row.sourceId) || env.quotes.exclude([row]).length>0 || (row.source === 'whalelife' && row.session !== s);
      }))return send(res, 400, {error: '只能选择这个私聊的已提取原话。'});
      return send(res, 200, {sample: env.samples.select({ids: v.ids, scene: v.scene, preference: v.preference}), samples: env.samples.list({cards: true})});
    },
    removeSample: (v, _s, _sig, _o, res) => send(res, 200, {sample: env.samples.revoke(v.id), samples: env.samples.list({cards: true})}),
    revokeHandoff: (v, s, _sig, _o, res) => {
      if (!env.handoffs.list({session: s, limit: 30, cards: true}).some((r: any) => r.id === v.id))return send(res, 404, {error: '本会话未找到这条交接。'});
      return send(res, 200, {handoff: env.handoffs.revoke(v.id), handoffs: env.handoffs.list({session: s, limit: 12, cards: true}), preview: null});
    },
    restoreHandoff: (v, s, _sig, _o, res) => {
      if (!env.handoffs.list({session: s, limit: 30, cards: true}).some((r: any) => r.id === v.id))return send(res, 404, {error: '本会话未找到这条交接。'});
      return send(res, 200, {handoff: env.handoffs.restore(v.id), handoffs: env.handoffs.list({session: s, limit: 12, cards: true}), preview: null});
    },
    recordHistory: (v, _s, _sig, _o, res) => send(res, 200, {history: env.memory.history(v.id)}),
    correct: (v, _s, _sig, _o, res) => handleRevisionAction(env, v, res),
    retire: (v, _s, _sig, _o, res) => handleRevisionAction(env, v, res),
    restore: (v, _s, _sig, _o, res) => handleRevisionAction(env, v, res),
  };
}

function registerRoute(env: ContinuityEnv, handlers: Record<string, Handler>) {
  env.ctx.web.api('/plugins/qx-life/continuity', async(req: any, res: any, {signal}: any) => {
    try {
      const parsed = await parseActionBody(req, res, signal);
      if (!parsed)return;
      const {v, origin} = parsed;
      const session = await env.trusted();
      signal.throwIfAborted();
      if (!session)return send(res, 403, {error: '请先选择千星桌面私聊。'});
      if (v.session !== session && !(v.action === 'read' && v.session === undefined))
        return send(res, 409, {error: '会话已切换，请重新打开此面板。'});
      await handlers[v.action](v, session, signal, origin, res);
    } catch (error) {
      if (signal.aborted || res.writableEnded)return;
      return send(res, error instanceof SyntaxError ? 400 : 409, {error: '未完成操作。检查数据来源、当前会话或记录版本后再试。'});
    }
  });
}

/** 让日记与海马体共用同一个预算存储；调用方负责在挂载结束或失败时关闭。 */
export function openContinuityStore(dataRoot: string) {
  const settings = openContinuitySettings(dataRoot);
  let closed = false;
  try {
    return {
      settings,
      budgets: openModelBudgets(settings.db),
      close: () => {
        if (closed) return;
        closed = true;
        settings.close();
      },
    };
  } catch (error) {
    settings.close();
    throw error;
  }
}

export function openContinuity(
  ctx: any,
  {
    dataRoot,
    store,
    memory,
    world,
    cycle,
    trusted,
    changed,
    onSemanticsApplied,
  }: any,
) {
  const { settings, budgets } = store;
  const { semanticStatus } = bindOwnerLedger(memory, QX_OWNER);
  let dialogue: any;
  let samples: any;
  let handoffs: any;
  let quotes: any;
  let hip: any;
  let dashboard: any;
  try {
    dialogue = openDialogue(settings.db, QX_OWNER);
    samples = openSamples(settings.db, QX_OWNER);
    handoffs = openHandoffs(settings.db, QX_OWNER);
    quotes = openQuotes(settings.db, QX_OWNER, {
      exclude: (rows: any[]) => memory.invalidated({ matching: rows }),
    });
    hip = openHippocampus(settings.db, QX_OWNER, { memory, onSemanticsApplied });
    dashboard = openCacheDashboard(settings.db, QX_OWNER);
  } catch (error) {
    store.close();
    throw error;
  }
  const env: ContinuityEnv = {
    ctx,
    dataRoot,
    settings,
    memory,
    world,
    cycle,
    trusted,
    changed,
    semanticStatus,
    dialogue,
    samples,
    handoffs,
    quotes,
    hip,
    dashboard,
    budgets,
  };
  return {
    env,
    hip,
    cachePolicy: () => dashboard.policy(),
    modelIdentity: (id: string) => dashboard.modelIdentity(id),
    modelHistory: (id: string) => dashboard.modelHistory(id),
  };
}

export function attachContinuityRoutes(env: ContinuityEnv, hooks: ContinuityHooks) {
  registerRoute(env, buildHandlers(env, hooks));
  return { reviewPending: (signal: AbortSignal) => reviewPending(env, hooks, signal) };
}
