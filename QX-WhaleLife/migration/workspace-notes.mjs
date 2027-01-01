/** 本地工作区 Markdown 笔记与生活权限（只读、工作区、完全）配置读写及检索门禁；拒绝符号链接与敏感路径，并在异步写入前复核 stillOwner，依赖 recall.mjs 与 letter-access.mjs。 */
import {open, lstat, realpath, opendir, rm, writeFile, rename} from 'node:fs/promises';
import {join, dirname, isAbsolute, resolve, relative, sep} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {isNoRecallTurn, noRecallText, recallTopic} from './recall.mjs';
import { PRIVATE_SECRET_RE as secrets } from './format.mjs';

export {parseOrdinal, mentionsLetters, letterTurnAccess, parseLetterRef, letterPage} from './letter-access.mjs';

const localNote = /^[^<>:"/\\|?*\x00-\x1f.][^<>:"/\\|?*\x00-\x1f]{0,115}\.md$/iu;
const norm = v => v.normalize('NFKC').toLowerCase();

export function inventoryIntent(query) {
  return {
    memory: /(?:还有|有没有|保留了?|带了?|迁了?|导入了?|查一下|哪些|多少).{0,12}(?:记忆|回忆)|(?:记忆|回忆).{0,8}(?:有吗|多少|哪些|迁过来|导入)|^(?:你)?(?:还)?记得(?:(?:搬家|迁移)(?:前|后)(?:还有|还|都)?|还|都)?(?:什么|哪些|多少)(?:吗|呢|啊)?[？?。！!\s]*$/u.test(query),
    assets: /(?:生活资产|资产库|搬来.{0,10}(?:图片|照片|声音|相册)|相册.{0,10}(?:多少|哪些|有什么)|(?:多少|哪些|有什么).{0,8}(?:相册|图片|声音))/u.test(query),
  };
}

export const workspaceQuery = query => query.match(/^(?:你|能|可以|帮我|请|到|在)*(?:(?:查(?:一下|找|查)?|搜索|检索|看看|读(?:一下|取)?|翻(?:一下|翻)?|打开)(?:本地|本机|我的)?工作区|(?:本地|本机)?工作区(?:里|中)?(?:查(?:一下|找|查)?|搜索|检索|看看|读(?:一下|取)?|翻翻|打开))(?:的)?(?:记忆(?:库)?|笔记|文件)?(?:[：:\s]+|里[的面]?|的)?(.{2,160})$/u)?.[1]?.trim() ?? null;
const workspaceSource = '(?:我的\\s*)?(?:(?:本地|本机)的?\\s*)?(?:生活)?工作区(?:的?(?:笔记|文件|资料|内容|记忆(?:库)?))?';
const noWorkspace = '(?:请)?(?:不要|不必|不需要|无需|不用|别|请勿|不许|不)';
const noWorkspaceRead = noWorkspace+'(?:再|去)?(?:查找|查阅|查看|查询|读取|阅读|使用|搜索|检索|引用|翻阅|打开|访问|查|读|看|翻|用)';
const noWorkspaceShare = noWorkspace+'(?:把|将)\\s*'+workspaceSource+'\\s*(?:发送|发|传|交|送|提供|分享)(?:给|到|至)(?:当前的?)?(?:聊天)?模型';
const workspaceOptOut = new RegExp(noWorkspaceRead+'\\s*'+workspaceSource+'|'+workspaceSource+'\\s*'+noWorkspaceRead+'|'+noWorkspaceShare, 'gu');

export function workspacePermission(query) {
  if (typeof query !== 'string')return {text: query, allowed: false};
  const kept = query.replace(workspaceOptOut, ' ');
  return {text: kept, allowed: kept === query};
}

