/** 时间线统一事件结构与文本摘录辅助：供各数据源投影模块共享，无数据库或文件 I/O。 */

export const TIMELINE_CATEGORIES = Object.freeze([
  'origin',
  'relationship',
  'daily',
  'creation',
  'growth',
  'memory',
  'diary',
  'letter',
  'commitment',
  'thought',
  'milestone',
  'environment',
]);

export const EMPTY_RELATED = Object.freeze({});
export const MAX_TEXT_READ = 128 * 1024;
export const ONE_DAY = 86_400_000;

export function trimText(value, maxLen) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/\s+/gu, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const chars = [...cleaned];
  return chars.length > maxLen ? chars.slice(0, maxLen - 1).join('') + '…' : cleaned;
}

export function firstMarkdownHeading(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const lines = text.split(/\r?\n/u);
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i === 0 && line === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === '---') inFrontmatter = false;
      continue;
    }
    if (/^#{1,6}\s+/u.test(line)) {
      const heading = line.replace(/^#{1,6}\s+/u, '').trim();
      if (heading) return trimText(heading, 72);
    }
    if (line && !/^[-=*]{3,}$/u.test(line) && !/^(?:写于|日期|时间)\s*[:：]?\s*\d{4}/u.test(line)) {
      break;
    }
  }
  return null;
}

export function firstHeadingOrLine(text, fallback) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  const lines = text.split(/\r?\n/u);
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i === 0 && line === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === '---') inFrontmatter = false;
      continue;
    }
    if (!line || /^[-=*]{3,}$/u.test(line)) continue;
    const isHeading = /^#{1,6}\s+/u.test(line);
    const heading = line.replace(/^#{1,6}\s+/u, '').trim();
    if (!isHeading && /^(?:写于|日期|时间)\s*[:：]?\s*\d{4}/u.test(heading)) continue;
    if (!isHeading && /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}[日号]?$/u.test(heading)) continue;
    if (heading) return trimText(heading, 72);
  }
  return fallback;
}

export function excerptBody(text, maxLen = 140) {
  if (typeof text !== 'string' || !text.trim()) return '';
  const stripped = text
    .replace(/^---[\s\S]*?---\s*/u, '')
    .replace(/^#{1,6}\s+.*$/gmu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  return trimText(stripped, maxLen);
}

export function makeBaseEvent(fields) {
  return {
    id: fields.id,
    type: fields.type,
    category: fields.category,
    title: trimText(fields.title || '生活记录', 96),
    summary: fields.summary ? trimText(fields.summary, 200) : '',
    occurredAt: fields.occurredAt ?? null,
    occurredMs: fields.occurredMs ?? null,
    recordedAt: fields.recordedAt ?? null,
    recordedMs: fields.recordedMs ?? null,
    importedAt: fields.importedAt ?? null,
    updatedAt: fields.updatedAt ?? null,
    effectiveAt: fields.effectiveAt ?? null,
    expiredAt: fields.expiredAt ?? null,
    precision: fields.precision ?? 'unknown',
    dayKey: fields.dayKey ?? 'unknown',
    timeLabel: fields.timeLabel ?? '时间待确定',
    source: fields.source,
    originEra: fields.originEra ?? 'whalelife',
    related: fields.related ?? EMPTY_RELATED,
    status: fields.status ?? 'active',
    importance: fields.importance ?? 'normal',
    baseImportance: fields.importance ?? 'normal',
    pinned: false,
    note: null,
    markUpdatedAt: null,
    subject: fields.subject ?? 'joint',
    world: fields.world ?? 'real',
    certainty: fields.certainty ?? 'stated',
    scope: fields.scope ?? 'private',
    hasHistory: Boolean(fields.hasHistory),
    media: fields.media ?? null,
  };
}
