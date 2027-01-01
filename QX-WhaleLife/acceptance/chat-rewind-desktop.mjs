// Windows desktop + pinned native provider transport, with only a loopback model fixture.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';

const [upstream, desktop, previous] = process.argv.slice(2);
const project = fileURLToPath(new URL('..', import.meta.url));
assert.equal(process.platform, 'win32');
assert.ok(isAbsolute(upstream ?? '') && isAbsolute(desktop ?? '') && (!previous || isAbsolute(previous)));
const base = await realpath(tmpdir()), stage = await mkdtemp(join(base, 'qx-rewind-desktop-'));
const data = join(stage, 'data'), host = join(data, 'host'), hostConfig = join(host, 'config'), profile = join(stage, 'webview');
const desktopConfig = join(stage, 'install.json'), runner = join(stage, 'start.mjs'), ready = join(stage, 'ready.json');
const system = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(path|systemroot|windir|pathext|comspec|localappdata|appdata|programfiles(?:\(x86\))?)$/iu.test(name)));
const proof = process.env.QX_REWIND_SCREENSHOT;
assert.ok(!proof || isAbsolute(proof));
const env = {...system, HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage, ...(proof && {QX_REWIND_SCREENSHOT: proof}),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--force-renderer-accessibility'};
const shell = join(system.SystemRoot ?? system.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ps = x => "'"+x.replaceAll("'", "''")+"'";
const requests = [];
let child, exited, url, cookie, session, phase = 'startup', gate;
const model = createServer(async(req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    let raw = ''; for await(const piece of req)raw += piece;
    const message = JSON.parse(raw);
    requests.push(message.messages);
    if (gate && message.messages.at(-1)?.content.includes('阻塞验收原句'))await gate.promise;
    const payload = {choices: [{index: 0, delta: {content: '隔离合成答复 '+requests.length}, finish_reason: 'stop'}]};
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    res.end('data: '+JSON.stringify(payload)+'\n\ndata: [DONE]\n\n');
  } catch {res.writeHead(400).end();}
});
async function until(read, label) {
  for (let i = 0; i<180; i++) {try {const x = await read(); if (x)return x;} catch {}await delay(150);}
  throw Error('Did not observe '+label);
}
async function open() {
  child = spawn(desktop, ['--config', desktopConfig], {env, stdio: 'ignore'});
  exited = once(child, 'exit'); void exited.catch(() => {});
  ({url} = await until(async() => JSON.parse(await readFile(ready, 'utf8')), 'isolated WhaleLife ready endpoint'));
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  ({id: session} = await get('/api/session/current'));
  assert.match(session, /^web_[a-f0-9]{32}$/u);
}
async function close() {
  if (child && child.exitCode === null) {
    const stop = spawn(desktop, ['--request-stop', '--config', desktopConfig], {stdio: 'ignore', windowsHide: true});
    await Promise.race([once(stop, 'exit'), delay(16000, undefined, {ref: false})]).catch(() => {});
    if (child.exitCode === null)child.kill();
    await exited.catch(() => {});
  }
  await rm(ready, {force: true});
}
function drive(label, lines) {
  phase = label;
  const script = [
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes',
    '$name=[System.Windows.Automation.AutomationElement]::NameProperty',
    '$children=[System.Windows.Automation.TreeScope]::Children',
    '$nodes=[System.Windows.Automation.TreeScope]::Descendants',
    '$root=[System.Windows.Automation.AutomationElement]::RootElement',
    '$processCondition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,'+child.pid+')',
    '$window=$null; for($i=0;$i -lt 140 -and !$window;$i++){$window=$root.FindFirst($children,$processCondition);if(!$window){Start-Sleep -Milliseconds 120}}',
    "if(!$window){throw 'isolated desktop window unavailable'}",
    'function Find-Control([string]$title,[int]$index=0){',
    '  $condition=[System.Windows.Automation.PropertyCondition]::new($name,$title)',
    '  for($i=0;$i -lt 140;$i++){$matches=$window.FindAll($nodes,$condition);if($matches.Count -gt $index -and $matches[$index].Current.IsEnabled){return $matches[$index]};Start-Sleep -Milliseconds 120}',
    "  throw ('actual desktop control unavailable: '+$title+' #'+$index)",
    '}',
    'function Invoke-Button([string]$title,[int]$index=0){((Find-Control $title $index).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)).Invoke()}',
    ...lines,
  ].join('\n');
  return new Promise((resolve, reject) => {
    const act = spawn(shell, ['-NoProfile', '-Command', script], {env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let out = ''; for (const stream of [act.stdout, act.stderr])stream.setEncoding('utf8').on('data', s => out += s);
    act.once('error', reject); act.once('exit', code => code === 0 ? resolve(out.trim()) : reject(Error(label+': '+out)));
  });
}
const get = async path => {
  const r = await fetch(url+path, {headers: {Cookie: cookie}}); assert.equal(r.status, 200);
  return r.json();
};
const page = () => get('/api/session?id='+session+'&limit=40');
const history = () => get('/api/session?id='+session);
const archive = (params = {}) => get('/api/memory/session?'+new URLSearchParams({id: session, ...params}));
const catalog = (search) => get('/api/memory?'+new URLSearchParams({search, limit: '5'}));
const rewind = (id, revision, options = {}) => fetch(url+'/api/session/rewind', {method: 'POST',
  headers: {Origin: url, Cookie: cookie, 'Content-Type': 'application/json', ...options.headers},
  body: JSON.stringify({session, id, revision, confirmed: options.confirmed ?? true})});
const type = text => drive('type-send', ["$edit=Find-Control '聊天消息'",
  '($edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)).SetValue('+ps(text)+')', "Invoke-Button '发送'"]);
const draft = () => drive('inspect-draft', ["$edit=Find-Control '聊天消息'",
  '$edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value']);
const reply = n => until(async() => {const p = await page(); return p.items?.find(x => x.text === '隔离合成答复 '+n) && p;}, 'reply '+n);
const first = '保留原句：青铜小风铃 LxxKeeps92';
const selected = '回退目标：银粉纸鹤 RwwCut37';
const later = '后来对话：海玻璃梳子 SwxTail79';
const replacement = '编辑后发出的新句：碧玉小船 MchNew23';
try {
  model.listen(0, '127.0.0.1'); await once(model, 'listening');
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const config = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    memory: {...stock.memory, history_scope: 'session', root: 'memory', diary_enabled: false}, diagnostics: {enabled: false},
    providers: [{id: 'verify', name: '仅本机合成验证', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+model.address().port+'/v1', api_key: 'fixture'}],
    models: [{id: 'verify', name: '仅本机合成验证', type: 'chat', model: 'verify', provider: 'verify', context_window: 32768, enabled: true}],
    model_bindings: {chat: 'verify'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'verify', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  await mkdir(hostConfig, {recursive: true}); await mkdir(join(host, 'memory', 'personas'), {recursive: true});
  await writeFile(join(hostConfig, 'config.json'), JSON.stringify(config));
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), '我是千星。此隔离环境只使用合成资料。');
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(runner, [
    'import {writeFileSync} from "node:fs";',
    'const real=process.stdout.write.bind(process.stdout);',
    'process.stdout.write=(data,...rest)=>{const line=String(data);if(line.startsWith("QX-NATIVE-READY "))writeFileSync('+
       JSON.stringify(ready)+',JSON.stringify({url:JSON.parse(line.slice(16)).url}));return real(data,...rest)};',
    'await import('+JSON.stringify(pathToFileURL(join(previous ?? project, 'native-runtime', 'start.mjs')).href)+');'
  ].join('\n'));
  await writeFile(desktopConfig, JSON.stringify({node: process.execPath, runner, upstream, data, webView: profile}));
  await open(); const originalSession = session;
  await type(first); await reply(1);
  await type(selected); const before = await reply(2);
  const target = before.items.find(row => row.text === selected);
  if (previous) {
    assert.equal(before.qxHistoryRevision, undefined);
    const buttonCount = await drive('old-Windows-WebView2', [
      "$condition=[System.Windows.Automation.PropertyCondition]::new($name,'回退到这条消息')",
      '$window.FindAll($nodes,$condition).Count',
    ]);
    assert.equal(buttonCount, '0');
    assert.equal((await rewind(target.id, '1:0')).status, 404);
    console.log(JSON.stringify({baseline: true, actualWebView2: true, missingAction: true, missingApi: true}));
  } else {
    assert.match(before.qxHistoryRevision, /^\d+:0$/u);
    assert.equal((await rewind(target.id, before.qxHistoryRevision, {confirmed: false})).status, 400);
    assert.equal((await rewind(target.id, before.qxHistoryRevision, {headers: {Origin: 'https://example.invalid'}})).status, 403);
    gate = Promise.withResolvers();
    await type('阻塞验收原句：临时等待 SwxBusy61');
    await until(() => requests.length === 3, 'in-flight model');
    const held = await page();
    assert.equal((await rewind(target.id, held.qxHistoryRevision)).status, 409);
    gate.resolve(); gate = null; await reply(3);
    await type(later); await reply(4);
    const load = part => import(pathToFileURL(join(upstream, 'core', part+'.ts')).href);
    const [{Memory}, {MemoryEngine}, {diarySourceRevision}, {collectTimes}] = await Promise.all(
      ['memory', 'memory-engine', 'memory-diary-state', 'time'].map(load));
    const recorder = new MemoryEngine(new Memory(join(host, 'memory'), {info() {}, warn() {}, error() {}}));
    const covered = (await recorder.contextRows(session)).filter(row => [target.id, before.items.at(-1).id].includes(row.id));
    assert.equal(covered.length, 2);
    await recorder.commitDiary(session, {version: 1, id: 'verified-native-rewind-diary', session, scope: 'session',
      text: '原生日记提到了待回退对话 QxDiaryCanary349。', source_ids: covered.map(r => r.id),
      source_revision: diarySourceRevision(covered), created_at: new Date().toISOString(),
      time_range: collectTimes(undefined, covered).time_range});
    const context = () => get('/api/session/context?id='+session);
    assert.equal((await context()).diary.count, 1, 'the old native diary was active before rewind');
    const archiveBefore = await archive();
    const words = ['RwwCut37', 'SwxTail79', 'SwxBusy61'];
    for (const search of words) {
      assert.ok((await catalog(search)).sessions.items.some(item => item.id === session), 'the live archive search finds the original before rewind');
      assert.equal((await archive({search})).total, 1);
    }
    const episodes = join(host, 'memory', 'sessions', session, 'episodes');
    const rawContents = async() => Object.fromEntries(await Promise.all((await readdir(episodes))
      .map(async file => [file, await readFile(join(episodes, file), 'utf8')])));
    const rawBefore = await rawContents();
    assert.equal((await rewind(target.id, before.qxHistoryRevision)).status, 409);
    await drive('cancel-rewind', ["Invoke-Button '回退到这条消息' 1", "Invoke-Button '取消'"]);
    assert.ok((await history()).some(x => x.text === later), 'cancelling does not change history');
    const captureWindow = "Start-Sleep -Milliseconds 300\nAdd-Type -AssemblyName System.Drawing\nAdd-Type @\"\nusing System;\nusing System.Runtime.InteropServices;\npublic static class QxWindowProof {\n  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L,T,R,B; }\n  [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);\n  [DllImport(\"user32.dll\")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);\n}\n\"@\n$handle=[IntPtr]$window.Current.NativeWindowHandle\n$rect=[QxWindowProof+Rect]::new()\nif(![QxWindowProof]::GetWindowRect($handle,[ref]$rect)){throw 'cannot get window geometry'}\n$bitmap=[System.Drawing.Bitmap]::new($rect.R-$rect.L,$rect.B-$rect.T)\n$drawing=[System.Drawing.Graphics]::FromImage($bitmap)\n$dc=$drawing.GetHdc()\ntry{if(![QxWindowProof]::PrintWindow($handle,$dc,2)){throw 'cannot capture isolated window'}}\nfinally{$drawing.ReleaseHdc($dc);$drawing.Dispose()}\n$bitmap.Save($env:QX_REWIND_SCREENSHOT,[System.Drawing.Imaging.ImageFormat]::Png)\n$bitmap.Dispose()";
    await drive('inspect-rewind-icon', [
      "$control=Find-Control '回退到这条消息' 1",
      "if(!$control.Current.IsKeyboardFocusable){throw 'rewind control is not keyboard reachable'}",
      ...(proof ? [captureWindow.replace('$env:QX_REWIND_SCREENSHOT', () => ps(proof.replace(/\.png$/iu, '-icon.png')))] : []),
    ]);
    await drive('open-rewind', ["Invoke-Button '回退到这条消息' 1",
      ...(proof ? ["$null=Find-Control '确认回退'\n"+captureWindow] : [])]);
    await drive('accept-rewind', ["Invoke-Button '确认回退'"]);
    await until(async() => {const p = await page(); return p.items?.length === 2 && p.qxHistoryRevision !== before.qxHistoryRevision;}, 'rewind committed');
    assert.equal(await draft(), selected, 'the original target is restored in the real editable textarea');
    assert.deepEqual((await history()).map(x => x.text), [first, '隔离合成答复 1']);
    assert.equal(requests.length, 4, 'rewind never sends a model request');
    assert.deepEqual(await rawContents(), rawBefore, 'rewind must not modify the underlying JSONL bytes');
    for (const search of words) {
      const {sessions} = await catalog(search);
      assert.deepEqual([sessions.total, sessions.items.length], [0, 0], 'catalog cannot find a rewound phrase');
      const result = await archive({search});
      assert.deepEqual([result.total, result.items.length], [0, 0], 'archive content search cannot find a rewound phrase');
    }
    const visible = (await archive()).items;
    assert.ok(archiveBefore.total>visible.length);
    for (let offset = 0; offset <= visible.length; offset++) {
      const one = await archive({offset: String(offset), limit: '1'});
      assert.equal(one.total, visible.length, 'archive totals only count effective rows');
      assert.deepEqual(one.items, visible.slice(offset, offset+1), 'archive pagination uses effective rows');
    }
    assert.ok(visible.some(row => row.text === first));
    assert.ok((await catalog('LxxKeeps92')).sessions.items.some(item => item.id === session), 'retained content is still searchable');
    const diaryStatus = (await context()).diary;
    assert.deepEqual([diaryStatus.count, diaryStatus.invalid], [0, 1], 'rewound source no longer makes a usable native diary');
    await type(replacement); await reply(5);
    const sent = JSON.stringify(requests.at(-1));
    assert.ok(sent.includes(first) && sent.includes(replacement));
    for (const removed of ['RwwCut37', 'SwxTail79', 'SwxBusy61', '隔离合成答复 2', '隔离合成答复 4', 'QxDiaryCanary349'])
      assert.ok(!sent.includes(removed), 'the actual next model request excluded '+removed);
    const originals = Object.values(await rawContents()).join('\n');
    assert.ok(originals.includes(first) && originals.includes(selected) && originals.includes(later), 'original archived records are unchanged');
    await close(); await open(); assert.equal(session, originalSession);
    const reopened = await page();
    assert.deepEqual(reopened.items.map(x => x.text), [first, '隔离合成答复 1', replacement, '隔离合成答复 5']);
    assert.equal((await catalog(words[0])).sessions.total, 0, 'search excludes rewound text after restart');
    assert.equal((await archive({search: words[0]})).total, 0);
    assert.equal((await rewind(target.id, reopened.qxHistoryRevision)).status, 409, 'already rewound source cannot be reapplied');
    const memoryPath = join(data, 'qx-memory.sqlite'), memory = new DatabaseSync(memoryPath);
    try {
      memory.prepare('UPDATE qx_private_options SET auto=1 WHERE id=1').run();
      const remembered = '记住，我平时喜欢合成橘皮果茶 QxMemoryGate';
      await type(remembered); const saved = await reply(6);
      await until(() => memory.prepare("SELECT 1 FROM qx_memories WHERE text LIKE ? AND status='current'").get('%QxMemoryGate%'), 'actual QX memory capture');
      const id = saved.items.find(row => row.text === remembered).id, blocked = await rewind(id, saved.qxHistoryRevision);
      assert.equal(blocked.status, 409);
      assert.match((await blocked.json()).error, /记忆管理/u);
      assert.ok((await history()).some(x => x.id === id));
      const mem = memory.prepare("SELECT id FROM qx_memories WHERE text LIKE ? AND status='current'").get('%QxMemoryGate%');
      const {openArbiter} = await import('../continuity/arbiter.mjs');
      const {QX_OWNER} = await import('../continuity/settings.mjs');
      const authority = openArbiter(data, QX_OWNER);
      try {authority.retire(mem.id, '隔离退休路径检验');} finally {authority.close();}
      const now = Date.now(), day = new Date(now+28800000).toISOString().slice(0, 10);
      memory.prepare("INSERT INTO qx_private_diary VALUES(?,'saved',?,?)").run(day, '合成旧日记，未保存逐条来源。', now);
      const unsure = await rewind(id, saved.qxHistoryRevision);
      assert.equal(unsure.status, 409);
      assert.match((await unsure.json()).error, /旧日记/u);
      assert.ok((await history()).some(x => x.id === id));
    } finally {memory.close();}
    console.log(JSON.stringify({ok: true, actualWindowsWebView2: true, actualAccessibilityActivation: true, history: true, draft: true,
      provider: 'local-fixture-provider', externalProviderCalls: 0, modelCalls: requests.length, nextProviderPayloadClean: true,
      rawArchivePreserved: true, activeArchiveSearchAndPaging: true, reload: true, confirmation: true, staleAndRunningRejected: true, actualSavedMemoryProtected: true, sourceDiaryInvalidated: true, untraceablePrivateDiaryBlocked: true}));
  }
} catch (error) {
  console.error(JSON.stringify({phase, desktopExit: child?.exitCode}));
  throw error;
} finally {
  gate?.resolve(); await close();
  await new Promise(resolve => model.close(resolve));
  const root = await realpath(stage);
  assert.equal(dirname(root), base); assert.match(basename(root), /^qx-rewind-desktop-/u);
  await rm(root, {recursive: true, force: true, maxRetries: 12, retryDelay: 120});
}
