import { setTimeout as delay } from 'node:timers/promises';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fingerprintProgramFile, managedProgramFiles, sameProgramTree } from './program-integrity.mjs';

// Windows may briefly hold the freshly written tree open. Only retry the rename, never the transaction.
async function publishStage(stage, target) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(stage, target);
    } catch (error) {
      if (process.platform !== 'win32' || error.code !== 'EPERM' || attempt >= 3) throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

async function stat(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function programFile(info) {
  if (!info.isFile() || info.size > 2 * 1024 * 1024) throw Error('插件目录含链接或不支持的文件');
}

function scanner(manifest) {
  const files = new Set(Object.keys(manifest));
  const reviewedText = new Set([...files].filter(path => !path.endsWith('.png')));
  const directories = new Set();
  for (const name of files) {
    let parent = name;
    while (parent.includes('/')) {
      parent = parent.slice(0, parent.lastIndexOf('/'));
      directories.add(parent);
    }
  }
  return async function tree(dir, prefix = '') {
    if (!(await lstat(dir)).isDirectory()) throw Error('插件目录不是普通目录');
    const out = Object.create(null);
    const entries = await readdir(dir);
    if (prefix && !entries.length) out[prefix] = null;
    for (const name of entries) {
      const path = join(dir, name);
      const key = prefix + name;
      const entry = await lstat(path);
      if (entry.isDirectory()) {
        if (directories.has(key)) Object.assign(out, await tree(path, key + '/'));
        else out[key + '/'] = null;
      } else {
        programFile(entry);
        out[key] = files.has(key) ? fingerprintProgramFile(key, await readFile(path), reviewedText) : null;
      }
    }
    return out;
  };
}

function swapReceipt(target, prev, expected, backup) {
  // 启动过程中用户可能编辑插件。删除任一目录前都要重新核对两边。
  async function verify() {
    if (!sameProgramTree(await scanner(expected)(target), expected)) throw Error('候选内容已变化；保留不覆盖');
    if (backup && !sameProgramTree(await scanner(backup)(prev), backup)) throw Error('回退目录内容已变化；保留不覆盖');
  }
  return {
    async commit() {
      if (!backup) return;
      await verify();
      await rm(prev, { recursive: true });
    },
    async rollback() {
      await verify();
      await rm(target, { recursive: true });
      if (backup) await rename(prev, target);
    },
  };
}

export async function deployManagedLife(host, project, instance, { preview = false, previous = async () => null } = {}) {
  if (typeof instance !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(instance)) throw Error('无效插件升级标识');
  const plugins = join(host, 'plugins');
  const target = join(plugins, 'qx-life');
  // 旧安装器在两次 rename 中间退出时，这里可能只有一份可恢复的插件。
  const prev = join(host, '.qx-life-v05-restore');
  const stage = join(host, '.qx-life-stage-' + instance);
  for (const dir of [host, plugins]) {
    const info = await stat(dir);
    if (info && !info.isDirectory()) throw Error('插件根不是普通目录');
  }
  const contents = new Map();
  const expected = Object.create(null);
  for (const name of managedProgramFiles) {
    const path = join(project, name.includes('/') ? name : join('native-life', name));
    if (!(await lstat(dirname(path))).isDirectory()) throw Error('候选插件目录不是普通目录');
    programFile(await lstat(path));
    const bytes = await readFile(path);
    contents.set(name, bytes);
    expected[name] = fingerprintProgramFile(name, bytes);
  }
  const hasBackup = await stat(prev);
  const hasCurrent = await stat(target);
  const installed = hasCurrent && sameProgramTree(await scanner(expected)(target), expected);
  let prior;
  let current;
  if (hasBackup || (hasCurrent && !installed)) {
    const release = await previous();
    if (!release) throw Error('当前生活插件没有对应的上次成功版本；保留不覆盖');
    const previousTree = scanner(release);
    if (hasBackup) {
      prior = await previousTree(prev);
      if (!sameProgramTree(prior, release)) throw Error('发现无法验证的插件回退目录');
    }
    if (hasCurrent && !installed) {
      if (hasBackup) throw Error('插件升级中断且候选内容无法验证');
      current = await previousTree(target);
      if (!sameProgramTree(current, release)) throw Error('当前生活插件不是上次成功版本；保留不覆盖');
    }
  }
  if (preview) {
    let status = 'not-installed';
    if (prior) status = 'managed-interruption';
    else if (installed) status = 'already-current';
    else if (current) status = 'recognized-baseline';
    return { ok: true, status };
  }
  if (installed) return prior ? swapReceipt(target, prev, expected, prior) : null;
  await mkdir(plugins, { recursive: true, mode: 0o700 });
  if (prior) {
    await rename(prev, target);
    current = prior;
  }
  await mkdir(stage, { mode: 0o700 });
  try {
    for (const [name, bytes] of contents) {
      const path = join(stage, name);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
    }
    if (current) await rename(target, prev);
    try {
      await publishStage(stage, target);
    } catch (error) {
      if (current && !await stat(target)) await rename(prev, target);
      throw error;
    }
    return swapReceipt(target, prev, expected, current);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
