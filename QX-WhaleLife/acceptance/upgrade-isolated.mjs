// Execute only in a fresh disposable directory. No old profile or existing data is accepted.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat, mkdir, open, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {deployManagedLife} from '../native-runtime/plugin-deploy.mjs';
import {historicalProgramTree} from './historical-program-fixture.mjs';
import {fingerprintReviewedText} from '../native-runtime/program-integrity.mjs';
import {HOST_PIN as pin, RELEASE} from '../native-runtime/host-release.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const version = process.argv[6] ?? '012';
const baselines = {
  '0139': {commit: '79f5c7796eb93411a29c3d74df597580e96f2f4c', launcher: '95c21bbe086c058e3cff8eb6404e2c27ed1d3cb61884c6e1c2af4e952fb76dfb'},
  '0138': {commit: 'd1eba6665c660eea602a0ee060a1f0538c728ca6', launcher: '0f8140f39e2f7b54afb25b40b3cc59f758031b083ed507992f7e60f834c6769c'},
  '0137': {commit: '658dc28232e3e43a8209048de42c8c28f6ccf6e3', launcher: 'ff4499613066e5bdad5d78088574edfeabbf4d02e125cd5bd3d83f86466ace8c'},
  '0136': {commit: '57a728c9b0900fa1a012688f6c17332b32d5364d', launcher: '9118a83e2dec725aa2ddefa901401c0ce49c221f05cf967541d2b816e96a49c4'},
  '0135': {commit: 'bcd895e1039763608a52baff6dac93cca9ec49c0', launcher: '7892031b301ed33da2395ffbfbb92834b1d2f8fab31b53ff3168e6b1b0a907f2'},
  '0134': {commit: 'c67f4f43e4aeb36cd58c744cc3777320b4426d56', launcher: '62efee764ed3ebe8a2df7665b1d6dcea9bd53d9ab63431035ab171936ed48e69'},
  '0133': {commit: 'b17d83a696fcc51dda55afab78c9babd7c689033', launcher: '1df8c3d5ab21a7cb3ec7baab064bc62fe8194126726b5c60b20f78824641f8da'},
  '0132': {commit: '6b24f7f87a100455604ee6ff45604cc10d6b6966', launcher: 'fb384cde35c9e0d883616d05925b3421c4326050109126f44a7cb14e8ec49e38'},
  '012': {commit: 'fdd25b62872c9a058ccfd267ae28888378aab6f5', launcher: 'a39ed4f130b3e766339755697d40a5e52bd9b2adea04555b50b107dfd86422e3'},
  '0131': {commit: '6b77dc6488073a260d8c277c4cc51103c56300d3', launcher: 'a2fe1169bfbd8d064d0674e6b912a273a453ab1616e7ff13bc36ab612b73de8e'},
  '013': {commit: 'c33cd221f9f2699d456c760c78ce4f627bbf5811', launcher: '9bf9a97271058de36df7346c1bf043dd2ef67fe8fc314fcbb0fe69a20e011140'},
};
const sha = data => createHash('sha256').update(data).digest('hex');
const key = p => process.platform === 'win32' ? p.toLowerCase() : p;
const versions = ['05', '06', '07', '08', '091', '091post', '010', '011'];
for (const v of ['012', '013', '0131', '0132', '0133', '0134', '0135', '0136', '0137', '0138'])if (Number(v)<Number(version))versions.push(v);
// The published plugin manifest does not cover the host launcher; pin the rest separately.
const launcher = [
  'package.json', 'desktop-release.json', 'move/trial-transport.mjs',
  'continuity/native-bridge.mjs', 'continuity/handoff-host.mjs',
  ...['start', 'request-audit', 'program-integrity', 'plugin-deploy', 'preflight-plugin'].map(p => 'native-runtime/'+p+'.mjs'),
  ...versions.map(v => 'native-runtime/qx-life-v'+v+'-files.json'),
].sort();
const status = {schema: 1, synthetic: true, baselineProgram: baselines[version]?.commit, upstream: pin,
  steps: [], existingDataAccepted: false, paid: false, ok: false};
