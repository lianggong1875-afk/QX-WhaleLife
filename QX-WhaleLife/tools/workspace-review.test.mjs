// Repository maintenance is exercised only against a tiny disposable public-shaped checkout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync, execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const scripts = fileURLToPath(new URL('./', import.meta.url));
const ps = process.env.PWSH || 'pwsh';
const noShell = !!spawnSync(ps, ['-NoProfile', '-Command', 'exit 0'], {stdio: 'ignore'}).error;
function temp(t) {const d = mkdtempSync(join(tmpdir(), 'QX 中文 [review] ')); t.after(() => rmSync(d, {recursive: true, force: true})); return d}

test('Markdown links: exact case, Chinese/space, repo boundary and per-file code fences', t => {
  const root = temp(t), src = join(root, 'src'); mkdirSync(src);
  writeFileSync(join(src, 'A.md'), '~~~\n[ignored](missing)\n');
  writeFileSync(join(src, 'B.md'), '[正确](图%20片.txt)\r\n[bad-case](b.md)\r\n[outside](../C.md)\r\n');
  writeFileSync(join(src, '图 片.txt'), ''); writeFileSync(join(root, 'C.md'), '');
  const r = spawnSync(process.execPath, [join(scripts, 'check-docs.mjs'), '--root', src, '--json'], {encoding: 'utf8'});
  assert.equal(r.status, 1); assert.deepEqual(JSON.parse(r.stdout).broken.map(x => x.target), ['b.md', '../C.md']);
});

test('review, prepare, verify and retire an exact source export; leave all worktrees intact', {skip: noShell}, t => {
  const d = temp(t), repo = join(d, '产品 仓库'); mkdirSync(repo);
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  const call = (...args) => spawnSync(ps, ['-NoProfile', '-NonInteractive', '-File', join(scripts, 'Review-QXWorkspace.ps1'), '-Repository', repo, ...args], {encoding: 'utf8'});
  const ok = (...args) => {const r = call(...args); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout)};
  const refused = (...args) => assert.notEqual(call(...args).status, 0);
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'Fixture'); git(repo, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo, 'public.txt'), 'synthetic'); git(repo, 'add', 'public.txt'); git(repo, 'commit', '-qm', 'source');
  const sha = git(repo, 'rev-parse', 'HEAD'); git(repo, 'branch', 'test-done');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/lianggong1875-afk/QX-WhaleLife.git');
  git(repo, 'update-ref', 'refs/remotes/origin/main', sha); git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  writeFileSync(join(repo, 'public.txt'), 'synthetic uncommitted'); git(repo, 'stash', 'push', '-qm', 'SYNTHETIC_NEVER_PRINT_THIS');
  writeFileSync(join(repo, 'local-only.txt'), 'fixture private stand-in');
  const report = ok(); assert.equal(report.stashCount, 1); assert.equal(report.remotes[0].kind, 'public-product');
  assert.ok(report.worktrees[0].dirty); assert.equal(report.branches.find(x => x.branch === 'test-done').uniqueToCachedDefault, 0);
  assert.doesNotMatch(JSON.stringify(report), /SYNTHETIC_NEVER_PRINT_THIS|local-only\.txt/u);
  const dest = join(d, 'candidate'); const prepared = ok('-PrepareAt', dest, '-Commit', sha);
  assert.equal(prepared.commit, git(dest, 'rev-parse', 'HEAD')); assert.equal(prepared.deployed, false);
  assert.equal(existsSync(join(dest, 'local-only.txt')), false);
  refused('-PrepareAt', dest, '-Commit', sha); refused('-PrepareAt', join(repo, 'nested'), '-Commit', sha);
  const zip = join(d, `qx-source-${sha}.zip`); git(repo, 'archive', '--format=zip', `--output=${zip}`, sha);
  const args = ['-SourceZip', zip, '-Commit', sha]; const {removed, sha256} = ok(...args);
  assert.equal(removed, false); assert.ok(existsSync(zip)); refused(...args, '-RemoveHash', '0'.repeat(64));
  const good = readFileSync(zip); writeFileSync(zip, Buffer.concat([good, Buffer.from('x')])); refused(...args, '-RemoveHash', sha256);
  assert.equal(readFileSync(zip).length, good.length+1); writeFileSync(zip, good);
  const linked = join(d, 'linked'); symlinkSync(d, linked, process.platform === 'win32' ? 'junction' : 'dir');
  refused('-SourceZip', join(linked, `qx-source-${sha}.zip`), '-Commit', sha, '-RemoveHash', sha256);
  if (process.platform === 'win32') {
    const r = spawnSync(ps, ['-NoProfile', '-Command', "$p=$env:QX_ZIP; $f=[IO.File]::Open($p,'Open','Read','None'); try{ & $env:QX_SCRIPT -Repository $env:QX_REPO -SourceZip $p -Commit $env:QX_COMMIT -RemoveHash $env:QX_HASH } finally { $f.Dispose() }"],
      {env: {...process.env, QX_ZIP: zip, QX_SCRIPT: join(scripts, 'Review-QXWorkspace.ps1'), QX_REPO: repo, QX_COMMIT: sha, QX_HASH: sha256}, encoding: 'utf8'});
    assert.notEqual(r.status, 0); assert.ok(existsSync(zip));
  }
  assert.equal(ok(...args, '-RemoveHash', sha256).removed, true); assert.equal(existsSync(zip), false);
  git(repo, 'remote', 'set-url', 'origin', 'https://github.com/lianggong1875-afk/qianxing-workspace.git');
  assert.equal(ok().remotes[0].kind, 'private-workspace'); refused('-PrepareAt', join(d, 'from-private'), '-Commit', sha);
  assert.equal(readFileSync(join(repo, 'local-only.txt'), 'utf8'), 'fixture private stand-in');
  assert.equal(git(repo, 'rev-parse', 'test-done'), sha);
});
