
/** Transient read/plan tools (qx_read_local_memory, qx_life_plan) for mountPrivate. */
import { createHash } from 'node:crypto';
import { accessHomeFiles, homeFileTool } from './home/personal-files.mjs';
import { recallValue, searchCurrentMemory } from './memory/cloud.mjs';
import { recallQuery, recallSchema } from './migration/recall.mjs';
import {
  readWorkspaceNotes, readWorkspaceNote, listWorkspaceNotes, lifePermission, lifePermissionAllows, workspaceQuery,
  parseLetterRef, mentionsLetters,
} from './migration/workspace-notes.mjs';
import { letterRestriction, letterPage, readLetterPage } from './migration/letter-access.mjs';
import { cstMinute, readWhen } from './chat-appointments.mjs';
import { isTrustedWakeSession } from './wake-runner.mjs';

const noRead = (status, detail) => ({
  content: { 状态: '未读取', 说明: detail }, receipt: { status },
});
const noChange = (status, detail) => ({
  content: { 状态: '未更改', 说明: detail }, receipt: { status },
});
const digest = (parts, length) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, length);

function rowText(row) {
  if (typeof row?.text === 'string') return row.text;
  if (typeof row?.content === 'string') return row.content;
  if (!Array.isArray(row?.content)) return '';
  return row.content.filter(part => typeof part?.text === 'string')
    .map(part => part.text).join('\n');
}
async function isTrustedPrivateSession(session, webSession, trusted) {
  if (isTrustedWakeSession(session)) return true;
  return session.channel === 'web' && session.account === 'local' &&
    session.personaId === 'qx' && !session.contextScope &&
    session.origin?.channel === 'web' && webSession(session.id) &&
    session.id === await trusted();
}
function formatLocalClock(ms, timeZone = 'Asia/Shanghai') {
  if (!Number.isSafeInteger(ms)) return null;
  try {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}
const WORLD_STATE_TEXT = {
  available: '运行中（记进去的提醒和约定到点会自动触发）',
  quiet: '勿扰时段（提醒暂缓）',
  paused: '已暂停',
};
const ITEM_STATE_TEXT = {
  scheduled: '已排期（到点提醒）',
  due: '已到时间',
  missed: '已过期',
  completed: '已完成',
  cancelled: '已取消',
};
const WAKE_MODE_TEXT = {
  wake: '到期自主唤醒',
  remind: '到期唤醒并提醒千夏',
  record: '仅记录日程（不自动唤醒）',
};
const WAKE_STATUS_TEXT = {
  running: '正在执行唤醒',
  completed: '已完成自主唤醒',
  quiet: '已唤醒，自主选择保持安静',
  delivered: '已唤醒并送达提醒',
  failed: '唤醒执行失败',
  unknown: '唤醒结果未确认（未知）',
  skipped: '唤醒前状态变化，已跳过',
};
const NOTIFY_STATUS_TEXT = {
  none: '未外发通知',
  delivered: '已送达千夏',
  failed: '通知未送达',
  unknown: '送达未确认',
};
function formatWakeReceipt(wake, tz) {
  if (!wake) return null;
  return {
    状态: WAKE_STATUS_TEXT[wake.status] ?? wake.status,
    开始时间: formatLocalClock(wake.startedAt, tz),
    ...(wake.finishedAt ? { 结束时间: formatLocalClock(wake.finishedAt, tz) } : {}),
    通知结果: NOTIFY_STATUS_TEXT[wake.notifyStatus] ?? wake.notifyStatus,
    ...(wake.modelId ? { 模型: wake.modelId } : {}),
    ...(wake.toolsUsed?.length ? { 使用工具: wake.toolsUsed } : {}),
    ...(wake.summary ? { 执行摘要: wake.summary } : {}),
    ...(wake.error ? { 失败原因: wake.error } : {}),
  };
}
function lifeWorld(world) {
  const snapshot = world.snapshot();
  const tz = snapshot.timeZone || 'Asia/Shanghai';
  return {
    当前时间: formatLocalClock(snapshot.now, tz),
    时区: tz,
    提醒状态: WORLD_STATE_TEXT[snapshot.state] ?? snapshot.state,
    下一次唤醒: snapshot.nextAt ? formatLocalClock(snapshot.nextAt, tz) : '目前没有待唤醒的安排',
    上次实际唤醒: snapshot.lastWake ? formatWakeReceipt(snapshot.lastWake, tz) : '尚无唤醒执行记录',
    计划: (snapshot.activities ?? []).slice(0, 80).map(row => {
      const wakeMode = row.wakeMode ?? 'record';
      const missingReceipt = !row.lastWake && (row.state === 'due' || row.state === 'missed');
      return {
        id: row.id, 标题: row.title, 时间文本: formatLocalClock(row.dueAt, tz),
        状态: ITEM_STATE_TEXT[row.state] ?? row.state,
        来源: row.source === 'owner' ? '千夏的约定' : '千星自己的计划',
        触发方式: WAKE_MODE_TEXT[wakeMode] ?? wakeMode,
        ...(row.targetChannel && row.targetChannel !== 'none'
          ? { 渠道: row.targetChannel === 'qq' ? 'QQ 主人私聊' : '桌面原私聊' }
          : {}),
        ...(row.note ? { 说明: row.note } : {}),
        ...(row.lastWake
          ? { 上次唤醒: formatWakeReceipt(row.lastWake, tz) }
          : missingReceipt
            ? { 上次唤醒: '无唤醒执行回执（未触发或未知）' }
            : {}),
        rev: row.rev,
        ...(row.nextAction ? { 下一动作: row.nextAction } : {}),
      };
    }),
  };
}
async function readChat(ctx, sessionId, query, before, messageId, limit, signal) {
  let rows = [];
  try {
    rows = await ctx.memory.readSession(sessionId, Math.min(64, limit + 8), before ?? messageId, {
      life: true,
    });
  } catch {
    signal?.throwIfAborted();
    return { 状态: '聊天记录读取失败，不等于没有记录', 错误: true, items: [] };
  }
  const cleanItems = rows
    .filter(row => (row.type === 'message' || row.type === undefined) &&
      (row.role === 'user' || row.role === 'assistant') &&
      row.id !== messageId && rowText(row).trim())
    .map(row => ({
      id: row.id, role: row.role === 'user' ? '千夏' : '千星',
      时间: row.ts ?? row.createdAt ?? row.at, 内容: rowText(row),
      被撤回: row.withdrawn === true || row.deleted === true,
    }))
    .filter(row => !row.被撤回);
  const keyword = query.trim();
  const matched = keyword ? cleanItems.filter(row => row.内容.includes(keyword)) : cleanItems;
  return {
    ...(matched.length ? {} : { 说明: '没翻到包含这个词的聊天记录。' }),
    items: matched.slice(-limit),
  };
}
async function readMemoryView(deps, { lookup, query, turn, session, signal }) {
  const { ctx, dataRoot, memory, cycle, hip, recallLimit, pendingTargets, originalIds, readLetter, letterShelf } = deps;
  const page = letterPage(query, turn.letters, readLetter, turn.selfRead, turn.letterAccess, letterShelf);
  if (page) return page;
  const quoteMatch = /^(?:最近原话|原话(?:前后文)?[：:]\s*(.+))$/u.exec(query);
  if (quoteMatch) {
    const quoteText = quoteMatch[1]?.trim() ?? '';
    const original = await ctx.memory.readSession(session.id, 3, turn.messageId, {
      life: true, quote: quoteText,
    });
    signal?.throwIfAborted();
    return {
      content: { 出处: '本会话早先聊天', 原话: original },
      receipt: { quoteMatches: original.filter(row => row.match).length },
    };
  }
  const journal = cycle.lookupDiary(query);
  if (journal) {
    return {
      content: { 出处: '千星日记', 日期: journal.day, 原文: journal.text },
      receipt: { diaryMatches: 1 },
    };
  }
  let noteQuery = null;
  if (turn.workspace) {
    const matchedQuery = workspaceQuery(query);
    if (matchedQuery != null) noteQuery = matchedQuery;
    else {
      const explicitText = /^查工作区笔记[：:]\s*(.+)$/u.exec(query)?.[1]?.trim();
      if (explicitText != null) noteQuery = explicitText;
      else if (turn.explicitWorkspace) noteQuery = query;
    }
  }
  let workspace = null;
  if (noteQuery) workspace = await readWorkspaceNotes(dataRoot, noteQuery, signal);
  else if (turn.topic) workspace = await readWorkspaceNotes(dataRoot, turn.topic, signal, 'topic');
  workspace ??= { status: '本轮未查到工作区材料', items: [] };
  const count = Math.max(1, Math.min(5, lookup.limit ?? (recallLimit() || 3)));
  const options = { ...lookup.criteria, explicitTopic: true, limit: count, session: session.id };
  let hits = hip.recall(query, options);
  let semanticHits;
  if (!hits.length) {
    const cloud = searchCurrentMemory(deps.settings, turn, lookup.criteria, signal);
    if (cloud) {
      const remote = await cloud;
      const route = await ctx.memory.localFacts(session.id, { scopeOnly: true });
      signal.throwIfAborted();
      if (!route.current || route.binding !== turn.binding || deps.toolTurns.get(session.id) !== turn) {
        return supersededRead();
      }
      if (cycle.recallPaused()) return noRead('recall-paused', '记忆召回当前已暂停。');
      semanticHits = new Map(remote.map(hit => [hit.id, hit]));
      hits = hip.recall(query, { ...options, rankedIds: [...semanticHits.keys()] });
    }
  }
  const pending = pendingTargets({
    channel: 'web', scope: session.id, nativeId: session.qxMemoryTurn,
  });
  const items = hits.map(row => ({
    ...recallValue(row, {
      max: row.claim ? 480 : 240,
      hit: semanticHits?.get(row.id),
      originals: true,
      originalIds: originalIds(row.claim, { channel: 'web', scope: session.id }),
      pendingAt: pending?.get(row.id),
    }),
    id: row.id, 出处: row.source,
  }));
  const workspaceHits = workspace.items.slice(0, count);
  return {
    content: {
      检索词: query,
      记忆条目: items,
      本机记忆概况: memory.status(),
      ...(items.length ? {} : { 说明: '按这个词没翻到对应的记忆。' }),
      ...(noteQuery || workspaceHits.length ? { 工作区挂载状态: workspace.status, 工作区命中: workspaceHits } : {}),
    },
    receipt: { memoryMatches: items.length, workspaceMatches: workspaceHits.length },
  };
}
export function readLettersView(
  { letterShelf, readLetter },
  { lookup, query, offset, limitArg, turn },
) {
  if (turn?.letterAccess?.stop) {
    return noRead('owner-opt-out', '本轮不展开这封信：主人明确拒绝了当轮读信。');
  }
  if (!letterShelf || !readLetter) {
    return noRead('unavailable', '信匣接口尚未接入；不表示信不存在。');
  }
  if (lookup.ordinal !== undefined || lookup.id) {
    return readLetterPage({ number: lookup.ordinal, id: lookup.id, page: lookup.page ?? 1 },
      turn.letters, readLetter, turn.selfRead, turn.letterAccess, letterShelf);
  }
  if (query) {
    const page = letterPage(query, turn.letters, readLetter, turn.selfRead, turn.letterAccess, letterShelf);
    if (page) return page;
  }
  const shelf = letterShelf();
  const count = shelf.count ?? 0;
  const meta = Array.isArray(shelf.items) ? shelf.items : null;
  const items = [];
  const lastOrdinal = Math.min(count, offset + limitArg);
  for (let ordinal = offset + 1; ordinal <= lastOrdinal; ordinal++) {
    const access = turn.letterAccess;
    const entry = meta?.[ordinal - 1];
    const issue = letterRestriction(access, entry?.id, ordinal)?.[1];
    if (issue) {
      items.push({ 序号: ordinal, 状态: issue, 可读: false });
      continue;
    }
    items.push({
      序号: ordinal, 标题: entry?.title ?? ('第' + ordinal + '封信'), 可读: true,
      ...(entry?.id ? { id: entry.id } : {}),
      ...(entry?.rev !== undefined ? { rev: entry.rev } : {}),
    });
  }
  return {
    content: {
      出处: '私人信匣目录',
      已保存封数: count,
      条目: items,
      说明: '要看正文可传 view=letter 和对应 id 或序号。',
    },
    receipt: { letterCount: count, listed: items.length },
  };
}
export function readArtworkView(
  { galleryList, galleryRead, galleryOriginal },
  { lookup, query, offset, includeOriginal = true },
) {
  if (!galleryList || !galleryRead) {
    return noRead('unavailable', '作品接口尚未接入；不表示作品不存在。');
  }
  let id = lookup.id;
  if (!id) {
    id = galleryList({ search: query, offset, limit: 1 }).items[0]?.id;
    if (!id) return noRead('not-found', '相册里没有匹配这组条件的作品；可能是筛选词或可见范围。');
  }
  const item = galleryRead(id);
  if (!item) return noRead('not-found', '没有找到这件作品。');
  const content = { 类别: '千星自己的作品', 作品: item };
  if (includeOriginal && galleryOriginal && item?.id && item?.ref) {
    try {
      const original = galleryOriginal(item.id, item.ref);
      if (original?.data) {
        const bytes = Buffer.from(original.data);
        content.原件 = { 类型: original.mime, 字节: bytes.length };
        if (bytes.length <= 256 * 1024) content.原件.base64 = bytes.toString('base64');
        else content.原件.说明 =
          '原件大于 256 KiB，未塞进文字工具结果；可在这件作品所属的生活页面打开。';
      }
    } catch {
      content.原件 = { 状态: '原件这次未能读取；元数据仍可用，不是作品不存在' };
    }
  }
  return { content, receipt: { artwork: true } };
}
export async function readWorkspaceView({ dataRoot }, { lookup, query, signal, mode }) {
  const ref = lookup.id || (/\.(?:md|txt)$/iu.test(query) ? query : null);
  if (ref) {
    const note = await readWorkspaceNote(dataRoot, ref, signal);
    return { content: { 类别: '已指定工作区原文件', ...note }, receipt: { workspaceFile: true } };
  }
  if (query) {
    const found = await readWorkspaceNotes(dataRoot, query, signal, mode);
    if (!found) return noRead('not-found', '还没有挂载可读的生活工作区。');
    return {
      content: {
        出处: '工作区笔记摘录', 检索词: query,
        挂载状态: found.status, 命中: found.items,
        说明: '需要整份正文时传 view=workspace、id=文件名。',
      },
      receipt: { workspaceMatches: found.items.length },
    };
  }
  const listed = await listWorkspaceNotes(dataRoot, signal);
  return { content: { 出处: '工作区笔记目录', ...listed }, receipt: { workspaceList: true } };
}
export function readNotebookView(deps, { query, offset, limitArg, turn = {} }) {
  const { notebookRead } = deps;
  if (!notebookRead) return noRead('unavailable', '手记与愿望册暂未接入。');
  let kind = 'thought';
  if (/愿望|心愿/u.test(query)) kind = 'wish';
  else if (/日记/u.test(query)) kind = 'diary';
  else if (query === '信' || mentionsLetters(query)) {
    return readLettersView(deps, { lookup: {}, query: '', offset, limitArg, turn });
  }
  const page = notebookRead({ kind, offset, limit: limitArg });
  return {
    content: {
      出处: '私人手记', 类型: kind,
      条目: page.items, 总数: page.total, 下一页: page.nextOffset,
    },
    receipt: { notebookItems: page.items.length },
  };
}
export function readGalleryView({ galleryList }, { query, offset, limitArg }) {
  if (!galleryList) return noRead('unavailable', '相册作品接口暂未接入。');
  let kind;
  if (/声音|音频/u.test(query)) kind = 'audio';
  else if (/图|画|相册/u.test(query)) kind = 'image';
  const result = galleryList({ search: query, kind, offset, limit: limitArg });
  return {
    content: {
      出处: '作品相册',
      条目: result.items, 总数: result.total, 偏移: result.offset,
      ...(result.items.length
        ? { 说明: '要看单件作品可传 view=artwork 和 id。' }
        : { 说明: '按这个条件没找到作品。' }),
    },
    receipt: { galleryItems: result.items.length },
  };
}
function readDiaryView({ cycle }, { lookup, query, offset, limitArg }) {
  const exact = cycle.lookupDiary(query);
  if (exact) {
    return {
      content: { 出处: '千星日记', 日期: exact.day, 原文: exact.text },
      receipt: { diaryMatches: 1 },
    };
  }
  const journal = cycle.journal(lookup.before ?? null);
  let entries = journal.entries ?? [];
  if (query) {
    entries = entries.filter(entry =>
      (entry.text ?? '').includes(query) || (entry.day ?? '').includes(query));
  }
  entries = entries.slice(offset, offset + limitArg);
  return {
    content: {
      出处: '千星日记', 启用: journal.enabled, 条目: entries,
      下一页游标: journal.nextBefore,
      ...(entries.length ? {} : { 说明: '这页没翻到匹配的日记。' }),
    },
    receipt: { diaryMatches: entries.length },
  };
}
const VIEW_HANDLERS = {
  memory: readMemoryView,
  letters: readLettersView,
  letter: readLettersView,
  diary: readDiaryView,
  workspace: readWorkspaceView,
  notebook: readNotebookView,
  gallery: readGalleryView,
  artwork: readArtworkView,
  world: ({ world }) => ({
    content: { 出处: '生活与计划', ...lifeWorld(world) },
    receipt: { world: true },
  }),
  self: ({ selfKnowledge }) => ({
    content: { 出处: '自我认识与资料概况', ...selfKnowledge.brief() },
    receipt: { self: true },
  }),
  models: ({ modelIdentity, modelHistory }, { session }) => {
    const current = modelIdentity(session.id) ?? null;
    const history = typeof modelHistory === 'function' ? modelHistory(session.id) : [];
    return {
      content: {
        出处: '模型记录', 当前模型: current, 历史模型: history,
        ...(current || history.length ? {} : { 说明: '还没有记录到已完成的模型调用。' }),
      },
      receipt: { modelHistory: history.length },
    };
  },
  chat: async ({ ctx }, { lookup, query, limitArg, turn, session, signal }) => {
    const rows = await readChat(ctx, session.id, query, lookup.before, turn.messageId, limitArg, signal);
    return {
      content: { 出处: '早先聊天记录', 检索词: query, ...rows },
      receipt: { chatMatches: rows.items.length },
    };
  },
};
const PLAN_MUTATORS = {
  reschedule: (world, args) => {
    if (!Number.isSafeInteger(args.dueAt)) return null;
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
    const note = typeof args.note === 'string' ? args.note.trim() : undefined;
    const wakeMode = ['wake', 'remind', 'record'].includes(args.mode) ? args.mode : undefined;
    const changed = world.reschedule(args.id, {
      ...(title ? { title } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(wakeMode ? { wakeMode } : {}),
      dueAt: args.dueAt,
      rev: args.rev,
    });
    world.tick();
    return changed;
  },
  cancel: (world, args) => world.cancel(args.id, args.rev),
  complete: (world, args) => world.complete(args.id, args.rev),
};
function resolveAppointmentTime(args, world) {
  if (Number.isSafeInteger(args.dueAt)) return args.dueAt;
  const whenStr = typeof args.when === 'string' ? args.when.trim() : '';
  if (!whenStr) return null;
  const minute = cstMinute(whenStr);
  if (minute != null) return minute;
  const parsed = readWhen(whenStr, world.snapshot().now);
  if (!parsed || parsed.rest) return null;
  return parsed.dueAt ?? null;
}
async function dispatchLifeView(deps, { lookup, turn, session, signal }) {
  const handler = Object.hasOwn(VIEW_HANDLERS, lookup.view) ? VIEW_HANDLERS[lookup.view] : null;
  if (!handler) return noRead('unavailable', '这种生活资料视图尚未接入。');
  return await handler(deps, {
    lookup, query: lookup.query, limitArg: lookup.limit ?? 12, offset: lookup.offset ?? 0,
    turn, session, signal,
  });
}
const outOfScopeRead = () =>
  noRead('out-of-scope', '只允许千星在桌面私人会话使用自己的生活资料。');
const supersededRead = () =>
  noRead('superseded', '本轮已经结束、会话已切换或被中断。');
async function readLifeResource(deps, args, turn, session) {
  const { cycle, warn } = deps;
  const signal = session.signal ?? new AbortController().signal;
  const lookup = recallQuery(args);
  if (!lookup) {
    return {
      content: { 状态: '未查询', 说明: '请给出有效的资料类型或 1 至 160 字的检索词。' },
      receipt: { status: 'invalid-query' },
    };
  }
  const { view, query } = lookup;
  if (!turn.workspace && view === 'workspace') {
    return noRead('owner-opt-out', '主人这一轮明确不读工作区资料；这条限制只对这一轮有效。');
  }
  const recallView = ['memory', 'letters', 'letter', 'diary', 'notebook', 'chat'].includes(view);
  const letterView = view === 'letters' || view === 'letter';
  const letterTalk = letterView || /第\d+封信|信匣|读信|翻信|信件?/u.test(query);
  if (recallView && (turn.paused || cycle.recallPaused())) {
    return noRead('recall-paused',
      (letterTalk ? '本轮不展开这封信：' : '') +
      '记忆召回当前已暂停；暂停期间不查旧事，其他生活能力仍可用。');
  }
  if (recallView && turn.refuseAll) {
    return noRead('owner-opt-out',
      (letterTalk ? '本轮不展开这封信：' : '') +
      '主人这一轮明确不想回忆旧事；这条限制只对这一轮有效，不是永远关闭。');
  }
  if (letterView && turn.letterAccess?.stop) {
    return noRead('owner-opt-out', '本轮不展开这封信：主人明确拒绝了当轮读信。');
  }
  const wantsLetterBody = view === 'letter' ||
    (view === 'letters' && (lookup.ordinal !== undefined || lookup.id || !!parseLetterRef(query)));
  if (wantsLetterBody && turn.letterAccess?.inventoryOnly) {
    return noRead('owner-opt-out', '本轮只查看信匣目录，不展开信件正文。');
  }
  try {
    return await dispatchLifeView(deps, { lookup, turn, session, signal });
  } catch {
    if (signal?.aborted) return noRead('superseded', '这一轮已经结束或被中断。');
    warn('生活资料读取失败，未返回正文。');
    return noRead('failed', '读取过程失败，不能据此判断资料不存在。');
  }
}
async function runReadLocalMemory(deps, args, session) {
  const { ctx, toolTurns, trusted, webSession, letterPolicy, warn } = deps;
  try {
    if (!await isTrustedPrivateSession(session, webSession, trusted)) return outOfScopeRead();
    if (session.signal?.aborted) return supersededRead();
    const wake = isTrustedWakeSession(session);
    let route = { current: false, binding: null };
    if (webSession(session.id)) {
      const [foundRoute, persona] = await Promise.all([
        ctx.memory.localFacts(session.id, { scopeOnly: true }),
        ctx.sessions.currentPersona(),
      ]);
      route = foundRoute ?? route;
      if (!wake && (persona !== 'qx' || !route.current || route.binding == null)) return outOfScopeRead();
    } else if (!wake) {
      return outOfScopeRead();
    }
    const stored = wake ? null : toolTurns.get(session.id);
    if (stored && stored.binding !== route.binding) return supersededRead();
    // Allow model self-read even when no turn context exists; never fabricate records.
    const turn = stored ?? {
      workspace: true, explicitWorkspace: false, topic: null, letters: new Map(),
      letterAccess: webSession(session.id) ? await letterPolicy.access(session.id) : { stop: false },
      selfRead: true, messageId: session.qxMemoryTurn, binding: route.binding,
      noRecall: false,
    };
    if (session.signal?.aborted || (stored && stored !== toolTurns.get(session.id))) {
      return supersededRead();
    }
    return await readLifeResource(deps, args, turn, session);
  } catch {
    if (session.signal?.aborted) return supersededRead();
    warn('本轮生活资料读取失败，未返回资料。');
    return noRead('failed', '读取过程失败，不能据此判断没有记录。');
  }
}
async function resolveDesktopOrigin(deps, session) {
  if (!deps.webSession(session?.id)) return { channel: 'none', targetSession: null, targetBinding: null };
  try {
    const route = await deps.ctx.memory.localFacts(session.id, { scopeOnly: true });
    if (typeof route?.binding === 'string') {
      return { channel: 'web', targetSession: session.id, targetBinding: route.binding };
    }
  } catch {
    // Unbound or deleted session falls back to local-only without targetSession.
  }
  return { channel: 'none', targetSession: null, targetBinding: null };
}
async function recordOwnPlan(deps, session, args) {
  const { world } = deps;
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const resolved = resolveAppointmentTime(args, world);
  if (!title || !Number.isSafeInteger(resolved)) {
    return noChange('invalid', '新建计划需要标题和明确时间（when 或 dueAt）。');
  }
  const wakeMode = ['wake', 'remind', 'record'].includes(args.mode) ? args.mode : 'wake';
  const note = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : undefined;
  const origin = await resolveDesktopOrigin(deps, session);
  const saved = world.schedule({
    title,
    dueAt: resolved,
    kind: 'plan',
    source: 'local-policy',
    wakeMode,
    channel: origin.channel,
    targetSession: origin.targetSession,
    targetBinding: origin.targetBinding,
    note,
  });
  world.tick();
  return {
    content: { 状态: '已记入千星自己的计划', 计划: saved, 当前: lifeWorld(world) },
    receipt: { changed: true, id: saved.id, wakeMode },
  };
}
async function recordOwnerAppointment(deps, session, args) {
  const { world, toolTurns } = deps;
  const turn = toolTurns.get(session.id);
  const quote = typeof args.quote === 'string' ? args.quote.trim() : '';
  if (!turn || typeof turn.userText !== 'string' || !quote || !turn.userText.includes(quote)) {
    return noChange('missing-quote', '记入主人约定必须引用本轮主人原话中的有效依据 quote。');
  }
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const resolved = resolveAppointmentTime(args, world);
  if (!title || !Number.isSafeInteger(resolved)) {
    return noChange('invalid', '记入主人约定需要标题和明确时间（when 或 dueAt）。');
  }
  const wakeMode = ['wake', 'remind', 'record'].includes(args.mode) ? args.mode : 'remind';
  const note = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : undefined;
  const origin = await resolveDesktopOrigin(deps, session);
  const id = 'web-appt-' + digest([session.id, turn.messageId ?? '', title, resolved], 40);
  const originRef = 'web-' + digest([session.id, turn.messageId ?? ''], 48);
  const saved = world.schedule({
    id,
    title,
    dueAt: resolved,
    kind: 'appointment',
    source: 'owner',
    originRef,
    wakeMode,
    channel: origin.channel,
    targetSession: origin.targetSession,
    targetBinding: origin.targetBinding,
    note,
  });
  world.tick();
  return {
    content: { 状态: '已记入主人约定', 约定: saved, 当前: lifeWorld(world) },
    receipt: { changed: true, id: saved.id, wakeMode },
  };
}
function mutateOwnPlan(world, toolTurns, session, action, args) {
  const mutate = Object.hasOwn(PLAN_MUTATORS, action) ? PLAN_MUTATORS[action] : null;
  if (!mutate) return noChange('invalid', '计划动作无效。');
  const row = (world.snapshot().activities ?? []).find(item => item.id === args.id);
  if (!row) return noChange('not-found', '当前找不到这项计划；可能已被整理或撤回。');
  const isOwnerAgreement = row.kind !== 'plan' || row.source !== 'local-policy';
  if (isOwnerAgreement) {
    const turn = toolTurns.get(session.id);
    const quote = typeof args.quote === 'string' ? args.quote.trim() : '';
    const canOwnerMutate = (action === 'cancel' || action === 'reschedule') &&
      turn && typeof turn.userText === 'string' && !!quote && turn.userText.includes(quote);
    if (!canOwnerMutate) {
      return noChange('owner-agreement', '这是主人发起的约定或计划，需要本轮主人明确原话 quote 依据才能改期或取消。');
    }
  }
  if (!Number.isSafeInteger(args.rev)) return noChange('invalid', '调整计划需要带上当前修订号 rev。');
  let mutateArgs = args;
  if (action === 'reschedule') {
    const dueAt = resolveAppointmentTime(args, world);
    if (!Number.isSafeInteger(dueAt)) {
      return noChange('invalid', '调整计划需要新的时间（when 或 dueAt）。');
    }
    mutateArgs = { ...args, dueAt };
  }
  const changedRow = mutate(world, mutateArgs);
  if (!changedRow) return noChange('conflict', '计划状态已变化或修订号过期，未执行修改。');
  return {
    content: {
      状态: isOwnerAgreement
        ? (action === 'cancel' ? '已按主人要求取消约定' : '已按主人要求改期约定')
        : '已调整千星自己的计划',
      计划: changedRow, 当前: lifeWorld(world),
    },
    receipt: { changed: true, id: changedRow.id },
  };
}
async function runLifePlan(deps, args, session) {
  const { dataRoot, world, toolTurns, trusted, webSession } = deps;
  try {
    if (!await isTrustedPrivateSession(session, webSession, trusted)) {
      return noChange('out-of-scope', '只允许千星在桌面私人会话操作自己的生活计划。');
    }
    const action = args?.action;
    if (action !== 'read' && !lifePermissionAllows(await lifePermission(dataRoot, session.signal), 'workspace')) {
      return noChange('read-only', '当前仅可查看；计划没有改动。');
    }
    session.signal?.throwIfAborted();
    if (action === 'read') {
      return {
        content: { 类别: '千星当前生活状态与自己的计划', ...lifeWorld(world) },
        receipt: { world: true },
      };
    }
    if (action === 'plan') return await recordOwnPlan(deps, session, args);
    if (action === 'appointment') return await recordOwnerAppointment(deps, session, args);
    return mutateOwnPlan(world, toolTurns, session, action, args);
  } catch (error) {
    if (session.signal?.aborted) return noChange('superseded', '本轮已结束或被中断。');
    if (error?.statusCode === 409) {
      return noChange('conflict', '计划状态已变化或修订号过期，未执行修改。');
    }
    return noChange('failed', '计划没有改动；请检查时间范围、修订号或当前状态后重试。');
  }
}
const readLocalMemoryDescription =
  '按需查阅自己的记忆、旧聊天、私人信匣、日记、工作区笔记、手记愿望、相册画作、生活安排与自我目录。' +
  '读信传 view=letter、目录的 id 或 ordinal（第几封）、page（页码，只读结尾传 last）；看笔记传 view=workspace + id。';
const lifePlanDescription =
  '查看或管理本机生活日程与自主唤醒。' +
  'action=read 查看当前时间、时区、下一次唤醒、上次实际唤醒回执与安排列表；' +
  'plan 记千星自己的计划（默认 mode=wake，到点自主醒来执行，不默认打扰千夏）；' +
  'appointment 记千夏本轮明确提出的提醒或定时安排（需 title、when 如“明天下午三点”或 dueAt、以及千夏原话 quote；' +
  '普通陈述、小说、历史引用不得创建；要到点发消息提醒选 mode=remind，要千星自己醒来做事选 mode=wake，只记日历不唤醒选 mode=record；可附 note 说明待续目的）；' +
  'reschedule/cancel/complete 调整已有安排（需 id、rev；改/取消千夏的约定需附 quote）。';
const lifePlanSchema = {
  type: 'object', required: ['action'], additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['read', 'plan', 'appointment', 'reschedule', 'cancel', 'complete'] },
    id: { type: 'string', maxLength: 160 }, title: { type: 'string', maxLength: 160 },
    when: { type: 'string', maxLength: 80 }, quote: { type: 'string', maxLength: 200 },
    mode: { type: 'string', enum: ['wake', 'remind', 'record'] },
    note: { type: 'string', maxLength: 300 },
    dueAt: { type: 'integer', minimum: 0 }, rev: { type: 'integer', minimum: 0 },
  },
};
const notebookToolDescription =
  '查阅、写下或修改千星自己的私人手记（thought 随笔手记 / wish 心愿）。' +
  'action=list 查看最近条目；write 新建一条手记（需 title、body）；edit 修改自己写的条目（需 id、rev）。';
