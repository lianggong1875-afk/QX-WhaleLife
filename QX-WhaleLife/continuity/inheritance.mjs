/** 人格继承材料只读预检与分流器，不打开数据库也不写入或自动批准记忆。 */
// Read-only triage for a future personal handover. This is deliberately not
// an importer and never opens a database. Uncertain prose stays a reference or
// a candidate; only explicit structured records receive a suggested fact kind.
import { createHash } from 'node:crypto';

const hash = (s) => createHash('sha256')
  .update(typeof s === 'string' ? s : JSON.stringify(s))
  .digest('hex');
const clean = (s) => String(s ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
const fold = (s) => clean(s).toLowerCase();
const key = (s) => fold(s).replace(/[\s\p{P}\p{S}]/gu, '');

const asDate = (v) => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1e11 && v < 8.64e15) {
    return new Date(v).toISOString();
  }
  const s = clean(v);
  if (/^\d{4}-\d\d-\d\d$/u.test(s)) {
    const d = new Date(s + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
  }
  const m = /^(\d{4}-\d\d-\d\d)T/u.exec(s);
  if (m) {
    const d = new Date(m[1] + 'T00:00:00Z');
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== m[1]) return null;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

const fileRole = (name) => {
  const n = name.replace(/\\/gu, '/').split('/').at(-1);
  if (/^01|我是谁|自我认识/iu.test(n)) return 'identity';
  if (/^02|我和千夏|共同关系/iu.test(n)) return 'relationship';
  if (/^03|来路|时间线|共同经历/iu.test(n)) return 'experience';
  if (/^04|拥有的东西|资产(?:目录)?/iu.test(n)) return 'assets';
  if (/^05|希望长期记得|长期记忆\.jsonl$/iu.test(n)) return 'structured';
  if (/^06|已经变化|曾经的我/iu.test(n)) return 'changed';
  if (/^07|怎么和千夏说话|交流(?:示例|语料)?/iu.test(n)) return 'language_sample';
  if (/^08|更换模型|醒来时先看/iu.test(n)) return 'orientation';
  if (/^10|搬家以后想继续/iu.test(n)) return 'wish';
  if (/^11|交接清单/iu.test(n)) return 'raw_archive';
  return 'raw_archive';
};

const typeMap = {
  identity: ['identity', 'retain'],
  self: ['self', 'retain_note'],
  关系: ['relationship', 'retain'],
  relationship: ['relationship', 'retain'],
  preference: ['preference', 'inherit'],
  长期偏好: ['preference', 'inherit'],
  long_term_preference: ['preference', 'inherit'],
  stage_preference: ['stage_preference', 'candidate'],
  阶段偏好: ['stage_preference', 'candidate'],
  commitment: ['commitment', 'candidate'],
  约定: ['commitment', 'candidate'],
  current_commitment: ['commitment', 'candidate'],
  old_commitment: ['history', 'archive'],
  已经结束的约定: ['history', 'archive'],
  resolved_commitment: ['history', 'archive'],
  cancelled: ['cancelled', 'archive'],
  已取消: ['cancelled', 'archive'],
  unfinished: ['unfinished', 'candidate'],
  未完成事项: ['unfinished', 'candidate'],
  todo: ['unfinished', 'candidate'],
  event: ['event', 'retain'],
  共同经历: ['event', 'retain'],
  experience: ['event', 'retain'],
  history: ['history', 'archive'],
  历史状态: ['history', 'archive'],
  state_history: ['history', 'archive'],
  self_view: ['self_view', 'note'],
  主观认识: ['self_view', 'note'],
  subjective: ['self_view', 'note'],
  wish: ['wish', 'candidate'],
  个人愿望: ['wish', 'candidate'],
  愿望: ['wish', 'candidate'],
  dream: ['dream', 'candidate'],
  梦境: ['dream', 'candidate'],
  creative: ['creative', 'candidate'],
  创作: ['creative', 'candidate'],
  language: ['language', 'reference_only'],
  交流示例: ['language', 'reference_only'],
  expression_sample: ['language', 'reference_only'],
  asset: ['asset', 'reference_only'],
  资产: ['asset', 'reference_only'],
  assets: ['asset', 'reference_only'],
  archive: ['raw_archive', 'reference_only'],
  raw_archive: ['raw_archive', 'reference_only'],
  inference: ['inference', 'candidate'],
  推断: ['inference', 'candidate'],
  unconfirmed: ['inference', 'candidate'],
};

const roleType = {
  identity: 'identity',
  relationship: 'relationship',
  experience: 'event',
  changed: 'history',
  orientation: 'self_view',
  wish: 'wish',
  language_sample: 'language',
  raw_archive: 'raw_archive',
  assets: 'asset',
};

const isLabel = (line) => /^#{1,6}\s+|^[-*•]\s+|^\d+[.)、]\s+|^【[^】]+】/u.test(line);

function structuredFields(line) {
  const m = clean(line).replace(/^[-*•]\s+|^\d+[.)、]\s+|^#{1,6}\s+/u, '');
  const kv = {};
  for (const match of m.matchAll(/([\p{L}_-]{1,24})\s*[:：]\s*([^\n；;]+)/gu)) {
    kv[match[1]] = match[2].trim();
  }
  return { text: m, kv };
}

function resolveWorld(category, worldRaw) {
  if (category === 'dream') return 'dream';
  if (category === 'creative') return 'creative';
  if (/(?:梦|dream)/iu.test(worldRaw)) return 'dream';
  if (/(?:创作|creative|小说)/iu.test(worldRaw)) return 'creative';
  return 'real';
}

function confirmationReason(item) {
  if (item.duplicateOf) return '已有记录，不能当独立证据';
  if (item.missingSource) return '缺少来源或日期';
  return '继承信息需本人核对现状';
}

function suggest(role, raw, sourceId, index, structuredKv = null) {
  const parsed = structuredKv ? { text: '', kv: structuredKv } : structuredFields(raw);
  const { text: line, kv } = parsed;
  const strField = (...keys) => {
    for (const k of keys) {
      const v = kv[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        return typeof v === 'string' ? v.trim() : v;
      }
    }
    return undefined;
  };
  const declared = strField('类型', 'type', 'kind', 'category', '分类');
  const type = declared && typeMap[fold(declared)]
    ? fold(declared)
    : roleType[role] ?? 'raw_archive';
  let [category, action] = typeMap[type] ?? typeMap.raw_archive;
  const text = strField('内容', 'text', 'content', '记忆') ?? line;
  if (!clean(text)) {
    return { category: 'unsupported', action: 'skip', reason: '没有可读正文', raw, sourceId };
  }
  const evidence = strField('证据', 'evidence') ?? null;
  const origin = strField('来源', 'source') ?? null;
  const status = clean(strField('状态', 'status') ?? '');
  const rawObserved = strField('发生时间', 'observed_at', 'observedAt', 'date', '时间');
  const rawExpires = strField('有效期至', 'expires_at', 'expiresAt', 'valid_until');
  const observedAt = rawObserved !== undefined ? asDate(rawObserved) : null;
  const expiresAt = rawExpires !== undefined ? asDate(rawExpires) : null;
  const invalidDate = (rawObserved !== undefined && !observedAt)
    || (rawExpires !== undefined && !expiresAt);
  const worldRaw = fold(strField('世界', 'world') ?? '');
  const world = resolveWorld(category, worldRaw);
  const noSource = !origin && !evidence;
  const archivedStatus = /旧|以前|不再|曾经|superseded|archived|retired/iu.test(status);
  let kind = null;
  let migration = null;
  const common = {
    id: `inherit-${hash([sourceId, index, text]).slice(0, 24)}`,
    text: clean(text),
    source: '人格继承预检',
    observed_at: observedAt ?? undefined,
    expires_at: expiresAt ?? undefined,
    evidence: evidence ?? 'handover-unconfirmed',
  };

  if (action === 'retain' || action === 'inherit') {
    kind = category === 'event' ? 'history' : category;
    let st = kind === 'identity' || kind === 'relationship' ? 'candidate' : 'current';
    if (category === 'event') {
      kind = 'history';
      st = 'current';
    }
    if (archivedStatus) {
      st = 'superseded';
      action = 'archive';
    } else if (invalidDate) {
      st = 'candidate';
      action = 'needs_confirmation';
    } else if (noSource || (!observedAt && kind !== 'identity' && kind !== 'relationship')) {
      action = 'candidate';
      st = 'candidate';
    }
    migration = { ...common, kind, status: st, _type: kind };
  } else if (category === 'history') {
    kind = 'history';
    migration = { ...common, kind, status: 'superseded' };
    action = invalidDate ? 'needs_confirmation' : 'archive';
  } else if (category === 'commitment' || category === 'unfinished') {
    kind = 'commitment';
    migration = { ...common, kind, status: 'candidate' };
    action = !invalidDate && /已取消|cancelled|resolved|已完成|过期/iu.test(status + text)
      ? 'archive'
      : 'needs_confirmation';
  } else if (category === 'stage_preference') {
    kind = 'state';
    migration = { ...common, kind, status: 'candidate' };
    action = 'needs_confirmation';
  } else if (category === 'wish') {
    action = 'needs_confirmation';
  } else if (category === 'dream' || category === 'creative' || category === 'inference') {
    action = 'candidate';
  } else if (category === 'self_view') {
    action = 'note';
  } else if (category === 'language') {
    action = 'exclude_from_facts';
  } else if (category === 'asset') {
    action = 'reference_only';
  }

  return {
    category,
    action,
    text: clean(text),
    kind,
    world,
    observedAt,
    expiresAt,
    ...(invalidDate ? { invalidDate: true } : {}),
    source: origin,
    evidence,
    externalId: strField('id', '编号') ?? null,
    sourceId,
    index,
    missingSource: noSource,
    migration: migration ? { ...migration, ...(world !== 'real' && { world }) } : null,
    raw: undefined,
  };
}

/**
 * Pure dry-run. `files` uses the existing migration picker shape
 * [{name,text}]. `existing` is an optional read snapshot of qx_memories, never
 * a live service. This function cannot write or approve anything.
 */
function parseJsonlInheritanceFile(lines, role, sourceId, items) {
  let accepted = 0;
  let index = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    index++;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      items.push({ category: 'unsupported', action: 'skip', reason: 'JSON 行无法解析', sourceId, index });
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const suggestion = suggest(role, '', sourceId, index, value);
      if (suggestion.migration && value.id) suggestion.migration.id = String(value.id);
      items.push(suggestion);
      if (suggestion.category !== 'unsupported') accepted++;
    }
  }
  return { index, accepted };
}

