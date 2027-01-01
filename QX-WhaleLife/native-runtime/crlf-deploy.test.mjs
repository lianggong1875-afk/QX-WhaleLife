import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {deployManagedLife} from './plugin-deploy.mjs';
import {historicalProgramTree} from '../acceptance/historical-program-fixture.mjs';
import {fingerprintProgramFile, sameProgramTree} from './program-integrity.mjs';

const project = process.env.QX_CRLF_CANDIDATE ?? fileURLToPath(new URL('..', import.meta.url));
const utf8 = s => Buffer.from(s, 'utf8');
const crlf = bytes => utf8(bytes.toString('utf8').replace(/\r?\n/gu, '\r\n'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fp = (key, bytes) => Object.fromEntries([[key, fingerprintProgramFile(key, bytes)]]);

test('approved CRLF conversion alone matches normalized known text, never mixed, bare CR or content changes', () => {
  const key = 'life.js', body = utf8('\ufeff// 案例\nconst a = true;\n'), raw = {[key]: sha(body)};
  assert.equal(sameProgramTree(fp(key, body), raw), true);
  assert.equal(sameProgramTree(fp(key, crlf(body)), raw), true);
  assert.equal(sameProgramTree(fp(key, body), fp(key, crlf(body))), true);
  assert.equal(sameProgramTree(fp(key, utf8('\ufeff// 案例\r\nconst a = true;\n')), raw), false);
  assert.equal(sameProgramTree(fp(key, utf8('\ufeff// 案例\rconst a = true;\r')), raw), false);
  assert.equal(sameProgramTree(fp(key, crlf(body.subarray(3))), raw), false, 'do not strip BOM');
  assert.equal(sameProgramTree(fp(key, crlf(body.subarray(0, -1))), raw), false, 'do not add newline');
  assert.equal(sameProgramTree(fp(key, utf8('\ufeff// 案例\r\nconst a = false;\r\n')), raw), false);
  assert.equal(sameProgramTree(fp(key, utf8('\ufeff// 案例\r\nconst a = true; \r\n')), raw), false, 'do not trim trailing whitespace');
});
test('unsafe text bytes and unknown paths must match raw exactly; special keys are not elided', () => {
  for (const [name, prefix] of [['life.js', Buffer.from([0xff])], ['life.js', Buffer.from([0])], ['asset.png', Buffer.from([1])],
    ['custom.js', utf8('custom')], ['LIFE.JS', utf8('custom')], ['__proto__', utf8('custom')]]) {
    const a = Buffer.concat([prefix, utf8('\n')]), b = Buffer.concat([prefix, utf8('\r\n')]);
    assert.equal(sameProgramTree(fp(name, a), fp(name, a)), true);
    assert.equal(sameProgramTree(fp(name, b), fp(name, a)), false);
  }
});

for (const v of ['05', '06', '07', '08', '091', '091post', '010', '011', '012', '013', '0131', '0133', '0134', '0135', '0136'])test(`explicit historical test fixture ${v} CRLF tree, upgrade/rollback and independent data checks`,
  {skip: !process.env[`QX${v.toUpperCase()}_CHECKOUT`]}, async t => {
    const source = process.env[`QX${v.toUpperCase()}_CHECKOUT`];
    const host = await mkdtemp(join(tmpdir(), 'qx-crlf-matrix-'));
    t.after(() => rm(host, {recursive: true, force: true}));
    const target = join(host, 'plugins', 'qx-life');
    await mkdir(target, {recursive: true});
    const baseline = historicalProgramTree(v);
    const prior = new Map();
    for (const [rel, pinned] of Object.entries(baseline)) {
      const raw = await readFile(join(source, rel.includes('/') ? rel : join('native-life', rel)));
      assert.equal(sha(raw), typeof pinned === 'string' ? pinned : pinned.raw, `Fixture is not exact pinned 0.${v.slice(1)}: ${rel}`);
      const converted = rel.endsWith('.png') ? raw : crlf(raw);
      prior.set(rel, converted);
      const dest = join(target, rel);
      await mkdir(dirname(dest), {recursive: true}); await writeFile(dest, converted);
    }
    const nativeMarker = join(host, 'qx-world-v06.sqlite'), settings = join(host, 'config.json'), chat = join(host, 'chat.sqlite');
    const data = Buffer.from([0, 31, 13, 10, 255, 3]); await writeFile(nativeMarker, data); await writeFile(settings, data); await writeFile(chat, data);
    assert.equal((await deployManagedLife(host, project, 'preview-crlf', {preview: true, previous: () => baseline})).status, 'recognized-baseline');
    assert.equal(await readFile(join(target, 'plugin.yaml'), 'utf8'), String(prior.get('plugin.yaml')));
    assert.deepEqual(await readdir(join(host, 'plugins')), ['qx-life']);
    const active = await deployManagedLife(host, project, 'first-crlf', {previous: () => baseline});
    assert.ok(active);
    await active.rollback();
    for (const [rel, before] of prior)assert.deepEqual(await readFile(join(target, rel)), before, `restore exact old CRLF: ${rel}`);
    const second = await deployManagedLife(host, project, 'second-crlf', {previous: () => baseline});
    await second.commit();
    assert.equal(await deployManagedLife(host, project, 'steady'), null);
    for (const record of [nativeMarker, settings, chat])assert.deepEqual(await readFile(record), data);
    assert.deepEqual(await readdir(join(host, 'plugins')), ['qx-life']);
});

test('extra entry, empty directory, and unauthorized text change block managed replacement', async t => {
  const host = await mkdtemp(join(tmpdir(), 'qx-crlf-refuse-'));
  t.after(() => rm(host, {recursive: true, force: true}));
  await (await deployManagedLife(host, project, 'setup')).commit();
  const target = join(host, 'plugins', 'qx-life');
  const extra = join(target, '__proto__'), empty = join(target, 'owner-dir'), js = join(target, 'life.js');
  await writeFile(extra, 'owner');
  await assert.rejects(deployManagedLife(host, project, 'reject-extra'), /保留不覆盖/);
  assert.equal(await readFile(extra, 'utf8'), 'owner');
  await rm(extra); await mkdir(empty);
  await assert.rejects(deployManagedLife(host, project, 'reject-empty'), /保留不覆盖/);
  assert.deepEqual(await readdir(empty), []);
  await rm(empty, {recursive: true});
  const altered = Buffer.concat([crlf(await readFile(js)), utf8('// unknown local edit\r\n')]); await writeFile(js, altered);
  await assert.rejects(deployManagedLife(host, project, 'reject-altered'), /保留不覆盖/);
  assert.deepEqual(await readFile(js), altered);
});

test('verified previous tree cannot be deleted after a conflicting local edit', {skip: !process.env.QX08_CHECKOUT}, async t => {
  const host = await mkdtemp(join(tmpdir(), 'qx-crlf-txn-'));
  t.after(() => rm(host, {recursive: true, force: true}));
  const target = join(host, 'plugins', 'qx-life'), prev = join(host, '.qx-life-v05-restore');
  const seed = await deployManagedLife(host, project, 'seed');
  await seed.commit();
  const baseline = historicalProgramTree('08');
  await mkdir(prev);
  for (const [rel, digest] of Object.entries(baseline)) {
    const source = await readFile(join(process.env.QX08_CHECKOUT, rel.includes('/') ? rel : join('native-life', rel)));
    assert.equal(sha(source), digest);
    await mkdir(dirname(join(prev, rel)), {recursive: true});
    await writeFile(join(prev, rel), crlf(source));
  }
  const pending = await deployManagedLife(host, project, 'resume-crlf', {previous: () => baseline});
  assert.ok(pending);
  const before = await readFile(join(target, 'plugin.yaml'));
  const changed = join(target, 'unexpected-private-note');
  await writeFile(changed, 'owner note');
  await assert.rejects(pending.commit(), /内容已变化/);
  assert.equal(await readFile(changed, 'utf8'), 'owner note');
  assert.ok((await readdir(prev)).includes('plugin.yaml'));
  await rm(changed);
  const added = join(prev, 'local-note');
  await writeFile(added, 'owner note');
  await assert.rejects(pending.commit(), /内容已变化/);
  await assert.rejects(pending.rollback(), /内容已变化/);
  assert.deepEqual(await readFile(join(target, 'plugin.yaml')), before);
  assert.equal(await readFile(added, 'utf8'), 'owner note');
});

test('read-only preflight for a fresh data root does not stage a plugin', async t => {
  const host = await mkdtemp(join(tmpdir(), 'qx-plugin-preflight-only-'));
  t.after(() => rm(host, {recursive: true, force: true}));
  const outcome = await deployManagedLife(host, project, 'read-only', {preview: true});
  assert.deepEqual(outcome, {ok: true, status: 'not-installed'});
  assert.deepEqual(await readdir(host), []);
});