let phase = 'paths';
const done = () => status.steps.push(phase);
async function freshRoot(dir) {
  assert.ok(isAbsolute(dir));
  const path = resolve(dir);
  assert.notEqual(path, dirname(path));
  assert.equal(key(await realpath(dirname(path))), key(dirname(path)));
  await mkdir(path, {mode: 0o700}); // Never open an existing profile.
  assert.equal(key(await realpath(path)), key(path));
  return path;
}
async function verifiedCopy(source, destination, file, normalize = true) {
  assert.match(file, /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/u);
  assert.ok(!file.split('/').some(part => part === '.' || part === '..'));
  const from = join(source, file), to = join(destination, file);
  assert.equal(key(await realpath(from)), key(from));
  const stat = await lstat(from);
  assert.ok(stat.isFile() && stat.size <= 2**21 && stat.nlink === 1);
  const handle = await open(from, 'r');
  let data;
  try {
    const opened = await handle.stat();
    assert.ok(opened.ino === stat.ino && opened.dev === stat.dev && opened.size === stat.size);
    data = await handle.readFile();
  } finally {await handle.close();}
  await mkdir(dirname(to), {recursive: true, mode: 0o700});
  await writeFile(to, data, {mode: 0o600, flag: 'wx'});
  // Only these pinned source paths can be normalized; execute the original bytes.
  const fp = fingerprintReviewedText(data);
  return normalize ? (fp.lf ?? fp.raw) : fp.raw;
}
async function seed(source, destination) {
  const hashes = [];
  for (const file of launcher)hashes.push([file, await verifiedCopy(source, destination, file)]);
  assert.equal(sha(JSON.stringify(hashes)), baselines[version].launcher);
  const files = historicalProgramTree(version);
  for (const [relative, expected] of Object.entries(files)) {
    const file = relative.includes('/') ? relative : 'native-life/'+relative;
    assert.equal(await verifiedCopy(source, destination, file, Boolean(expected?.lf)), expected.lf ?? expected.raw ?? expected);
  }
  return files;
}
async function fingerprint(dir, prefix = '') {
  const rows = [];
  for (const entry of (await readdir(dir)).sort()) {
    const path = join(dir, entry), meta = await lstat(path);
    if (meta.isDirectory())rows.push(...await fingerprint(path, prefix+entry+'/'));
    else {
      assert.ok(meta.isFile() && meta.nlink === 1);
      rows.push([prefix+entry, sha(await readFile(path))]);
    }
  }
  return rows;
}
function timeout(p, ms) {
  return Promise.race([p, delay(ms, null, {ref: false}).then(() => {throw Error('timeout');})]);
}
async function post(url, route, value, cookie) {
  const r = await fetch(url+route, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})}, body: JSON.stringify(value)});
  assert.equal(r.status, 200);
  return {body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';', 1)[0]};
}
async function runNative(projectDir, upstream, data, home, appointment) {
  const allowed = ['PATH', 'SystemRoot', 'WINDIR', 'TZ', 'LANG', 'COMSPEC', 'PATHEXT'];
  const env = {...Object.fromEntries(allowed.filter(k => process.env[k]).map(k => [k, process.env[k]])),
    HOME: home, USERPROFILE: home, TMP: home, TEMP: home, TMPDIR: home, APPDATA: home, LOCALAPPDATA: home,
    GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0'};
  const child = spawn(process.execPath, [join(projectDir, 'native-runtime/start.mjs'), '--upstream', upstream, '--data', data],
    {cwd: home, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
  const exit = new Promise((ok, fail) => {child.once('close', ok); child.once('error', fail);});
  child.stdin.on('error', () => {});
  try {
    const ready = new Promise((ok, fail) => {
      let buf = '';
      child.stdout.setEncoding('utf8').on('data', part => {
        buf += part;
        if (buf.length>131072)return fail(Error('ready-size'));
        for (let i; (i = buf.indexOf('\n')) !== -1;) {
          const line = buf.slice(0, i); buf = buf.slice(i+1);
          if (line.startsWith('QX-NATIVE-READY '))try {ok(JSON.parse(line.slice(16)));} catch (e) {fail(e);}
        }
      });
      exit.then(c => fail(Error('premature-close-'+c)), fail);
    });
    const {pid, url} = await timeout(ready, 40000);
    assert.equal(pid, child.pid);
    assert.match(url, /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/u);
    const {cookie} = await post(url, '/api/login', {password: ''});
    assert.ok(cookie);
    const v = appointment ? {action: 'read'} : {action: 'plan', title: '合成升级约定', dueAt: Date.now()+86400000};
    const {body} = await post(url, '/plugins/qx-life/world', v, cookie);
    assert.equal(body.schedulerFault, false);
    const rows = body.world.activities.filter(x => x.title === '合成升级约定');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'scheduled');
    if (appointment)assert.deepEqual(rows[0], appointment);
    if (key(resolve(projectDir)) === key(resolve(project))) {
      const assets = await post(url, '/plugins/qx-life/assets-state', {action: 'read'}, cookie);
      assert.equal(assets.body.session, body.session);
      assert.ok(typeof assets.body.session === 'string' && assets.body.session.length>0);
      const unauthenticated = await fetch(url+'/plugins/qx-life/assets-state', {method: 'POST', redirect: 'manual',
        headers: {'Content-Type': 'application/json'}, body: '{"action":"read"}', signal: AbortSignal.timeout(8000)});
      assert.ok([401, 403].includes(unauthenticated.status));
      await unauthenticated.body?.cancel();
    }
    return rows[0];
  } finally {
    child.stdin.end('stop\n');
    try {assert.equal(await timeout(exit, 30000), 0);}
    finally {if (child.exitCode === null && child.signalCode === null) {child.kill(); await timeout(exit, 4000).catch(() => {});}}
    for (const name of ['native-runtime.lock', 'native-runtime.json'])
      await assert.rejects(lstat(join(data, name)), {code: 'ENOENT'});
  }
}
async function run() {
  const [base, host, root, data] = process.argv.slice(2);
  assert.ok(process.argv.length <= 7 && Object.hasOwn(baselines, version));
  for (const p of [base, host, root, data])assert.ok(isAbsolute(p));
  for (const p of [base, host])assert.equal(key(await realpath(p)), key(resolve(p)));
  assert.equal(process.versions.node.split('.')[0], '24');
  const stage = await freshRoot(root);
  const old = join(stage, 'trusted-'+version), home = join(stage, 'home');
  const life = join(data, 'host'), target = join(life, 'plugins/qx-life');
  try {
    await mkdir(home, {mode: 0o700});
    done();
    phase = 'verify-program';
    const baseline = await seed(resolve(base), old);
    const previous = () => baseline;
    status.baselineFiles = Object.keys(baseline).length;
    const release = RELEASE;
    assert.equal(release.updateChannel, 'main');
    assert.equal(release.whaleLifeCommit, pin);
    const patch = /^0\.13\.(\d+)$/u.exec(release.version);
    const minPatchByVersion = {'0139': 10, '0138': 9, '0137': 8};
    assert.ok(patch && Number(patch[1]) >= (minPatchByVersion[version] ?? 7));
    status.candidate = release.version;
    done();
    phase = 'native-'+version+'-create-appointment';
    await freshRoot(data);
    const appointment = await runNative(old, host, data, home, null);
    const original = await fingerprint(target);
    const config = join(life, 'config/config.json'), world = join(life, 'qx-world-v06.sqlite');
    const stable = async() => [sha(await readFile(config)), sha(await readFile(world))];
    const before = await stable();
    done();
    phase = 'resume-and-rollback';
    assert.equal((await deployManagedLife(life, project, 'read', {preview: true, previous})).status, 'recognized-baseline');
    assert.ok(await deployManagedLife(life, project, 'apply', {previous}));
    assert.equal((await deployManagedLife(life, project, 'interrupted', {preview: true, previous})).status, 'managed-interruption');
    const resumed = await deployManagedLife(life, project, 'resume', {previous});
    await resumed.rollback();
    assert.deepEqual(await fingerprint(target), original);
    assert.deepEqual(await stable(), before);
    status.rollbackSHA256 = sha(JSON.stringify(original));
    done();
    phase = 'reopen-'+version;
    await runNative(old, host, data, home, appointment);
    done();
    // This fixture explicitly verifies archival data, not a supported direct
    // upgrade from a repository whose last successful version is unknown.
    const prepared = await deployManagedLife(life, project, 'historical-fixture', { previous });
    await prepared.commit();
    for (const name of ['native-upgrade', 'native-restart']) {
      phase = name;
      await runNative(project, host, data, home, appointment);
      assert.equal((await deployManagedLife(life, project, 'confirm', {preview: true})).status, 'already-current');
      assert.deepEqual(await readdir(join(life, 'plugins')), ['qx-life']);
      await assert.rejects(lstat(join(life, '.qx-life-v05-restore')), {code: 'ENOENT'});
      assert.equal(sha(await readFile(config)), before[0]);
      const manifest = await readFile(join(target, 'plugin.yaml'), 'utf8');
      assert.equal(/^version:[ \t]*(\S+)/mu.exec(manifest)?.[1], release.version);
      done();
    }
    status.ok = true;
  } finally {
    // Only our generated temporary program and blank HOME, never a source or installed profile.
    await rm(stage, {force: true, recursive: true});
  }
}
try {await run();}
catch (error) {
  status.ok = false; status.failedAt = phase;
  status.code = /^[A-Z][A-Z0-9_]+$/u.test(error.code ?? '') ? error.code : 'VERIFY_FAILED';
  process.exitCode = 1;
}
process.stdout.write(JSON.stringify(status)+'\n');
