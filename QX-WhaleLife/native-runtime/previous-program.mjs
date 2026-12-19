/** Reads the one previous managed tree named by the desktop install transaction, not a release catalog. */
import { execFileSync } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fingerprintProgramFile } from './program-integrity.mjs';

const SHA = /^[a-f0-9]{40}$/u;
const sourceRoot = 'QX-WhaleLife/';
const git = (repo, args, options = {}) => execFileSync(
  'git', ['--no-optional-locks', '-C', repo, ...args],
  { windowsHide: true, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], ...options }
);
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function gitProgram(repo, sha) {
  const source = git(repo, ['show', sha + ':' + sourceRoot + 'native-runtime/program-integrity.mjs'], {
    encoding: 'utf8'
  });
  // The released manifest is a literal array. Read it as data, not executable old source.
  const list = /export const managedProgramFiles\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\);/u.exec(source)?.[1];
  const literal = /'([A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)'/gu;
  const files = [...(list ?? '').matchAll(literal)].map(([, path]) => path);
  if (!files.length || !/^\s*$/u.test(list.replace(literal, '').replace(/,/gu, ''))) {
    throw Error('上版受管文件清单不是已知静态格式');
  }
  const specs = files.map(name => sha + ':' + sourceRoot + (name.includes('/') ? name : 'native-life/' + name));
  const result = git(repo, ['cat-file', '--batch'], { input: specs.join('\n') + '\n' });
  const reviewedText = new Set(files.filter(name => !name.endsWith('.png')));
  const tree = Object.create(null);
  let read = 0;
  for (const name of files) {
    const end = result.indexOf(10, read);
    const header = end === -1 ? '' : result.toString('ascii', read, end);
    const size = Number(/^[a-f0-9]{40} blob (\d+)$/u.exec(header)?.[1]);
    const next = end + 1 + size;
    if (!Number.isSafeInteger(size) || result[next] !== 10 || Object.hasOwn(tree, name)) {
      throw Error('上版受管文件不完整');
    }
    tree[name] = fingerprintProgramFile(name, result.subarray(end + 1, next), reviewedText);
    read = next + 1;
  }
  return tree;
}

export async function previousDesktopProgram(data, project, preview = false) {
  const root = dirname(data);
  const managed = join(root, '.qx-desktop');
  const repo = join(root, 'qx-workspace');
  // Original installers pass only data and staged candidate roots to preflight.
  const program = preview ? join(managed, 'stage', 'src', 'QX-WhaleLife') : join(repo, 'QX-WhaleLife');
  if (!samePath(data, join(root, 'native-life')) || !samePath(project, program)) return null;

  const record = join(managed, preview ? 'update-pending.json' : 'update-committed.json');
  const info = await lstat(record).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || info.size > 8192) throw Error('安装更新回执不可读取');
  const proof = JSON.parse(await readFile(record, 'utf8'));
  if (!samePath(resolve(proof.root), root) || !SHA.test(proof.old) || !SHA.test(proof.target) ||
      proof.old === proof.target || proof.prior === 'absent' || (!preview && proof.candidate === 'pending')) {
    return null;
  }
  const head = git(repo, ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== (preview ? proof.old : proof.target)) return null;
  git(repo, ['merge-base', '--is-ancestor', proof.old, proof.target]);
  return gitProgram(repo, proof.old);
}
