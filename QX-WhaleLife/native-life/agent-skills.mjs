/** 千星本地自主技能与经验库（Markdown 文件存储，无新增 SQLite），支持查阅、沉淀、迭代更新与归档退役。 */
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SKILL_SECRET_RE = /(?:\b(?:sessdata|bili[_-]?jct|skey|api[_ -]?(?:key|token)(?:[_-]?raw)?|cookie|authorization|password|secret|access[_-]?token|refresh[_-]?token)["']?\s*[:=]|\bbearer\s+|\bsk-[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/iu;

const MAX_SKILLS = 200;
const MAX_TITLE = 120;
const MAX_TRIGGER = 200;
const MAX_CONTENT = 24_000;
const SLUG_RE = /^[a-z0-9\u4e00-\u9fff][a-z0-9\u4e00-\u9fff._-]{0,79}$/iu;

function cleanLine(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\t]+/gu, ' ').trim().slice(0, max);
}

function makeSlug(raw, fallbackTitle) {
  const base = cleanLine(raw || fallbackTitle, 80)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 64);
  if (base && SLUG_RE.test(base) && !base.includes('..')) return base;
  const hash = createHash('sha256').update(String(fallbackTitle || Date.now())).digest('hex').slice(0, 10);
  return `skill-${hash}`;
}

function parseSkillFile(id, raw) {
  const text = raw.replace(/\r\n?/gu, '\n');
  const meta = { id, title: id, trigger: '', tags: [], updatedAt: '', source: 'self' };
  let body = text;
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---\n', 4);
    if (end !== -1) {
      const header = text.slice(4, end);
      body = text.slice(end + 5).trimStart();
      for (const line of header.split('\n')) {
        const sep = line.indexOf(':');
        if (sep <= 0) continue;
        const key = line.slice(0, sep).trim();
        const val = line.slice(sep + 1).trim();
        if (key === 'title' && val) meta.title = val.slice(0, MAX_TITLE);
        else if (key === 'trigger') meta.trigger = val.slice(0, MAX_TRIGGER);
        else if (key === 'updatedAt') meta.updatedAt = val;
        else if (key === 'source' && val) meta.source = val;
        else if (key === 'tags' && val) {
          meta.tags = val.split(/[,，]/u).map(s => s.trim()).filter(Boolean).slice(0, 8);
        }
      }
    }
  } else {
    const heading = text.match(/^#\s+(.+)$/mu);
    if (heading) meta.title = cleanLine(heading[1], MAX_TITLE);
  }
  return { ...meta, content: body.trim() };
}

function serializeSkill({ title, trigger, tags, updatedAt, source, content }) {
  const lines = [
    '---',
    `title: ${cleanLine(title, MAX_TITLE)}`,
    `trigger: ${cleanLine(trigger, MAX_TRIGGER)}`,
    ...(tags?.length ? [`tags: ${tags.map(t => cleanLine(t, 32)).filter(Boolean).slice(0, 8).join(', ')}`] : []),
    `updatedAt: ${updatedAt}`,
    `source: ${cleanLine(source || 'self', 32)}`,
    '---',
    '',
    content.replace(/\r\n?/gu, '\n').trim(),
    '',
  ];
  return lines.join('\n');
}

function loadAllSkills(dir) {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  const skills = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const id = entry.name.slice(0, -3);
    if (!SLUG_RE.test(id)) continue;
    try {
      const raw = readFileSync(join(dir, entry.name), 'utf8');
      skills.push(parseSkillFile(id, raw));
    } catch {
      // Skip unreadable file without crashing the whole skill library.
    }
  }
  skills.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.id.localeCompare(b.id));
  return skills;
}