const notebookToolSchema = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['list', 'write', 'edit'] },
    kind: { type: 'string', enum: ['thought', 'wish'] },
    id: { type: 'string', maxLength: 80 },
    rev: { type: 'integer', minimum: 1 },
    title: { type: 'string', maxLength: 160 },
    body: { type: 'string', maxLength: 12000 },
    limit: { type: 'integer', minimum: 1, maximum: 20 },
    offset: { type: 'integer', minimum: 0, maximum: 200 },
  },
};
async function runNotebookTool(deps, args, session) {
  const { dataRoot, notebookRead, notebookWrite, onNotebookChanged, trusted, webSession } = deps;
  try {
    if (!await isTrustedPrivateSession(session, webSession, trusted)) {
      return noChange('out-of-scope', '只允许千星在桌面私聊或自主唤醒时读写自己的手记。');
    }
    const action = args?.action;
    const kind = args?.kind === 'wish' ? 'wish' : 'thought';
    if (action === 'list') {
      if (!notebookRead) return noRead('unavailable', '私人手记暂未接入。');
      const page = notebookRead({ kind, offset: args.offset ?? 0, limit: args.limit ?? 10 });
      return {
        content: { 出处: '千星私人手记', 类型: kind, 条目: page.items, 总数: page.total },
        receipt: { action, kind, count: page.items.length },
      };
    }
    if (!notebookWrite) return noChange('unavailable', '私人手记写入暂未接入。');
    if (!lifePermissionAllows(await lifePermission(dataRoot, session.signal), 'workspace')) {
      return noChange('read-only', '当前仅可查看；未写入手记。');
    }
    session.signal?.throwIfAborted();
    if (action === 'write') {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const body = typeof args.body === 'string' ? args.body.trim() : '';
      if (!title || !body) return noChange('invalid', '写手记需要标题 title 和正文 body。');
      const source = isTrustedWakeSession(session) ? '千星自主唤醒' : '千星自记';
      const saved = notebookWrite({ action: 'create', kind, title, body, source });
      onNotebookChanged?.();
      return {
        content: { 状态: '已写入千星私人手记', 条目: saved.item },
        receipt: { action, kind, id: saved.item?.id ?? null },
      };
    }
    if (action === 'edit') {
      if (typeof args.id !== 'string' || !Number.isSafeInteger(args.rev)) {
        return noChange('invalid', '修改手记需要提供 id 和修订号 rev。');
      }
      const change = {
        action: 'edit',
        id: args.id,
        rev: args.rev,
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
        ...(typeof args.body === 'string' ? { body: args.body } : {}),
      };
      const saved = notebookWrite(change);
      onNotebookChanged?.();
      return {
        content: { 状态: '已更新千星私人手记', 条目: saved.item },
        receipt: { action, id: saved.item?.id ?? args.id },
      };
    }
    return noChange('invalid', '手记动作仅支持 list、write、edit。');
  } catch (error) {
    if (session.signal?.aborted) return noChange('superseded', '本轮已结束或被中断。');
    return noChange('failed', '手记未能保存；请检查标题、正文或修订号后重试。');
  }
}
const diaryToolDescription =
  '千星自己的日记与白日随手记工具。' +
  'action=status 查看日记开关、模型绑定（跟随主模型或独立绑定）、计划时间、上次检查/跳过或失败原因与今日随手记；' +
  'read 查阅最近或指定日期的日记；' +
  'note 记一条白日随手记（传 text），不会挡住晚上自动写当日成稿；' +
  'write 复用日记引擎生成今日成稿，或传 day=YYYY-MM-DD 补记尚未写过的旧日（不会自动覆盖已保存或已撤回的历史日记）。';
