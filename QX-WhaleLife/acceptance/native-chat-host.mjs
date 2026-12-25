/** Start the actual paired launcher on a synthetic data root, never the daily installation. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

function within(promise, ms, label) {
  return Promise.race([promise, delay(ms, undefined, { ref: false }).then(() => { throw Error(label + ' timed out'); })]);
}

export async function startNativeChatHost(project, upstream, dir) {
  const pathEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(key)));
  const env = { ...pathEnv, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir,
    TEMP: dir, TMP: dir, TMPDIR: dir };
  const child = spawn(process.execPath, [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', dir],
    { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let tail = '';
  child.stderr.setEncoding('utf8').on('data', text => { tail = (tail + text).slice(-2200); });
  const lines = createInterface({ input: child.stdout });
  const ready = new Promise((resolve, reject) => {
    lines.on('line', line => {
      if (!line.startsWith('QX-NATIVE-READY ')) return;
      try { resolve(JSON.parse(line.slice(16)).url); } catch (error) { reject(error); }
    });
    child.once('error', reject);
    child.once('exit', () => reject(Error('Candidate host exited before ready')));
  });
  const exited = new Promise(resolve => child.once('close', resolve));
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') child.kill(); });
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.end('stop\n');
    try { assert.equal(await within(exited, 18000, 'native host stop'), 0); }
    finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill(); await within(exited, 3000, 'native host exit'); }
    }
  }
  try {
    const url = await within(ready, 30000, 'native host ready');
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/u);
    const login = await fetch(url + '/api/login', { method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: '' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    async function api(path, value) {
      const response = await fetch(url + path, { headers: { Cookie: cookie, ...(value && { Origin: url, 'Content-Type': 'application/json' }) },
        ...(value && { method: 'POST', body: JSON.stringify(value) }) });
      assert.equal(response.status, 200, path);
      return response.json();
    }
    const session = (await api('/api/session/current')).id;
    assert.match(session, /^web_[a-f0-9]{32}$/u);
    return { url, cookie, session, root: dir, api, stop, getTail: () => tail,
      history: async () => (await api('/api/session?id=' + session + '&limit=80')).items ?? [] };
  } catch (error) { await stop(); throw error; }
}
