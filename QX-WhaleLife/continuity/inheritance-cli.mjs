#!/usr/bin/env node
/** 交接文件只读预检 CLI（无 --apply 选项）；绝不打开或修改 qx-memory.sqlite，仅调用 inheritance.mjs 输出预检报告。 */
// Dry-run only: reads named handover files and optional exported snapshot.
// There is deliberately no --apply and this tool never opens qx-memory.sqlite.
import {readFileSync, statSync, readdirSync} from 'node:fs';
import {resolve, join, basename} from 'node:path';
import {preflightInheritance} from './inheritance.mjs';

const args = process.argv.slice(2), paths = [], existing = [];
for (let i = 0; i<args.length; i++) {
  if (args[i] === '--existing') {const value = JSON.parse(readFileSync(resolve(args[++i]), 'utf8')); if (!Array.isArray(value))throw Error('--existing 需要只读记录数组'); existing.push(...value);}
  else if (args[i].startsWith('--'))throw Error('只支持只读预检：未知选项 '+args[i]);
  else paths.push(resolve(args[i]));
}
if (!paths.length)throw Error('用法：node continuity/inheritance-cli.mjs <文件或目录>... [--existing 只读记录.json]');
const files = [];
for (const path of paths) {
  const stat = statSync(path);
  const names = stat.isDirectory() ? readdirSync(path).filter(n => /\.(?:md|txt|jsonl?)$/iu.test(n)).sort().map(n => join(path, n)) : [path];
      for (const name of names)files.push({name: basename(name), path: name, text: readFileSync(name, 'utf8')});
}
process.stdout.write(JSON.stringify(preflightInheritance(files, {existing}), null, 2)+'\n');
