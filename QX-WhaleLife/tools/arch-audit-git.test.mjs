import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {lstatSync, mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {changedFiles, readSnapshot, resolveCommit} from './arch-audit-git.mjs';

function setup(t) {
  const repo = mkdtempSync(join(tmpdir(), 'qx-audit-git-')), root = join(repo, '示例 project');
  t.after(() => rmSync(repo, {recursive: true, force: true}));
  mkdirSync(root);
  const git = (...args) => execFileSync('git', ['-c','user.email=fixture@example.invalid','-c','user.name=Fixture','-C', repo, ...args], {encoding:'utf8'}).trim();
  git('init', '--quiet'); git('config', 'core.autocrlf', 'false');
  const put = (path, data) => { mkdirSync(dirname(join(root, path)), {recursive:true}); writeFileSync(join(root,path), data); };
  const commit = msg => { git('add','--all'); git('commit','-qm',msg); return git('rev-parse','HEAD'); };
  const source = p => p.endsWith('.js');
  return {root, git, put, commit, source};
}

test('compare real Git snapshots: nested root, Unicode rename, deleted file, binary and metadata-only blobs', t => {
  const {root, git, put, commit, source} = setup(t);
  put('legacy-v7/名字.js','export const a = 1;\n');
  put('remove.js','old\n'); put('image.js',Buffer.from([65,0,66])); put('.env','unreported');
  writeFileSync(join(root,'..','outside.js'),'outside\n');
  const base = commit('base');
  mkdirSync(join(root, 'feature')); git('mv','示例 project/legacy-v7/名字.js','示例 project/feature/名字.js');
  rmSync(join(root,'remove.js')); put('new.js','// comment only\n'); const head = commit('after');
  const old = readSnapshot(root, base.slice(0,8), source), now = readSnapshot(root, head, source);
  assert.equal(resolveCommit(root, base.slice(0,8)),base);
  assert.equal(old.files.get('legacy-v7/名字.js').text,'export const a = 1;\n');
  assert.equal(old.files.get('.env').text,undefined); assert.ok(old.files.get('.env').oid);
  assert.equal(old.files.get('image.js').binary,true); assert.equal(old.files.get('image.js').text,undefined);
  assert.equal(now.files.has('outside.js'),false);
  const moves = changedFiles(root, base, head);
  assert.deepEqual(moves.find(x=>x.status === 'R'),{status:'R',before:'legacy-v7/名字.js',after:'feature/名字.js',similarity:100,via:'git'});
  assert.deepEqual(moves.find(x=>x.status==='D'),{status:'D',before:'remove.js'});
  assert.deepEqual(moves.find(x=>x.status==='A'),{status:'A',after:'new.js'});
  assert.deepEqual(changedFiles(root, head, head), []);
});

test('working tree includes staged/unstaged/untracked, omits ignored and pairs a unique unstaged move', t => {
  const {root,git,put,commit,source} = setup(t);
  put('old.js','export const x = 2;\n'); put('edit.js','base\n'); put('drop.js','delete\n'); put('kept.png','binary stub');
  put('.gitignore','ignored-*.js\n'); const base = commit('base');
  renameSync(join(root,'old.js'),join(root,'new.js')); rmSync(join(root,'drop.js'));
  put('edit.js','index\n'); git('add','--all','示例 project/edit.js'); put('edit.js','working\n');
  put('stage.js','staged\n'); git('add','--all','示例 project/stage.js'); put('untracked.js','untracked\n');
  put('ignored-a.js','must not read'); put('secret.sqlite','not source\n');
  const before = readSnapshot(root,base,source), after = readSnapshot(root,null,source);
  assert.equal(after.revision,null); assert.equal(after.files.has('ignored-a.js'),false);
  assert.equal(after.files.get('edit.js').text,'working\n'); assert.equal(after.files.get('secret.sqlite').oid,null);
  assert.equal(after.files.get('secret.sqlite').text,undefined); assert.equal(after.files.get('kept.png').oid,before.files.get('kept.png').oid);
  const changes = changedFiles(root,base,null,{before,after});
  assert.deepEqual(changes.filter(x=>x.status==='R'),[{status:'R',before:'old.js',after:'new.js',via:'unique-identical-text',similarity:100}]);
  assert.deepEqual(changes.filter(x=>x.status==='M'),[{status:'M',before:'edit.js',after:'edit.js'}]);
  assert.deepEqual(changes.filter(x=>x.status==='D'),[{status:'D',before:'drop.js'}]);
  assert.deepEqual(changes.filter(x=>x.status==='A').map(x=>x.after).sort(),['secret.sqlite','stage.js','untracked.js']);
});

test('staged rename hints survive a later edit without claiming an outdated similarity; duplicate moves stay unpaired', t => {
  const {root,git,put,commit,source}=setup(t);
  put('one.js','same text\n'); put('two.js','same text\n'); put('staged.js','first\n'); const base=commit('base');
  git('mv','示例 project/staged.js','示例 project/edited.js'); put('edited.js','changed again\n');
  rmSync(join(root,'one.js')); rmSync(join(root,'two.js')); put('merged.js','same text\n');
  const before=readSnapshot(root,base,source), after=readSnapshot(root,null,source);
  const changes=changedFiles(root,base,null,{before,after});
  assert.deepEqual(changes.filter(x=>x.status==='R'),[{status:'R',before:'staged.js',after:'edited.js',via:'index'}]);
  assert.equal(changes.filter(x=>x.status==='D').length,2);
});

test('a linked path is metadata, and a tracked directory replaced by a link is never traversed', t => {
  const {root,put,commit,source} = setup(t); put('dir/hit.js','inside'); put('target.js','only by its real name');
  const windows = process.platform === 'win32';
  if (!windows) symlinkSync('target.js',join(root,'link.js'));
  const base = commit('base');
  if (!windows) assert.equal(readSnapshot(root,base,source).files.get('link.js').type,'symlink');
  const outside = join(root,'..','outside'); mkdirSync(outside); writeFileSync(join(outside,'hit.js'),'outside');
  const linked = join(root,'dir');
  renameSync(linked,join(root,'..','saved-dir')); symlinkSync(outside,linked,windows ? 'junction' : 'dir');
  assert(lstatSync(linked).isSymbolicLink());
  const now=readSnapshot(root,null,source).files;
  if (!windows) assert.equal(now.get('link.js').text,undefined);
  assert.equal(now.has('dir/hit.js'),false);
});

test('worktree compares final bytes (not intermediate index) and identifies EOL-only unstaged moves explicitly', t => {
  const {root,git,put,commit,source}=setup(t);
  put('event.js','export const event = 1;\n'); put('before.js','// module\nconst n=2;\n');
  const base=commit('base');
  put('event.js','different staged version\n'); git('add','示例 project/event.js');
  put('event.js','export const event = 1;\n');
  rmSync(join(root,'before.js')); put('after.js','// module\r\nconst n=2;\r\n');
  const before=readSnapshot(root,base,source), after=readSnapshot(root,null,source);
  assert.deepEqual(changedFiles(root,base,null,{before,after}),[
    {status:'R',before:'before.js',after:'after.js',via:'unique-eol-normalized-text',similarity:100}
  ]);
});

test('staged executable-bit change remains visible even when the working filesystem ignores mode bits', t => {
  const {root,git,put,commit,source}=setup(t);
  git('config','core.filemode','false'); put('program.js','console.log(1);\n'); const base=commit('base');
  git('update-index','--chmod=+x','示例 project/program.js');
  const before=readSnapshot(root,base,source), after=readSnapshot(root,null,source);
  assert.equal(before.files.get('program.js').mode,'100644'); assert.equal(after.files.get('program.js').mode,'100755');
  assert.deepEqual(changedFiles(root,base,null,{before,after}),[{status:'M',before:'program.js',after:'program.js'}]);
});
