/** 挂载能力注册表 HTTP 接口并做私聊会话守卫与安装包校验；不直接执行插件逻辑，状态持久化委托 registry/store 与 registry/package。 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readJson } from './native-v07.ts';
import { sendJson as reply, ownerSession } from './life-routes.ts';
import { openRegistry } from './registry/store.mjs';
import { RegistryError, toPath } from './registry/sdk.mjs';
import { verifyPackage } from './registry/package.mjs';

const ROUTE = '/plugins/qx-life/registry';
const ACTIONS = new Set([
  'locate',
  'read',
  'install',
  'upgrade',
  'enable',
  'pause',
  'disable',
  'uninstall',
  'grant',
  'revoke',
  'invoke',
]);

const EMPTY_REGISTRY_SNAPSHOT = Object.freeze({
  modules: [],
  grants: [],
  receipts: [],
  events: [],
});

export function mountRegistry(ctx: any) {
  const storePath = fileURLToPath(new URL('../../qx-registry-v10.sqlite', import.meta.url));
  let store: ReturnType<typeof openRegistry> | null = null;

  function openIfNeeded(create: boolean) {
    if (store) return store;
    if (!create && !existsSync(storePath)) return null;
    store = openRegistry(storePath);
    return store;
  }

  ctx.effect(() => () => {
    store?.close();
    store = null;
  });

  ctx.web.api(ROUTE, async (req: any, res: any, { signal }: any) => {
    try {
      const body = await readJson(req, signal, 36_000);
      const session = await ownerSession(ctx);
      if (!session || !toPath(session) || session === 'current') {
        return reply(res, 403, { error: 'private-scope-required' });
      }
      if (body.action === 'locate') {
        return reply(res, 200, { session });
      }
      if (body.session !== session) {
        return reply(res, 409, { error: 'session-changed' });
      }
      if (!ACTIONS.has(body.action)) {
        return reply(res, 400, { error: 'invalid-operation' });
      }
      if ((body.action === 'install' || body.action === 'upgrade') && body.bundle !== undefined) {
        if (body.confirm !== true) {
          return reply(res, 403, { error: 'confirmation-required' });
        }
        if (body.manifest !== undefined) {
          return reply(res, 400, { error: 'invalid-package' });
        }
        body.manifest = verifyPackage(body.bundle);
      }
      if (session !== await ownerSession(ctx)) {
        return reply(res, 409, { error: 'session-changed' });
      }
      signal.throwIfAborted();

      const activeStore = openIfNeeded(body.action !== 'read');
      if (!activeStore) {
        return reply(res, 200, {
          modules: [...EMPTY_REGISTRY_SNAPSHOT.modules],
          grants: [...EMPTY_REGISTRY_SNAPSHOT.grants],
          receipts: [...EMPTY_REGISTRY_SNAPSHOT.receipts],
          events: [...EMPTY_REGISTRY_SNAPSHOT.events],
        });
      }
      const result = activeStore.action(session, body, signal);
      return reply(res, 200, result);
    } catch (error) {
      if (!res.writableEnded && !signal.aborted) {
        if (error instanceof RegistryError) {
          return reply(res, error.status, { error: error.code });
        }
        return reply(res, 400, { error: 'invalid-registry-request' });
      }
    }
  });
}