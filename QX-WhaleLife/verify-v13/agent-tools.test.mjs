/** 校验千星主控 Agent 口头授权工具：自主技能进化、候选记忆审核、公开联网安全边界与 DSH 直派。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openSkillLibrary } from '../native-life/agent-skills.mjs';
import { extractReadableHtml, parseBingResults, parseDdgResults } from '../native-life/agent-tools.mjs';
import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';

test('agent-skills: save, list, read, evolve, retire, and secret guard work cleanly without SQLite', (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'qx-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lib = openSkillLibrary(root);
  assert.deepEqual(lib.list(), []);
  assert.equal(existsSync(lib.dir), false, 'directory is created lazily on first save');

  const created = lib.save({
    title: '视频拆解复刻手册',
    trigger: '需要拆解动画分镜或写复刻提示词时',
    content: '# 步骤\n1. 先抽关键帧\n2. 核对色彩脚本',
    tags: ['动画', '制作'],
  });
  assert.equal(created.created, true);
  assert.equal(lib.list().length, 1);
  assert.equal(lib.list('动画').length, 1);

  const readBack = lib.read(created.id);
  assert.equal(readBack.title, '视频拆解复刻手册');
  assert.match(readBack.content, /核对色彩脚本/);

  const evolved = lib.save({
    id: created.id,
    title: '视频拆解复刻手册',
    trigger: '拆解动画或混剪片子时',
    content: '# 步骤\n1. 先抽关键帧\n2. 核对色彩脚本\n3. 补充音效轨',
  });
  assert.equal(evolved.created, false);
  assert.match(lib.read(created.id).content, /补充音效轨/);

  assert.throws(() => lib.save({
    title: '泄漏测试',
    content: 'api_key: sk-1234567890abcdef',
  }), /skill-contains-secret/);

  const retired = lib.retire(created.id);
  assert.equal(retired.retired, true);
  assert.equal(lib.list().length, 0);
});

test('agent-tools: HTML extraction and search result parsers stay bounded and clean', () => {
  const extracted = extractReadableHtml(
    '<html><head><title>测试页面</title><style>body{}</style></head><body><script>evil()</script><p>你好 &amp; 世界</p></body></html>',
  );
  assert.equal(extracted.title, '测试页面');
  assert.equal(extracted.text, '你好 & 世界');

  const bing = parseBingResults(
    '<li class="b_algo"><h2><a href="https://example.com/a?x=1&amp;y=2">示例标题</a></h2><p>摘要内容</p></li>',
  );
  assert.deepEqual(bing, [{ title: '示例标题', url: 'https://example.com/a?x=1&y=2', snippet: '摘要内容' }]);

  const ddg = parseDdgResults(
    '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fdoc">文档标题</a>',
  );
  assert.deepEqual(ddg, [{ title: '文档标题', url: 'https://example.org/doc', snippet: '' }]);
});

test('deployed plugin registers qx_skill, qx_review_candidates, qx_web_lookup, and always-on qx_dsh_handoff', async (t) => {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), 'qx-agent-plugin-'));
  const host = join(temp, 'host');
  mkdirSync(host);
  const controller = new AbortController();
  const cleanup = [];
  const tools = new Map();
  t.after(async () => {
    controller.abort();
    await Promise.allSettled(cleanup.map(fn => Promise.resolve().then(fn)));
    rmSync(temp, { recursive: true, force: true });
  });

  const project = fileURLToPath(new URL('../', import.meta.url));
  await (await deployManagedLife(host, project, 'agent-tools-test')).commit();
  const { apply } = await import(pathToFileURL(join(host, 'plugins/qx-life/index.ts')).href);
  const sid = 'web_' + 'a'.repeat(32);
  const ctx = {
    signal: controller.signal,
    sessions: { current: async () => sid, currentPersona: async () => 'qx', list: async () => [], registerContextProvider() {} },
    models: { list: () => [] },
    memory: { readFacts: async () => [], localFacts: async () => ({ text: '' }), registerMeaning: () => () => {} },
    tools: {
      registerTransient(def) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
    },
    on() {},
    effect: fn => cleanup.push(fn()),
    web: { page() {}, api() {} },
  };
  apply(ctx);

  for (const name of ['qx_skill', 'qx_review_candidates', 'qx_web_lookup', 'qx_dsh_handoff']) {
    assert.ok(tools.has(name), `expected tool ${name} to be registered`);
  }

  const session = {
    id: sid, channel: 'web', account: 'local', personaId: 'qx',
    origin: { channel: 'web' }, signal: controller.signal,
  };

  // 1. qx_skill roundtrip
  const saved = await tools.get('qx_skill').run({
    action: 'save', title: '排错技能', trigger: '遇到接口超时', content: '先查代理再抓日志。',
  }, session);
  assert.equal(saved.receipt.created, true);
  const listed = await tools.get('qx_skill').run({ action: 'list' }, session);
  assert.equal(listed.receipt.count, 1);

  // 2. qx_review_candidates list works cleanly on empty store
  const cands = await tools.get('qx_review_candidates').run({ action: 'list' }, session);
  assert.equal(cands.receipt.count, 0);

  // 3. qx_web_lookup blocks SSRF loopback & private IP
  const blocked = await tools.get('qx_web_lookup').run({ action: 'fetch_url', url: 'http://127.0.0.1:8788/v1/models' }, session);
  assert.equal(blocked.receipt.status, 'blocked-host');

  // 4. qx_dsh_handoff submit works without manual startRunner and creates task lazily
  assert.equal(existsSync(join(host, 'qx-task-exchange-v07.sqlite')), false);
  const submitted = await tools.get('qx_dsh_handoff').run({
    action: 'submit',
    title: '桌面文档整理',
    summary: '1. 列出最近文档\n2. 核对失效快捷方式',
  }, session);
  assert.equal(submitted.receipt.status, 'queued');
  assert.equal(existsSync(join(host, 'qx-task-exchange-v07.sqlite')), true);
  const status = await tools.get('qx_dsh_handoff').run({ action: 'status', id: submitted.receipt.id }, session);
  assert.equal(status.content.status, 'queued');
});
