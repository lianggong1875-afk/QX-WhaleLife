/** 读写数据目录内的本机 QQ 连接偏好并脱敏对外视图；绝不持久化自动发现的本地 Token，也不触碰源码目录。 */
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

const QQ_SETTINGS_FILE = 'qx-qq-settings.json';

/** Local-only connection preferences. A discovered token is never stored here:
 * the local OneBot registry remains its single owner and is re-read on restore.
 * A manually entered token stays in this private data-directory file only. */
/** Read the local file without ever placing it under the source checkout. */
export async function loadQQSettings(root) {
  try {
    const value = JSON.parse(await readFile(join(root, QQ_SETTINGS_FILE), 'utf8'));
    return value?.version === 1 && typeof value === 'object' ? value : null;
  } catch {return null;}
}

export function storedQQSettings(v) {
  const source = v?.source === 'local' ? 'local' : 'manual';
  const calls = v?.calls === undefined || v?.calls === null || v?.calls === '' ? null : Number(v.calls);
  return {
    version: 1,
    enabled: v?.enabled !== false,
    paused: v?.paused === true,
    source,
    localId: source === 'local' ? String(v.localId ?? '') : null,
    url: String(v.url ?? ''),
    account: String(v.account ?? ''),
    // 自动发现的本地凭据绝不落盘，重连时回源读取 OneBot 注册表以防凭据副本漂移。
    accessToken: source === 'local' ? '' : String(v.accessToken ?? ''),
    owner: v.owner ? String(v.owner) : null,
    groups: Array.isArray(v.groups) ? v.groups.map((g) => ({id: String(g.id ?? ''), mode: String(g.mode ?? 'listen')})) : [],
    mode: v?.mode === 'reply' ? 'reply' : 'observe',
    model: v.model ? String(v.model) : null,
    calls: Number.isSafeInteger(calls) && calls >= 0 ? calls : null,
    transfer: typeof v.transfer === 'string' ? v.transfer : (v.transfer === true ? 'true' : null),
    recall: v.recall === true,
    keepHistory: v.keepHistory === true,
    publicVoice: String(v.publicVoice ?? '').slice(0, 300),
    updatedAt: Date.now(),
  };
}

export async function saveQQSettings(root, value) {
  await mkdir(root, {recursive: true});
  const file = join(root, QQ_SETTINGS_FILE), tmp = file+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2), {encoding: 'utf8', mode: 0o600});
    await rename(tmp, file);
  } finally {await rm(tmp, {force: true}).catch(() => {});}
  return value;
}

/** Everything sent to the browser is explicitly allow-listed. */
export function publicQQSettings(value) {
  if (!value)return {configured: false};
  return {configured: true, enabled: value.enabled !== false, paused: value.paused === true,
    source: value.source, localId: value.localId, url: value.url, account: value.account,
    secretSaved: value.source !== 'local' && Boolean(value.accessToken),
    owner: value.owner, groups: value.groups, mode: value.mode, model: value.model, calls: value.calls,
    transfer: value.transfer, recall: value.recall === true, keepHistory: value.keepHistory === true,
    publicVoice: value.publicVoice, updatedAt: value.updatedAt};
}