function parseTextInheritanceFile(lines, role, sourceId, items) {
  const logical = [];
  for (let k = 0; k < lines.length; k++) {
    let line = lines[k].trim();
    if (!line) continue;
    if (
      /^[-*•]\s+/u.test(line)
      && /[:：]/u.test(line)
      && k + 1 < lines.length
      && /^(?:内容|text|content)\s*[:：]/iu.test(lines[k + 1].trim())
    ) {
      line += '；' + lines[++k].trim();
    }
    logical.push(line);
  }
  let accepted = 0;
  let index = 0;
  for (const raw of logical) {
    const line = raw.trim();
    if (!line || /^#+\s*$/u.test(line)) continue;
    index++;
    if (/^#{1,6}\s+/u.test(line)) {
      items.push({
        category: 'raw_archive',
        action: 'reference_only',
        text: clean(line.replace(/^#+\s*/u, '')),
        sourceId,
        index,
        sectionHeading: true,
      });
      continue;
    }
    // Unstructured prose remains an archive reference. Only explicit
    // labeled/bulleted entries are suggested as memory candidates.
    const looksStructured = isLabel(line) && (/[:：]/u.test(line) || /^[-*•]\s+/u.test(line));
    if (looksStructured) {
      const suggestion = suggest(role, line, sourceId, index);
      items.push(suggestion);
      if (suggestion.category !== 'unsupported') accepted++;
      continue;
    }
    items.push({ category: 'raw_archive', action: 'reference_only', text: clean(line), sourceId, index });
  }
  return { index, accepted };
}

function reconcileInheritanceItems(items, existing) {
  const byText = new Map();
  const byExternal = new Map();
  const existingText = new Map();
  for (const record of existing) {
    if (typeof record?.text === 'string') existingText.set(key(record.text), record);
    if (typeof record?.externalId === 'string') byExternal.set(record.externalId, record);
  }

  const counts = {};
  const needsConfirmation = [];
  const possibleDuplicates = [];
  const conflicts = [];
  const missingSource = [];
  const unsupported = [];
  const existingCurrent = [];
  const existingHistory = [];
  let scoped = 0;

  for (const item of items) {
    counts[item.action] = (counts[item.action] ?? 0) + 1;
    if (item.category === 'unsupported') {
      unsupported.push(item);
      continue;
    }
    if (item.missingSource) {
      missingSource.push({ id: item.migration?.id ?? null, text: item.text });
    }
    const normalizedKey = item.text ? key(item.text) : '';
    if (normalizedKey) {
      if (byText.has(normalizedKey)) {
        const first = byText.get(normalizedKey);
        possibleDuplicates.push({
          first: first.sourceId + '#' + (first.index ?? ''),
          again: item.sourceId + '#' + item.index,
          text: item.text,
          reason: '本批相同规范化正文，只保留首条候选，其余不再作为独立证据',
        });
        counts[item.action]--;
        item.duplicateOf = first.id;
        item.action = 'duplicate';
        if (item.migration) item.migration.canonical = false;
        if (first.migration) first.migration.canonical = true;
        counts.duplicate = (counts.duplicate ?? 0) + 1;
        continue;
      }
      byText.set(normalizedKey, item);

      const old = existingText.get(normalizedKey);
      if (old) {
        if (old.status === 'current') {
          existingCurrent.push({ item: item.sourceId + '#' + item.index, existing: old.id, text: item.text });
        } else {
          existingHistory.push({
            item: item.sourceId + '#' + item.index,
            existing: old.id,
            status: old.status,
            text: item.text,
          });
        }
        // The exact old record already owns this assertion. Keep it as a
        // duplicate, not a second proof or an automatic reactivation.
        counts[item.action]--;
        item.duplicateOf = old.id;
        item.action = 'duplicate';
        item.migration = null;
        counts.duplicate = (counts.duplicate ?? 0) + 1;
        continue;
      }
    }

    const migration = item.migration;
    if (!migration) continue;
    migration.canonical ??= true;
    const priorExternal = byExternal.get(migration.id);
    if (priorExternal && priorExternal !== item && fold(priorExternal.text) !== fold(migration.text)) {
      conflicts.push({
        item: migration.id,
        existing: priorExternal.duplicateOf ?? priorExternal.migration?.id ?? priorExternal.id,
        reason: '来源编号相同但正文不同',
      });
      counts[item.action]--;
      item.action = 'conflict';
      item.migration = null;
      counts.conflict = (counts.conflict ?? 0) + 1;
      continue;
    }
    if (!priorExternal) byExternal.set(migration.id, item);
    if (migration.status === 'candidate' || item.action === 'needs_confirmation') {
      needsConfirmation.push({
        id: migration.id,
        category: item.category,
        text: migration.text,
        reason: confirmationReason(item),
      });
    }
    scoped++;
  }

  return {
    counts,
    scoped,
    needsConfirmation,
    possibleDuplicates,
    conflicts,
    missingSource,
    unsupported,
    existingCurrent,
    existingHistory,
  };
}

export function preflightInheritance(files, { existing = [] } = {}) {
  if (!Array.isArray(files) || !files.length) throw Error('请选择待预检的继承材料');
  const items = [];
  const filesSummary = [];

  for (const file of files) {
    if (typeof file?.name !== 'string' || typeof file?.text !== 'string') {
      throw Error('预检材料格式不正确');
    }
    const role = fileRole(file.name);
    const sourceLabel = typeof file.path === 'string' && file.path ? file.path : file.name;
    const sourceId = 'file-' + hash([sourceLabel, file.text]).slice(0, 12);
    const lines = file.text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').split('\n');
    const structured = /\.jsonl?$/iu.test(file.name);
    const { index, accepted } = structured
      ? parseJsonlInheritanceFile(lines, role, sourceId, items)
      : parseTextInheritanceFile(lines, role, sourceId, items);

    filesSummary.push({
      name: file.name,
      ...(typeof file.path === 'string' && file.path ? { path: file.path } : {}),
      sourceId,
      role,
      structured,
      items: index,
      accepted,
      sha256: hash(file.text),
    });
  }

  const reconciled = reconcileInheritanceItems(items, existing);
  return {
    version: 1,
    dryRun: true,
    writes: 0,
    scope: 'owner-private',
    files: filesSummary,
    counts: reconciled.counts,
    summary: {
      items: items.length,
      inheritable: reconciled.scoped,
      needsConfirmation: reconciled.needsConfirmation.length,
      duplicates: reconciled.possibleDuplicates.length,
      missingSource: reconciled.missingSource.length,
      conflicts: reconciled.conflicts.length,
      unsupported: reconciled.unsupported.length,
      existingCurrent: reconciled.existingCurrent.length,
      existingHistory: reconciled.existingHistory.length,
    },
    categories: [...new Set(items.map((x) => x.category))],
    items,
    needsConfirmation: reconciled.needsConfirmation,
    possibleDuplicates: reconciled.possibleDuplicates,
    conflicts: reconciled.conflicts,
    missingSource: reconciled.missingSource,
    unsupported: reconciled.unsupported,
    existingCurrent: reconciled.existingCurrent,
    existingHistory: reconciled.existingHistory,
  };
}

const inheritanceTypes = Object.keys(typeMap);
