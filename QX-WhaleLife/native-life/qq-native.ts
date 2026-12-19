import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { openTide } from './qq-tide.mjs';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { selectedLocalQQ } from './qq-discovery.mjs';
import {
  mountQQ,
  parseQQConfig,
  qqSavedRoomKey,
  readQQPictures,
  QQ_HISTORY_LIMIT,
} from './onebot.mjs';
import { modelSelection, dialogueModel } from './continuity/dialogue-model.mjs';
import { loadQQSettings, saveQQSettings } from './qq-settings.mjs';
import { createQQTurnRunner } from './qq-turn.mjs';
import { registerQQConsoleRoutes } from './qq-api.mjs';
import { applyAppointment, readQQAppointment } from './chat-appointments.mjs';

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

function selectedModel(ctx: any, id: string) {
  try {
    const provider = ctx.models.connection(id);
    if (provider.type !== 'chat' || provider.protocol !== 'openai-compatible') {
      return null;
    }
    const version = digest([
      provider.id,
      provider.provider_id,
      provider.model,
      provider.protocol,
      provider.base_url,
      provider.proxy_url ?? '',
    ]);
    return { version, provider, selected: modelSelection(provider) };
  } catch {
    return null;
  }
}

function chatModels(ctx: any, receiver?: string) {
  return ctx.models
    .list('chat')
    .filter((m: any) => m.callable)
    .flatMap(({ id, name, provider }: any) => {
      const model = selectedModel(ctx, id);
      return model && (!receiver || model.selected.receiver === receiver)
        ? [{ id, name, provider, version: model.version }]
        : [];
    });
}

function qqSetup(v: any) {
  const talking = v.mode === 'reply';
  const crossModel = v.transfer === 'conversation';
  const config = parseQQConfig({
    enabled: true,
    url: v.url,
    account: v.account,
    accessToken: v.accessToken,
    mode: v.mode,
    allowPrivate: v.owner ? [v.owner] : [],
    groups: v.groups,
    confirmFixedAccountEndpoint: v.fixed,
    confirmIsolatedTestAccount: v.fixed,
    modelMode: talking ? 'configured' : 'offline',
    confirmModelDataTransfer: v.transfer === true || crossModel,
  });
  if (!config || config.allowPrivate.has(config.account)) {
    throw Error('private peer must be a different account');
  }
  const [owner] = config.allowPrivate;
  return { talking, crossModel, config, owner };
}

function createQQRooms(config: any, talking: boolean) {
  const rooms = new Map<string, any>();
  for (const peer of config.allowPrivate) {
    rooms.set('private:' + peer, {
      kind: 'private',
      peer,
      key: 'private:' + peer,
      mode: talking ? 'reply' : 'listen',
      revision: 0,
      rows: [],
    });
  }
  for (const [peer, mode] of config.groups) {
    rooms.set('group:' + peer, {
      kind: 'group',
      peer,
      key: 'group:' + peer,
      mode: talking ? mode : 'listen',
      revision: 0,
      rows: [],
    });
  }
  return rooms;
}

function qqPictureKey(config: any, rooms: Map<string, any>) {
  return (key: string) => {
    if (!rooms.has(key)) throw Error('unknown QQ room');
    return qqSavedRoomKey(config, key);
  };
}

function qqLifeStamp(
  ownerScope: any,
  shared: boolean,
  crossModel: boolean,
  voiceId: string
) {
  return digest(['qq-owner-life', ownerScope, voiceId, shared, crossModel]);
}

function currentQQModel(rt: any, privateChat = true) {
  const { ctx, v, s, first, receiver, crossModel, owner } = rt;
  if (s.modelChanged || !s.approved) return null;
  // A private switch does not authorize a different recipient for group drafts.
  if (!privateChat && owner && crossModel) {
    const group = selectedModel(ctx, v.model);
    s.groupChanged = group?.version !== first?.version;
    return s.groupChanged ? null : group;
  }
  const model = selectedModel(ctx, s.modelId);
  if (
    !model ||
    (model.version !== s.approved &&
      (!owner || !crossModel || model.selected.receiver !== receiver))
  ) {
    s.modelChanged = true;
    rt.client.listen();
    return null;
  }
  s.approved = model.version;
  return model;
}

function qqOnEvict(rt: any, msg: any, evicted: { id: string; sender: string }[]) {
  if (msg.kind !== 'private' || msg.peer !== rt.owner) return;
  const ids = evicted
    .filter((row) => row.sender === rt.owner)
    .map((row) => row.id);
  if (ids.length) {
    rt.normal.semantic?.evictQQ?.({
      key: rt.pictureKey('private:' + rt.owner),
      ids,
    });
  }
}

