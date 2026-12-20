/** 校验千星主控 Agent 口头授权工具、技能导入安全边界与遗留约定时间匹配边界。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openSkillLibrary } from '../native-life/agent-skills.mjs';
import { extractReadableHtml, parseBingResults, parseDdgResults, registerAgentTools } from '../native-life/agent-tools.mjs';
import { syncCancelledCommitments } from '../native-life/chat-appointments.mjs';
import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';
import { importSkillsFromDir } from '../tools/import-skills.mjs';
import { openMemory } from '../migration/index.mjs';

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

test('import-skills: refuses silent truncation (>24k) and preserves existing skills unless overwrite=true', (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'qx-import-skills-'));
  const src = join(root, 'src');
  const data = join(root, 'data');
  mkdirSync(src);
  mkdirSync(data);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  writeFileSync(join(src, '01-normal.md'), '# 正常技能\n> 触发条件\n正文内容完整保留。\n', 'utf8');
  writeFileSync(join(src, '02-oversize.md'), '# 超长手册\n' + '超'.repeat(25_000), 'utf8');

  const first = importSkillsFromDir({ sourceDir: src, dataRoot: data });
  assert.equal(first.imported, 1);
  assert.equal(first.skipped.length, 1);
  assert.equal(first.skipped[0].reason, 'too-large');
  assert.equal(first.skipped[0].name, '02-oversize.md');

  const lib = openSkillLibrary(data);
  assert.equal(lib.read('02-oversize'), null, 'oversize file must not be truncated and saved');
  lib.save({ id: '01-normal', title: '手工修改版', trigger: '自定义', content: '主人手工编辑的内容。' });

  const second = importSkillsFromDir({ sourceDir: src, dataRoot: data });
  assert.equal(second.imported, 0);
  assert.ok(second.skipped.some(item => item.name === '01-normal.md' && item.reason === 'already-exists'));
  assert.match(lib.read('01-normal').content, /主人手工编辑的内容/);

  const edited = lib.save({ title: '排错笔记', content: '已有的人工编辑。' });
  writeFileSync(join(src, '💡.md'), '# 排错笔记\n导入旧版。', 'utf8');
  const symbolic = importSkillsFromDir({ sourceDir: src, dataRoot: data });
  assert.equal(symbolic.imported, 0);
  assert.ok(symbolic.skipped.some(item => item.name === '💡.md' && item.reason === 'already-exists'));
  assert.equal(lib.read(edited.id).content, '已有的人工编辑。');

  const forced = importSkillsFromDir({ sourceDir: src, dataRoot: data, overwrite: true });
  assert.equal(forced.imported, 2);
  assert.match(lib.read(edited.id).content, /导入旧版/);
  assert.match(lib.read('01-normal').content, /正文内容完整保留/);
});

test('chat-appointments: legacy fallback cancel never cancels a different date or time even if title is unique', () => {
  const dec19 = Date.parse('2026-12-19T02:00:00Z'); // 2026-12-19 10:00 +08:00
  const dec20_15 = Date.parse('2026-12-20T07:00:00Z'); // 2026-12-20 15:00 +08:00
  const dec20_18 = Date.parse('2026-12-20T10:00:00Z'); // 2026-12-20 18:00 +08:00
  const dec21_15 = Date.parse('2026-12-21T07:00:00Z'); // 2026-12-21 15:00 +08:00
  const makeWorld = (dueAt) => {
    const cancelled = [];
    return {
      cancelled,
      snapshot: () => ({
        activities: [{ id: 'a1', title: '去图书馆', kind: 'appointment', source: 'owner', state: 'scheduled', dueAt, rev: 1 }],
      }),
      cancel: (id) => { cancelled.push(id); return { id, status: 'cancelled' }; },
    };
  };
  const cancelArgs = { operations: [{ action: 'cancel', target: 0 }] };
  const target = [{ kind: 'commitment', text: '明天下午三点去图书馆', observedAt: dec19 }];

  // Wrong day (Dec 21 vs target Dec 20) -> must NOT cancel
  const wWrongDay = makeWorld(dec21_15);
  assert.equal(syncCancelledCommitments(wWrongDay, { id: 's1', at: dec19 }, target, cancelArgs).synced, 0);
  assert.deepEqual(wWrongDay.cancelled, []);

  // Same day, wrong time (Dec 20 18:00 vs target Dec 20 15:00) -> must NOT cancel
  const wWrongTime = makeWorld(dec20_18);
  assert.equal(syncCancelledCommitments(wWrongTime, { id: 's2', at: dec19 }, target, cancelArgs).synced, 0);
  assert.deepEqual(wWrongTime.cancelled, []);

  // Exact same day & time (Dec 20 15:00) -> cancels cleanly
  const wMatch = makeWorld(dec20_15);
  assert.equal(syncCancelledCommitments(wMatch, { id: 's3', at: dec19 }, target, cancelArgs).synced, 1);
  assert.deepEqual(wMatch.cancelled, ['a1']);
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

test('disabling chat web lookup aborts the active search without starting its fallback', async t => {
  const host = process.env.WHALELIFE_ROOT;
  if (!host) return t.skip('set WHALELIFE_ROOT to the paired host');
  const { Tools } = await import(pathToFileURL(join(host, 'core', 'tools.ts')).href);
  const tools = new Tools({ info() {}, warn() {}, error() {} });
  const session = { id: 'web_' + 'a'.repeat(32), channel: 'web', account: 'local',
    personaId: 'qx', origin: { channel: 'web' }, permission: 'full' };
  const register = registerAgentTools({ctx:{tools}, trusted:async()=>session.id, webSession:id=>id===session.id});
  const unregister = register();
  const started = Promise.withResolvers();
  const transport = t.mock.method(globalThis, 'fetch', async (_url, {signal}) => {
    signal.throwIfAborted();
    started.resolve();
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
  });
  const call = tools.call('qx_web_lookup', {action:'search',query:'synthetic test'}, session, 'cancel-web-lookup');
  await started.promise;
  unregister();
  const result = await call;
  assert.equal(result.result.状态,'未执行');
  assert.equal(transport.mock.callCount(),1);
  assert.ok(!tools.list().some(item=>item.function.name==='qx_web_lookup'));
  assert.ok(tools.list().some(item=>item.function.name==='qx_skill'));
});

test('deployed plugin enforces verified owner quote on qx_review_candidates(approve/reject) and qx_dsh_handoff(submit)', async (t) => {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), 'qx-agent-plugin-'));
  const host = join(temp, 'host');
  mkdirSync(host);
  const controller = new AbortController();
  const cleanup = [];
  const tools = new Map();
  let contextProvider = null;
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
    sessions: {
      current: async () => sid,
      currentPersona: async () => 'qx',
      list: async () => [],
      registerContextProvider(fn) { contextProvider = fn; },
    },
    models: { list: () => [] },
    memory: { readFacts: async () => [], localFacts: async () => ({ text: '', current: true, binding: 'b1' }), registerMeaning: () => () => {} },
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

  // Seed one candidate memory record directly so we can test casual-chat refusal vs quote-backed approval.
  const mem = openMemory(temp, 'native-desktop-owner');
  let candId;
  try {
    const added = mem.write({
      id: 'cand-cocoa-1',
      kind: 'preference',
      status: 'candidate',
      text: '测试候选偏好：喜欢雨夜喝热可可',
      source: 'import',
    });
    candId = added.id;
  } finally {
    mem.close();
  }

  const session = {
    id: sid, channel: 'web', account: 'local', personaId: 'qx',
    origin: { channel: 'web' }, signal: controller.signal,
  };

  // Start a casual turn without authorization
  await contextProvider({
    sessionId: sid, channel: 'web', account: 'local', personaId: 'qx',
    origin: { channel: 'web' }, text: '今天天气真不错，随便聊聊。', qxMessageId: 'msg-casual', signal: controller.signal,
  }, async () => null);

  // 1. qx_skill roundtrip
  const saved = await tools.get('qx_skill').run({
    action: 'save', title: '排错技能', trigger: '遇到接口超时', content: '先查代理再抓日志。',
  }, session);
  assert.equal(saved.receipt.created, true);
  assert.equal((await tools.get('qx_skill').run({ action: 'list' }, session)).receipt.count, 1);

  // 2. qx_review_candidates: list allowed; approve without/fabricated quote rejected on casual turn
  const cands = await tools.get('qx_review_candidates').run({ action: 'list' }, session);
  assert.equal(cands.receipt.count, 1);
  const noQuoteApprove = await tools.get('qx_review_candidates').run({ action: 'approve', ids: [candId] }, session);
  assert.equal(noQuoteApprove.receipt.status, 'missing-quote');
  const fakeQuoteApprove = await tools.get('qx_review_candidates').run({
    action: 'approve', ids: [candId], quote: '帮我全部转正',
  }, session);
  assert.equal(fakeQuoteApprove.receipt.status, 'missing-quote');

  // 3. qx_dsh_handoff: prepare allowed without quote; submit rejected without/fabricated quote
  const draft = await tools.get('qx_dsh_handoff').run({
    action: 'prepare', title: '桌面文档整理', summary: '仅草稿',
  }, session);
  assert.equal(draft.receipt.status, 'draft');
  assert.equal(existsSync(join(host, 'qx-task-exchange-v07.sqlite')), false);
  const noQuoteSubmit = await tools.get('qx_dsh_handoff').run({
    action: 'submit', title: '桌面文档整理', summary: '未经授权的直派',
  }, session);
  assert.equal(noQuoteSubmit.receipt.status, 'missing-quote');
  assert.equal(existsSync(join(host, 'qx-task-exchange-v07.sqlite')), false, 'rejected submit must not create SQLite');

  // 4. Switch to an explicitly authorized owner turn -> quote-backed approve & submit succeed
  await contextProvider({
    sessionId: sid, channel: 'web', account: 'local', personaId: 'qx',
    origin: { channel: 'web' },
    text: '把那条热可可候选转正吧，同时直接派单给 DSH 整理桌面文档。',
    qxMessageId: 'msg-auth',
    signal: controller.signal,
  }, async () => null);

  const okApprove = await tools.get('qx_review_candidates').run({
    action: 'approve', ids: [candId], quote: '把那条热可可候选转正吧',
  }, session);
  assert.equal(okApprove.receipt.succeeded, 1);

  const submitted = await tools.get('qx_dsh_handoff').run({
    action: 'submit',
    title: '桌面文档整理',
    summary: '1. 列出最近文档\n2. 核对失效快捷方式',
    quote: '直接派单给 DSH 整理桌面文档',
  }, session);
  assert.equal(submitted.receipt.status, 'queued');
  assert.equal(submitted.receipt.runnerAttached, false);
  assert.match(submitted.content.状态, /等待 DSH 执行端挂载/);
  assert.equal(existsSync(join(host, 'qx-task-exchange-v07.sqlite')), true);
  const status = await tools.get('qx_dsh_handoff').run({ action: 'status', id: submitted.receipt.id }, session);
  assert.equal(status.content.status, 'queued');

  // 5. qx_web_lookup blocks SSRF loopback & private IP
  const blocked = await tools.get('qx_web_lookup').run({ action: 'fetch_url', url: 'http://127.0.0.1:8788/v1/models' }, session);
  assert.equal(blocked.receipt.status, 'blocked-host');
});
