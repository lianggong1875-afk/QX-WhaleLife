// Windows WebView2 desktop acceptance; only a disposable native host and operator preview.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, delimiter, dirname, isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const [upstream, desktop] = process.argv.slice(2), project = fileURLToPath(new URL('..', import.meta.url));
assert.equal(process.platform, 'win32');
assert.ok([upstream, desktop].every(value => isAbsolute(value ?? '')), 'Pass pinned WhaleLife and the built desktop exe');
const tmp = await realpath(tmpdir()), stage = await mkdtemp(join(tmp, 'qx-novel-desktop-'));
const config = join(stage, 'install.json'), reviewed = join(stage, 'preview-receipt.json');
const program = join(stage, 'program'), runtime = join(program, 'native-runtime'), operator = join(program, 'services', 'novel');
const data = join(stage, 'data'), host = join(data, 'host'), profile = join(stage, 'webview');
const wrongPath = join(stage, 'wrong-node-path'), wrongNode = join(wrongPath, 'node.exe');
const runner = join(runtime, 'start.mjs');
const readyJson = join(stage, 'ready.json');
let opened, exited, modelCalls = 0, automationPhase;
const dummy = createServer((_req, res) => {modelCalls++; res.writeHead(418).end('No model should be requested');});
function listen(server) {server.listen(0, '127.0.0.1'); return once(server, 'listening');}
const envSystem = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|PROGRAMFILES(?:\(X86\))?|LOCALAPPDATA|APPDATA)$/iu.test(k)));
const psLiteral = x => "'"+x.replaceAll("'", "''")+"'";
async function until(read, description) {
  for (let i = 0; i<200; i++) {try {const v = await read(); if (v)return v;} catch {}await delay(150);}
  throw Error('Did not observe '+description);
}
try {
  await listen(dummy);
  const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));
  const configuration = {...stock, web: {...stock.web, host: '127.0.0.1', port: 0, lan_enabled: false, open_browser_on_start: false},
    diagnostics: {enabled: false}, memory: {...stock.memory, root: 'memory', history_scope: 'session'},
    providers: [{id: 'preview', name: '仅本机', protocol: 'openai-compatible', base_url: 'http://127.0.0.1:'+dummy.address().port+'/v1', api_key: 'fixture'}],
    models: [{id: 'preview', name: '仅本机', type: 'chat', model: 'preview', provider: 'preview', enabled: true, context_window: 32768}],
    model_bindings: {chat: 'preview'}, personas: {qx: {name: '千星', file: 'memory/personas/qx.md', model: 'preview', permission: 'ask'}},
    channels: {...stock.channels, web: {persona: 'qx', permission: 'ask'}}};
  for (const dir of [runtime, operator, wrongPath, join(host, 'config'), join(host, 'memory', 'personas')])await mkdir(dir, {recursive: true});
  // A harmless Windows utility takes the first PATH slot for node.exe. The
  // installed absolute Node must still receive the exact, unpaid preview.
  const systemRoot = envSystem.SystemRoot ?? envSystem.SYSTEMROOT ?? 'C:\\Windows';
  await copyFile(join(systemRoot, 'System32', 'where.exe'), wrongNode);
  await writeFile(join(data, 'native-runtime.format'), 'QX_WHALELIFE_NATIVE_HOST_V1\n');
  await writeFile(join(host, 'memory', 'personas', 'qx.md'), '此隔离测试不会请求聊天模型或 NovelAI。');
  await writeFile(join(host, 'config', 'config.json'), JSON.stringify(configuration));
  await writeFile(runner, [
    'import {writeFileSync} from "node:fs";',
    'const real=process.stdout.write.bind(process.stdout);',
    'process.stdout.write=(text,...rest)=>{const line=String(text);if(line.startsWith("QX-NATIVE-READY "))writeFileSync('+
      JSON.stringify(readyJson)+',JSON.stringify({url:JSON.parse(line.slice(16)).url}));return real(text,...rest)};',
    'await import('+JSON.stringify(pathToFileURL(join(project, 'native-runtime', 'start.mjs')).href)+');',
  ].join('\n'));
  // Intercept only the testing install's fixed executable entry. The real
  // production operator code actually receives and previews the pipe bytes.
  await writeFile(join(operator, 'Invoke-NovelArt.ps1'), [
    'param([string]$DraftPipe,[string]$NodePath)',
    "$ErrorActionPreference='Stop'",
    "if($args.Count -or $DraftPipe -cnotmatch '\\A[0-9a-f]{32}\\z'){throw 'not a fixed launch'}",
    '$ambient=(Get-Command node -CommandType Application | Select-Object -First 1).Source',
    'if($ambient -ne '+psLiteral(wrongNode)+'){throw "fixture did not override PATH Node"}',
    'if($NodePath -ne '+psLiteral(process.execPath)+'){',
    '  [IO.File]::WriteAllText('+psLiteral(reviewed)+",'{\"fault\":\"missing-configured-node\"}',[Text.UTF8Encoding]::new($false));return",
    '}',
    '$result=& '+psLiteral(join(project, 'services', 'novel', 'Invoke-NovelArt.ps1'))+' -DraftPipe $DraftPipe -NodePath $NodePath -PreviewOnly',
    '[IO.File]::WriteAllText('+psLiteral(reviewed)+",($result|ConvertTo-Json -Depth 8 -Compress),[Text.UTF8Encoding]::new($false))",
  ].join('\n'));
  await writeFile(config, JSON.stringify({node: process.execPath, runner, upstream, data, webView: profile}));
  const pathKey = Object.keys(envSystem).find(key => key.toLowerCase() === 'path') ?? 'PATH';
  const env = {...envSystem, [pathKey]: [wrongPath, envSystem[pathKey]].filter(Boolean).join(delimiter), HOME: stage, USERPROFILE: stage, TEMP: stage, TMP: stage, TMPDIR: stage,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--force-renderer-accessibility'};
  opened = spawn(desktop, ['--config', config], {env, stdio: 'ignore'});
  exited = new Promise((resolve, reject) => {opened.once('error', reject); opened.once('exit', resolve);});
  void exited.catch(() => {});
  const {url} = await until(async() => JSON.parse(await readFile(readyJson, 'utf8')), 'the isolated native server');
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  assert.equal(login.status, 200);
  const Cookie = login.headers.get('set-cookie').split(';')[0];
  const {id:session} = await (await fetch(url+'/api/session/current', {headers: {Cookie}})).json();
  const uia = join(envSystem.SystemRoot ?? envSystem.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const drive = phase => new Promise((resolve, reject) => {
    automationPhase = phase;
    const invoke = [
      "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
      'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes',
      'function Find-Control($parent,$scope,$property,$value){',
      '  $condition=[System.Windows.Automation.PropertyCondition]::new($property,$value)',
      '  for($i=0;$i -lt 140;$i++){$node=$parent.FindFirst($scope,$condition);if($node -and $node.Current.IsEnabled){return $node};Start-Sleep -Milliseconds 120}',
      "  throw 'Isolated desktop control is unavailable'",
      '}',
      '$root=[System.Windows.Automation.AutomationElement]::RootElement',
      '$window=Find-Control $root Children ([System.Windows.Automation.AutomationElement]::ProcessIdProperty) '+opened.pid,
      '$name=[System.Windows.Automation.AutomationElement]::NameProperty',
      ...(phase === 'draft' ? [
        "$edit=Find-Control $window Descendants $name '聊天消息'",
        "($edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)).SetValue('NovelAI 画图 横图：isolated blue lantern')",
        "$control=Find-Control $window Descendants $name '发送'",
      ] : ["$control=Find-Control $window Descendants $name '核对并打开本机出图器'"]),
      '($control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)).Invoke()',
    ].join('\n');
    const p = spawn(uia, ['-NoProfile', '-Command', invoke], {windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe']});
    let msg = ''; for (const s of [p.stdout, p.stderr])s.setEncoding('utf8').on('data', x => msg += x);
    p.once('error', reject);
    p.once('exit', exit => exit === 0 ? resolve() : reject(Error('Desktop accessibility '+phase+' failed: '+msg)));
  });
  await drive('draft');
  const desired = await until(async() => {
    const page = await (await fetch(url+'/api/session?limit=40&id='+session, {headers: {Cookie}})).json();
    const text = page.items?.find(row => row.text?.includes('#chat-draft='))?.text;
    return text && JSON.parse(text.match(/```json\n(.+)\n```/u)[1]);
  }, 'the always visible fixed draft');
  await drive('open');
  const actual = await until(async() => JSON.parse(await readFile(reviewed, 'utf8')), 'the independent PowerShell exact preview');
  assert.equal(actual.fault, undefined, 'desktop must pass the configured absolute Node instead of selecting PATH');
  assert.equal(actual.requestHash, desired.requestHash);
  assert.deepEqual([actual.model, actual.width, actual.height, actual.generationCount], ['nai-diffusion-5-full', 1216, 832, 1]);
  assert.equal(actual.input, 'isolated blue lantern');
  assert.equal(modelCalls, 0);
  console.log(JSON.stringify({ok: true, actualWindowsWebView2: true, actualAccessibilityActivation: true, installedEntryShape: true,
    namedPipeExactDraft: true, usesConfiguredNodeWithWrongPath: true, operatorPreviewOnly: true, modelCalls, externalProviderCalls: 0}));
} catch (error) {
  const log = await readFile(join(data, 'qx-desktop-lifecycle.jsonl'), 'utf8').catch(() => '');
  const lifecycle = log.split('\n').filter(Boolean).map(row => JSON.parse(row)).map(({event, code}) => ({event, code}));
  console.error(JSON.stringify({desktopExit: opened?.exitCode, automationPhase, lifecycle}));
  throw error;
} finally {
  if (opened && opened.exitCode === null) {
    const closer = spawn(desktop, ['--request-stop', '--config', config], {stdio: 'ignore', windowsHide: true});
    await Promise.race([once(closer, 'exit'), delay(38000, undefined, {ref: false})]).catch(() => {});
    if (opened.exitCode === null)opened.kill();
    await exited.catch(() => {});
  }
  await new Promise(resolve => dummy.close(resolve));
  const rooted = await realpath(stage);
  assert.equal(dirname(rooted), tmp); assert.match(basename(rooted), /^qx-novel-desktop-/u);
  await rm(rooted, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
}

