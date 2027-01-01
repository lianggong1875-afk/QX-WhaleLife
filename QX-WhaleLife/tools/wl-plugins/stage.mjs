import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const packages = {
  home: 'a35e82f7b9b8cbf1e177e6a1a9bdeb082ba9eff80a97e8b3fde9f4751a4c5f29',
  agents: '0bae73017346441dd5bad34f0d5f17bfde9c4e9a50c442265c878dfda8a5176b',
  selfcare: '21567aa598e027878980bc914596e50b8e5aa448c4008800a1ac84ccca9fbcce',
  'whale-call': '6b9d4ab731e0da3390ec29099fbc4ee54403663977c9c26c89c420b85b5bbd5d',
};

export async function stage(upstream, source, root) {
  const load = file => import(pathToFileURL(resolve(upstream, 'core', file)).href);
  const { installOfficialFiles } = await load('official-package-files.ts');
  const { PluginState } = await load('plugin-state.ts');
  const cache = join(root, '.artifacts', 'official-packages');
  const plugins = join(root, 'plugins');
  await mkdir(plugins);
  await mkdir(cache, { recursive: true });
  for (const [id, sha256] of Object.entries(packages)) {
    await copyFile(join(source, id + '.gz'), join(cache, sha256 + '.wlpkg.gz'));
    await installOfficialFiles(root, { directory: 'plugins/' + id, sha256 });
  }
  for (const name of ['room', 'plot']) {
    await copyFile(join(import.meta.dirname, name + '.mjs'), join(plugins, 'home', 'web', 'qx-' + name + '.mjs'));
  }
  const state = new PluginState(root);
  for (const id of ['codex', 'opencode', 'antigravity', 'workbuddy', 'marvis'])
    await state.setEnabled('agents/' + id, false);
  await rm(join(plugins, 'agents', 'sub', 'dsh'), { recursive: true });
  for (const id of ['agents', 'home', 'selfcare']) {
    const patch = join(import.meta.dirname, id + '.patch');
    execFileSync('git', ['apply', '--whitespace=nowarn', patch], { cwd: plugins, env: { ...process.env, GIT_CEILING_DIRECTORIES: root } });
  }
}