async function bounded(file, max, signal) {
  const at = await lstat(file);
  // 读取工作区笔记前拒绝符号链接、硬链接与超大文件，防止越权读取工作区外内容。
  if (!at.isFile() || at.isSymbolicLink() || at.nlink !== 1 || at.size>max)return null;
  const h = await open(file, 'r');
  try {
    const opened = await h.stat();
    if (at.ino !== opened.ino || at.dev !== opened.dev || opened.size !== at.size)return null;
    signal?.throwIfAborted();
    const b = Buffer.alloc(at.size+1); const {bytesRead} = await h.read(b, 0, b.length, 0);
    return bytesRead !== at.size ? null : new TextDecoder('utf-8', {fatal: true}).decode(b.subarray(0, bytesRead));
  } finally {await h.close();}
}

const configName = 'qx-workspace-notes.json';
const folderMode = mode => mode === 'explicit' || mode === 'topic';
const skipped = /(?:^\.|^(?:node_modules|dist|build|target|__pycache__|venv|appdata|windows|program files(?: \(x86\))?|plugins|src|code|engineering|工程|开发|群聊|群消息|group[s]?|QQ|dsh|codex|secret[s]?|credentials?|\.?env)$|^(?:AGENTS|CLAUDE|GEMINI|MAINTENANCE|README|SKILL|CONTRIBUTING)\.|密码|密钥|凭据|口令|private[_-]?key|api[_-]?key)/iu;

async function directoryOf(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.length>480 || /^[\\/]{2}|[\x00-\x1f]/u.test(directory) ||
    (process.platform === 'win32' && !/^[a-z]:[\\/]/iu.test(directory)))throw Error('invalid directory');
  const path = resolve(directory);
  if (path === dirname(path) || path === homedir() || skipped.test(path.split(sep).at(-1)) || path.split(sep).some(part => /^\.|^(?:node_modules|工程|群聊|QQ|dsh)$/iu.test(part)) ||
     !(await lstat(path)).isDirectory())throw Error('invalid directory');
  const canonical = await realpath(path);
  if (canonical !== path) {
    if (process.platform !== 'win32' || canonical.toLowerCase() !== path.toLowerCase() || canonical.toLowerCase() === homedir().toLowerCase())throw Error('invalid directory');
    // A case-only match on Windows is valid, but must not admit a junction.
    for (let dir = path; dir !== dirname(dir); dir = dirname(dir))
      if (!(await lstat(dir)).isDirectory())throw Error('invalid directory');
  }
  return canonical;
}

async function loadConfig(dataRoot, signal) {
  let text;
  try {text = await bounded(join(dataRoot, configName), 16384, signal);}
  catch (e) {if (e.code === 'ENOENT')return {}; throw e;}
  const config = JSON.parse(text ?? 'null');
  if (!config || typeof config !== 'object' || Array.isArray(config))throw Error('invalid config');
  return config;
}

async function folderFiles(root, signal) {
  const files = [], queue = [root];
  let visited = 0, partial = false;
  while (queue.length) {
    signal?.throwIfAborted();
    const dir = queue.shift();
    try {
      if (await realpath(dir) !== dir) {partial = true; continue;}
      try {await lstat(join(dir, '.git')); if (dir === root)throw Error('engineering root'); continue;}
      catch (e) {if (e.code !== 'ENOENT')throw e;}
      for await(const entry of await opendir(dir)) {
        if (++visited>2048 || files.length >= 256)return {files, partial: true};
        if (skipped.test(entry.name) || entry.isSymbolicLink())continue;
        const path = join(dir, entry.name), name = relative(root, path);
        if (entry.isDirectory()) {
          if (name.split(sep).length <= 4)queue.push(path);
          else partial = true;
        } else if (entry.isFile() && name.length <= 150 && /\.(?:md|txt)$/iu.test(name))files.push(name.split(sep).join('/'));
      }
    } catch (e) {if (dir === root)throw e; partial = true;}
  }
  return {files, partial};
}

