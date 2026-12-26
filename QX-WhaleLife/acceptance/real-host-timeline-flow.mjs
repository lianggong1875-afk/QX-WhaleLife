/** 真实配对宿主 + 合成回环模型端到端验收：验证 qx_life_timeline 上线工具表、普通闲聊零全量注入、自主查最早记录/读信原文/标记重要/补记经历及重启后持久一致。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openAssetVault } from '../assets/vault.mjs';
import { openNotebook } from '../assets/notebook.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const upstreamRaw = process.argv[2] ?? process.env.WHALELIFE_ROOT;
assert.ok(isAbsolute(upstreamRaw ?? ''), 'Usage: node acceptance/real-host-timeline-flow.mjs <abs-whalelife-root>');
const upstream = await realpath(upstreamRaw);
const { WebSocket } = createRequire(join(upstream, 'package.json'))('ws');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));

const sse = (delta, finish_reason = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const answerFrame = (content) => sse({ content }) + sse({}, 'stop') + 'data: [DONE]\n\n';
const toolFrame = (name, args) =>
  sse({
    tool_calls: [{ index: 0, id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  }) + sse({}, 'tool_calls') + 'data: [DONE]\n\n';

const wireLog = [];
let letterEventId = null;
let addedEventId = null;

function parseToolResult(content) {
  const parsed = JSON.parse(content);
  return parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : parsed;
}

const providerServer = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'fixture-timeline', object: 'model' }] }));
    return;
  }
  let raw = '';
  for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  const messages = body.messages ?? [];
  const tools = (body.tools ?? []).map((t) => t.function?.name);
  const latest = messages.at(-1);
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');

  wireLog.push({ lastUser, latestRole: latest?.role, tools, systemLen: systemText.length, systemText });
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });

  if (lastUser === '今晚风很轻。') {
    res.end(answerFrame('嗯，晚风吹过来很舒服。'));
    return;
  }

  if (lastUser === '千星，你最早的记录是什么时候？顺便打开写给未来自己的信看看里面写了什么。') {
    if (latest?.role === 'user') {
      res.end(toolFrame('qx_life_timeline', { action: 'list', sort: 'asc', limit: 5 }));
      return;
    }
    const toolOut = parseToolResult(latest.content);
    if (!letterEventId && toolOut.条目) {
      const letter = toolOut.条目.find((x) => x.分类 === '信件');
      letterEventId = letter?.id ?? null;
      assert.ok(letterEventId, 'Expected letter event in earliest timeline');
      res.end(toolFrame('qx_life_timeline', { action: 'read', id: letterEventId }));
      return;
    }
    assert.ok(String(toolOut.原文内容).includes('窗台的蓝铃花'), 'Expected real letter body, got: ' + JSON.stringify(toolOut));
    res.end(answerFrame('我查了时间线，最早的记录是 2026-12-01 的日记；2026-12-03 写给未来自己的信也在，里面提到窗台的蓝铃花。'));
    return;
  }

  if (lastUser === '把那株番茄今天发芽的事记到你的时间线里，并标成重要。') {
    if (latest?.role === 'user') {
      res.end(toolFrame('qx_life_timeline', {
        action: 'add',
        title: '小番茄发芽',
        text: '小屋菜圃里的小番茄今天冒出了两片嫩芽。',
        occurredAt: '2026-12-26',
        world: 'virtual',
        subject: 'persona',
        importance: 'important',
        pinned: true,
        note: '第一株自己种出来的芽',
      }));
      return;
    }
    const toolOut = parseToolResult(latest.content);
    addedEventId = toolOut.事件?.id ?? null;
    assert.ok(addedEventId, 'Expected added event id');
    res.end(answerFrame('记好啦，已经把小番茄发芽的事写进时间线并收藏为重要时刻。'));
    return;
  }

  if (lastUser === '重启后帮我看看那株番茄后来怎么样了。') {
    if (latest?.role === 'user') {
      res.end(toolFrame('qx_life_timeline', { action: 'search', query: '番茄' }));
      return;
    }
    const toolOut = parseToolResult(latest.content);
    assert.ok(toolOut.条目?.some((e) => e.id === addedEventId), 'Expected persisted tomato event after restart');
    res.end(answerFrame('还在呢，时间线里记着 2026-12-26 小番茄冒出了两片嫩芽。'));
    return;
  }

  res.end(answerFrame('收到。'));
});

await new Promise((r) => providerServer.listen(0, '127.0.0.1', r));
const providerPort = providerServer.address().port;

const workDir = await mkdtemp(join(tmpdir(), 'qx-tl-host-'));
const dataDir = join(workDir, 'data');

async function bootHost() {
  await mkdir(dataDir, { recursive: true });
  const child = spawn(
    process.execPath,
    [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', dataDir],
    { cwd: project, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NO_PROXY: '127.0.0.1,localhost' } },
  );
  let tail = '';
  child.stderr.setEncoding('utf8').on('data', (c) => { tail = (tail + c).slice(-2000); });
  const exited = once(child, 'exit');
  const info = await new Promise((resolve, reject) => {
    let buf = '';
    let done = false;
    const timer = setTimeout(() => reject(Error('host timeout: ' + tail)), 30_000);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trimEnd();
        buf = buf.slice(idx + 1);
        if (!done && line.startsWith('QX-NATIVE-READY ')) {
          done = true;
          clearTimeout(timer);
          resolve(JSON.parse(line.slice(16)));
        }
      }
    });
    exited.then(() => { if (!done) { clearTimeout(timer); reject(Error('host exit: ' + tail)); } });
  });
  const login = await fetch(info.url + '/api/login', {
    method: 'POST',
    headers: { Origin: info.url, 'Content-Type': 'application/json' },
    body: '{"password":""}',
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  return {
    url: info.url,
    cookie,
    async stop() {
      if (child.exitCode === null) child.stdin.end('stop\n');
      await Promise.race([exited, delay(15_000)]);
      if (child.exitCode === null) { child.kill(); await Promise.race([exited, delay(3_000)]); }
    },
  };
}

async function sendTurn(url, cookie, session, text) {
  const ws = new WebSocket(url.replace(/^http:/u, 'ws:') + '/ws/chat', { headers: { Cookie: cookie, Origin: url } });
  await once(ws, 'open');
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    ws.on('message', (raw) => {
      const f = JSON.parse(String(raw));
      if (f.type === 'chunk' && typeof f.text === 'string') chunks.push(f.text);
      else if (f.type === 'done') resolve();
      else if (f.type === 'error') reject(Error(f.message ?? f.error ?? 'ws error'));
    });
    ws.once('close', () => reject(Error('ws closed early')));
  });
  ws.send(JSON.stringify({ text, session, expectedSession: session, persona: 'qx', clientMessageId: 'web_' + randomUUID().replaceAll('-', '') }));
  await done;
  ws.terminate();
  return chunks.join('');
}

try {
  // First boot to initialize native layout, then configure loopback model + seed synthetic assets
  let host = await bootHost();
  await host.stop();

  const cfgPath = join(dataDir, 'host', 'config', 'config.json');
  const cfg = JSON.parse(await readFile(cfgPath, 'utf8'));
  cfg.providers = [{ id: 'p-fix', name: 'Fixture', protocol: 'openai-compatible', base_url: `http://127.0.0.1:${providerPort}/v1`, api_key: 'fixture' }];
  cfg.models = [{ id: 'm-fix', name: 'Fixture', provider: 'p-fix', model: 'fixture-timeline', type: 'chat', enabled: true, context_window: 32768 }];
  cfg.model_bindings = { ...(cfg.model_bindings ?? {}), chat: 'm-fix' };
  cfg.personas = { ...(cfg.personas ?? {}), qx: { ...(cfg.personas?.qx ?? { name: '千星', file: 'memory/personas/qx.md' }), model: 'm-fix' } };
  await writeFile(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

  const vault = openAssetVault(dataDir, 'native-desktop-owner');
  const notebook = openNotebook({ db: vault.db, vault });
  const prev = vault.previewFiles([
    { name: '历史档案/日记/2026-12-01.md', bytes: Buffer.from('# 2026-12-01\n最早的一篇合成日记。', 'utf8') },
    { name: '私人文字/信件/给未来的我.md', bytes: Buffer.from('写于 2026-12-03\n窗台的蓝铃花开了。', 'utf8') },
  ], 'dsh-wire-test');
  vault.confirm(prev.batchId, prev.digest);
  const letter = vault.list().find((x) => x.name.includes('给未来的我'));
  notebook.inherit({ id: letter.id, batchId: letter.batchId, kind: 'letter', confirm: true });
  vault.close();

  host = await bootHost();
  let session;
  try {
    const init = await fetch(host.url + '/plugins/qx-life/private', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: host.cookie },
      body: JSON.stringify({ action: 'read' }),
    }).then((r) => r.json());
    session = init.session;

    // 1. Ordinary chat turn: tool is discoverable, ZERO timeline dump in system prompt
    const r1 = await sendTurn(host.url, host.cookie, session, '今晚风很轻。');
    assert.ok(r1.includes('晚风'));
    const plainWire = wireLog.find((w) => w.lastUser === '今晚风很轻。');
    assert.ok(plainWire.tools.includes('qx_life_timeline'), 'qx_life_timeline must be registered on wire');
    assert.equal(plainWire.systemText.includes('窗台的蓝铃花'), false, 'ordinary chat must NOT inject letter/timeline content');
    assert.equal(plainWire.systemText.includes('最早的一篇合成日记'), false, 'ordinary chat must NOT inject diary content');

    // 2. Earliest record + original letter read
    const r2 = await sendTurn(host.url, host.cookie, session, '千星，你最早的记录是什么时候？顺便打开写给未来自己的信看看里面写了什么。');
    assert.ok(r2.includes('2026-12-01') && r2.includes('窗台的蓝铃花'));

    // 3. Autonomous add + mark important
    const r3 = await sendTurn(host.url, host.cookie, session, '把那株番茄今天发芽的事记到你的时间线里，并标成重要。');
    assert.ok(r3.includes('小番茄发芽'));
  } finally {
    await host.stop();
  }

  // 4. Restart host and verify persistence via autonomous search
  host = await bootHost();
  try {
    const r4 = await sendTurn(host.url, host.cookie, session, '重启后帮我看看那株番茄后来怎么样了。');
    assert.ok(r4.includes('两片嫩芽'));
  } finally {
    await host.stop();
  }

  console.log('REAL_HOST_TIMELINE_FLOW_PASS', JSON.stringify({
    providerRequests: wireLog.length,
    letterEventId,
    addedEventId,
    ordinaryChatSystemLen: wireLog[0].systemLen,
  }));
} finally {
  providerServer.close();
  await rm(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
}
