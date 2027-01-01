/** 千星个人空间中的真实文件；历史资产和长期记忆仍由各自的原库提供。 */
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { randomUUID } from 'node:crypto';
import { externalFileRoot, lifePermission, lifePermissionAllows } from '../migration/workspace-notes.mjs';

const PAGE_BYTES = 8192;
const decoder = () => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const writable = new Set(['write', 'mkdir', 'move']);
const source = '个人文件';
const storedRoot = 'personal-space';

function fault(code, message) {
  return Object.assign(new Error(message), { code, homeError: true });
}

function location(root, value, allowRoot = false) {
  if (typeof value !== 'string' || value.includes('\0') || win32.isAbsolute(value) ||
      value.split(/[\\/]/u).some(part => part === '..' || part.includes(':'))) {
    throw fault('outside', '请使用个人空间内的相对路径。');
  }
  const path = resolve(root, value.replaceAll('\\', '/'));
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || (!rel && !allowRoot)) {
    throw fault('outside', '请选择个人空间内的文件或子目录。');
  }
  // A junction or symlink is not an implicit grant to its target, including an existing final entry.
  if (process.platform === 'win32' && rel.split(sep).some(part => /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) {
    throw fault('path', '请使用普通的 Windows 文件名。');
  }
  let at = root;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    at = join(at, part);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) throw fault('link', '个人空间中的链接不会被跟随。');
  }
  return { path, name: rel.split(sep).join('/') };
}

function item(root, path) {
  const stat = lstatSync(path, { bigint: true });
  let kind = 'other';
  if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1n)) kind = 'link';
  else if (stat.isFile()) kind = 'file';
  else if (stat.isDirectory()) kind = 'directory';
  return {
    path: relative(root, path).split(sep).join('/'), name: basename(path), kind, source,
    bytes: kind === 'file' ? Number(stat.size) : null, modifiedAt: Number(stat.mtimeMs),
    revision: [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
  };
}

function list(root, path) {
  return readdirSync(path).map(name => item(root, join(path, name)))
    .sort((a, b) => (b.kind === 'directory') - (a.kind === 'directory') || a.name.localeCompare(b.name, 'zh'));
}

function readPage(root, path, offset = 0) {
  const meta = item(root, path);
  if (meta.kind !== 'file') throw fault('not-file', '请选择普通文件。');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > meta.bytes) throw fault('offset', '读取位置无效。');
  const handle = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(Math.min(meta.bytes - offset, PAGE_BYTES + 3));
    const size = readSync(handle, buf, 0, buf.length, offset);
    let end = Math.min(size, PAGE_BYTES);
    // Never cut a UTF-8 character in half; offsets refer to original file bytes, including CRLF.
    while (end < size && (buf[end] & 0xc0) === 0x80) end++;
    const raw = buf.subarray(0, end);
    let text;
    try {
      if (!raw.includes(0)) text = decoder().decode(raw);
    } catch (error) {
      if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
    }
    if (text === undefined) return { ...meta, contentKind: 'metadata', reason: '不是可直接阅读的 UTF-8 文本。' };
    const next = offset + end;
    return { ...meta, contentKind: offset === 0 && next === meta.bytes ? 'full' : 'partial',
      text, offset, nextOffset: next < meta.bytes ? next : null };
  } finally { closeSync(handle); }
}

function search(root, path, query) {
  if (typeof query !== 'string' || !query.trim()) throw fault('query', '请输入文件名或正文片段。');
  const needle = query.trim().toLocaleLowerCase(), matches = [], pending = [path];
  let visited = 0, readBytes = 0, skipped = 0;
  while (pending.length) {
    for (const entry of list(root, pending.pop())) {
      if (++visited > 1000 || matches.length === 50) return { entries: matches, partial: true, skipped };
      const file = join(root, entry.path);
      if (entry.kind === 'directory') pending.push(file);
      if (entry.name.toLocaleLowerCase().includes(needle)) {
        matches.push({ ...entry, matched: 'name' });
        continue;
      }
      if (entry.kind !== 'file') continue;
      let pos = 0, tail = '';
      while (pos !== null) {
        if (readBytes >= 4 * 1024 * 1024) return { entries: matches, partial: true, skipped };
        const page = readPage(root, file, pos);
        readBytes += page.nextOffset === undefined ? Math.min(PAGE_BYTES, entry.bytes) :
          (page.nextOffset ?? entry.bytes) - pos;
        if (page.contentKind === 'metadata') { skipped++; break; }
        const chunk = tail + page.text.toLocaleLowerCase();
        if (chunk.includes(needle)) { matches.push({ ...entry, matched: 'text' }); break; }
        tail = needle.length > 1 ? chunk.slice(1 - needle.length) : '';
        pos = page.nextOffset;
      }
    }
  }
  return { entries: matches, partial: false, skipped };
}