function qqOnRecall(rt: any, message: string) {
  if (!rt.owner) return;
  const previous = rt.rooms
    .get('private:' + rt.owner)
    .rows.find((row: any) => row.id === message);
  if (previous) previous.recalled = true;
  rt.normal.thoughts.retract(null, rt.friendSource(message));
  rt.normal.semantic?.retractQQ({
    key: rt.pictureKey('private:' + rt.owner),
    id: message,
  });
}

function qqBeforeDeliver(rt: any, msg: any, result: any) {
  try {
    if (result.recallCurrent && !result.recallCurrent()) return false;
  } catch {
    rt.ctx.logger?.warn('QQ 回复未发：无法复核本轮记忆。');
    return false;
  }
  if (rt.currentModel(msg.kind === 'private')?.version !== result.modelVersion) {
    return false;
  }
  const row = rt.roomOf(msg).rows.find((entry: any) => entry.id === msg.message);
  if (row?.recalled) return false;
  if (result.note) {
    if (!rt.ownerScope || msg.kind !== 'private' || msg.peer !== rt.owner) {
      return false;
    }
    const source = {
      author: 'qx',
      origin: 'qq',
      ref: rt.friendSource(msg.message),
    };
    try {
      if (!rt.normal.thoughts.change(rt.ownerScope, source, result.note).ok) {
        return false;
      }
    } catch {
      rt.ctx.logger.warn('QQ 念头未能保存。');
      return false;
    }
    if (!result.text) return true;
  }
  if (row) {
    row.answer = result.text;
    row.context = result.context;
  }
  return true;
}

function qqOnReady(rt: any) {
  if (rt.owner && !rt.s.tide) {
    rt.s.tide = openTide(dirname(rt.database), rt.config.account, rt.owner);
  }
  if (rt.s.loaded || !rt.keepHistory) return;
  for (const room of rt.rooms.values()) {
    room.rows = rt.client.history(room.kind, room.peer);
    room.revision++;
  }
  rt.s.loaded = true;
}

function qqRoomEvent(rt: any, msg: any, status: string, at?: number) {
  const room = rt.roomOf(msg);
  if (msg.outbound) {
    if (status !== 'sent') return;
    room.rows.push({
      id: msg.message,
      at,
      sender: msg.sender,
      text: '',
      answer: msg.text,
      context: msg.context,
      status,
    });
    if (room.rows.length > QQ_HISTORY_LIMIT) room.rows.shift();
  } else if (status === 'accepted') {
    if (rt.audience && msg.kind === 'private') {
      rt.normal.thoughts.contact.human(rt.audience);
    }
    if (rt.organize && msg.kind === 'private' && msg.peer === rt.owner) {
      try {
        rt.organize.stageQQ({
          key: rt.pictureKey(room.key),
          id: msg.message,
          at,
          text: msg.text,
        });
      } catch {
        rt.ctx.logger.warn('QQ 原话已按本次设置保留，记忆暂未整理。');
      }
    }
    if (rt.normal.world && msg.kind === 'private' && msg.peer === rt.owner) {
      try {
        const cmd = readQQAppointment(
          msg,
          rt.pictureKey(room.key),
          at ?? Date.now()
        );
        if (cmd && !cmd.nextAction) {
          applyAppointment(rt.normal.world, cmd, false);
        }
      } catch {
        rt.ctx.logger.warn('QQ 约定指令未同步到生活日程；原消息已保留。');
      }
    }
    // Keep the hint on this verified envelope, never on the public row or in saved history.
    if (msg.kind === 'private') msg.tide = rt.s.tide?.accept(msg.text);
    room.rows.push({
      id: msg.message,
      at,
      sender: msg.sender,
      text: msg.text,
      status,
    });
    if (room.rows.length > QQ_HISTORY_LIMIT) room.rows.shift();
  } else {
    const row = room.rows.find((entry: any) => entry.id === msg.message);
    if (row) row.status = status;
  }
  room.revision++;
}

