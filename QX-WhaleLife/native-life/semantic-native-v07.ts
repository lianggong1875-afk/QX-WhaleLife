/** 挂载会话级本机向量检索偏好与混合搜索接口；严禁调用外部语义服务，底层委托 memory/hybrid/* 与按需懒打开的本地 SQLite。 */
import { closeSync, existsSync, lstatSync, openSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryProvider, localSemanticModel } from './memory/hybrid/providers.mjs';
import { openScopedVectorIndex } from './memory/hybrid/index.mjs';
import { indexDocument, searchHybrid } from './memory/hybrid/hybrid.mjs';
import { readJson } from './native-v07.ts';
import { sendJson as reply } from './life-routes.ts';

const ROUTE = '/plugins/qx-life/semantic';
const VALID_ID_RE = /^[A-Za-z0-9_-]{1,96}$/u;

const EMPTY_VECTOR_INDEX = Object.freeze({
  candidates: () => [],
  withheld: () => false,
});

const isValidId = (value: unknown): value is string => (
  typeof value === 'string' && VALID_ID_RE.test(value)
);

const localPath = (name: string) => fileURLToPath(new URL('../../' + name, import.meta.url));

type PrefsStore = {
  db: DatabaseSync;
  get: ReturnType<DatabaseSync['prepare']>;
  set: ReturnType<DatabaseSync['prepare']>;
  del: ReturnType<DatabaseSync['prepare']>;
};

type PreferenceRow = {
  embed: string;
  rerank: string | null;
  embed_hash: string;
  rerank_hash: string | null;
  ambient: 0 | 1;
};