async function workspaceBinding(dataRoot, signal, access = 'local', configRead = loadConfig(dataRoot, signal)) {
  let mode = 'list';
  try {
    const config = await configRead;
    mode = config.folder?.mode ?? 'list';
    if (access === 'topic' && mode !== 'topic')return null;
    if (mode === 'off' || mode === 'list' && !config.directory)return {status: '未挂载', mode};
    if (folderMode(mode)) {
      const root = await directoryOf(config.folder.directory);
      return {status: '已挂载', mode, root, ...await folderFiles(root, signal)};
    }
    if (mode !== 'list' || !isAbsolute(config.directory) || !Array.isArray(config.files) || config.files.length>64 ||
      config.files.some(n => typeof n !== 'string' || !localNote.test(n)))throw Error('invalid');
    const root = await realpath(config.directory);
    if (resolve(config.directory) !== root)throw Error('invalid directory');
    return {status: '已挂载', mode, root, files: [...new Set(config.files)]};
  } catch {
    signal?.throwIfAborted();
    return {status: '挂载不可读或配置无效', mode};
  }
}

export async function workspaceNotesStatus(dataRoot, signal) {
  const configRead = loadConfig(dataRoot, signal);
  const { status, files, mode, root, partial } = await workspaceBinding(dataRoot, signal, 'local', configRead);
  return { status, files: files?.length ?? 0, mode, directory: root ?? '', partial: !!partial,
    permission: await readLifePermission(configRead, signal),
    externalDirectory: (await configRead.catch(() => ({}))).externalDirectory ?? '' };
}

const lifePermissions = ['read-only', 'workspace', 'full'];
export function lifePermissionAllows(mode, required) {
  return lifePermissions.indexOf(mode) >= lifePermissions.indexOf(required);
}
export function lifePermission(dataRoot, signal) {
  return readLifePermission(loadConfig(dataRoot, signal), signal);
}

function configuredLifePermission(config) {
  if (config.permission === undefined || config.permission === 'full') return 'full';
  return config.permission === 'workspace' && config.readOnly !== true ? 'workspace' : 'read-only';
}

async function readLifePermission(configRead, signal) {
  try {
    return configuredLifePermission(await configRead);
  } catch (error) {
    signal?.throwIfAborted();
    // Missing config returns {} in loadConfig (-> 'full'). A corrupted/unreadable existing
    // config must fail conservatively rather than silently escalating to 'full'.
    return 'read-only';
  }
}

async function saveConfig(dataRoot, config, signal, stillOwner) {
  const path = join(dataRoot, configName), temp = path+'.'+randomUUID()+'.tmp';
  const json = JSON.stringify(config);
  if (Buffer.byteLength(json)>16384)throw Error('configuration too long');
  await writeFile(temp, json, {flag: 'wx', mode: 0o600});
  try {
    if (!await stillOwner())throw Error('stale session');
    signal?.throwIfAborted();
    await rename(temp, path);
  } finally {await rm(temp, {force: true});}
}

export async function configureLifePermission(dataRoot, permission, signal, stillOwner) {
  if (!lifePermissions.includes(permission))throw Error('invalid permission');
  const config = await loadConfig(dataRoot, signal);
  // The previous release reads 'workspace' as read-only; never let rollback grant full access.
  config.permission = permission === 'read-only' ? 'workspace' : permission;
  if (permission === 'read-only') config.readOnly = true;
  else delete config.readOnly;
  await saveConfig(dataRoot, config, signal, stillOwner);
}

export async function externalFileRoot(dataRoot, signal) {
  const config = await loadConfig(dataRoot, signal);
  if (!config.externalDirectory || configuredLifePermission(config) !== 'full') return null;
  return directoryOf(config.externalDirectory);
}

export async function configureExternalFileRoot(dataRoot, directory, signal, stillOwner) {
  const config = await loadConfig(dataRoot, signal);
  if (directory === '') delete config.externalDirectory;
  else config.externalDirectory = await directoryOf(directory);
  await saveConfig(dataRoot, config, signal, stillOwner);
}

export async function configureWorkspace(dataRoot, {directory, mode}, signal, stillOwner) {
  const config = await loadConfig(dataRoot, signal);
  if (mode === 'list')delete config.folder;
  else if (mode === 'off')config.folder = {mode};
  else {
    if (!folderMode(mode))throw Error('invalid mode');
    const root = await directoryOf(directory);
    await folderFiles(root, signal);
    config.folder = {directory: root, mode};
  }
  await saveConfig(dataRoot, config, signal, stillOwner);
}

