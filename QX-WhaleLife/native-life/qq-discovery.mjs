/** 扫描本机已知 SnowCat/NapCat OneBot11 配置文件以提供候选连接；只读发现绝不主动建连，供 qq-native 与 qq-api 选用。 */
import {readdir, lstat, readFile, realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, parse, resolve} from 'node:path';

const absent = error => ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code);
const cfgName = /^onebot11_([1-9][0-9]{0,19})\.json$/u;
async function entries(path) {
  try {return await readdir(path, {withFileTypes: true});}
  catch (error) {if (absent(error))return []; throw error;}
}

async function localChoices(dataRoot) {
  if (process.platform !== 'win32')return [];
  const paths = new Map();
  for (const home of [process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean)) {
    for (const name of ['SnowCat', 'NapCat'])paths.set(join(home, name, 'config'), name);
  }
  // Check known local config locations, never connect to addresses found in them.
  for (const drive of new Set([parse(dataRoot).root, parse(process.env.USERPROFILE ?? '').root].filter(Boolean))) {
    const portable = join(drive, 'SnowCat.Portable');
    paths.set(join(portable, 'config'), 'SnowCat Portable');
    const versions = (await entries(portable)).filter(x => x.isDirectory() && /^SnowCat\.from-installed\.\d{8}$/u.test(x.name))
      .map(x => x.name).sort().reverse().slice(0, 3);
    for (const name of versions)paths.set(join(portable, name, 'config'), 'SnowCat Portable');
  }
  const found = new Map();
  for (const [directory, source] of paths) {
    for (const entry of await entries(directory)) {
      const account = entry.isFile() && cfgName.exec(entry.name)?.[1];
      if (!account)continue;
      const file = join(directory, entry.name);
      let config;
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || info.size>192*1024)continue;
        if ((await realpath(file)).toLowerCase() !== resolve(file).toLowerCase())continue;
        config = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/u, ''));
      } catch (error) {if (absent(error) || error instanceof SyntaxError)continue; throw error;}
      for (const value of Array.isArray(config?.network?.websocketServers) ? config.network.websocketServers : []) {
        if (!value || typeof value !== "object")continue;
        const host = value.host === '::1' ? '[::1]' : value.host === 'localhost' ? '127.0.0.1' : value.host;
        if (value.enable !== true || !['127.0.0.1', '[::1]'].includes(host) ||
          !Number.isInteger(value.port) || value.port<1 || value.port>65535)continue;
        const url = 'ws://'+host+':'+value.port+'/';
        const key = url+' '+account, prior = found.get(key);
        const id = createHash('sha256').update(JSON.stringify([file.toLowerCase(), url, account])).digest('hex');
        const accessToken = typeof value.token === 'string' && /^[!-~]{12,256}$/u.test(value.token) ? value.token : null;
        const row = {id, url, account, source, array: value.messagePostFormat === 'array', accessToken};
        // Disagreeing local profiles cannot authorize the same listener.
        if (prior && (prior.array !== row.array || prior.accessToken !== row.accessToken))prior.ambiguous = true;
        else if (!prior)found.set(key, row);
      }
    }
  }
  return [...found.values()].slice(0, 32);
}

export async function discoverQQ(dataRoot) {
  return (await localChoices(dataRoot)).map(({accessToken, ...row}) => ({...row, tokenConfigured: accessToken !== null}));
}
export async function selectedLocalQQ(dataRoot, id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/u.test(id))return null;
  const row = (await localChoices(dataRoot)).find(x => x.id === id);
  return row?.accessToken && row.array && !row.ambiguous ? row : null;
}
