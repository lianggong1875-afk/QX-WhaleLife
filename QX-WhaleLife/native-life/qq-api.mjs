/** QQ 控制台页面与 HTTP API 路由；负责本机/手动连接、状态查询、模型切换与留存管理，不直接持有 OneBot 传输实现。 */
import { readFile } from 'node:fs/promises';
import { readJson } from './life-routes.ts';
import { discoverQQ, selectedLocalQQ } from './qq-discovery.mjs';
import { clearQQHistory, readSavedQQ, writeQQPicture } from './onebot.mjs';
import { isPrivateWebId } from './continuity/settings.mjs';
import { publicQQSettings, storedQQSettings } from './qq-settings.mjs';

const base = '/plugins/qx-life/';
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const GROUP_MODES = new Set(['mention', 'listen']);

function normalizeGroupList(rawGroups, { allowImplicitMode = false } = {}) {
  if (!Array.isArray(rawGroups)) return { groups: [] };
  const groups = [];
  for (const entry of rawGroups) {
    const row = typeof entry === 'string' ? { id: entry } : entry ?? {};
    const mode = allowImplicitMode && (row.mode === undefined || row.mode === '') ? 'listen' : row.mode;
    if (!GROUP_MODES.has(mode)) {
      return { status: 400, error: '群聊模式仅支持只听（listen）或 @ 拟稿（mention）。' };
    }
    groups.push({ id: String(row.id ?? ''), mode });
  }
  return { groups };
}

async function buildConnectSetup(ctx, root, v, session, state, chatModels, signal) {
  if (v.action !== 'connect-local') {
    if (v.groups !== undefined) {
      const checked = normalizeGroupList(v.groups);
      if (checked.error) return checked;
    }
    return { setup: { ...v, fixed: true, resilient: v.resilient === true }, source: 'manual' };
  }
  const selected = await selectedLocalQQ(root, v.choice);
  if (session !== await ctx.sessions.current() || await ctx.sessions.currentPersona() !== 'qx' || state.instance) {
    return { status: 409, error: '连接或会话已切换，请刷新。' };
  }
  signal.throwIfAborted();
  if (!selected) {
    return { status: 400, error: '这个本机入口没有可用的独立令牌，或配置已变化。请重新查找，确认后再连。' };
  }
  const { id, url, account, accessToken } = selected;
  if (!v.owner) return { status: 400, error: '请填写主人 QQ 号，才能让主人私聊自动回复。' };
  const available = chatModels(ctx);
  const wanted = typeof v.model === 'string' && v.model ? v.model : (state.saved?.model ?? available[0]?.id);
  const model = available.find((m) => m.id === wanted);
  if (!model) return { status: 400, error: '还没有可用的聊天模型。请先在模型设置里启用一个，再回来连接。' };
  const checkedGroups = normalizeGroupList(v.groups, { allowImplicitMode: true });
  if (checkedGroups.error) return checkedGroups;
  const setup = {
    source: 'local',
    localId: id,
    url,
    account,
    accessToken,
    mode: v.mode === 'observe' ? 'observe' : 'reply',
    owner: String(v.owner),
    groups: checkedGroups.groups,
    model: model.id,
    modelVersion: model.version,
    calls: v.calls === undefined ? (state.saved?.calls ?? null) : v.calls,
    transfer: 'conversation',
    recall: v.recall !== false,
    keepHistory: v.keepHistory !== false,
    publicVoice: v.publicVoice ?? '',
    fixed: true,
    resilient: true,
  };
  const check = async () => {
    const current = await selectedLocalQQ(root, id);
    return current?.url === url && current.account === account && current.accessToken === accessToken;
  };
  return { setup, check, source: 'local' };
}