export async function readWorkspaceNotes(dataRoot, query, signal, access = 'local') {
  const q = access === 'topic' ? recallTopic(query).topic : norm(query);
  if (access === 'topic' && !q)return null;
  const binding = await workspaceBinding(dataRoot, signal, access);
  if (!binding)return null;
  if (!binding.files)return access === 'topic' ? null : {status: binding.status, items: []};
  const {root, files} = binding;
  const tokens = new Set();
  for (const chunk of q.match(/[\p{Script=Han}]+|[a-z0-9_-]{2,}/gu) ?? []) {
    if (/^[a-z0-9_-]+$/u.test(chunk)) {tokens.add(chunk); continue;}
    for (let i = 0; i<chunk.length-1; i++) {const token = chunk.slice(i, i+2);
      if (!/^(?:查询|检索|一下|工作|作区|记忆|笔记|以前|我的|你的|什么|有关|相关|本地|看看|是否|有没|记得|还记|你还|之前|我们|你知|知道)$/u.test(token))tokens.add(token);}
  }
  const matches = [];
  let partial = binding.partial;
  const scan = async file => {
    try {
      const path = join(root, file);
      if (await realpath(path) !== path) {partial = true; return;}
      const text = await bounded(path, binding.mode === 'list' ? 32768 : 131072, signal);
      if (text === null || secrets.test(text) || text.includes('\0')) {partial = true; return;}
      const title = norm(file.replace(/\.[^.]+$/u, ''));
      const titleScore = [...tokens].filter(t => title.includes(t)).length*3;
      let best = null;
      const lines = text.split(/\r?\n/u);
      for (let i = 0; i<lines.length; i++) {
        const line = lines[i].trim();
        if (!line || /^(?:[#\x60~]|---)/u.test(line))continue;
        const s = norm(line), score = (s.includes(q) ? 16 : 0)+[...tokens].filter(t => s.includes(t)).length;
        if ((score || titleScore) && (!best || score>best.score)) {
          const pos = Math.max(0, s.indexOf(q)-80);
          best = {score, line: i+1, text: line.slice(pos, pos+480)};
        }
      }
      if (best && titleScore+best.score >= (access === 'topic' ? 4 : 2))matches.push({...best, file, score: titleScore+best.score});
    } catch {signal?.throwIfAborted(); partial = true;}
  };
  for (let i = 0; i<files.length; i += 8) {
    signal?.throwIfAborted();
    await Promise.all(files.slice(i, i+8).map(scan));
  }
  if (access === 'topic' && !matches.length)return null;
  return {status: partial ? '已挂载（部分文件不可读、被排除或超过范围）' : '已挂载',
    items: matches.sort((a, b) => b.score-a.score || a.file.localeCompare(b.file)).slice(0, 3)
      .map(({file, line, text}) => ({file, line, text}))};
}

export async function listWorkspaceNotes(dataRoot, signal) {
  const binding = await workspaceBinding(dataRoot, signal);
  return {status: binding.status, mode: binding.mode, partial: !!binding.partial,
    files: binding.files ? binding.files.slice(0, 256) : [],
    total: binding.files?.length ?? 0};
}

export async function readWorkspaceNote(dataRoot, file, signal) {
  if (typeof file !== 'string' || !file || file.length>150)return {status: '文件名无效'};
  const binding = await workspaceBinding(dataRoot, signal);
  if (!binding.files)return {status: binding.status, files: []};
  if (!binding.files.includes(file))return {status: '不在已指定的工作区资料范围内', file};
  const path = join(binding.root, file);
  try {
    if (await realpath(path) !== path)return {status: '原文件路径已变化，未打开', file};
    const text = await bounded(path, binding.mode === 'list' ? 32768 : 131072, signal);
    if (text === null || text.includes('\0'))return {status: '原文件不是可读的 UTF-8 文本或超过大小上限', file};
    if (secrets.test(text))return {status: '原文件含凭据类字段，已排除，未返回正文', file};
    return {status: '已读取', file, text};
  } catch (error) {
    signal?.throwIfAborted();
    return {status: '原文件读取失败或暂不可用，不是不存在', file};
  }
}