function openPrefsStore(path: string): PrefsStore {
  try {
    closeSync(openSync(path, 'wx', 0o600));
  } catch (error: any) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw Error('Invalid retrieval preferences');
  }
  const db = new DatabaseSync(path);
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS qx_semantic_v07('
      + 'scope TEXT PRIMARY KEY, embed TEXT NOT NULL, rerank TEXT, '
      + 'embed_hash TEXT NOT NULL, rerank_hash TEXT, '
      + 'ambient INTEGER NOT NULL CHECK(ambient IN(0,1))) STRICT',
    );
    return {
      db,
      get: db.prepare('SELECT * FROM qx_semantic_v07 WHERE scope=?'),
      set: db.prepare('INSERT OR REPLACE INTO qx_semantic_v07 VALUES(?,?,?,?,?,?)'),
      del: db.prepare('DELETE FROM qx_semantic_v07 WHERE scope=?'),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function mountSemantic(ctx: any, readSnapshot: (scope: any) => any) {
  const prefsPath = localPath('qx-semantic-preferences-v07.sqlite');
  const vectorsPath = localPath('qx-vectors-v07.sqlite');

  let prefs: PrefsStore | null = null;
  let vectors: ReturnType<typeof openScopedVectorIndex> | null = null;

  function openPrefs(create: boolean): PrefsStore | null {
    if (!prefs && (create || existsSync(prefsPath))) prefs = openPrefsStore(prefsPath);
    return prefs;
  }

  function readBinding(session: string) {
    return openPrefs(false)?.get.get(session) as PreferenceRow | undefined;
  }

  function openVectors(create: boolean) {
    if (vectors) return vectors;
    if (!create && !existsSync(vectorsPath)) return null;
    vectors = openScopedVectorIndex(vectorsPath);
    return vectors;
  }

  const activity = new Set<Promise<unknown>>();
  const shutdown = new AbortController();

  ctx.effect(() => async () => {
    shutdown.abort();
    await Promise.allSettled([...activity]);
    try {
      vectors?.close();
    } finally {
      vectors = null;
      prefs?.db.close();
      prefs = null;
    }
  });

  const generations = new Map<string, AbortController>();

  function revoke(key: string) {
    generations.get(key)?.abort();
    generations.delete(key);
  }

  function currentGeneration(key: string) {
    let controller = generations.get(key);
    if (!controller) {
      // 限制并发代次句柄上限并淘汰最旧会话，防止长驻进程 AbortController 泄漏。
      if (generations.size >= 256) {
        revoke(generations.keys().next().value!);
      }
      controller = new AbortController();
      generations.set(key, controller);
    }
    return controller.signal;
  }

  function provider(session: string, ambient = false) {
    const binding = readBinding(session);
    if (!binding || (ambient && !binding.ambient)) return null;
    const embedding = localSemanticModel(ctx.models, binding.embed, 'embedding');
    const rerank = binding.rerank ? localSemanticModel(ctx.models, binding.rerank, 'rerank') : null;
    if (!embedding || embedding.attestation !== binding.embed_hash
      || (binding.rerank && rerank?.attestation !== binding.rerank_hash)) {
      return null;
    }
    return createMemoryProvider({
      enabled: true,
      allowExternal: false,
      embedding,
      ...(rerank ? { rerank } : {}),
      timeoutMs: ambient ? 125 : 2500,
    });
  }

  async function track<T>(promise: Promise<T>): Promise<T> {
    activity.add(promise);
    try {
      return await promise;
    } finally {
      activity.delete(promise);
    }
  }

  function configure(session: string, body: any) {
    if (body.enabled === false) {
      openPrefs(false)?.del.run(session);
    } else {
      if (body.enabled !== true || body.confirmLocal !== true || typeof body.ambient !== 'boolean') {
        return '需要明确确认本机模型和用法。';
      }
      const embedding = localSemanticModel(ctx.models, body.embedding, 'embedding');
      const rerank = body.rerank ? localSemanticModel(ctx.models, body.rerank, 'rerank') : null;
      if (!embedding || (body.rerank && !rerank)) {
        return '只能选择已配置在本机环回地址的合规模型；向量维度必须已设。';
      }
      openPrefs(true)!.set.run(
        session, embedding.id, rerank?.id ?? null, embedding.attestation,
        rerank?.attestation ?? null, Number(body.ambient),
      );
    }
    revoke(session);
  }

  function listLocalModels(kind: 'embedding' | 'rerank') {
    return ctx.models.list(kind)
      .filter((model: any) => localSemanticModel(ctx.models, model.id, kind))
      .map((model: any) => ({ id: model.id, name: model.name }));
  }

  ctx.web.api(ROUTE, async (req: any, res: any, { signal }: any) => {
    try {
      const body = await readJson(req, signal);
      const session = await ctx.sessions.current();
      if (!isValidId(session) || await ctx.sessions.currentPersona() !== 'qx') {
        return reply(res, 403, { error: '请选择千星的本机对话。' });
      }
      if (body.action === 'locate') {
        return reply(res, 200, { session });
      }
      if (body.session !== session) {
        return reply(res, 409, { error: '会话已切换，请刷新。' });
      }
      const route = await ctx.memory.localFacts(session, { scopeOnly: true });
      if (!route.current || route.binding == null) {
        return reply(res, 403, { error: '请选择千星桌面私聊。' });
      }
      const scope = { kind: 'private', id: session, persona: 'qx' };
      const stop = AbortSignal.any([signal, shutdown.signal, currentGeneration(session)]);
      let result: any;

      if (body.action === 'configure') {
        const error = configure(session, body);
        if (error) return reply(res, 400, { error });
      } else if (body.action === 'index') {
        const config = provider(session);
        if (!config) {
          return reply(res, 409, { error: '先选择并确认本机嵌入模型。' });
        }
        const snapshot = readSnapshot(scope);
        const record = snapshot.records.find((row: any) => row.id === body.id && row.rev === body.rev);
        if (!record) {
          return reply(res, 409, { error: '该记录版本已经改变。' });
        }
        const activeVectors = openVectors(true)!;
        result = await track(indexDocument({
          ...snapshot,
          record,
          scope,
          index: activeVectors,
          provider: config,
          readSnapshot,
          signal: stop,
        }));
      } else if (body.action === 'search') {
        const snapshot = readSnapshot(scope);
        const activeVectors = openVectors(false) ?? EMPTY_VECTOR_INDEX;
        result = await track(searchHybrid({
          ...snapshot,
          scope,
          text: body.text,
          index: activeVectors,
          provider: provider(session),
          readSnapshot,
          signal: stop,
        }));
      } else if (body.action !== 'read') {
        return reply(res, 400, { error: '无效请求' });
      }

      const cfg = readBinding(session);
      return reply(res, 200, {
        settings: cfg ? { embedding: cfg.embed, rerank: cfg.rerank, ambient: !!cfg.ambient } : null,
        models: { embedding: listLocalModels('embedding'), rerank: listLocalModels('rerank') },
        result,
      });
    } catch {
      if (!signal.aborted) reply(res, 400, { error: '本机语义检索无法完成。' });
    }
  });

  return {
    forget(scope: any, recordId: string, revision: number) {
      const activeVectors = openVectors(false);
      if (!activeVectors) return 0;
      return activeVectors.forget({ scope, id: recordId, revision });
    },
    async rankSessionNotes(session: string, text: string, limit: number, signal: AbortSignal) {
      const selected = provider(session, true);
      if (!selected) return [];
      const scope = { kind: 'private', id: session, persona: 'qx' };
      const stop = AbortSignal.any([signal, AbortSignal.timeout(320), shutdown.signal, currentGeneration(session)]);
      try {
        const activeVectors = openVectors(false);
        if (!activeVectors) return [];
        const { ranked } = await track(searchHybrid({
          ...readSnapshot(scope),
          scope,
          text,
          limit: Math.min(8, limit),
          indexedOnly: true,
          readSnapshot,
          index: activeVectors,
          provider: selected,
          signal: stop,
        }));
        return ranked.map((row: any) => row.id);
      } catch {
        signal.throwIfAborted();
        if (!stop.aborted) {
          ctx.logger.warn('本轮本机会话索引不可读；仍按当前账本检索。');
        }
        return [];
      }
    },
  };
}