function createQQContactTarget(rt: any) {
  if (!rt.ownerScope || !rt.currentModel()) return null;
  const version = rt.s.approved;
  const unchanged = () => {
    const model = rt.currentModel();
    return model?.version === version ? model?.provider : null;
  };
  const target = rt.client.ownerTarget();
  if (!target) return null;
  let reserved = false;
  return {
    scope: rt.ownerScope,
    audience: rt.audience,
    connection: rt.connection,
    verify: target.verify,
    signal: rt.control.signal,
    unavailable: () => {
      if (!target.available()) return 'busy';
      if (rt.s.paused) return 'paused';
      if (!reserved && !rt.hasBudget()) return 'limit';
      if (!unchanged()) return 'changed';
      return null;
    },
    reserve() {
      const provider =
        target.available() && rt.hasBudget() && !rt.s.paused
          ? unchanged()
          : null;
      if (provider) {
        if (rt.s.remaining !== null) rt.s.remaining--;
        reserved = true;
      }
      return provider;
    },
    deliver(turn: string, text: string, voice: string, submit: () => boolean) {
      return target.send(
        turn,
        text,
        rt.lifeStamp(digest(['qx', voice])),
        () => unchanged() && submit()
      );
    },
  };
}

function switchQQModel(rt: any, id: string, version: string) {
  if (!rt.owner || !rt.crossModel || !rt.currentModel()) return false;
  const model = selectedModel(rt.ctx, id);
  if (
    !model ||
    model.version !== version ||
    model.selected.receiver !== rt.receiver
  ) {
    return false;
  }
  rt.s.modelId = id;
  rt.s.approved = model.version;
  return true;
}

async function qqModelView(rt: any, signal: AbortSignal) {
  if (!rt.talking || !rt.owner) return;
  const voice = await readFile(process.env.QX_QQ_PERSONA!, {
    encoding: 'utf8',
    signal,
  });
  const active = rt.currentModel();
  if (!active || !rt.rooms.size) return;
  const history = rt.privateHistory(voice);
  return {
    id: rt.s.modelId,
    choices: rt.crossModel ? chatModels(rt.ctx, rt.receiver) : [],
    ...dialogueModel(active.selected, history.receipts),
  };
}

function qqPictures(rt: any, key?: string) {
  const keys = key ? [key] : [...rt.rooms.keys()];
  const paths = keys.map((roomKey) => rt.pictureKey(roomKey));
  const pictures = readQQPictures(rt.database, paths);
  return Object.fromEntries(
    keys.flatMap((roomKey, index) =>
      pictures[paths[index]]
        ? [[roomKey, pictures[paths[index]]]]
        : []
    )
  );
}

function qqReadState(rt: any, key?: string, revision?: number) {
  const room = key ? rt.rooms.get(key) : null;
  if (key && !room) throw Error('unknown room');
  const { state, ledgerFull } = rt.client.status({ counts: false });
  return {
    connection: rt.connection,
    state,
    ledgerFull,
    remaining: rt.s.remaining,
    talking: rt.talking && !rt.s.modelChanged,
    modelChanged: rt.s.modelChanged,
    groupChanged: rt.s.groupChanged,
    shared: rt.shared,
    keepHistory: rt.keepHistory,
    paused: rt.s.paused,
    rooms: Array.from(
      rt.rooms.values(),
      ({ key, mode, revision, rows }) => ({
        key,
        mode,
        revision,
        count: rows.length,
      })
    ),
    room: room
      ? {
          key,
          revision: room.revision,
          rows:
            room.revision === revision
              ? undefined
              : room.rows.map(({ context, ...row }: any) => row),
        }
      : null,
  };
}

