#!/usr/bin/env node
// 检查公开仓 Markdown 的相对链接与引用定义。只读，不联网。
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(option('--root') ?? resolve(here, '..', '..'));
const json = args.includes('--json');
const skip = new Set(['.git', 'node_modules', 'bin', 'obj']);

// Directory membership preserves exact casing on case-insensitive Windows as well.
const paths = new Set(['']);
const markdownFiles = [];
function walk(dir) {
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    if (skip.has(entry.name) || entry.isSymbolicLink()) continue;
    const path = join(dir, entry.name);
    paths.add(relative(root, path));
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile() && /\.md$/iu.test(entry.name)) markdownFiles.push(path);
  }
}
walk(root);

const isExternal = target => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(target);
const links = [];
const broken = [];

for (const file of markdownFiles) {
  let fenced = null;
  const rel = relative(root, file).split(sep).join('/');
  const lines = readFileSync(file, 'utf8').split(/\r?\n/u);
  for (const [index, line] of lines.entries()) {
    const fence = line.match(/^\s*(`{3,}|~{3,})/u);
    if (fence) {
      const mark = fence[1];
      if (!fenced) fenced = mark;
      else if (mark[0] === fenced[0] && mark.length >= fenced.length) fenced = null;
      continue;
    }
    if (fenced) continue;
    const text = line.replace(/`+[^`]*`+/gu, '');
    const found = [];
    for (const match of text.matchAll(/!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+["'(][^)]*)?\)/gu)) found.push(match[1]);
    for (const match of text.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gu)) found.push(match[1]);
    for (const rawTarget of found) {
      let target = rawTarget.trim();
      if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
      if (!target || target.startsWith('#') || isExternal(target)) continue;
      const pathPart = target.split('#')[0].split('?')[0];
      if (!pathPart) continue;
      let decoded;
      try { decoded = decodeURIComponent(pathPart); } catch { decoded = pathPart; }
      const candidate = decoded.startsWith('/') ? resolve(root, decoded.slice(1)) : resolve(dirname(file), decoded);
      const ok = paths.has(relative(root, candidate));
      const record = {file: rel, line: index + 1, target: rawTarget, resolved: relative(root, candidate).split(sep).join('/'), ok};
      links.push(record);
      if (!ok) broken.push(record);
    }
  }
}

if (json) {
  console.log(JSON.stringify({root, markdownFiles: markdownFiles.length, checked: links.length, broken}, null, 2));
} else {
  for (const item of broken) console.log(`BROKEN ${item.file}:${item.line} -> ${item.target}`);
  console.log(`Checked ${links.length} relative Markdown links in ${markdownFiles.length} files; broken: ${broken.length}`);
}
if (broken.length) process.exitCode = 1;
