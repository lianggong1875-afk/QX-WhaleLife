/** User-facing preparation entry point: rebuild current and previous patch layouts from local Git data. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const prepare = fileURLToPath(new URL('../../host/prepare.mjs', import.meta.url));

test('release snapshot selects patch data; the prepared host matches the exact tree and commit', t => {
  const root = mkdtempSync(join(tmpdir(), 'qx host 配对 '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env, GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'QX-WhaleLife', GIT_AUTHOR_EMAIL: 'host@qx.invalid',
    GIT_COMMITTER_NAME: 'QX-WhaleLife', GIT_COMMITTER_EMAIL: 'host@qx.invalid',
    GIT_AUTHOR_DATE: '2026-12-17T18:00:00Z', GIT_COMMITTER_DATE: '2026-12-17T18:00:00Z'
  };
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env }).trim();
  const save = (file, body) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  };

  const upstream = join(root, 'upstream');
  save(join(upstream, 'first.txt'), 'base\n');
  git(upstream, 'init', '-q');
  git(upstream, 'config', 'core.autocrlf', 'false');
  git(upstream, 'add', '.');
  git(upstream, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  const base = git(upstream, 'rev-parse', 'HEAD');
  save(join(upstream, 'first.txt'), 'updated\n');
  save(join(upstream, 'second.bin'), Buffer.from([0, 1, 2]));
  git(upstream, 'add', '.');
  const tree = git(upstream, 'write-tree');
  const pin = git(upstream, '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', base,
    '-m', 'Assemble the QX-owned WhaleLife host');

  const snapshot = join(root, 'release');
  save(join(snapshot, 'QX-WhaleLife/desktop-release.json'), JSON.stringify({
    whaleLifeBase: base, whaleLifeTree: tree, whaleLifeCommit: pin
  }));
  const bundled = join(snapshot, 'host/whalelife.patch');
  mkdirSync(dirname(bundled));
  git(upstream, 'diff', '--binary', '--output=' + bundled, base, pin);

  function assemble(name) {
    const dest = join(root, name);
    const run = spawnSync(process.execPath, [prepare, dest, snapshot, 'git', upstream], { encoding: 'utf8', env });
    if (run.error) throw run.error;
    return { run, dest };
  }
  function check(name) {
    const { run, dest } = assemble(name);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(git(dest, 'rev-parse', 'HEAD'), pin);
    assert.equal(git(dest, 'write-tree'), tree);
    assert.equal(git(dest, 'status', '--porcelain'), '');
  }
  check('previous');
  rmSync(bundled);
  const parts = join(snapshot, 'host/patches');
  mkdirSync(parts);
  git(upstream, 'diff', '--binary', '--output=' + join(parts, 'one.patch'), base, pin, '--', 'first.txt');
  git(upstream, 'diff', '--binary', '--output=' + join(parts, 'two.patch'), base, pin, '--', 'second.bin');
  save(join(parts, 'empty.patch'), '');
  check('current');

  rmSync(join(parts, 'two.patch'));
  const { run } = assemble('incomplete');
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /do not match the reviewed tree/);
});
