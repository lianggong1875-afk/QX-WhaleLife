/** 统一人生时间线投影编排器：分层投影生活主线与按需原始记录层，完成跨源去重与叠加标记合并。 */
import { folded } from '../migration/format.mjs';
import { EMPTY_RELATED, ONE_DAY, TIMELINE_CATEGORIES } from './event.mjs';
import { projectVaultAssets } from './project-assets.mjs';
import {
  projectDesktopDialogue,
  projectMemories,
  projectModelSwitches,
  projectPrivateDiaries,
} from './project-memory.mjs';
import { projectQQ, projectSkills, projectWorldLife, projectWorldRaw } from './project-world.mjs';

/**
 * 跨源去重与置顶叠加：
 * - 仅在存在同日 notebook 手记时才对 memory 标题做 folded 指纹比对，避免十万级记忆的无意义哈希开销。
 * - 将 qx_timeline_marks 叠加到当前合法事件上；已被撤回的事件不在事件集中，绝不会因存在 mark 而复活。
 */
export function deduplicateAndApplyMarks(events, marks, { markEarliest = true } = {}) {
  const notebookDays = new Set();
  const notebookFp = new Map();
  for (const ev of events) {
    if (ev.source.kind === 'notebook' && ev.dayKey !== 'unknown') {
      notebookDays.add(ev.dayKey);
      notebookFp.set(`${ev.dayKey}|${ev.category}|${folded(ev.title)}`, ev);
    }
  }

  const seenIds = new Set();
  const out = [];
  const hasMarks = Boolean(marks && marks.size > 0);
  const hasNotebook = notebookDays.size > 0;

  for (const ev of events) {
    if (seenIds.has(ev.id)) continue;
    if (hasNotebook && ev.source.kind === 'memory' && ev.dayKey !== 'unknown' && notebookDays.has(ev.dayKey)) {
      const fp = `${ev.dayKey}|${ev.category}|${folded(ev.title)}`;
      const existing = notebookFp.get(fp);
      if (existing) {
        const nextMems = existing.related === EMPTY_RELATED
          ? [ev.source.id]
          : [...new Set([...(existing.related.memories ?? []), ev.source.id])];
        existing.related = existing.related === EMPTY_RELATED
          ? { memories: nextMems }
          : { ...existing.related, memories: nextMems };
        continue;
      }
    }

    if (hasMarks) {
      const mark = marks.get(ev.id);
      if (mark) {
        ev.pinned = mark.pinned;
        if (mark.importance) ev.importance = mark.importance;
        if (mark.note) ev.note = mark.note;
        ev.markUpdatedAt = mark.updatedAt ?? null;
      }
    }
    seenIds.add(ev.id);
    out.push(ev);
  }

  if (markEarliest) {
    let earliest = null;
    for (const ev of out) {
      if (ev.dayKey === 'unknown' || ev.importance === 'raw' || ev.source.kind === 'asset-batch' || ev.source.kind === 'migration-batch') {
        continue;
      }
      if (!earliest || ev.dayKey < earliest.dayKey) earliest = ev;
    }
    if (earliest && earliest.importance === 'normal' && !marks?.has(earliest.id)) {
      earliest.importance = 'important';
    }
  }

  return out;
}

/** 生活主线投影（默认视图与重要时刻，不扫描原始聊天与底层调度日志）。 */
export function projectLifeTimeline({
  memoryDb,
  owner,
  assets = null,
  world = null,
  dataRoot = null,
  marks = new Map(),
  textMetaCache = new Map(),
  now = Date.now,
}) {
  const nowMs = now();
  const raw = [
    ...(memoryDb ? projectMemories(memoryDb, owner, nowMs) : []),
    ...(memoryDb ? projectPrivateDiaries(memoryDb) : []),
    ...(memoryDb ? projectModelSwitches(memoryDb, owner) : []),
    ...projectVaultAssets(assets, textMetaCache),
    ...projectWorldLife(world),
    ...projectSkills(dataRoot),
  ];
  return deduplicateAndApplyMarks(raw, marks, { markEarliest: true });
}

/** 原始记录层投影（桌面原话、QQ 聊天、底层世界调度事件），仅在完整记录或查具体原话时按需加载。 */
export function projectRawTimeline({
  memoryDb,
  owner,
  world = null,
  qqDbPath = null,
  marks = new Map(),
}) {
  const raw = [
    ...(memoryDb ? projectDesktopDialogue(memoryDb, owner) : []),
    ...projectWorldRaw(world),
    ...projectQQ(qqDbPath),
  ];
  return deduplicateAndApplyMarks(raw, marks, { markEarliest: false });
}

/** 完整时间线投影（兼容全量直调入口）。 */
export function projectTimeline(options) {
  const life = projectLifeTimeline(options);
  const raw = projectRawTimeline(options);
  if (!raw.length) return life;
  return deduplicateAndApplyMarks([...life, ...raw], options.marks, { markEarliest: false });
}

export { ONE_DAY, TIMELINE_CATEGORIES };
