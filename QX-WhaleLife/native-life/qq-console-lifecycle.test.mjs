import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';

const hostRoot = process.env.WHALELIFE_ROOT;
assert.ok(hostRoot, 'WHALELIFE_ROOT must point to the paired WhaleLife host');

function rpcRequest(value) {
  return {
    headers: { origin: 'http://local.test', host: 'local.test', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(value)); },
  };
}

function rpcResponse() {
  return {
    writableEnded: false, destroyed: false, status: 0, body: null,
    writeHead(status) { this.status = status; },
    end(text) { this.body = JSON.parse(text); this.writableEnded = true; },
  };
}

test('disposing the QQ console during saved-connection restore closes late resources and keeps the enabled intent', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'qx-qq-lifecycle-'));
  const root = join(scratch, 'data');
  const hostDir = join(scratch, 'host');
  mkdirSync(root, { recursive: true });
  mkdirSync(hostDir, { recursive: true });
  const previousWs = process.env.QX_ONEBOT_WS;
  process.env.QX_ONEBOT_WS = createRequire(join(hostRoot, 'package.json')).resolve('ws');
  t.after(() => {
    if (previousWs === undefined) delete process.env.QX_ONEBOT_WS;
    else process.env.QX_ONEBOT_WS = previousWs;
    rmSync(scratch, { recursive: true, force: true });
  });
  const deployed = await deployManagedLife(hostDir, fileURLToPath(new URL('../', import.meta.url)), 'qq-lifecycle');
  await deployed.commit();
  const { mountQQConsole } = await import(pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'qq-native.ts')).href);
  writeFileSync(join(root, 'qx-qq-settings.json'), JSON.stringify({
    version: 1, enabled: true, paused: false, source: 'manual',
    url: 'ws://127.0.0.1:1', account: '10001', accessToken: 'test-token-123456',
    owner: null, groups: [{ id: '10002', mode: 'listen' }], mode: 'observe', calls: null,
    updatedAt: 1,
  }));
  const routes = new Map();
  const disposers = [];
  const ctx = {
    signal: new AbortController().signal,
    logger: { warn() {} },
    effect(fn) { const dispose = fn(); disposers.push(dispose); return dispose; },
    web: {
      page() {},
      api(path, handler) { routes.set(path, handler); },
    },
    sessions: { async current() { return 'web_' + 'a'.repeat(32); }, async currentPersona() { return 'qx'; } },
    models: { list() { return []; }, connection() { throw Error('unused'); } },
  };
  mountQQConsole(ctx, root, {});
  assert.equal(typeof disposers[0], 'function');
  await disposers[0]();
  const res = rpcResponse();
  await routes.get('/plugins/qx-life/qq')(rpcRequest({ action: 'read', session: 'web_' + 'a'.repeat(32), connection: null }), res, {
    signal: new AbortController().signal,
  });
  assert.equal(res.status, 200, 'a disposed console must read as disconnected, not as a live connection');
  assert.equal(res.body.connection, null, 'no QQ connection may outlive the plugin that started its restore');
  assert.equal(JSON.parse(readFileSync(join(root, 'qx-qq-settings.json'), 'utf8')).enabled, true,
    'graceful shutdown must keep the saved enabled intent');
});

test('QQ stop reports a failed settings write instead of claiming the disabled intent was saved', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'qx-qq-persist-'));
  const root = join(scratch, 'data');
  const hostDir = join(scratch, 'host');
  mkdirSync(root, { recursive: true });
  mkdirSync(hostDir, { recursive: true });
  const previousWs = process.env.QX_ONEBOT_WS;
  process.env.QX_ONEBOT_WS = createRequire(join(hostRoot, 'package.json')).resolve('ws');
  t.after(() => {
    if (previousWs === undefined) delete process.env.QX_ONEBOT_WS;
    else process.env.QX_ONEBOT_WS = previousWs;
    rmSync(scratch, { recursive: true, force: true });
  });
  const deployed = await deployManagedLife(hostDir, fileURLToPath(new URL('../', import.meta.url)), 'qq-persist');
  await deployed.commit();
  const { mountQQConsole } = await import(pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'qq-native.ts')).href);
  const settings = join(root, 'qx-qq-settings.json');
  writeFileSync(settings, JSON.stringify({
    version: 1, enabled: true, paused: false, source: 'manual',
    url: 'ws://127.0.0.1:1', account: '10001', accessToken: 'test-token-123456',
    owner: null, groups: [{ id: '10002', mode: 'listen' }], mode: 'observe', calls: null,
    updatedAt: 1,
  }));
  const routes = new Map();
  const ctx = {
    signal: new AbortController().signal,
    logger: { warn() {} },
    effect(fn) { return fn(); },
    web: { page() {}, api(path, handler) { routes.set(path, handler); } },
    sessions: { async current() { return 'web_' + 'a'.repeat(32); }, async currentPersona() { return 'qx'; } },
    models: { list() { return []; }, connection() { throw Error('unused'); } },
  };
  mountQQConsole(ctx, root, {});
  const route = routes.get('/plugins/qx-life/qq');
  const session = 'web_' + 'a'.repeat(32);
  const read = rpcResponse();
  await route(rpcRequest({ action: 'locate', session }), read, { signal: new AbortController().signal });
  assert.equal(read.status, 200);
  assert.equal(typeof read.body.connection, 'string');
  rmSync(settings);
  mkdirSync(settings);
  const stopped = rpcResponse();
  await route(rpcRequest({ action: 'stop', session, connection: read.body.connection }), stopped, {
    signal: new AbortController().signal,
  });
  assert.equal(stopped.status, 400, 'a failed save must not be reported as a completed stop');
  assert.match(stopped.body.error, /设置存储/u);
});