function openQQ(
  ctx: any,
  database: string,
  normal: any,
  v: any,
  onRevoked: (info: string) => void,
  beforeReconnect?: () => Promise<boolean>
) {
  const { talking, crossModel, config, owner } = qqSetup(v);
  const first = talking ? selectedModel(ctx, v.model) : null;
  if (talking && (!first || first.version !== v.modelVersion)) {
    throw Error('choose and approve a chat model');
  }
  const receiver = first?.selected.receiver;
  const rooms = createQQRooms(config, talking);

  const rt: any = {
    ctx,
    database,
    normal,
    v,
    config,
    talking,
    crossModel,
    owner,
    first,
    receiver,
    rooms,
    connection: randomUUID(),
    control: new AbortController(),
    publicVoice: String(v.publicVoice ?? '').trim().slice(0, 300),
    keepHistory: v.keepHistory === true,
    shared: talking && !!owner && v.recall === true,
    ownerScope: owner ? 'owner:' + owner : null,
    onRevoked,
    beforeReconnect,
  };
  rt.audience = rt.ownerScope;
  rt.organize = rt.shared && rt.keepHistory ? normal.semantic : null;
  rt.roomOf = (msg: any) => rt.rooms.get(msg.kind + ':' + msg.peer);
  rt.pictureKey = qqPictureKey(config, rooms);
  rt.friendSource = (id: string) =>
    'qq:' + digest([rt.pictureKey('private:' + owner), id]);
  rt.lifeStamp = (voiceId: string) =>
    qqLifeStamp(rt.ownerScope, rt.shared, rt.crossModel, voiceId);
  rt.hasBudget = () => rt.s.remaining === null || rt.s.remaining > 0;
  rt.canSpend = () => rt.s.remaining === null || rt.s.remaining > 1;

  let initialRemaining: number | null;
  if (talking) {
    initialRemaining =
      v.calls != null && v.calls !== '' ? Number(v.calls) : null;
  } else {
    initialRemaining = 0;
  }
  if (
    talking &&
    initialRemaining !== null &&
    (!Number.isSafeInteger(initialRemaining) || initialRemaining < 0)
  ) {
    throw Error('invalid limit');
  }
  rt.s = {
    modelId: v.model,
    approved: first?.version,
    modelChanged: false,
    groupChanged: false,
    tide: undefined,
    lastRecall: rt.shared,
    loaded: false,
    remaining: initialRemaining,
    paused: false,
  };
  rt.currentModel = (privateChat = true) => currentQQModel(rt, privateChat);

  const { privateHistory, runTurn } = createQQTurnRunner({
    ctx,
    normal,
    rooms,
    roomOf: rt.roomOf,
    pictureKey: rt.pictureKey,
    owner,
    ownerScope: rt.ownerScope,
    shared: rt.shared,
    crossModel,
    publicVoice: rt.publicVoice,
    organize: rt.organize,
    control: rt.control,
    lifeStamp: rt.lifeStamp,
    currentModel: rt.currentModel,
    hasBudget: rt.hasBudget,
    canSpend: rt.canSpend,
    s: rt.s,
  });
  rt.privateHistory = privateHistory;

  rt.client = mountQQ({
    WebSocket: createRequire(import.meta.url)(process.env.QX_ONEBOT_WS!),
    config: { ...config, ownerOnly: true },
    database,
    groupDrafts: true,
    keepHistory: rt.keepHistory,
    onRevoked,
    beforeReconnect,
    retryOffline: v.resilient === true,
    onEvict(msg: any, evicted: { id: string; sender: string }[]) {
      qqOnEvict(rt, msg, evicted);
    },
    onRecall(message: string) {
      qqOnRecall(rt, message);
    },
    beforeDeliver(msg: any, result: any) {
      return qqBeforeDeliver(rt, msg, result);
    },
    onReady() {
      qqOnReady(rt);
    },
    roomEvent(msg: any, status: string, at?: number) {
      qqRoomEvent(rt, msg, status, at);
    },
    runTurn,
  });

  return {
    connection: rt.connection,
    switchModel(id: string, version: string) {
      return switchQQModel(rt, id, version);
    },
    async modelView(signal: AbortSignal) {
      return qqModelView(rt, signal);
    },
    get owner() {
      return createQQContactTarget(rt);
    },
    get thoughtScope() {
      return rt.ownerScope;
    },
    get tide() {
      return rt.client.status({ counts: false }).state === 'ready'
        ? rt.s.tide
        : undefined;
    },
    pause() {
      rt.s.paused = true;
      rt.client.freeze();
    },
    resume() {
      rt.s.paused = false;
      rt.client.resume();
    },
    reconnect() {
      return rt.client.reconnectNow();
    },
    close() {
      rt.control.abort();
      rt.rooms.clear();
      rt.client.close();
    },
    pictureKey: rt.pictureKey,
    pictures(key?: string) {
      return qqPictures(rt, key);
    },
    read(key?: string, revision?: number) {
      return qqReadState(rt, key, revision);
    },
  };
}

function qqRestoreTransfer(value: any) {
  if (value === 'true' || value === true) return true;
  if (value === 'conversation' || value === 'model') return value;
  return undefined;
}

function stopQQInstance(consoleCtx: any, reason = 'off') {
  const old = consoleCtx.state.instance;
  consoleCtx.state.instance = undefined;
  consoleCtx.state.disconnected = reason;
  old?.close();
  if (consoleCtx.state.saved) {
    consoleCtx.state.saved.enabled = false;
    consoleCtx.state.saved.paused = false;
    consoleCtx.state.saved.updatedAt = Date.now();
    return consoleCtx.persist();
  }
  return Promise.resolve();
}

