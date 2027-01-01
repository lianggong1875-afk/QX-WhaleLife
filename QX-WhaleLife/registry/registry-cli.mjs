#!/usr/bin/env node
/** 本地能力包校验与打包 CLI，仅从非符号链接的常规文件读取清单；不安装或加载执行任何能力代码，依赖 sdk.mjs 与 package.mjs。 */
  // 使用 O_NOFOLLOW 与 O_NONBLOCK 读取清单文件，阻断符号链接跳转和设备文件阻塞。
import {open, writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {validateManifest, MAX_PACKAGE} from './sdk.mjs';
import {buildPackage, verifyPackage} from './package.mjs';
const [mode, name, dest, ...other] = process.argv.slice(2);
async function readLocal(path) {
  const fh = await open(path, constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0)|(constants.O_NONBLOCK ?? 0));
  try {
    const st = await fh.stat(), max = MAX_PACKAGE+1024;
    if (!st.isFile() || st.size<1 || st.size>max)throw Error();
    const bytes = Buffer.alloc(max+1); let n = 0;
    for (;;) {const {bytesRead} = await fh.read(bytes, n, bytes.length-n, null); if (!bytesRead)break; n += bytesRead; if (n>max)throw Error();}
    return JSON.parse(bytes.subarray(0, n).toString('utf8'));
  } finally {await fh.close();}
}
try {
  if (other.length || !name || !['check', 'pack', 'verify', 'unpack'].includes(mode) || (
    ['pack', 'unpack'].includes(mode) ? !dest : !!dest))throw Error();
  const input = await readLocal(name), data = mode === 'pack' ? buildPackage(input) : ['verify', 'unpack'].includes(mode) ? verifyPackage(input) : validateManifest(input);
  if (dest)await writeFile(dest, JSON.stringify(data)+'\n', {flag: 'wx', mode: 0o600});
  else process.stdout.write(JSON.stringify({compatible: true, id: data.id, version: data.version, capabilities: data.capabilities.map(c => c.id)})+'\n');
} catch {process.stderr.write('Capability package rejected. Usage: registry-cli.mjs check|verify FILE or pack|unpack FILE NEW_FILE\n'); process.exitCode = 1;}
