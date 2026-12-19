/** Export the committed host diff in independently reviewable groups without copying Git history. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [host] = process.argv.slice(2);
if (!host || process.argv.length !== 3) throw Error('Usage: node host/export-patches.mjs <reviewed host checkout>');
const { whaleLifeBase } = JSON.parse(readFileSync(new URL('../QX-WhaleLife/desktop-release.json', import.meta.url)));
const groups = {
  runtime: ['core', ':(exclude)core/ui'],
  ui: ['core/ui'],
  tests: ['tests'],
  distribution: ['.', ':(exclude)core', ':(exclude)tests']
};

for (const [name, paths] of Object.entries(groups)) {
  const output = fileURLToPath(new URL(`./patches/${name}.patch`, import.meta.url));
  // A move between groups is a delete/add pair, so the patches never depend on application order.
  execFileSync('git', ['-C', host, 'diff', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv',
    '--no-color', '--abbrev=7', '--output=' + output, whaleLifeBase, 'HEAD', '--', ...paths]);
}
