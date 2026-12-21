/** Opt-in Windows/Edge/WB trial. Only an isolated connection config and synthetic conversation are used. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { withNativeEdge } from './starmap-edge.mjs';
import { startNativeChatHost } from './native-chat-host.mjs';

const [mode, upstream, edge, connectionFile, firstId, secondId, effort, proof] = process.argv.slice(2);
assert.ok(mode === '--live-wb' && process.platform === 'win32',
  'Windows only: --live-wb <host> <Edge.exe> <isolated connection.json> <firstModelId> <secondModelId> <effort> <new evidence directory>');
assert.ok([upstream, edge, connectionFile, proof].every(value => isAbsolute(value ?? '')), 'Use absolute paths');
const project = fileURLToPath(new URL('..', import.meta.url));
const release = JSON.parse(await readFile(join(project, 'desktop-release.json'), 'utf8'));
function head(directory) {
  execFileSync('git', ['-C', directory, 'diff', '--quiet', 'HEAD', '--']);
  return execFileSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}
const product = head(project), candidateHost = head(upstream);
assert.equal(candidateHost, release.whaleLifeCommit, 'Product and candidate host SHA do not match');
const usageFile = process.env.QX_LIVE_USAGE;
assert.ok(usageFile && isAbsolute(usageFile), 'Set QX_LIVE_USAGE to the local WB usage.jsonl; accounting is read only from this run onward');
const usageOffset = (await stat(usageFile)).size;
const connection = JSON.parse(await readFile(connectionFile, 'utf8'));
assert.ok(Object.keys(connection).every(key => key === 'providers' || key === 'models'),
  'Supply a dedicated providers/models-only JSON file, not a daily configuration');
const models = [firstId, secondId].map(id => {
  const model = connection.models?.find(item => item.id === id);
  assert.ok(model?.enabled !== false && model?.type === 'chat' && /^deepseek[-/]/i.test(model?.model),
    'The two explicitly selected entries must be configured DeepSeek chat models');
  return model;
});
assert.notEqual(models[0].model, models[1].model, 'Choose two different wire model IDs');
const providers = [...new Set(models.map(model => model.provider))].map(id => {
  const provider = connection.providers?.find(item => item.id === id);
  assert.ok(provider && provider.enabled !== false && provider.protocol === 'openai-compatible' && !provider.proxy_url);
  const url = new URL(provider.base_url);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.username && !url.password &&
    !url.search && !url.hash && ['http:', 'https:'].includes(url.protocol), 'Only an explicitly selected local WB route is allowed');
  return provider;
});
const title = '青萍' + randomBytes(3).toString('hex');
const questions = [`我刚折了一只纸船，给它起名叫“${title}”。跟我打个招呼吧。`, '刚才那只纸船叫什么名字？只说名字就好。'];
await mkdir(proof);
const stage = await mkdtemp(join(await realpath(dirname(proof)), 'qx-model-check-'));
const data = join(stage, 'app'), diagnostics = join(stage, 'wire');
const report = { product, host: candidateHost, platform: 'Windows', browser: 'Edge', route: 'local WB',
  turns: [], offered: [], requestedEffort: effort, status: 'failed', step: 'prepare' };
let host;
try {
  const hostDir = join(data, 'host');
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  await mkdir(join(hostDir, 'config'), { recursive: true });
  await mkdir(join(hostDir, 'memory', 'personas'), { recursive: true });
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(hostDir, 'memory', 'personas', 'qx.md'), '我是千星，正在同千夏聊天。');
  await writeFile(join(hostDir, 'config', 'config.json'), JSON.stringify({ ...stock,
    web: { ...stock.web, host: '127.0.0.1', port: 0, password: '', lan_enabled: false, open_browser_on_start: false },
    providers, models, model_bindings: { chat: firstId },
    personas: { qx: { name: '千星', file: 'memory/personas/qx.md', model: firstId, permission: 'off' } },
    channels: { web: { persona: 'qx', permission: 'off' } },
    memory: { ...stock.memory, root: 'memory', diary_enabled: false }, diagnostics: { enabled: true, directory: diagnostics },
  }), { mode: 0o600 });
  host = await startNativeChatHost(project, upstream, data);
  const { url, cookie, session } = host;
  const WebSocket = createRequire(join(upstream, 'package.json'))('ws');
  await withNativeEdge({ edge, profile: join(stage, 'edge'), url, cookie, WebSocket, webGL: false }, async ({ cdp, evaluate, expect }) => {
    // Hit the rendered control, not app internals or a synthetic JS change event.
    async function click(selector) {
      const point = await evaluate(`(() => {const e=document.querySelector(${JSON.stringify(selector)});
        if (!e || e.disabled) return null; e.scrollIntoView({block:'nearest'}); const r=e.getBoundingClientRect(),
        x=r.x+r.width/2, y=r.y+r.height/2; return e.contains(document.elementFromPoint(x,y)) ? {x,y}:null;})()`);
      assert.ok(point, 'Visible control not reachable: ' + selector);
      for (const type of ['mousePressed', 'mouseReleased'])
        await cdp('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
    await cdp('Page.navigate', { url: url + '/#chat' });
    const ready = 'document.querySelector("#chat-form")?.onsubmit && !document.querySelector("#send")?.disabled && document.querySelector("#stop")?.hidden';
    await expect(ready);
    for (const [index, prompt] of questions.entries()) {
      if (index === 1) {
        report.step = 'switch model and inspect actual catalog';
        await click('[popovertarget="composer-model"]');
        await click('#composer-model button[data-choice=' + JSON.stringify(secondId) + ']');
        await expect(`document.querySelectorAll('#composer-model [aria-pressed="true"]')[0]?.dataset.choice === ${JSON.stringify(secondId)}`);
        await click('[popovertarget="composer-effort"]');
        await expect('!document.querySelector("#composer-effort [data-efforts]").textContent.includes("正在读取")');
        report.offered = await evaluate('Array.from(document.querySelectorAll("#composer-effort button[data-choice]"), x=>x.dataset.choice).filter(Boolean)');
        if (report.offered.includes(effort))
          await click('#composer-effort button[data-choice=' + JSON.stringify(effort) + ']');
        else await click('[popovertarget="composer-effort"]');
        await expect('!document.querySelector("#composer-effort").matches(":popover-open")');
      }
      report.step = 'conversation turn ' + (index + 1);
      await expect(ready);
      await click('#chat-input');
      await cdp('Input.insertText', { text: prompt });
      await expect(`document.querySelector("#chat-input").value === ${JSON.stringify(prompt)}`);
      await click('#send');
      let answer;
      // Local /models, tool continuations, and a slow live generation are not empty completed replies.
      const deadline = Date.now() + 240000;
      while (Date.now() < deadline) {
        const replies = (await host.history()).filter(row => row.role === 'assistant');
        if (replies.length > index) {
          const visible = await evaluate(`(() => {
            const m = document.querySelectorAll('#messages .message[data-index]:not(.user):not(.error):not([data-streaming]) > .bubble')[${index}];
            if (!m || !m.getClientRects().length) return '';
            const wrapped = m.querySelector('.chat-answer');
            if (wrapped) return wrapped.innerText.trim();
            return Array.from(m.childNodes).filter(n => !n.matches?.('details,button,.protocol-note,[hidden]'))
              .map(n => n.nodeType === Node.TEXT_NODE ? n.textContent : n.innerText).join(' ').trim();
          })()`);
          if (visible && replies[index].text?.trim()) { answer = { visible, row: replies[index] }; break; }
        }
        await delay(250);
      }
      assert.ok(answer, 'No matching completed UI reply and durable assistant entry');
      report.turns.push({ requestedModel: models[index].model, visibleChars: answer.visible.length,
        visibleSha256: createHash('sha256').update(answer.visible).digest('hex'),
        persistedChars: answer.row.text.length, historyAnswerMatches: answer.row.text.includes(title),
        visibleAnswerMatches: answer.visible.includes(title), reportedModel: answer.row.qx_dialogue_model?.reported ?? null });
      await writeFile(join(proof, 'model-turn-' + (index + 1) + '.png'),
        Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
  });
  await host.stop(); host = null;
  report.step = 'match real transport and persisted replies';
  const events = [];
  for (const file of await readdir(diagnostics)) if (file.endsWith('.jsonl'))
    for (const line of (await readFile(join(diagnostics, file), 'utf8')).trim().split('\n')) if (line) events.push(JSON.parse(line));
  // A local HTTP success alone cannot distinguish a real WB generation from a replay.
  const usageLog = await open(usageFile, 'r');
  let usage;
  try {
    const tail = Buffer.alloc(Math.max(0, (await usageLog.stat()).size - usageOffset));
    let read = 0;
    while (read < tail.length) {
      const { bytesRead } = await usageLog.read(tail, read, tail.length - read, usageOffset + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    usage = tail.subarray(0, read).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  } finally { await usageLog.close(); }
  const eventTime = row => typeof row.at === 'number' ? row.at * (row.at < 1e12 ? 1000 : 1) : Date.parse(row.iso);
  const starts = events.filter(event => event.kind === 'request.start' && event.data?.url?.endsWith('/chat/completions'));
  report.completionAttempts = starts.length;
  for (const [index, turn] of report.turns.entries()) {
    const start = starts.find(event => event.session_id === session &&
      event.data.body?.model === turn.requestedModel &&
      event.data.body.messages?.some(message => message.role === 'user' && message.content?.includes?.(questions[index])));
    assert.ok(start, 'No matching serialized chat request');
    const end = events.find(event => event.kind === 'request.end' && event.request_id === start.request_id);
    assert.ok(end?.data?.transport_started && end.data.response_received && end.data.http_status === 200, 'No matching upstream success');
    turn.sentEffort = start.data.body.reasoning_effort ?? null;
    const measured = end.data.usage;
    assert.ok(Number.isInteger(measured?.prompt_tokens) && Number.isInteger(measured?.completion_tokens),
      'No comparable usage counters in the real response');
    const matched = usage.filter(row => row.kind === 'chat' && row.outcome === 'completed' &&
      (row.requested_model === turn.requestedModel || row.model === turn.requestedModel) &&
      eventTime(row) >= Date.parse(end.data.transport_started_at) - 1500 && eventTime(row) <= Date.parse(end.ts) + 1500 &&
      row.n_msgs === start.data.body.messages.length && row.prompt_tokens === measured.prompt_tokens &&
      row.completion_tokens === measured.completion_tokens);
    assert.equal(matched.length, 1, 'Cannot uniquely match this response to the independent WB usage record');
    turn.wb = { model: matched[0].model, promptTokens: measured.prompt_tokens, completionTokens: measured.completion_tokens };
  }
  assert.ok(report.turns[1].historyAnswerMatches && report.turns[1].visibleAnswerMatches, 'The second model did not recall the synthetic name');
  assert.ok(report.offered.includes(effort), 'WB did not declare this reasoning level; model switching was tested, requested effort was not');
  assert.equal(report.turns[1].sentEffort, effort, 'Requested effort did not reach the effective transport');
  report.status = 'passed'; report.step = 'finished';
} finally {
  try { await host?.stop(); } finally {
    try { await writeFile(join(proof, 'result.json'), JSON.stringify(report, null, 2) + '\n'); }
    finally { await rm(stage, { recursive: true, force: true }); }
  }
}
console.log(JSON.stringify(report, null, 2));