export function openSkillLibrary(dataRoot) {
  const dir = join(dataRoot, 'skills');
  const retiredDir = join(dir, '.retired');

  function list(query = '') {
    const q = cleanLine(query, 120).toLowerCase();
    const all = loadAllSkills(dir);
    const filtered = q
      ? all.filter(s => `${s.id} ${s.title} ${s.trigger} ${s.tags.join(' ')}`.toLowerCase().includes(q))
      : all;
    return filtered.map(({ id, title, trigger, tags, updatedAt, source }) => ({
      id, title, trigger, tags, updatedAt, source,
    }));
  }

  function read(idOrQuery) {
    const key = cleanLine(idOrQuery, 120);
    if (!key) return null;
    const all = loadAllSkills(dir);
    const exact = all.find(s => s.id === key || s.id.toLowerCase() === key.toLowerCase());
    if (exact) return exact;
    const low = key.toLowerCase();
    const matches = all.filter(s =>
      s.title.toLowerCase().includes(low) || s.trigger.toLowerCase().includes(low) || s.id.toLowerCase().includes(low),
    );
    return matches.length === 1 ? matches[0] : null;
  }

  function save({ id, title, trigger = '', content, tags = [], source = 'self', overwrite = true }) {
    const safeTitle = cleanLine(title, MAX_TITLE);
    const safeTrigger = cleanLine(trigger, MAX_TRIGGER);
    const safeContent = typeof content === 'string' ? content.replace(/\r\n?/gu, '\n').trim() : '';
    const safeTags = Array.isArray(tags) ? tags.map(t => cleanLine(t, 32)).filter(Boolean).slice(0, 8) : [];
    const rawTagsText = Array.isArray(tags) ? tags.filter(t => typeof t === 'string').join(' ') : '';
    if (!safeTitle || !safeContent) throw Error('invalid-skill-input');
    if (safeContent.length > MAX_CONTENT) throw Error('skill-too-large');
    if (
      SKILL_SECRET_RE.test(safeTitle) ||
      SKILL_SECRET_RE.test(safeTrigger) ||
      SKILL_SECRET_RE.test(safeContent) ||
      SKILL_SECRET_RE.test(safeTags.join(' ')) ||
      SKILL_SECRET_RE.test(rawTagsText)
    ) {
      throw Error('skill-contains-secret');
    }
    const slug = makeSlug(id, safeTitle);
    const file = join(dir, `${slug}.md`);
    const existed = existsSync(file);
    if (existed && !overwrite) throw Error('already-exists');
    if (!existed && loadAllSkills(dir).length >= MAX_SKILLS) throw Error('skill-library-full');
    mkdirSync(dir, { recursive: true });
    const updatedAt = new Date().toISOString().slice(0, 19) + 'Z';
    const payload = serializeSkill({
      title: safeTitle, trigger: safeTrigger, tags: safeTags, updatedAt, source, content: safeContent,
    });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, payload, 'utf8');
    if (overwrite) {
      try {
        renameSync(tmp, file);
      } catch (error) {
        try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
        throw error;
      }
    } else {
      // Publish the complete file without replacing a skill created by another writer.
      try {
        linkSync(tmp, file);
      } catch (error) {
        if (error.code === 'EEXIST') throw Error('already-exists');
        throw error;
      } finally {
        unlinkSync(tmp);
      }
    }
    return { id: slug, title: safeTitle, trigger: safeTrigger, tags: safeTags, updatedAt, created: !existed };
  }

  function retire(id) {
    const slug = cleanLine(id, 80);
    if (!slug || !SLUG_RE.test(slug) || slug.includes('..')) return null;
    const file = join(dir, `${slug}.md`);
    if (!existsSync(file)) return null;
    mkdirSync(retiredDir, { recursive: true });
    const archived = join(retiredDir, `${slug}-${Date.now()}.md`);
    renameSync(file, archived);
    return { id: slug, retired: true };
  }

  function indexSummary(limit = 16) {
    const all = list();
    if (!all.length) return null;
    const shown = all.slice(0, limit).map(s =>
      s.trigger ? `${s.id}｜${s.title}（${s.trigger.slice(0, 48)}）` : `${s.id}｜${s.title}`,
    );
    return {
      类别: '千星自主技能与经验手册目录（用 qx_skill 按需查阅或沉淀新经验）',
      总数: all.length,
      目录: shown,
      ...(all.length > limit ? { 其余: `还有 ${all.length - limit} 篇，可用 qx_skill(action="list", query=关键词) 检索` } : {}),
    };
  }

  return Object.freeze({ dir, list, read, save, retire, indexSummary });
}
