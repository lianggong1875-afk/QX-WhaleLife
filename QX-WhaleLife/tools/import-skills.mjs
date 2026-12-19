#!/usr/bin/env node
/** 将旧 DSH 经验库 Markdown 手册无损导入千星 WhaleLife 自主技能库（<dataRoot>/skills/），不修改原目录；默认不截断、不覆盖已有技能。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSkillLibrary } from '../native-life/agent-skills.mjs';

export const MAX_IMPORT_SKILL_CHARS = 24_000;

export function extractMeta(filename, raw) {
  const text = raw.replace(/\r\n?/gu, '\n').trim();
  const baseName = filename.replace(/\.md$/iu, '');
  const h1 = text.match(/^#\s+(.+)$/mu);
  const title = (h1?.[1] ?? baseName).trim().slice(0, 120);
  const lines = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('---'));
  const trigger = (lines[0] ?? '').replace(/^>\s*/u, '').slice(0, 160);
  const id = baseName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff._-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 64);
  return { id, title, trigger, content: text };
}

export function importSkillsFromDir({ sourceDir, dataRoot, overwrite = false }) {
  const resolvedSource = resolve(sourceDir);
  const resolvedData = resolve(dataRoot);
  if (!existsSync(resolvedSource)) throw Error(`Source directory not found: ${resolvedSource}`);
  const lib = openSkillLibrary(resolvedData);
  const files = readdirSync(resolvedSource, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.md') && e.name !== '00-索引.md')
    .map(e => e.name)
    .sort();

  let imported = 0;
  const skipped = [];
  for (const name of files) {
    const raw = readFileSync(join(resolvedSource, name), 'utf8');
    const meta = extractMeta(name, raw);
    if (!meta.content) { skipped.push({ name, id: meta.id, reason: 'empty' }); continue; }
    if (meta.content.length > MAX_IMPORT_SKILL_CHARS) {
      skipped.push({
        name, id: meta.id, reason: 'too-large',
        chars: meta.content.length, limit: MAX_IMPORT_SKILL_CHARS,
      });
      continue;
    }
    if (!overwrite && lib.read(meta.id)) {
      skipped.push({ name, id: meta.id, reason: 'already-exists' });
      continue;
    }
    try {
      lib.save({
        id: meta.id,
        title: meta.title,
        trigger: meta.trigger,
        content: meta.content,
        tags: ['dsh-experience'],
        source: 'dsh-import',
      });
      imported++;
    } catch (error) {
      skipped.push({ name, id: meta.id, reason: error?.message || 'save-failed' });
    }
  }
  return { ok: true, sourceDir: resolvedSource, targetDir: lib.dir, totalFiles: files.length, imported, skipped };
}

function main() {
  const args = process.argv.slice(2);
  const srcIdx = args.indexOf('--source');
  const dstIdx = args.indexOf('--data');
  const overwrite = args.includes('--overwrite');
  if (srcIdx < 0 || dstIdx < 0 || !args[srcIdx + 1] || !args[dstIdx + 1]) {
    console.error('Usage: node tools/import-skills.mjs --source <dsh-exp-dir> --data <native-life-root> [--overwrite]');
    process.exit(2);
  }
  const summary = importSkillsFromDir({ sourceDir: args[srcIdx + 1], dataRoot: args[dstIdx + 1], overwrite });
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