async function connectQQ(
  ctx,
  { root, database, normal, state, stop, persist, openQQ, chatModels },
  { v, session, signal },
) {
  if (state.instance || state.connecting) {
    return { status: 409, error: '已有连接或正在建立连接，请刷新。' };
  }
  state.connecting = true;
  try {
    const built = await buildConnectSetup(ctx, root, v, session, state, chatModels, signal);
    if (built.error) return built;
    const { setup, check, source } = built;
    signal.throwIfAborted();
    if (state.instance || ctx.signal?.aborted) {
      return { status: 409, error: '连接或会话已切换，请刷新。' };
    }
    const previous = {
      saved: state.saved,
      disconnected: state.disconnected,
      lastRestoreError: state.lastRestoreError,
    };
    const instance = openQQ(ctx, database, normal, setup, (reason) => {
      try {
        void stop(reason).catch(() => { state.disconnected = 'storage-error'; });
      } catch {
        state.disconnected = 'storage-error';
      }
    }, check);
    state.instance = instance;
    try {
      if (setup.owner && typeof normal.thoughts?.claimOwner === 'function') {
        normal.thoughts.claimOwner(String(setup.owner));
      }
      state.disconnected = 'off';
      state.saved = { ...storedQQSettings({ ...setup, source }), paused: false };
      state.lastRestoreError = '';
      await persist();
      return { extra: { pictures: instance.pictures() } };
    } catch (error) {
      if (state.instance === instance) {
        state.instance = undefined;
        instance.close();
      }
      Object.assign(state, previous);
      throw error;
    }
  } finally {
    state.connecting = false;
  }
}

async function setPausedState(state, persist, paused) {
  const previous = state.saved?.paused;
  const updatedAt = state.saved?.updatedAt;
  if (paused) state.instance.pause();
  else state.instance.resume();
  if (!state.saved) return;
  state.saved.paused = paused;
  state.saved.updatedAt = Date.now();
  try {
    await persist();
  } catch (error) {
    if (paused) state.instance.resume();
    else state.instance.pause();
    state.saved.paused = previous;
    state.saved.updatedAt = updatedAt;
    throw error;
  }
}

async function dispatchQQAction(ctx, deps, { v, session, signal, locate, settings, tide }) {
  const { root, database, normal, state, stop, persist, openQQ, chatModels } = deps;
  if (v.action === 'tide') {
    if (!tide) return { status: 400, error: '请先连接并验证主人私聊。' };
    try { tide.set(v.option, v.value); }
    catch { return { status: 400, error: '未能保存潮汐设置，请检查数值与本机存储。' }; }
    return { extra: {} };
  }
  if (v.action === 'switch-model' && settings && state.instance) {
    if (!state.instance.switchModel(v.model, v.modelVersion)) {
      return { status: 400, error: '这个选择不在当前私聊授权范围内。更换接收方或续接范围，请断开后重新选择。' };
    }
    if (state.saved) {
      state.saved.model = v.model;
      state.saved.updatedAt = Date.now();
      await persist();
    }
    return { extra: {} };
  }
  if (v.action === 'discover') {
    const choices = await discoverQQ(root);
    if (session !== await ctx.sessions.current() || await ctx.sessions.currentPersona() !== 'qx') {
      return { status: 409, error: '会话已切换，请刷新。' };
    }
    signal.throwIfAborted();
    return { extra: { choices } };
  }
  if (v.action === 'archives') return { extra: readSavedQQ(database, v.savedRoom) };
  if (v.action === 'set-picture') {
    if (v.savedRoom !== undefined) {
      writeQQPicture(database, v.savedRoom, v.image, true);
      return { extra: { ...readSavedQQ(database), pictures: state.instance?.pictures() } };
    }
    if (state.instance) {
      writeQQPicture(database, state.instance.pictureKey(v.liveRoom), v.image, false);
      return { extra: { pictures: state.instance.pictures() } };
    }
    return { status: 409, error: '这个会话已断开。' };
  }
  if (v.action === 'connect' || v.action === 'connect-local') {
    return connectQQ(ctx, { root, database, normal, state, stop, persist, openQQ, chatModels }, { v, session, signal });
  }
  if (v.action === 'pause' && state.instance) {
    await setPausedState(state, persist, true);
    return { extra: {} };
  }
  if (v.action === 'resume' && state.instance) {
    await setPausedState(state, persist, false);
    return { extra: {} };
  }
  if (v.action === 'reconnect' && state.instance) {
    if (!state.instance.reconnect()) return { status: 409, error: '当前连接不需要重连。' };
    return { extra: { retrying: true } };
  }
  if (locate && state.instance) return { extra: { pictures: state.instance.pictures(v.singleRoom) } };
  if (v.action === 'stop' && state.instance) {
    await stop();
    return { extra: {} };
  }
  if (v.action === 'clear' && v.confirmed === true) {
    await stop();
    try {
      normal.semantic?.clearQQ();
      clearQQHistory(database);
    } catch {
      return { status: 500, error: '连接已停止，但本机 QQ 记录未能清除。' };
    }
    return { extra: {} };
  }
  if (!locate && v.action !== 'read') return { status: 400, error: '无效操作。' };
  return { extra: {} };
}

