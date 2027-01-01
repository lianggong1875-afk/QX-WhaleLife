#!/usr/bin/env node
/**
 * Offline projection for an explicitly authorized local export. Input is not
 * modified. A fresh private output is mandatory. No models, no discovery,
 * no profile lookup, no automatic ingestion into the life store.
 */
import {openSync, closeSync, readFileSync, writeSync, lstatSync, fstatSync, fsyncSync, constants, realpathSync} from 'node:fs';
import {basename, dirname, resolve, parse} from 'node:path';
import {createHash} from 'node:crypto';
import {parseDialogueFile, extractDialogue} from './extract.mjs';
const usage = 'node continuity/extract-cli.mjs --source whalelife|dsh|world|diary|move --input <path> --output <new.jsonl> --authorize-private [--life]';
const fileLimit = 128*1024*1024;
function opts(args) {
  const v = Object.create(null);
  for (let i = 0; i<args.length; i++) {
    const name = args[i];
    if (Object.hasOwn(v, name))throw Error('duplicate');
    if (name === '--authorize-private' || name === '--life')v[name] = true;
    else if (['--input', '--output', '--source'].includes(name)) {
      if (!args[i+1] || args[i+1].startsWith('--'))throw Error('missing');
      v[name] = args[++i];
    } else throw Error('argument');
  }
  if (!v['--authorize-private'] || !v['--input'] || !v['--output'] || !v['--source'])throw Error('missing');
  return v;
}
function localFile(path) {
  if (/^(?:[\\/]{2}|[A-Za-z]+:\/\/)/u.test(path) || path.includes('\0'))throw Error('local');
  const file = resolve(path), parent = dirname(file);
  if (!basename(file) || file.slice(parse(file).root.length).includes(':') || parent !== realpathSync(parent))throw Error('link');
  return file;
}
function main() {
  const a = opts(process.argv.slice(2));
  const source = a['--source'], input = localFile(a['--input']), output = localFile(a['--output']);
  if (!/\.(?:json|ndjson|jsonl|md|txt)$/iu.test(input) || !/\.jsonl$/iu.test(output))throw Error('format');
  const stat = lstatSync(input);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size<1 || stat.size>fileLimit)throw Error('input');
  // 以 O_NOFOLLOW 打开并在读后核对 dev/ino/size，防止符号链接跳转或读取期间源文件被替换。
  const fd = openSync(input, constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0));
  let raw;
  try {
    const actual = fstatSync(fd);
    if (!actual.isFile() || actual.ino !== stat.ino || actual.dev !== stat.dev || actual.nlink !== 1 || actual.size !== stat.size)throw Error('changed');
    raw = readFileSync(fd);
    if (raw.length !== stat.size || fstatSync(fd).mtimeMs !== stat.mtimeMs)throw Error('changed');
  } finally {closeSync(fd);}
  const sourceId = 'export-'+createHash('sha256').update(raw).digest('hex');
  const parsed = parseDialogueFile(input, new TextDecoder('utf-8', {fatal: true}).decode(raw), source);
  const rows = extractDialogue(parsed, {source, scope: 'native-desktop-owner', ownerConfirmed: true, sourceId,
    purpose: a['--life'] ? 'life' : 'archive'});
  const sink = openSync(output, 'wx', 0o600), counts = Object.create(null);
  try {
    for (const entry of rows) {
      const bytes = Buffer.from(JSON.stringify(entry)+'\n');
      let offset = 0;
      while (offset<bytes.length) {
        const n = writeSync(sink, bytes, offset, bytes.length-offset);
        if (!n)throw Error('write');
        offset += n;
      }
      counts[entry.kind] = (counts[entry.kind] ?? 0)+1;
    }
    fsyncSync(sink);
  } finally {closeSync(sink);}
  process.stdout.write(JSON.stringify({rows: rows.length, counts})+'\n');
}
try {main();} catch {
  process.stderr.write('提取未完成。请核对授权、来源、独立本机导出、编码、128 MiB 上限及未占用的新目标；失败后请勿使用残留文件。\n'+usage+'\n');
  process.exitCode = 1;
}