async function startSavedQQ(consoleCtx: any, prefs: any) {
  const { ctx, root, database, normal, state } = consoleCtx;
  let setup: any;
  if (prefs.source === 'local') {
    const selected = await selectedLocalQQ(root, prefs.localId);
    if (!selected || String(selected.account) !== String(prefs.account)) {
      throw Error('保存的本机 OneBot 入口或账号已变化');
    }
    setup = {
      source: 'local',
      localId: selected.id,
      url: selected.url,
      account: selected.account,
      accessToken: selected.accessToken,
    };
  } else {
    if (!prefs.url || !prefs.account || !prefs.accessToken) {
      throw Error('保存的连接信息不完整');
    }
    setup = {
      source: 'manual',
      url: prefs.url,
      account: prefs.account,
      accessToken: prefs.accessToken,
    };
  }
  const mode = prefs.mode === 'reply' ? 'reply' : 'observe';
  let model: any = null;
  if (mode === 'reply') {
    const available = chatModels(ctx);
    const wanted = prefs.model ?? available[0]?.id;
    model = available.find((m: any) => m.id === wanted);
    if (!model) throw Error('保存的模型当前不可用，请重新选择');
  }
  setup = {
    ...prefs,
    ...setup,
    mode,
    ...(model ? { model: model.id, modelVersion: model.version } : {}),
    fixed: true,
    resilient: true,
    transfer: qqRestoreTransfer(prefs.transfer),
    recall: prefs.recall === true,
    keepHistory: prefs.keepHistory === true,
  };
  state.instance = openQQ(
    ctx,
    database,
    normal,
    setup,
    (reason) => {
      void stopQQInstance(consoleCtx, reason);
    },
    async () => {
      if (prefs.source !== 'local') return true;
      const current = await selectedLocalQQ(root, prefs.localId);
      return (
        !!current &&
        current.account === setup.account &&
        current.accessToken === setup.accessToken
      );
    }
  );
  if (prefs.paused === true) state.instance.pause();
  if (setup.owner && typeof normal.thoughts?.claimOwner === 'function') {
    normal.thoughts.claimOwner(setup.owner);
  }
  state.disconnected = 'off';
}

async function initializeQQConsole(consoleCtx: any) {
  const { root, state } = consoleCtx;
  state.saved = await loadQQSettings(root);
  if (!state.saved?.enabled || state.restoring) return;
  state.restoring = startSavedQQ(consoleCtx, state.saved)
    .catch((error: any) => {
      state.lastRestoreError = String(
        error?.message ?? '自动恢复失败'
      ).slice(0, 120);
      const old = state.instance;
      state.instance = undefined;
      old?.close();
      state.disconnected = 'restore-failed';
      if (state.saved) {
        state.saved.enabled = false;
        state.saved.lastError = state.lastRestoreError;
      }
      return consoleCtx.persist();
    })
    .finally(() => {
      state.restoring = null;
    });
  await state.restoring;
}

export function mountQQConsole(ctx: any, root: string, normal: any) {
  const database = join(root, 'qx-qq-receipts.sqlite');
  const state: any = {
    instance: undefined,
    disconnected: 'off',
    saved: null,
    restoring: null,
    lastRestoreError: '',
  };
  let persistQueue = Promise.resolve();
  const persist = () => {
    persistQueue = persistQueue
      .then(() =>
        state.saved ? saveQQSettings(root, state.saved) : undefined
      )
      .catch(() => {
        ctx.logger?.warn?.('QQ 设置未能保存。');
      });
    return persistQueue;
  };
  const consoleCtx: any = {
    ctx,
    root,
    database,
    normal,
    state,
    persist,
  };
  const stop = (reason = 'off') => stopQQInstance(consoleCtx, reason);
  // Graceful program shutdown only drops the socket. The saved enabled intent
  // stays on disk so the next launch restores it; an explicit stop disables it.
  ctx.effect(() => () => {
    const old = state.instance;
    state.instance = undefined;
    old?.close();
  });
  const ready = initializeQQConsole(consoleCtx);
  registerQQConsoleRoutes(ctx, {
    root,
    database,
    normal,
    state,
    ready,
    stop,
    persist,
    openQQ,
    chatModels,
  });
  return {
    owner: () => state.instance?.owner,
    thoughtScope: () =>
      state.instance?.thoughtScope ??
      (state.saved?.owner ? 'owner:' + state.saved.owner : undefined),
  };
}
