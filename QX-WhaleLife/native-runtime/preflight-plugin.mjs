/** CLI 只读预检入口，校验绝对路径与非符号链接数据根后调用 deployManagedLife(preview)；不执行任何磁盘写入。 */
import {isAbsolute, join, resolve} from 'node:path';
import {realpath} from 'node:fs/promises';
import {deployManagedLife} from './plugin-deploy.mjs';
import { previousDesktopProgram } from './previous-program.mjs';

async function run() {
  const [data, candidate] = process.argv.slice(2);
  if (process.argv.length !== 4 || !isAbsolute(data ?? '') || !isAbsolute(candidate ?? ''))throw Error('absolute-roots-required');
  const real = await realpath(data).catch(error => {if (error.code === 'ENOENT')return null; throw error;});
  const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  // 拒绝经由符号链接指向的数据根目录，防止预检误扫或替换非预期宿主目录。
  if (real !== null && !same(real, resolve(data)))throw Error('linked-data-root');
  return deployManagedLife(join(resolve(data), 'host'), resolve(candidate), 'read-only', {
    preview: true,
    previous: () => previousDesktopProgram(resolve(data), resolve(candidate), true),
  });
}
try {process.stdout.write(JSON.stringify(await run())+'\n');}
catch {
  process.stderr.write('无法核对本机生活插件：已保留当前安装和数据。请检查是否有修改过的插件文件或未完成的更新。\n');
  process.exitCode = 1;
}
