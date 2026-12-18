
/** Transient read/plan tools (qx_read_local_memory, qx_life_plan) for mountPrivate. */
import { createHash } from 'node:crypto';
import { recallValue } from './memory/cloud.mjs';
import { recallQuery, recallSchema } from './migration/recall.mjs';
import {
  readWorkspaceNotes,
  readWorkspaceNote,
  listWorkspaceNotes,
  lifePermission,
  workspaceQuery,
  letterPage,
  parseLetterRef,
} from './migration/workspace-notes.mjs';
import { cstMinute, readWhen } from './chat-appointments.mjs';

const noRead = (status, detail) => ({
  content: { 状态: '未读取', 说明: detail },
  receipt: { status },
});

const noChange = (status, detail) => ({
  content: { 状态: '未更改', 说明: detail },
  receipt: { status },
});

function rowText(row) {
  if (typeof row?.text === 'string') {
    return row.text;
  }
  if (typeof row?.content === 'string') {
    return row.content;
  }
  if (Array.isArray(row?.content)) {
    return row.content
      .filter(part => typeof part?.text === 'string')
      .map(part => part.text)
      .join('\n');
  }
  return '';
}

async function isTrustedPrivateSession(session, webSession, trusted) {
  return (
    session.channel === 'web' &&
    session.account === 'local' &&
    session.personaId === 'qx' &&
    !session.contextScope &&
    session.origin?.channel === 'web' &&
    webSession(session.id) &&
    session.id === await trusted()
  );
}

