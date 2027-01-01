import {execFileSync} from 'node:child_process';
import {isUtf8} from 'node:buffer';
import {lstatSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';

const git = (root, args, options) => execFileSync('git', ['--no-optional-locks', '-C', root, ...args], {
  maxBuffer: 64 * 1024 * 1024, ...options,
});
const records = (root, args) => git(root, args).toString().split('\0').filter(Boolean);
const kind = mode => mode === '120000' ? 'symlink' : mode === '160000' ? 'submodule' : 'file';
const none = () => false;

export function resolveCommit(root, ref) {
  return git(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).toString().trim();
}

// UTF-16 and binary blobs are metadata only. Never open links, submodules, or files that the caller excluded.
function capture(entry, bytes) {
  if (bytes.subarray(0, 8000).includes(0) || !isUtf8(bytes)) entry.binary = true;
  else entry.text = bytes.toString('utf8');
}

function commitFiles(root, sha, acceptContent) {
  const files = new Map(), blobs = new Map();
  for (const row of records(root, ['ls-tree', '-rlz', sha, '--', '.'])) {
    const tab = row.indexOf('\t'), path = row.slice(tab + 1);
    const [mode, , oid, length] = row.slice(0, tab).split(/\s+/);
    const entry = {mode, type: kind(mode), size: length === '-' ? null : Number(length), oid};
    files.set(path, entry);
    if (entry.type === 'file' && acceptContent(path, entry)) {
      if (!blobs.has(oid)) blobs.set(oid, []);
      blobs.get(oid).push(entry);
    }
  }
  if (!blobs.size) return files;
  // A single cat-file process fetches only selected unique objects; neither checkout nor temp index is necessary.
  const size = [...blobs.values()].reduce((n, items) => n + items[0].size + 128, 0);
  const batch = git(root, ['cat-file', '--batch'], {input: [...blobs.keys()].join('\n') + '\n', maxBuffer: size});
  let offset = 0;
  for (const [oid, items] of blobs) {
    const end = batch.indexOf(10, offset);
    const [id, type, len] = batch.toString('ascii', offset, end).split(' ');
    if (id !== oid || type !== 'blob' || Number(len) !== items[0].size) throw Error('Unexpected Git blob record: ' + oid);
    const bytes = batch.subarray(end + 1, end + 1 + Number(len));
    capture(items[0], bytes);
    for (const other of items.slice(1)) Object.assign(other, items[0].binary ? {binary: true} : {text: items[0].text});
    offset = end + 2 + bytes.length;
  }
  return files;
}

function workingFiles(root, acceptContent) {
  const files = new Map(), indexed = new Map(), dirs = new Map([['.', true]]);
  for (const row of records(root, ['ls-files', '--stage', '-z', '--', '.'])) {
    const tab = row.indexOf('\t'), path = row.slice(tab + 1);
    const [mode, oid, stage] = row.slice(0, tab).split(' ');
    indexed.set(path, {mode, oid: stage === '0' ? oid : null});
  }
  const changed = new Set(records(root, ['ls-files', '--modified', '-z', '--', '.']));
  const untracked = records(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']);
  function realDirectory(dir) {
    if (!dirs.has(dir)) dirs.set(dir, realDirectory(dirname(dir)) && lstatSync(join(root, dir), {throwIfNoEntry: false})?.isDirectory() === true);
    return dirs.get(dir);
  }
  for (const path of new Set([...indexed.keys(), ...untracked])) {
    if (!realDirectory(dirname(path)) || path.endsWith('/')) continue;
    const absolute = join(root, path), st = lstatSync(absolute, {throwIfNoEntry: false});
    if (!st) continue;
    const old = indexed.get(path), oid = old && !changed.has(path) ? old.oid : null;
    let type = null;
    if (st.isSymbolicLink() || (oid && old.mode === '120000')) type = 'symlink';
    else if (st.isFile()) type = 'file';
    else if (old?.mode === '160000' && st.isDirectory()) type = 'submodule';
    if (!type) continue;
    let mode = '160000';
    if (type === 'file') {
      if (oid && kind(old.mode) === 'file') mode = old.mode;
      else mode = st.mode & 0o111 ? '100755' : '100644';
    } else if (type === 'symlink') {
      mode = '120000';
    }
    const entry = {type, mode, oid, size: type === 'submodule' ? null : st.size};
    if (type === 'file' && acceptContent(path, entry)) capture(entry, readFileSync(absolute));
    files.set(path, entry);
  }
  return files;
}

export function readSnapshot(root, ref, acceptContent = none) {
  const revision = ref == null ? null : resolveCommit(root, ref);
  return {revision, files: revision ? commitFiles(root, revision, acceptContent) : workingFiles(root, acceptContent)};
}

function gitChanges(root, target) {
  const args = ['diff', '--no-ext-diff', '--no-textconv', '--relative', '--name-status', '-z', '--find-renames', ...target, '--', '.'];
  const fields = records(root, args), changes = [];
  for (let i = 0; i < fields.length;) {
    const code = fields[i++], path = fields[i++], status = code[0];
    if (status === 'R') changes.push({status, before: path, after: fields[i++], similarity: Number(code.slice(1)), via: 'git'});
    else if (status === 'A') changes.push({status, after: path});
    else if (status === 'D') changes.push({status, before: path});
    else changes.push({status, before: path, after: path});
  }
  return changes;
}

function worktreeChanges(root, base, before, after) {
  const changes = [], added = new Map(), deleted = new Map();
  for (const [path, left] of before) {
    const right = after.get(path);
    if (!right) deleted.set(path, left);
    else if (left.type !== right.type) changes.push({status: 'T', before: path, after: path});
    else if (left.mode !== right.mode || !(right.oid ? left.oid === right.oid : right.text != null && right.text === left.text)) {
      changes.push({status: 'M', before: path, after: path});
    }
  }
  for (const [path, right] of after) if (!before.has(path)) added.set(path, right);
  function move(oldPath, newPath, via, similarity) {
    changes.push({status: 'R', before: oldPath, after: newPath, via, ...(similarity == null ? {} : {similarity})});
    added.delete(newPath);
    deleted.delete(oldPath);
  }
  if (added.size && deleted.size) {
    for (const row of gitChanges(root, ['--cached', base])) {
      if (row.status === 'R' && added.has(row.after) && deleted.has(row.before) && added.get(row.after).type === deleted.get(row.before).type) {
        move(row.before, row.after, 'index', added.get(row.after).oid ? row.similarity : null);
      }
    }
    // Before git add, a move is D + untracked. Pair only a unique identical source on both sides.
    const keyed = items => {
      const byText = new Map();
      for (const [path, entry] of items) if (entry.text) {
        const key = entry.text.replaceAll('\r\n', '\n');
        byText.set(key, byText.has(key) ? null : path);
      }
      return byText;
    };
    const oldByText = keyed(deleted);
    for (const [text, newPath] of keyed(added)) {
      const oldPath = oldByText.get(text);
      if (oldPath && newPath) {
        const exact = deleted.get(oldPath).text === added.get(newPath).text;
        move(oldPath, newPath, exact ? 'unique-identical-text' : 'unique-eol-normalized-text', 100);
      }
    }
  }
  for (const path of deleted.keys()) changes.push({status: 'D', before: path});
  for (const path of added.keys()) changes.push({status: 'A', after: path});
  return changes.sort((a, b) => (a.after ?? a.before).localeCompare(b.after ?? b.before, 'en'));
}

export function changedFiles(root, base, head = null, snapshots = {}) {
  const sha = resolveCommit(root, base);
  if (head != null) return gitChanges(root, [sha, resolveCommit(root, head)]);
  const before = snapshots.before ?? readSnapshot(root, sha), after = snapshots.after ?? readSnapshot(root, null);
  return worktreeChanges(root, sha, before.files, after.files);
}