export function registerQQConsoleRoutes(ctx, deps) {
  const { normal, state, ready, chatModels } = deps;
  const csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
  for (const [file, mime] of [['qq.html', 'text/html'], ['qq.css', 'text/css'], ['qq.js', 'text/javascript']]) {
    ctx.web.page(base + file, async (_req, res) => {
      const data = await readFile(new URL(file, import.meta.url));
      res.writeHead(200, { ...headers, 'Content-Type': mime + '; charset=utf-8', 'Content-Security-Policy': csp });
      res.end(data);
    }, file === 'qq.html' ? { title: '千星·QQ', navigation: true } : undefined);
  }
  ctx.web.api(base + 'qq', async (req, res, { signal }) => {
    const send = (status, value) => {
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    try {
      await ready;
      if (req.headers.origin !== 'http://' + req.headers.host) return send(403, { error: '请从本机千星打开。' });
      const v = await readJson(req, signal, 16000);
      const session = await ctx.sessions.current();
      if (!isPrivateWebId(session) || await ctx.sessions.currentPersona() !== 'qx') {
        return send(403, { error: '请先切换到千星私聊。' });
      }
      const locate = v.action === 'locate';
      signal.throwIfAborted();
      const staleConnection = (state.instance || v.action !== 'read') && v.connection !== (state.instance?.connection ?? null);
      if (!locate && (v.session !== session || staleConnection)) {
        return send(409, { error: '连接或会话已切换，请刷新。' });
      }
      const settings = !v.singleRoom && !v.room && ['read', 'tide', 'switch-model'].includes(v.action);
      const tide = settings ? state.instance?.tide : undefined;
      const outcome = await dispatchQQAction(ctx, deps, { v, session, signal, locate, settings, tide });
      if (outcome.error) return send(outcome.status, { error: outcome.error });
      const extra = { ...outcome.extra };
      const models = (locate || !state.instance) ? chatModels(ctx) : undefined;
      const dialogue = settings ? await state.instance?.modelView(signal) : undefined;
      if (dialogue && (v.connection !== state.instance?.connection || session !== await ctx.sessions.current() || await ctx.sessions.currentPersona() !== 'qx')) {
        return send(409, { error: '会话已切换，请刷新。' });
      }
      const info = state.instance?.read(v.action === 'read' ? v.room : undefined, v.revision) ?? { connection: null, state: state.disconnected, rooms: [] };
      if (v.inspectRoom && info.room?.key.startsWith('private:')) {
        const instance = state.instance;
        extra.roomFeatures = {
          recall: info.shared && await normal.qqShareAllowed(signal),
          thoughts: Boolean(normal.thoughts),
          appointments: Boolean(normal.world),
          tide: instance.tide?.enabled === true,
        };
        if (instance !== state.instance || session !== await ctx.sessions.current() ||
            await ctx.sessions.currentPersona() !== 'qx') {
          return send(409, { error: '连接或会话已切换，请刷新。' });
        }
      }
      send(200, {
        session, models, ...info, ...extra, dialogue, tide: tide?.snapshot(),
        saved: publicQQSettings(state.saved),
        ...(state.lastRestoreError ? { restoreError: state.lastRestoreError } : {}),
      });
    } catch (err) {
      ctx.logger?.warn?.('QQ 控制台请求被拒绝', { action: req.method, error: err?.message ?? String(err) });
      if (!signal.aborted && !res.writableEnded) {
        send(400, { error: 'QQ 操作未完成；请检查本机 OneBot 地址、账号、独立令牌、群号、模型授权和本机设置存储。' });
      }
    }
  });
}
