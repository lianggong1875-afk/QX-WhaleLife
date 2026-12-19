/** Rebuild the reviewed host from a release snapshot's patch data, never its scripts. */
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultSnapshot = fileURLToPath(new URL('../../', import.meta.url));
const [destination, snapshot = defaultSnapshot, gitProgram = 'git', localHost] = process.argv.slice(2);
if (!destination || !isAbsolute(destination) || process.argv.length > 6) {
  throw Error('Usage: node host/prepare.mjs <new absolute host directory> [release snapshot [git executable [local host]]]');
}

const { whaleLifeBase: base, whaleLifeTree: tree, whaleLifeCommit: pin } = JSON.parse(
  readFileSync(join(snapshot, 'QX-WhaleLife', 'desktop-release.json'), 'utf8')
);
if (![base, tree, pin].every(id => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id))) {
  throw Error('Invalid host base, tree, or commit in release manifest');
}
const hostDir = resolve(snapshot, 'host');
const patches = globSync('**/*.patch', { cwd: hostDir }).sort().map(name => join(hostDir, name));
if (!patches.length) throw Error('Release snapshot contains no host patches');

let upstream = 'https://github.com/iinukami/whalelife.git';
if (localHost) {
  // A previous installation may already contain the reviewed upstream base.
  const objectType = execFileSync(gitProgram, ['-C', localHost, 'cat-file', '--batch-check=%(objecttype)'], {
    input: base + '\n', encoding: 'utf8'
  }).trim();
  if (objectType === 'commit') upstream = resolve(localHost);
}

mkdirSync(destination); // Never replace an existing host.
const git = (...args) => execFileSync(gitProgram, ['-C', destination, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  env: {
    ...process.env,
    GIT_AUTHOR_NAME: 'QX-WhaleLife', GIT_AUTHOR_EMAIL: 'host@qx.invalid',
    GIT_COMMITTER_NAME: 'QX-WhaleLife', GIT_COMMITTER_EMAIL: 'host@qx.invalid',
    GIT_AUTHOR_DATE: '2026-12-17T18:00:00Z', GIT_COMMITTER_DATE: '2026-12-17T18:00:00Z'
  }
}).trim();

git('init', '--quiet');
git('config', '--local', 'core.autocrlf', 'false');
git('fetch', '--no-tags', upstream, base);
if (git('rev-parse', 'FETCH_HEAD') !== base) throw Error('Unexpected upstream base');
git('switch', '--detach', base);
git('apply', '--allow-empty', '--index', '--binary', ...patches);
if (git('write-tree') !== tree) throw Error('Host source patches do not match the reviewed tree');
const commit = git('-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', base, '-m', 'Assemble the QX-owned WhaleLife host');
if (commit !== pin) throw Error('Unexpected host pin');
git('switch', '--detach', commit);
console.log(commit);
