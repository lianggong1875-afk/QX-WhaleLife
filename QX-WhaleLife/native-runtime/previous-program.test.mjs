import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deployManagedLife } from './plugin-deploy.mjs';
import { previousDesktopProgram } from './previous-program.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));

test('only the last verified installation can authorize a previous plugin tree', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qx-受管 切换-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, 'native-life');
  const repo = join(root, 'qx-workspace');
  const live = join(repo, 'QX-WhaleLife');
  const managed = join(root, '.qx-desktop');
  const staged = join(managed, 'stage/src/QX-WhaleLife');
  const target = join(data, 'host/plugins/qx-life');
  const manifest = join(live, 'native-runtime/program-integrity.mjs');
  const oldFile = join(live, 'native-life/old-only.mjs');
  const installed = join(target, 'old-only.mjs');
  for (const path of [join(live, 'native-runtime'), join(live, 'native-life'), target, staged]) {
    await mkdir(path, { recursive: true });
  }
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  }).trim();
  git('init', '-q');
  const oldManifest = "throw Error('must read this as data');\nexport const managedProgramFiles = Object.freeze(['old-only.mjs']);\n";
  await writeFile(manifest, oldManifest);
  git('config', 'core.autocrlf', 'false');
  async function commit(content) {
    await writeFile(oldFile, content);
    git('add', 'QX-WhaleLife');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'synthetic program');
    return git('rev-parse', 'HEAD');
  }
  const retired = await commit('export const value = "retired";\n');
  const old = await commit('export const value = "上一版";\n');
  const next = await commit('export const value = "本版";\n');
  git('checkout', '-q', '--detach', old);
  const proof = { root, old, target: next, prior: 'A'.repeat(64), candidate: 'pending' };
  const pending = join(managed, 'update-pending.json');
  const committed = join(managed, 'update-committed.json');
  const host = join(data, 'host');
  const priorBytes = 'export const value = "上一版";\r\n';
  await writeFile(installed, priorBytes);
  const previous = () => previousDesktopProgram(data, staged, true);
  const preview = () => deployManagedLife(host, project, 'inspect', { preview: true, previous });
  await assert.rejects(preview(), /保留不覆盖/u);
  await writeFile(pending, JSON.stringify(proof));
  assert.equal((await preview()).status, 'recognized-baseline');
  await writeFile(installed, 'export const value = "retired";\n');
  await assert.rejects(preview(), /不是上次成功版本/u);
  await writeFile(installed, priorBytes);
  await writeFile(pending, JSON.stringify({ ...proof, old: retired }));
  await assert.rejects(preview(), /保留不覆盖/u);
  await writeFile(pending, JSON.stringify(proof));

  git('checkout', '-q', '--detach', next);
  await assert.rejects(preview(), /保留不覆盖/u);
  const prior = () => previousDesktopProgram(data, live);
  assert.equal(await prior(), null, 'staging proof does not authorize native startup');
  await writeFile(committed, JSON.stringify({ ...proof, candidate: 'B'.repeat(64) }));
  const backup = join(host, '.qx-life-v05-restore');
  await rename(target, backup);
  const deploy = instance => deployManagedLife(host, project, instance, { previous: prior });
  const resumed = await deploy('resume');
  await resumed.rollback();
  assert.equal(await readFile(installed, 'utf8'), priorBytes);
  await (await deploy('complete')).commit();
  await writeFile(committed, 'ordinary restarts do not inspect release proof');
  assert.equal(await deploy('ordinary'), null);
});