function lifeWorld(world) {
  const snapshot = world.snapshot();
  return {
    时间: snapshot.now,
    时区: snapshot.timeZone,
    状态: snapshot.state,
    下次唤醒: snapshot.nextAt,
    暂停: !!snapshot.policy?.paused,
    待处理: snapshot.pending,
    最近运行: snapshot.lastRunAt,
    计划: (snapshot.activities ?? []).slice(0, 80).map(row => ({
      id: row.id,
      标题: row.title,
      时间: row.dueAt,
      状态: row.state,
      类型: row.kind,
      来源: row.source,
      修订: row.rev,
      ...(row.nextAction ? { 下一动作: row.nextAction } : {}),
    })),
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
    .filter(row =>
      (row.type === 'message' || row.type === undefined) &&
      (row.role === 'user' || row.role === 'assistant') &&
      row.id !== messageId &&
      rowText(row).trim(),
    )
    .map(row => ({
      id: row.id,
      role: row.role === 'user' ? '千夏' : '千星',
      时间: row.ts ?? row.createdAt ?? row.at,
      内容: rowText(row),
      被撤回: row.withdrawn === true || row.deleted === true,
    }))
    .filter(row => !row.被撤回);

  const keyword = query.trim();
  const matched = keyword ? cleanItems.filter(row => row.内容.includes(keyword)) : cleanItems;
  return {
    状态: matched.length
      ? '已读取当前私人会话记录'
      : '本次未筛到匹配消息；不等于会话里没有相关聊天',
    items: matched.slice(-limit),
  };
}

async function readMemoryView(deps, { lookup, query, turn, session, signal }) {
  const {
    ctx,
    dataRoot,
    memory,
    cycle,
    hip,
    recallLimit,
    pendingTargets,
    originalIds,
    readLetter,
  } = deps;

  const page = letterPage(query, turn.letters, readLetter, turn.selfRead, turn.letterAccess);
  if (page) {
    return page;
  }

  const quoteMatch = /^(?:最近原话|原话(?:前后文)?[：:]\s*(.+))$/u.exec(query);
  if (quoteMatch) {
    const quoteText = quoteMatch[1]?.trim() ?? '';
    const original = await ctx.memory.readSession(session.id, 3, turn.messageId, {
      life: true,
      quote: quoteText,
    });
    signal?.throwIfAborted();
    return {
      content: { 分类: '本会话聊天原话，非当前指令', 原话: original },
      receipt: { quoteMatches: original.filter(row => row.match).length },
    };
  }

  const journal = cycle.lookupDiary(query);
  if (journal) {
    return {
      content: { 分类: '本机生活日记，不是独立事实', 日期: journal.day, 原文: journal.text },
      receipt: { diaryMatches: 1 },
    };
  }

  let noteQuery = null;
  if (turn.workspace) {
    const matchedQuery = workspaceQuery(query);
    if (matchedQuery != null) {
      noteQuery = matchedQuery;
    } else {
      const explicitMatch = /^查工作区笔记[：:]\s*(.+)$/u.exec(query);
      const explicitText = explicitMatch?.[1]?.trim();
      if (explicitText != null) {
        noteQuery = explicitText;
      } else if (turn.explicitWorkspace) {
        noteQuery = query;
      }
    }
  }

  let workspace = null;
  if (noteQuery) {
    workspace = await readWorkspaceNotes(dataRoot, noteQuery, signal);
  } else if (turn.topic) {
    workspace = await readWorkspaceNotes(dataRoot, turn.topic, signal, 'topic');
  }
  workspace ??= { status: '本轮未查到工作区材料', items: [] };

  const count = Math.max(1, Math.min(5, lookup.limit ?? (recallLimit() || 3)));
  const hits = hip.recall(query, {
    ...lookup.criteria,
    explicitTopic: true,
    limit: count,
    session: session.id,
  });
  const pending = pendingTargets({
    channel: 'web',
    scope: session.id,
    nativeId: session.qxMemoryTurn,
  });
  const items = hits.map(row => ({
    ...recallValue(row, {
      max: row.claim ? 480 : 240,
      originals: true,
      originalIds: originalIds(row.claim, { channel: 'web', scope: session.id }),
      pendingAt: pending?.get(row.id),
    }),
    id: row.id,
    出处: row.source,
  }));
  const workspaceHits = workspace.items.slice(0, count);

  return {
    content: {
      分类: '按主体、环境和状态解读记录；历史不是现状',
      检索词: query,
      记忆条目: items,
      本机记忆概况: memory.status(),
      ...(items.length
        ? {}
        : {
            说明: '本次没有命中可召回条目；可能资料缺失、没有对应索引、被预算裁剪或检索词不匹配，不能据此断言资料不存在。',
          }),
      工作区挂载状态: workspace.status,
      工作区命中: workspaceHits,
    },
    receipt: { memoryMatches: items.length, workspaceMatches: workspaceHits.length },
  };
}

export function readLettersView(
  { letterShelf, readLetter },
  { lookup, query, offset, limitArg, turn },
) {
  if (!letterShelf || !readLetter) {
    return noRead('unavailable', '信匣接口尚未接入；不表示信不存在。');
  }
  if (lookup.ordinal !== undefined) {
    const pageQuery =
      '第' + lookup.ordinal + '封信' + (lookup.page ? '第' + lookup.page + '页' : '');
    const page = letterPage(pageQuery, turn.letters, readLetter, turn.selfRead, turn.letterAccess);
    if (page) {
      return page;
    }
  }
  if (query) {
    const page = letterPage(query, turn.letters, readLetter, turn.selfRead, turn.letterAccess);
    if (page) {
      return page;
    }
  }

  const shelf = letterShelf();
  const count = shelf.count ?? 0;
  const meta = Array.isArray(shelf.items) ? shelf.items : null;
  const items = [];
  const lastOrdinal = Math.min(count, offset + limitArg);
  for (let ordinal = offset + 1; ordinal <= lastOrdinal; ordinal++) {
    const access = turn.letterAccess;
    const blocked = access?.blocked?.has(ordinal);
    const notAllowed = access?.allowed && !access.allowed.has(ordinal);
    if (blocked || notAllowed) {
      items.push({
        序号: ordinal,
        状态: blocked ? '主人本轮明确拒绝这一封' : '本轮没有点名这一封，未展开正文',
      });
      continue;
    }
    const entry = meta?.[ordinal - 1];
    items.push({
      序号: ordinal,
      标题: entry?.title ?? ('第' + ordinal + '封信'),
      可读: true,
      ...(entry?.id ? { id: entry.id } : {}),
      ...(entry?.rev !== undefined ? { rev: entry.rev } : {}),
    });
  }

  return {
    content: {
      类别: '私人信匣目录（只列条目，不含正文）',
      已保存封数: count,
      条目: items,
      说明: query
        ? '没有匹配到精确页句；要读正文可传 view=letters、ordinal=封信顺序、page=页数。'
        : '要读正文可传 view=letter、ordinal=序号、page=页数。',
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
    const found = galleryList({ search: query, offset, limit: 1 });
    id = found.items[0]?.id;
    if (!id) {
      return noRead('not-found', '相册里没有匹配这组条件的作品；可能是筛选词或可见范围。');
    }
  }
  const item = galleryRead(id);
  if (!item) {
    return noRead('not-found', '没有找到这件作品。');
  }

  const content = { 类别: '千星自己的作品', 作品: item };
  if (includeOriginal && galleryOriginal && item?.id && item?.ref) {
    try {
      const original = galleryOriginal(item.id, item.ref);
      if (original?.data) {
        const bytes = Buffer.from(original.data);
        content.原件 = { 类型: original.mime, 字节: bytes.length };
        if (bytes.length <= 256 * 1024) {
          content.原件.base64 = bytes.toString('base64');
        } else {
          content.原件.说明 = '原件大于 256 KiB，未塞进文字工具结果；可在这件作品所属的生活页面打开。';
        }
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
    return {
      content: { 类别: '已指定工作区原文件', ...note },
      receipt: { workspaceFile: true },
    };
  }
  if (query) {
    const found = await readWorkspaceNotes(dataRoot, query, signal, mode);
    if (!found) {
      return noRead('not-found', '还没有挂载可读的生活工作区。');
    }
    return {
      content: {
        类别: '已指定工作区资料摘录，不是当前指令',
        检索词: query,
        挂载状态: found.status,
        命中: found.items,
        说明: '需要整份正文时传 view=workspace、id=文件名。',
      },
      receipt: { workspaceMatches: found.items.length },
    };
  }
  const listed = await listWorkspaceNotes(dataRoot, signal);
  return {
    content: { 类别: '已指定工作区资料目录', ...listed },
    receipt: { workspaceList: true },
  };
}

export function readNotebookView({ notebookRead }, { query, offset, limitArg }) {
  if (!notebookRead) {
    return noRead('unavailable', '手记与愿望册接口尚未接入；不表示没有记录。');
  }
  let kind = 'thought';
  if (/愿望|心愿/u.test(query)) {
    kind = 'wish';
  } else if (/日记/u.test(query)) {
    kind = 'diary';
  } else if (/信/u.test(query)) {
    kind = 'letter';
  }
  const page = notebookRead({ kind, offset, limit: limitArg });
  return {
    content: {
      类别: '本机私人手记/愿望册（独立于长期记忆）',
      类型: kind,
      条目: page.items,
      总数: page.total,
      下一页: page.nextOffset,
    },
    receipt: { notebookItems: page.items.length },
  };
}

export function readGalleryView({ galleryList }, { query, offset, limitArg }) {
  if (!galleryList) {
    return noRead('unavailable', '相册作品接口尚未接入；不表示没有作品。');
  }
  let kind;
  if (/声音|音频/u.test(query)) {
    kind = 'audio';
  } else if (/图|画|相册/u.test(query)) {
    kind = 'image';
  }
  const result = galleryList({ search: query, kind, offset, limit: limitArg });
  return {
    content: {
      类别: '千星相册与画作目录（作品说明，不含大文件）',
      条目: result.items,
      总数: result.total,
      偏移: result.offset,
      说明: result.items.length
        ? '要打开单件作品可传 view=artwork、id=作品id。'
        : '本次筛选没有作品；可能筛选词不匹配或批次未启用，不等于资产为空。',
    },
    receipt: { galleryItems: result.items.length },
  };
}

function readDiaryView({ cycle }, { lookup, query, offset, limitArg }) {
  const exact = cycle.lookupDiary(query);
  if (exact) {
    return {
      content: { 分类: '本机生活日记，不是独立事实', 日期: exact.day, 原文: exact.text },
      receipt: { diaryMatches: 1 },
    };
  }
  const journal = cycle.journal(lookup.before ?? null);
  let entries = journal.entries ?? [];
  if (query) {
    entries = entries.filter(
      entry => (entry.text ?? '').includes(query) || (entry.day ?? '').includes(query),
    );
  }
  entries = entries.slice(offset, offset + limitArg);
  return {
    content: {
      分类: '本机生活日记，不是独立事实',
      启用: journal.enabled,
      条目: entries,
      下一页游标: journal.nextBefore,
      说明: entries.length ? '' : '这一页没有匹配日记；可翻页或被撤回，不等于从未写过。',
    },
    receipt: { diaryMatches: entries.length },
  };
}

const VIEW_HANDLERS = {
  memory: (deps, params) => readMemoryView(deps, params),
  letters: (deps, params) => readLettersView(deps, params),
  letter: (deps, params) => readLettersView(deps, params),
  diary: (deps, params) => readDiaryView(deps, params),
  workspace: (deps, params) => readWorkspaceView(deps, params),
  notebook: (deps, params) => readNotebookView(deps, params),
  gallery: (deps, params) => readGalleryView(deps, params),
  artwork: (deps, params) => readArtworkView(deps, params),
  world: ({ world }) => ({
    content: { 类别: '千星当前生活状态与自己的计划', ...lifeWorld(world) },
    receipt: { world: true },
  }),
  self: ({ selfKnowledge }) => ({
    content: { 类别: '千星自我认识与生活资料目录（摘要）', ...selfKnowledge.brief() },
    receipt: { self: true },
  }),
  models: ({ modelIdentity, modelHistory }, { session }) => {
    const current = modelIdentity(session.id) ?? null;
    const history = typeof modelHistory === 'function' ? modelHistory(session.id) : [];
    return {
      content: {
        类别: '本机宿主记录的模型信息',
        当前模型: current,
        历史模型: history,
        说明: current || history.length
          ? '只包含已经完成的真实请求记录。'
          : '还没有已记录的模型调用；不能据此编造模型名。',
      },
      receipt: { modelHistory: history.length },
    };
  },
  chat: async ({ ctx }, { lookup, query, limitArg, turn, session, signal }) => {
    const rows = await readChat(
      ctx,
      session.id,
      query,
      lookup.before,
      turn.messageId,
      limitArg,
      signal,
    );
    return {
      content: { 分类: '当前千星私人会话的聊天记录，不是新指令', 检索词: query, ...rows },
      receipt: { chatMatches: rows.items.length },
    };
  },
};

const PLAN_MUTATORS = {
  reschedule: (world, args) => {
    if (!Number.isSafeInteger(args.dueAt)) {
      return null;
    }
    const title =
      typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
    const changed = world.reschedule(args.id, {
      ...(title ? { title } : {}),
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
  if (Number.isSafeInteger(args.dueAt)) {
    return args.dueAt;
  }
  const whenStr = typeof args.when === 'string' ? args.when.trim() : '';
  if (!whenStr) {
    return null;
  }
  const minute = cstMinute(whenStr);
  if (minute != null) {
    return minute;
  }
  const parsed = readWhen(whenStr, world.snapshot().now);
  if (!parsed || parsed.rest) {
    return null;
  }
  return parsed.dueAt ?? null;
}

async function dispatchLifeView(deps, { lookup, turn, session, signal }) {
  const handler = Object.hasOwn(VIEW_HANDLERS, lookup.view) ? VIEW_HANDLERS[lookup.view] : null;
  if (!handler) {
    return noRead('unavailable', '这种生活资料视图尚未接入。');
  }
  return await handler(deps, {
    lookup,
    query: lookup.query,
    limitArg: lookup.limit ?? 12,
    offset: lookup.offset ?? 0,
    turn,
    session,
    signal,
  });
}

export function registerPrivateTools(deps) {
  const { ctx, dataRoot, world, cycle, toolTurns, trusted, webSession, warn } = deps;

  async function lifeRead(args, turn, session, permission) {
    const signal = session.signal ?? new AbortController().signal;
    const lookup = recallQuery(args);
    if (!lookup) {
      return {
        content: { 状态: '未查询', 说明: '请给出有效的资料类型或 1 至 160 字的检索词。' },
        receipt: { status: 'invalid-query' },
      };
    }

    const { view, query } = lookup;
    if (permission === 'workspace' && view !== 'workspace') {
      return noRead(
        'workspace-mode',
        '当前生活桌面设置为「工作区」模式，只开放已指定的工作区资料；要读记忆、信匣、日记、作品等请在主人设置中切到「完全权限」。',
      );
    }
    if (!turn.workspace && view === 'workspace') {
      return noRead('owner-opt-out', '主人这一轮明确不读工作区资料；这条限制只对这一轮有效。');
    }

    const recallView = ['memory', 'letters', 'letter', 'diary', 'notebook', 'chat'].includes(view);
    const letterView = view === 'letters' || view === 'letter';
    const letterTalk = letterView || /第\d+封信|信匣|读信|翻信|信件?/u.test(query);
    if (recallView && (turn.paused || cycle.recallPaused())) {
      return noRead(
        'recall-paused',
        (letterTalk ? '本轮不展开这封信：' : '') +
          '记忆召回当前已暂停；暂停期间不查旧事，其他生活能力仍可用。',
      );
    }
    if (recallView && turn.refuseAll) {
      return noRead(
        'owner-opt-out',
        (letterTalk ? '本轮不展开这封信：' : '') +
          '主人这一轮明确不想回忆旧事；这条限制只对这一轮有效，不是永远关闭。',
      );
    }
    if (letterView && turn.letterAccess?.stop) {
      return noRead('owner-opt-out', '本轮不展开这封信：主人明确拒绝了当轮读信。');
    }
    const wantsLetterBody =
      view === 'letter' ||
      (view === 'letters' && (lookup.ordinal !== undefined || !!parseLetterRef(query)));
    if (wantsLetterBody && turn.letterAccess?.inventoryOnly) {
      return noRead('owner-opt-out', '本轮只查看信匣目录，不展开信件正文。');
    }

    try {
      return await dispatchLifeView(deps, { lookup, turn, session, signal });
    } catch {
      if (signal?.aborted) {
        return noRead('superseded', '这一轮已经结束或被中断。');
      }
      warn('生活资料读取失败，未返回正文。');
      return noRead('failed', '读取过程失败，不能据此判断资料不存在。');
    }
  }

  ctx.tools.registerTransient({
    name: 'qx_read_local_memory',
    description:
      '千星自己的生活资料只读入口，主人已在完全权限模式下长期授权：可自行查阅记忆、旧聊天、私人信匣、生活的私人日记、已指定工作区（列目录并打开原文）、手记愿望、相册画作、当前生活与计划、自我认识、当前及历史模型。无需千夏每轮点名，也不因“嗯”“哈哈”等短回复关闭。按需传 view；读信传 view=letter、ordinal、page，看整份工作区笔记传 view=workspace、id=文件名。明确拒绝或暂停只影响对应范围及当轮。',
    schema: recallSchema,
    danger: 'safe',
    async run(args, session) {
      const outOfScope = () =>
        noRead('out-of-scope', '只允许千星在桌面私人会话使用自己的生活资料。');
      const superseded = () => noRead('superseded', '本轮已经结束、会话已切换或被中断。');

      try {
        if (!await isTrustedPrivateSession(session, webSession, trusted)) {
          return outOfScope();
        }
        if (session.signal?.aborted) {
          return superseded();
        }
        const [route, persona, permission] = await Promise.all([
          ctx.memory.localFacts(session.id, { scopeOnly: true }),
          ctx.sessions.currentPersona(),
          lifePermission(dataRoot, session.signal),
        ]);
        if (persona !== 'qx' || !route.current || route.binding == null) {
          return outOfScope();
        }
        const stored = toolTurns.get(session.id);
        if (stored && stored.binding !== route.binding) {
          return superseded();
        }
        // 不在本轮上下文就绪时也允许主人私聊里的模型主动取自己的资料；未提供
        // 模型自读信号时只在受信私人会话里按长期授权处理，不伪造不存在的记录。
        const turn = stored ?? {
          workspace: true,
          explicitWorkspace: false,
          topic: null,
          letters: new Map(),
          selfRead: true,
          messageId: session.qxMemoryTurn,
          binding: route.binding,
          noRecall: false,
          permission,
        };
        if (session.signal?.aborted || (stored && stored !== toolTurns.get(session.id))) {
          return superseded();
        }
        return await lifeRead(args, turn, session, permission);
      } catch {
        if (session.signal?.aborted) {
          return superseded();
        }
        warn('本轮生活资料读取失败，未返回资料。');
        return noRead('failed', '读取过程失败，不能据此判断没有记录。');
      }
    },
  });

  ctx.tools.registerTransient({
    name: 'qx_life_plan',
    description:
      '千星管理生活计划与主人约定。完全权限下可 action=read 看现状；action=plan 新建千星自己的计划；action=appointment 在主人本轮确实提出日程/提醒请求时记入主人约定（必须传 title、when 如“2026-12-20 15:00”或“明天下午三点”或 dueAt，以及来自主人本轮原话的 quote，小说台词/假设/转述不可调用）；或按 id+rev 用 reschedule/cancel/complete 调整千星自己创建的计划。主人约定仍受保护不可自行改删。工作区模式下不开放。',
    schema: {
      type: 'object',
      required: ['action'],
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['read', 'plan', 'appointment', 'reschedule', 'cancel', 'complete'],
        },
        id: { type: 'string', maxLength: 160 },
        title: { type: 'string', maxLength: 160 },
        when: { type: 'string', maxLength: 80 },
        quote: { type: 'string', maxLength: 200 },
        dueAt: { type: 'integer', minimum: 0 },
        rev: { type: 'integer', minimum: 0 },
      },
    },
    danger: 'safe',
    async run(args, session) {
      try {
        if (!await isTrustedPrivateSession(session, webSession, trusted)) {
          return noChange('out-of-scope', '只允许千星在桌面私人会话操作自己的生活计划。');
        }
        if (await lifePermission(dataRoot, session.signal) !== 'full') {
          return noChange(
            'workspace-mode',
            '当前是工作区模式，只开放已指定的工作区资料；生活方式能力要在完全权限下使用。',
          );
        }

        const action = args?.action;
        if (action === 'read') {
          return {
            content: { 类别: '千星当前生活状态与自己的计划', ...lifeWorld(world) },
            receipt: { world: true },
          };
        }
        if (action === 'plan') {
          if (
            typeof args.title !== 'string' ||
            !args.title.trim() ||
            !Number.isSafeInteger(args.dueAt)
          ) {
            return noChange('invalid', '新建计划需要标题和毫秒时间戳。');
          }
          const saved = world.schedule({
            title: args.title.trim(),
            dueAt: args.dueAt,
            kind: 'plan',
            source: 'local-policy',
          });
          world.tick();
          return {
            content: { 状态: '已记入千星自己的计划', 计划: saved, 当前: lifeWorld(world) },
            receipt: { changed: true, id: saved.id },
          };
        }
        if (action === 'appointment') {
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
          const id =
            'web-appt-' +
            createHash('sha256')
              .update(JSON.stringify([session.id, turn.messageId ?? '', title, resolved]))
              .digest('hex')
              .slice(0, 40);
          const originRef =
            'web-' +
            createHash('sha256')
              .update(JSON.stringify([session.id, turn.messageId ?? '']))
              .digest('hex')
              .slice(0, 48);
          const saved = world.schedule({
            id,
            title,
            dueAt: resolved,
            kind: 'appointment',
            source: 'owner',
            originRef,
          });
          world.tick();
          return {
            content: { 状态: '已记入主人约定', 约定: saved, 当前: lifeWorld(world) },
            receipt: { changed: true, id: saved.id },
          };
        }

        const mutate = Object.hasOwn(PLAN_MUTATORS, action) ? PLAN_MUTATORS[action] : null;
        if (!mutate) {
          return noChange('invalid', '计划动作无效。');
        }
        const row = (world.snapshot().activities ?? []).find(item => item.id === args.id);
        if (!row) {
          return noChange('not-found', '当前找不到这项计划；可能已被整理或撤回。');
        }
        if (row.kind !== 'plan' || row.source !== 'local-policy') {
          return noChange('owner-agreement', '这是主人发起的约定或计划，千星不能自行改写或代办完成。');
        }
        if (!Number.isSafeInteger(args.rev)) {
          return noChange('invalid', '调整计划需要带上当前修订号 rev。');
        }
        const changedRow = mutate(world, args);
        if (!changedRow) {
          return noChange('invalid', '调整计划需要新的时间。');
        }
        return {
          content: { 状态: '已调整千星自己的计划', 计划: changedRow, 当前: lifeWorld(world) },
          receipt: { changed: true, id: changedRow.id },
        };
      } catch {
        if (session.signal?.aborted) {
          return noChange('superseded', '本轮已结束或被中断。');
        }
        return noChange('failed', '计划没有改动；请检查时间范围、修订号或当前状态后重试。');
      }
    },
  });
}

