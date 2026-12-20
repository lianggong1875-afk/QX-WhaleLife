// Fixed historical evidence, used only by tests deliberately exercising a retired release.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const publicSnapshot = 'ba37fbb074733923733699593b32e9cb2e926e97';
const project = fileURLToPath(new URL('..', import.meta.url));

export function historicalProgramTree(version) {
  const name = 'QX-WhaleLife/native-runtime/qx-life-v' + version + '-files.json';
  return JSON.parse(execFileSync('git', ['-C', project, 'show', publicSnapshot + ':' + name], {
    encoding: 'utf8',
  }));
}
