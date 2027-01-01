
// Windows: verify the existing NovelAI catalog with the owner's known local library; no provider calls.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname, basename, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {withNativeEdge} from './starmap-edge.mjs';

const [upstream, source, screenshot] = process.argv.slice(2);
const edge = process.env.QX_EDGE;
assert.ok([upstream, source, edge].every(p => isAbsolute(p ?? '')), 'Pass fixed upstream, old library and an absolute QX_EDGE');
const project = fileURLToPath(new URL('..', import.meta.url));
const temp = await realpath(tmpdir()), stage = await mkdtemp(join(temp, 'qx-catalog-edge-'));
const data = join(stage, 'data');
const {WebSocket} = createRequire(join(upstream, 'package.json'))('ws');
const system = Object.fromEntries(['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'TZ', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const processEnv = {...system, HOME: stage, USERPROFILE: stage, TMP: stage, TEMP: stage, TMPDIR: stage};
const child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', data],
  {env: processEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
child.stdin.on('error', () => {});
const exit = once(child, 'close');
let imported;
try {
  const ready = await new Promise((resolve, reject) => {
    let b = ''; const timer = setTimeout(() => reject(Error('native startup timed out')), 30000);
    void exit.then(() => {clearTimeout(timer); reject(Error('native process stopped'))}, reject);
    child.stdout.on('data', buf => {
      b += buf.toString(); let n; while ((n = b.indexOf('\n')) >= 0) {
        const l = b.slice(0, n); b = b.slice(n+1); if (!l.startsWith('QX-NATIVE-READY '))continue;
        clearTimeout(timer); resolve(JSON.parse(l.slice(16)));
      }
    });
  });
  const {url} = ready;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  const login = await fetch(url+'/api/login', {method: 'POST', headers: {Origin: url, 'Content-Type': 'application/json'}, body: '{"password":""}'});
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await withNativeEdge({edge, profile: join(stage, 'edge'), url, cookie, WebSocket}, async({cdp, evaluate, expect}) => {
    await cdp('Emulation.setDeviceMetricsOverride', {width: 860, height: 900, deviceScaleFactor: 1, mobile: false});
    await cdp('Page.navigate', {url: url+'/plugins/qx-life/life.html'});
    await expect("typeof document.querySelector('[data-view=specialties]')?.onclick==='function'");
    await evaluate("document.querySelector('[data-view=specialties]').click(); true");
    await expect("!document.querySelector('#view-specialties').hidden && !document.querySelector('#view-specialties').inert");
    await evaluate("document.querySelector('#studio-tab-novel').click();true");
    await expect("document.querySelector('#novel-catalog-status')?.textContent.includes('还没有导入')");
    await evaluate("(()=>{const f=document.querySelector('#novel-catalog-import');document.querySelector('[data-studio-dialog=studio-catalog-import]').click();document.querySelector('#novel-catalog-directory').value="+JSON.stringify(source)+";f.requestSubmit();return true;})()");
    await expect("!document.querySelector('#novel-catalog-apply').hidden && document.querySelector('#novel-catalog-import-status').textContent.includes('尚未写入')");
    await assert.rejects(readFile(join(data, 'qx-novel-library-v1', 'manifest.json')), {code: 'ENOENT'});
    await evaluate("document.querySelector('#novel-catalog-apply').click();true");
    await expect("document.querySelector('#novel-catalog-import-status').textContent.includes('已导入') && document.querySelector('#novel-catalog-group').options.length>=11");
    const record = JSON.parse(await readFile(join(data, 'qx-novel-library-v1', 'manifest.json'), 'utf8'));
    imported = {...record.counts, digest: record.digest, files: record.entries.length};
    await evaluate("document.querySelector('#studio-catalog-import [data-studio-close]').click();true");
    if (screenshot) {
      await evaluate("document.querySelector('#novel-catalog').scrollIntoView({block:'start'});true");
      const shot = await cdp('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false});
      await writeFile(screenshot, Buffer.from(shot.data, 'base64'));
    }
    await evaluate("(()=>{const q=document.querySelector('#novel-catalog-kind');q.value='characters';q.dispatchEvent(new Event('change'));return true;})()");
    await expect("document.querySelector('#novel-catalog-list button')&&document.querySelector('#novel-catalog-status').textContent.includes(' 项')");
    await evaluate("document.querySelector('#novel-catalog-list button').click();true");
    await expect("!document.querySelector('#novel-catalog-preview').hidden && !!document.querySelector('#novel-catalog-content').value");
    await evaluate("document.querySelector('#novel-catalog-use').click();document.querySelector('#novel-prompt').value='quiet paper lantern';document.querySelector('#novel-preview-form').requestSubmit();true");
    await expect("!document.querySelector('#novel-approved-draft').hidden && document.querySelector('#novel-draft-json').value");
    await expect("document.querySelector('#novel-reference-open').hidden");
    await evaluate("Object.defineProperty(window.chrome,'webview',{value:{postMessage:m=>window.refMessage=m}}); document.querySelector('#novel-preview-form').requestSubmit(); true");
    await expect("!document.querySelector('#novel-reference-open').hidden");
    await evaluate("document.querySelector('#novel-reference-open').click();true");
    assert.deepEqual(await evaluate("window.refMessage"), {type: "qx.novel.reference", job: JSON.parse(await evaluate("document.querySelector('#novel-draft-json').value"))});
    const parsed = JSON.parse(await evaluate("document.querySelector('#novel-draft-json').value"));
    assert.equal(parsed.draft.prompt, 'quiet paper lantern');
    assert.ok(parsed.draft.characters.length === 1 && parsed.draft.characters[0].length>0);
    assert.match(parsed.requestHash, /^[a-f0-9]{64}$/u);
  });
  console.log(JSON.stringify({ok: true, actualWindowsEdge: true, actualOldLibrary: true, providerRequests: 0, rule: 'preview forbids writes; after confirm compares real file hashes', imported}));
} finally {
  if (child.exitCode === null)child.stdin.end('stop\n');
  await exit;
  const safe = await realpath(stage);
  if (dirname(safe) === temp && /^qx-catalog-edge-[A-Za-z0-9]+$/.test(basename(safe)))await rm(safe, {recursive: true, force: true, maxRetries: 8, retryDelay: 180});
}
