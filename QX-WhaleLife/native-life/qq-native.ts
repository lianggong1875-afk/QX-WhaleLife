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

function openQQ(
  ctx: any,
  database: string,
  normal: any,
  v: any,
  onRevoked: (info: string) => void,
  beforeReconnect?: () => Promise<boolean>,
) {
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
  const first = talking ? selectedModel(ctx, v.model) : null;
  if (talking && (!first || first.version !== v.modelVersion)) {
    throw Error('choose and approve a chat model');
  }
  const receiver = first?.selected.receiver;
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
  const roomOf = (msg: any) => rooms.get(msg.kind + ':' + msg.peer);
  const pictureKey = (key: string) => {
    if (!rooms.has(key)) throw Error('unknown QQ room');
    return qqSavedRoomKey(config, key);
  };
  const shared = talking && !!v.owner && v.recall === true;
  // The master's life lane is keyed by the person, not by transport, model,
  // or a per-run picture hash. Desktop uses the same lane once QQ is linked.
  const ownerScope = owner ? 'owner:' + owner : null;
  const audience = ownerScope;
  const friendSource = (id: string) =>
    'qq:' + digest([pictureKey('private:' + owner), id]);
  const connection = randomUUID();
  const control = new AbortController();
  const publicVoice = String(v.publicVoice ?? '')
    .trim()
    .slice(0, 300);
  const keepHistory = v.keepHistory === true;
  const organize = shared && keepHistory ? normal.semantic : null;
  // null means no extra test-style cap. A configured owner budget is still a
  // finite integer (0 pauses model work); there is no arbitrary 200 ceiling.
  const initialRemaining =
    talking && v.calls != null && v.calls !== ''
      ? Number(v.calls)
      : talking
        ? null
        : 0;
  if (
    talking &&
    initialRemaining !== null &&
    (!Number.isSafeInteger(initialRemaining) || initialRemaining < 0)
  ) {
    throw Error('invalid limit');
  }
  const s: any = {
    modelId: v.model,
    approved: first?.version,
    modelChanged: false,
    groupChanged: false,
    tide: undefined,
    lastRecall: shared,
    loaded: false,
    remaining: initialRemaining,
    paused: false,
  };
  const hasBudget = () => s.remaining === null || s.remaining > 0;
  const canSpend = () => s.remaining === null || s.remaining > 1;
  const lifeStamp = (voiceId: string) =>
    digest(['qq-owner-life', ownerScope, voiceId, shared, crossModel]);
  function currentModel(privateChat = true) {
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
      client.listen();
      return null;
    }
    s.approved = model.version;
    return model;
  }
  const { privateHistory, runTurn } = createQQTurnRunner({
    ctx,
    normal,
    rooms,
    roomOf,
    pictureKey,
    owner,
    ownerScope,
    shared,
    crossModel,
    publicVoice,
    organize,
    control,
    lifeStamp,
    currentModel,
    hasBudget,
    canSpend,
    s,
  });
  const client = mountQQ({
    WebSocket: createRequire(import.meta.url)(process.env.QX_ONEBOT_WS!),
    config: { ...config, ownerOnly: true },
    database,
    groupDrafts: true,
    keepHistory,
    onRevoked,
    beforeReconnect,
    retryOffline: v.resilient === true,
    onEvict(msg: any, evicted: { id: string; sender: string }[]) {
      if (msg.kind !== 'private' || msg.peer !== owner) return;
      const ids = evicted
        .filter((row) => row.sender === owner)
        .map((row) => row.id);
      if (ids.length) {
        normal.semantic?.evictQQ?.({
          key: pictureKey('private:' + owner),
          ids,
        });
      }
    },
    onRecall(message: string) {
      if (!owner) return;
      const previous = rooms
        .get('private:' + owner)
        .rows.find((row: any) => row.id === message);
      if (previous) previous.recalled = true;
      normal.thoughts.retract(null, friendSource(message));
      normal.semantic?.retractQQ({
        key: pictureKey('private:' + owner),
        id: message,
      });
    },
    beforeDeliver(msg: any, result: any) {
      try {
        if (result.recallCurrent && !result.recallCurrent()) return false;
      } catch {
        ctx.logger?.warn('QQ 回复未发：无法复核本轮记忆。');
        return false;
      }
      if (currentModel(msg.kind === 'private')?.version !== result.modelVersion) {
        return false;
      }
      const row = roomOf(msg).rows.find((r: any) => r.id === msg.message);
      if (row?.recalled) return false;
      if (result.note) {
        if (!ownerScope || msg.kind !== 'private' || msg.peer !== owner) {
          return false;
        }
        const source = {
          author: 'qx',
          origin: 'qq',
          ref: friendSource(msg.message),
        };
        try {
          if (!normal.thoughts.change(ownerScope, source, result.note).ok) {
            return false;
          }
        } catch {
          ctx.logger.warn('QQ 念头未能保存。');
          return false;
        }
        if (!result.text) return true;
      }
      if (row) {
        row.answer = result.text;
        row.context = result.context;
      }
      return true;
    },
    onReady() {
      if (owner && !s.tide) {
        s.tide = openTide(dirname(database), config.account, owner);
      }
      if (s.loaded || !keepHistory) return;
      for (const room of rooms.values()) {
        room.rows = client.history(room.kind, room.peer);
        room.revision++;
      }
      s.loaded = true;
    },
    roomEvent(msg: any, status: string, at?: number) {
      const room = roomOf(msg);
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
        if (audience && msg.kind === 'private') {
          normal.thoughts.contact.human(audience);
        }
        if (organize && msg.kind === 'private' && msg.peer === owner) {
          try {
            organize.stageQQ({
              key: pictureKey(room.key),
              id: msg.message,
              at,
              text: msg.text,
            });
          } catch {
            ctx.logger.warn('QQ 原话已按本次设置保留，记忆暂未整理。');
          }
        }
        if (normal.world && msg.kind === 'private' && msg.peer === owner) {
          try {
            const cmd = readQQAppointment(
              msg,
              pictureKey(room.key),
              at ?? Date.now(),
            );
            if (cmd && !cmd.nextAction) {
              applyAppointment(normal.world, cmd, false);
            }
          } catch {
            ctx.logger.warn('QQ 约定指令未同步到生活日程；原消息已保留。');
          }
        }
        // Keep the hint on this verified envelope, never on the public row or in saved history.
        if (msg.kind === 'private') msg.tide = s.tide?.accept(msg.text);
        room.rows.push({
          id: msg.message,
          at,
          sender: msg.sender,
          text: msg.text,
          status,
        });
        if (room.rows.length > QQ_HISTORY_LIMIT) room.rows.shift();
      } else {
        const row = room.rows.find((r: any) => r.id === msg.message);
        if (row) row.status = status;
      }
      room.revision++;
    },
    runTurn,
  });
  function contactTarget() {
    if (!ownerScope || !currentModel()) return null;
    const version = s.approved;
    const unchanged = () => {
      const model = currentModel();
      return model?.version === version ? model?.provider : null;
    };
    const target = client.ownerTarget();
    if (!target) return null;
    let reserved = false;
    return {
      scope: ownerScope,
      audience,
      connection,
      verify: target.verify,
      signal: control.signal,
      unavailable: () => {
        if (!target.available()) return 'busy';
        if (s.paused) return 'paused';
        if (!reserved && !hasBudget()) return 'limit';
        if (!unchanged()) return 'changed';
        return null;
      },
      reserve() {
        const provider =
          target.available() && hasBudget() && !s.paused ? unchanged() : null;
        if (provider) {
          if (s.remaining !== null) s.remaining--;
          reserved = true;
        }
        return provider;
      },
      deliver(turn: string, text: string, voice: string, submit: () => boolean) {
        return target.send(
          turn,
          text,
          lifeStamp(digest(['qx', voice])),
          () => unchanged() && submit(),
        );
      },
    };
  }
  return {
    connection,
    switchModel(id: string, version: string) {
      if (!owner || !crossModel || !currentModel()) return false;
      const model = selectedModel(ctx, id);
      if (
        !model ||
        model.version !== version ||
        model.selected.receiver !== receiver
      ) {
        return false;
      }
      s.modelId = id;
      s.approved = model.version;
      return true;
    },
    async modelView(signal: AbortSignal) {
      if (!talking || !owner) return;
      const voice = await readFile(process.env.QX_QQ_PERSONA!, {
        encoding: 'utf8',
        signal,
      });
      const active = currentModel();
      if (!active || !rooms.size) return;
      const history = privateHistory(voice);
      return {
        id: s.modelId,
        choices: crossModel ? chatModels(ctx, receiver) : [],
        ...dialogueModel(active.selected, history.receipts),
      };
    },
    get owner() {
      return contactTarget();
    },
    get thoughtScope() {
      return ownerScope;
    },
    get tide() {
      return client.status({ counts: false }).state === 'ready'
        ? s.tide
        : undefined;
    },
    pause() {
      s.paused = true;
      client.freeze();
    },
    resume() {
      s.paused = false;
      client.resume();
    },
    reconnect() {
      return client.reconnectNow();
    },
    close() {
      control.abort();
      rooms.clear();
      client.close();
    },
    pictureKey,
    pictures(key?: string) {
      const keys = key ? [key] : [...rooms.keys()];
      const paths = keys.map(pictureKey);
      const pictures = readQQPictures(database, paths);
      return Object.fromEntries(
        keys.flatMap((roomKey, index) =>
          pictures[paths[index]]
            ? [[roomKey, pictures[paths[index]]]]
            : [],
        ),
      );
    },
    read(key?: string, revision?: number) {
      const room = key ? rooms.get(key) : null;
      if (key && !room) throw Error('unknown room');
      const { state, ledgerFull } = client.status({ counts: false });
      return {
        connection,
        state,
        ledgerFull,
        remaining: s.remaining,
        talking: talking && !s.modelChanged,
        modelChanged: s.modelChanged,
        groupChanged: s.groupChanged,
        shared,
        keepHistory,
        paused: s.paused,
        rooms: Array.from(rooms.values(), ({ key, mode, revision, rows }) => ({
          key,
          mode,
          revision,
          count: rows.length,
        })),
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
    },
  };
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
        state.saved ? saveQQSettings(root, state.saved) : undefined,
      )
      .catch(() => {
        ctx.logger?.warn?.('QQ 设置未能保存。');
      });
    return persistQueue;
  };
  function stop(reason = 'off') {
    const old = state.instance;
    state.instance = undefined;
    state.disconnected = reason;
    old?.close();
    if (state.saved) {
      state.saved.enabled = false;
      state.saved.paused = false;
      state.saved.updatedAt = Date.now();
      return persist();
    }
    return Promise.resolve();
  }
  // Graceful program shutdown only drops the socket. The saved enabled intent
  // stays on disk so the next launch restores it; an explicit stop disables it.
  ctx.effect(() => () => {
    const old = state.instance;
    state.instance = undefined;
    old?.close();
  });
  const restoreTransfer = (value: any) => {
    if (value === 'true' || value === true) return true;
    if (value === 'conversation' || value === 'model') return value;
    return undefined;
  };
  async function startSaved(prefs: any) {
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
      transfer: restoreTransfer(prefs.transfer),
      recall: prefs.recall === true,
      keepHistory: prefs.keepHistory === true,
    };
    state.instance = openQQ(
      ctx,
      database,
      normal,
      setup,
      (reason) => {
        void stop(reason);
      },
      async () => {
        if (prefs.source !== 'local') return true;
        const current = await selectedLocalQQ(root, prefs.localId);
        return (
          !!current &&
          current.account === setup.account &&
          current.accessToken === setup.accessToken
        );
      },
    );
    if (prefs.paused === true) state.instance.pause();
    if (setup.owner && typeof normal.thoughts?.claimOwner === 'function') {
      normal.thoughts.claimOwner(setup.owner);
    }
    state.disconnected = 'off';
  }
  async function initialize() {
    state.saved = await loadQQSettings(root);
    if (!state.saved?.enabled || state.restoring) return;
    state.restoring = startSaved(state.saved)
      .catch((error: any) => {
        state.lastRestoreError = String(
          error?.message ?? '自动恢复失败',
        ).slice(0, 120);
        const old = state.instance;
        state.instance = undefined;
        old?.close();
        state.disconnected = 'restore-failed';
        if (state.saved) {
          state.saved.enabled = false;
          state.saved.lastError = state.lastRestoreError;
        }
        return persist();
      })
      .finally(() => {
        state.restoring = null;
      });
    await state.restoring;
  }
  const ready = initialize();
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
