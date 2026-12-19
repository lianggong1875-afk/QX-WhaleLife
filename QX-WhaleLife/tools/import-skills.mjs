#!/usr/bin/env node
/** 将旧 DSH 经验库 Markdown 手册无损导入千星 WhaleLife 自主技能库（<dataRoot>/skills/），不修改原目录。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openSkillLibrary } from '../native-life/agent-skills.mjs';

function extractMeta(filename, raw) {
  const text = raw.replace(/\r\n?/gu, '\n').trim();
  const baseName = filename.replace(/\.md$/iu, '');
  const h1 = text.match(/^#\s+(.+)$/mu);
  const title = (h1?.[1] ?? baseName).trim().slice(0, 120);
  const lines = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('---'));
  const trigger = (lines[0] ?? '').replace(/^>\s*/u, '').slice(0, 160);
  const id = baseName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff._-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 64);
  return { id, title, trigger, content: text };
}

function main() {
  const args = process.argv.slice(2);
  const srcIdx = args.indexOf('--source');
  const dstIdx = args.indexOf('--data');
  if (srcIdx < 0 || dstIdx < 0 || !args[srcIdx + 1] || !args[dstIdx + 1]) {
    console.error('Usage: node tools/import-skills.mjs --source <dsh-exp-dir> --data <native-life-root>');
    process.exit(2);
  }
  const sourceDir = resolve(args[srcIdx + 1]);
  const dataRoot = resolve(args[dstIdx + 1]);
  if (!existsSync(sourceDir)) throw Error(`Source directory not found: ${sourceDir}`);
  const lib = openSkillLibrary(dataRoot);
  const files = readdirSync(sourceDir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.md') && e.name !== '00-索引.md')
    .map(e => e.name)
    .sort();

  let imported = 0;
  const skipped = [];
  for (const name of files) {
    const raw = readFileSync(join(sourceDir, name), 'utf8');
    const meta = extractMeta(name, raw);
    if (!meta.content) { skipped.push({ name, reason: 'empty' }); continue; }
    try {
      lib.save({
        id: meta.id,
        title: meta.title,
        trigger: meta.trigger,
        content: meta.content.slice(0, 23_800),
        tags: ['dsh-experience'],
        source: 'dsh-import',
      });
      imported++;
    } catch (error) {
      skipped.push({ name, reason: error?.message || 'save-failed' });
    }
  }
  console.log(JSON.stringify({ ok: true, sourceDir, targetDir: lib.dir, totalFiles: files.length, imported, skipped }, null, 2));
}

main();