function save(root, target, op) {
  if (typeof op.text !== 'string') throw fault('text', '请提供要保存的正文。');
  if (op.revision === undefined) {
    writeFileSync(target, op.text, { flag: 'wx', mode: 0o600 });
  } else {
    const old = item(root, target);
    if (old.kind !== 'file' || old.revision !== op.revision) throw fault('changed', '文件已更改，请重新阅读后再保存。');
    const temp = join(dirname(target), '.' + randomUUID() + '.tmp');
    try {
      writeFileSync(temp, op.text, { flag: 'wx', mode: 0o600 });
      renameSync(temp, target);
    } finally { rmSync(temp, { force: true }); }
  }
  return item(root, target);
}

const fileErrors = {
  ENOENT: '这个位置没有找到文件或目录。',
  EEXIST: '这个名字已经存在，没有覆盖。',
  ENOTDIR: '所选位置不是目录。',
  EISDIR: '请选择普通文件。',
  EACCES: '本机账户不能访问这个位置。',
  EPERM: '本机没有允许这次文件操作。',
  ENOSPC: '磁盘空间不足，未能保存。',
  EBUSY: '文件正在被其他程序占用，请稍后再试。',
  ENAMETOOLONG: '文件路径或名称过长，无法操作。',
};

export function personalFiles(dataRoot, op, mayWrite, externalRoot = null) {
  try {
    const action = op?.action;
    if (!['list', 'read', 'search'].includes(action) && !writable.has(action)) throw fault('action', '不支持这个个人空间操作。');
    if (writable.has(action) && !mayWrite) throw fault('read-only', '当前仅可查看，个人文件没有更改。');
    const external = op.space === 'external';
    if (op.space && !['home', 'external'].includes(op.space)) throw fault('space', '未知的文件空间。');
    if (external && !externalRoot) throw fault('outside', '没有可用的外部目录授权。');
    const root = external ? externalRoot : join(realpathSync(dataRoot), storedRoot);
    const { path, name } = location(root, op.path ?? '', action === 'list' || action === 'search');
    if (!existsSync(root)) {
      if (external) throw fault('ENOENT', '授权的外部目录当前不存在。');
      if (writable.has(action)) mkdirSync(root);
      else if (!name && (action === 'list' || action === 'search')) return { ok: true, path: '', entries: [], source };
    }
    switch (action) {
      case 'list': {
        const offset = op.offset ?? 0;
        if (!Number.isSafeInteger(offset) || offset < 0) throw fault('offset', '目录页码无效。');
        const entries = list(root, path);
        return { ok: true, path: name, source, entries: entries.slice(offset, offset + 50),
          nextOffset: offset + 50 < entries.length ? offset + 50 : null };
      }
      case 'read': return { ok: true, ...readPage(root, path, op.offset) };
      case 'search': return { ok: true, path: name, source, ...search(root, path, op.query) };
      case 'write': return { ok: true, ...save(root, path, op) };
      case 'mkdir': mkdirSync(path); break;
      case 'move': {
        const next = location(root, op.to);
        if (lstatSync(next.path, { throwIfNoEntry: false })) throw fault('EEXIST', fileErrors.EEXIST);
        renameSync(path, next.path);
        return { ok: true, ...item(root, next.path) };
      }
    }
    return { ok: true, ...item(root, path) };
  } catch (error) {
    const reason = error.homeError ? error.message : fileErrors[error.code];
    if (!reason) throw error;
    return { ok: false, code: error.code, error: reason };
  }
}

export async function accessHomeFiles(dataRoot, operation, signal, stillOwner) {
  if (!await stillOwner()) return { ok: false, code: 'scope', error: '请回到当前千星的本机私人会话。' };
  const permission = await lifePermission(dataRoot, signal);
  const externalRoot = operation?.space === 'external' && permission === 'full'
    ? await externalFileRoot(dataRoot, signal) : null;
  signal?.throwIfAborted();
  return { ...personalFiles(dataRoot, operation, lifePermissionAllows(permission, 'workspace'), externalRoot),
    permission, space: operation?.space ?? 'home' };
}

export const homeFileTool = {
  name: 'qx_home',
  description: '这是你在 WhaleLife 里的个人文件夹，在换模型、换会话或重启后仍保留。' +
    'list 从根目录浏览，read 读正文（若有 nextOffset 用它续读），search 搜索文件名与正文。' +
    'write 创建笔记；修改已有文件带上刚读取的 revision。mkdir 建目录，move 用 to 移动或改名。' +
    '文件不会自动成为长期记忆；旧信、日记与相册请从 qx_read_local_memory 查原件。',
  schema: {
    type: 'object', required: ['action'], additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['list', 'read', 'search', 'write', 'mkdir', 'move'] },
      space: { type: 'string', enum: ['home', 'external'] }, path: { type: 'string' }, to: { type: 'string' }, text: { type: 'string' }, revision: { type: 'string' },
      offset: { type: 'integer', minimum: 0 }, query: { type: 'string' },
    },
  },
};