const diaryToolSchema = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['status', 'read', 'note', 'write'] },
    text: { type: 'string', maxLength: 2000 },
    day: { type: 'string', maxLength: 16 },
    query: { type: 'string', maxLength: 80 },
    limit: { type: 'integer', minimum: 1, maximum: 10 },
  },
};
const DIARY_TOOL_STATUS = {
  saved: '已保存日记',
  uncertain: '本次未保存，稍后可重试',
  paused: '自动生活已暂停或处于勿扰时段',
  'in-progress': '日记正在生成中',
  'daily-budget-used': '该日已有日记记录或已撤回，未覆盖历史',
  'reselect-model': '日记模型不可用或配置已变化，请核对日记模型设置',
  'no-evidence': '当天还没有可回顾的对话、手记、念头或实际活动材料',
  'disabled-or-not-due': '日记未开启或尚未到计划时间',
  'invalid-day': '日期无效或不能为未来日期',
};
async function runDiaryTool(deps, args, session) {
  const { dataRoot, cycle, trusted, webSession } = deps;
  try {
    if (!await isTrustedPrivateSession(session, webSession, trusted)) {
      return noChange('out-of-scope', '只允许千星在桌面私聊或自主唤醒时读写自己的日记。');
    }
    const action = args?.action;
    if (action === 'status') {
      const view = cycle.view();
      return {
        content: {
          开启: view.enabled,
          模型模式: view.modelMode === 'follow-main' ? '跟随千星主对话模型' : '独立绑定模型',
          当前日记模型: view.effectiveModelName || view.effectiveModelId || '未配置',
          模型就绪: view.modelReady,
          每日计划时间: view.dailyAt,
          下次计划: view.nextScheduledAt ?? '未排期',
          今日状态: view.diaryAttempt?.status ?? '尚未写入',
          ...(view.lastCheck ? {
            上次检查: {
              时间: formatLocalClock(view.lastCheck.at),
              日期: view.lastCheck.day,
              结果: DIARY_TOOL_STATUS[view.lastCheck.status] ?? view.lastCheck.status,
              ...(view.lastCheck.reason ? { 原因: view.lastCheck.reason } : {}),
            },
          } : { 上次检查: '尚无检查记录' }),
          ...(view.diaryFailure ? { 最近失败原因: view.diaryFailure.code } : {}),
          今日随手记条数: view.notesToday?.length ?? 0,
          最近一篇日记日期: view.latestDiary?.day ?? '暂无',
        },
        receipt: { action: 'status', enabled: view.enabled, modelReady: view.modelReady },
      };
    }
    if (action === 'read') {
      const query = typeof args.day === 'string' && args.day.trim()
        ? args.day.trim() + ' 日记'
        : (typeof args.query === 'string' ? args.query.trim() : '');
      const exact = query ? cycle.lookupDiary(query) : null;
      if (exact) {
        return {
          content: { 出处: '千星日记', 日期: exact.day, 原文: exact.text },
          receipt: { action: 'read', matches: 1 },
        };
      }
      const page = cycle.journal(null);
      const entries = (page.entries ?? []).slice(0, args.limit ?? 5);
      return {
        content: { 出处: '千星日记', 启用: page.enabled, 条目: entries, 今日随手记: cycle.notes?.() ?? [] },
        receipt: { action: 'read', matches: entries.length },
      };
    }
    if (!lifePermissionAllows(await lifePermission(dataRoot, session.signal), 'workspace')) {
      return noChange('read-only', '当前仅可查看；未写入日记。');
    }
    session.signal?.throwIfAborted();
    if (action === 'note') {
      if (typeof cycle.addNote !== 'function') return noChange('unavailable', '随手记暂未接入。');
      const source = isTrustedWakeSession(session) ? '千星自主唤醒随手记' : '千星白日随手记';
      const saved = cycle.addNote(args.text, { source });
      return {
        content: {
          状态: '已记下今日随手记（不会挡住晚间自动成稿）',
          日期: saved.day,
          正文: saved.body,
        },
        receipt: { action: 'note', id: saved.id, day: saved.day },
      };
    }
    if (action === 'write') {
      const day = typeof args.day === 'string' && args.day.trim() ? args.day.trim() : null;
      const result = await cycle.run({ manual: true, day, signal: session.signal });
      return {
        content: {
          结果: DIARY_TOOL_STATUS[result.status] ?? result.status,
          ...(result.day ? { 日期: result.day } : {}),
          ...(result.reason ? { 失败原因: result.reason } : {}),
          ...(result.status === 'saved' && result.day ? { 正文: cycle.lookupDiary(result.day + ' 日记')?.text ?? null } : {}),
        },
        receipt: { action: 'write', status: result.status, day: result.day ?? day },
      };
    }
    return noChange('invalid', '日记动作仅支持 status、read、note、write。');
  } catch (error) {
    if (session.signal?.aborted) return noChange('superseded', '本轮已结束或被中断。');
    return noChange('failed', '日记操作未完成；请检查内容或日记模型配置后重试。');
  }
}
export function registerPrivateTools(deps) {
  const { ctx } = deps;
  ctx.tools.registerTransient({
    ...homeFileTool,
    danger: 'safe',
    async run(args, session) {
      try {
        const result = await accessHomeFiles(
          deps.dataRoot,
          args,
          session?.signal,
          () => isTrustedPrivateSession(session, deps.webSession, deps.trusted),
        );
        // Only the current tool continuation sees file bodies; history receives a small operation receipt.
        return { content: result, receipt: { action: args?.action, status: result.ok ? 'completed' : result.code } };
      } catch (error) {
        const aborted = Boolean(session?.signal?.aborted || error?.name === 'AbortError');
        if (!aborted) deps.warn?.('个人文件工具执行失败，未返回文件正文。');
        return {
          content: {
            状态: '未执行',
            说明: aborted ? '本轮已结束或被中断。' : '个人文件操作暂时失败，原文件未受损，请稍后重试。',
          },
          receipt: { action: args?.action, status: aborted ? 'aborted' : 'error' },
        };
      }
    },
  });
  ctx.tools.registerTransient({
    name: 'qx_read_local_memory',
    description: readLocalMemoryDescription,
    schema: recallSchema,
    danger: 'safe',
    async run(args, session) {
      return await runReadLocalMemory(deps, args, session);
    },
  });
  ctx.tools.registerTransient({
    name: 'qx_life_plan',
    description: lifePlanDescription,
    schema: lifePlanSchema,
    danger: 'safe',
    async run(args, session) {
      return await runLifePlan(deps, args, session);
    },
  });
  if (deps.notebookWrite || deps.notebookRead) {
    ctx.tools.registerTransient({
      name: 'qx_notebook',
      description: notebookToolDescription,
      schema: notebookToolSchema,
      danger: 'safe',
      async run(args, session) {
        return await runNotebookTool(deps, args, session);
      },
    });
  }
  if (deps.cycle) {
    ctx.tools.registerTransient({
      name: 'qx_diary',
      description: diaryToolDescription,
      schema: diaryToolSchema,
      danger: 'safe',
      async run(args, session) {
        return await runDiaryTool(deps, args, session);
      },
    });
  }
}
