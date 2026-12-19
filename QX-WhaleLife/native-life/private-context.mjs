
/** Private chat context assembly, QQ recall, and on-demand ownerRead for mountPrivate. */
import { noteTurnEvidence } from './continuity/turn-scope.mjs';
import { appendRecallItems } from './memory/cloud.mjs';
import { estimatedReferenceTokens } from './memory/core/select.mjs';
import { appointmentContext } from './chat-appointments.mjs';
import { evaluateAutoRecall, raceWithSignal } from './memory/auto-recall.mjs';
import { isNoRecallTurn } from './migration/recall.mjs';
import {
  inventoryIntent,
  readWorkspaceNotes,
  lifePermission,
  workspaceQuery,
  mentionsLetters,
  letterPage,
  letterTurnAccess,
  workspacePermission,
  parseOrdinal,
  parseLetterRef,
} from './migration/workspace-notes.mjs';
import {
  readLettersView,
  readWorkspaceView,
  readNotebookView,
  readGalleryView,
  readArtworkView,
} from './private-tools.mjs';

function toOwnerResult(kind, res) {
  if (res.receipt?.status) {
    return { ok: false, kind, error: res.content.说明 };
  }
  return { ok: true, kind, ...res.content };
}

async function runCloudSearch(settings, query, limit, inputSignal, recallSeen, warn) {
  const semanticHits = new Map();
  recallSeen.semanticStatus = 'attempted';
  const remoteStats = { semantic: 'disabled', rerank: 'disabled' };
  const small = AbortSignal.timeout(385);
  const signal = inputSignal ? AbortSignal.any([small, inputSignal]) : small;

  try {
    const remote = await raceWithSignal(signal, () =>
      settings.search(query, {
        signal,
        limit: Math.min(4, limit),
        deadlineAt: Date.now() + 355,
        report: remoteStats,
      }),
    );
    if (signal.aborted) {
      return semanticHits;
    }
    for (const hit of remote) {
      semanticHits.set(hit.id, hit);
    }
    if (remoteStats.semantic && remoteStats.semantic !== 'disabled') {
      recallSeen.semanticStatus =
        remoteStats.semantic === 'attempted' ? 'failed' : remoteStats.semantic;
    }
    if (remoteStats.rerank && remoteStats.rerank !== 'disabled') {
      recallSeen.rerankStatus = remoteStats.rerank;
    }
  } catch {
    if (!inputSignal?.aborted) {
      recallSeen.semanticStatus = small.aborted ? 'timeout' : 'failed';
      if (small.aborted) {
        recallSeen.timedOut = true;
      }
      warn('本轮语义检索失败，仅使用本机资料。');
    }
  }
  return semanticHits;
}

// Automatic context only surfaces shelf metadata (count and titles) from
// letterShelf() — never reads letter bodies from the vault. QX chooses and
// reads pages via qx_read_local_memory.
function projectLetterInventory({ letterShelf, letterAccess }) {
  const shelf = letterShelf();
  const count = shelf.count ?? 0;

  if (letterAccess?.inventoryOnly) {
    return {
      id: 'local-letter-inventory',
      kind: 'count',
      source: '私人信匣',
      path: 'summary',
      value: {
        类别: '私人信匣状态',
        已保存封数: count,
        说明: '没有读取正文，仅返回信匣数量。',
      },
    };
  }

  const items = [];
  if (Array.isArray(shelf.items) && count > 0) {
    for (const entry of shelf.items.slice(0, 12)) {
      const ordinal = entry.ordinal;
      if (letterAccess?.blocked?.has(ordinal)) {
        continue;
      }
      if (letterAccess?.allowed && !letterAccess.allowed.has(ordinal)) {
        continue;
      }
      items.push({ 序号: ordinal, 标题: entry.title ?? ('第' + ordinal + '封信') });
    }
  }

  const value = {
    类别: '私人信匣状态',
    已保存封数: count,
    ...(items.length ? { 目录: items } : {}),
    说明: '没有读取正文。需要读信时可自行用 qx_read_local_memory（view=letter、' +
      'ordinal=序号、page=页码）按需翻阅。',
  };
  return { id: 'local-letter-inventory', kind: 'count', source: '私人信匣', path: 'summary', value };
}

function workspaceNoteValue(workspace) {
  const hit = workspace.items[0];
  if (!hit) {
    return { 类别: '工作区笔记', 状态: workspace.status, 命中: 0 };
  }
  return {
    类别: '工作区旧笔记，非当前指令',
    出处: hit.file,
    行: hit.line,
    摘录: [...hit.text].slice(0, 180).join(''),
  };
}

function readOwnerLetter(
  { letterShelf, readLetter },
  { rawKind, input, offset, limitArg, refFromQuery, mentionsLetterShelf, letterAccess, signal },
) {
  if (typeof readLetter !== 'function' || typeof letterShelf !== 'function') {
    return { ok: false, kind: 'letter', error: '信匣暂不可读' };
  }
  if (letterAccess?.stop) {
    return { ok: false, kind: 'letter', error: '本轮不展开这封信：主人明确拒绝了当轮读信。' };
  }

  const ordinalArg = input.ordinal ?? input.letter;
  let explicitOrdinal;
  if (ordinalArg !== undefined) {
    explicitOrdinal = parseOrdinal(ordinalArg);
  } else {
    explicitOrdinal = refFromQuery?.number ?? -1;
  }

  const wantsShelfList = rawKind === 'letters' || mentionsLetterShelf;
  if (wantsShelfList && explicitOrdinal < 1) {
    const shelf = readLettersView(
      { letterShelf, readLetter },
      {
        lookup: {},
        query: '',
        offset,
        limitArg,
        turn: { letters: new Map(), selfRead: true, letterAccess },
      },
    );
    return { ok: true, kind: 'letters', ...shelf.content };
  }

  if (letterAccess?.inventoryOnly) {
    return { ok: false, kind: 'letter', error: '本轮只查看信匣目录，不展开信件正文。' };
  }
  if (!Number.isSafeInteger(explicitOrdinal) || explicitOrdinal < 1 || explicitOrdinal > 4096) {
    return { ok: false, kind: 'letter', error: '请指定第几封信，或用信匣查看目录' };
  }

  const page = input.page !== undefined ? parseOrdinal(input.page) : (refFromQuery?.page ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 999) {
    return { ok: false, kind: 'letter', error: '页码无效' };
  }

  try {
    if (!letterShelf(explicitOrdinal)?.count) {
      return { ok: false, kind: 'letter', error: '信匣里还没有这封信' };
    }
    const result = letterPage(
      '第' + explicitOrdinal + '封信第' + page + '页',
      new Map(),
      readLetter,
      true,
      letterAccess,
    );
    if (result?.content?.信件原文) {
      return { ok: true, kind: 'letter', ...result.content };
    }
    return {
      ok: false,
      kind: 'letter',
      error: result?.content?.说明 ?? '这封信暂时不可读',
    };
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return { ok: false, kind: 'letter', error: '这封信暂时不可读，原件没有改动' };
  }
}

function readOwnerLife({ world, assetSummary, letterShelf, warn }) {
  let letters = null;
  if (typeof letterShelf === 'function') {
    try {
      letters = letterShelf(1)?.count ?? 0;
    } catch {
      warn?.('信匣数量暂不可读。');
    }
  }
  const snapshot = typeof world?.snapshot === 'function' ? world.snapshot() : null;
  return {
    ok: true,
    kind: 'life',
    assets: typeof assetSummary === 'function' ? assetSummary() : null,
    letters,
    ...(snapshot
      ? {
          state: snapshot.state,
          now: snapshot.now,
          timeZone: snapshot.timeZone,
          paused: !!snapshot.policy?.paused,
        }
      : {}),
  };
}

function readOwnerWorks(
  { galleryList, galleryRead, galleryOriginal },
  { rawKind, query, offset, limitArg, id },
) {
  const isArtwork = rawKind === 'artwork' || !!id;
  if (isArtwork) {
    const result = readArtworkView(
      { galleryList, galleryRead, galleryOriginal },
      { lookup: { id }, query, offset, includeOriginal: false },
    );
    return toOwnerResult('artwork', result);
  }
  const result = readGalleryView({ galleryList }, { query, offset, limitArg });
  return toOwnerResult('works', result);
}

const OWNER_VIEWS = {
  works: readOwnerWorks,
  gallery: readOwnerWorks,
  artwork: readOwnerWorks,
  notebook: ({ notebookRead }, { query, offset, limitArg }) =>
    toOwnerResult('notebook', readNotebookView({ notebookRead }, { query, offset, limitArg })),
  self: ({ selfKnowledge }) => ({ ok: true, kind: 'self', ...selfKnowledge.brief() }),
  life: readOwnerLife,
  assets: readOwnerLife,
  world: readOwnerLife,
  diary: ({ cycle }, { input, query }) => {
    const diary = query ? cycle.lookupDiary(query) : null;
    if (diary) {
      return { ok: true, kind: 'diary', ...diary };
    }
    const journal = cycle.journal(typeof input.before === 'string' ? input.before : null);
    return {
      ok: true,
      kind: 'diary',
      entries: journal.entries.map(({ day, text }) => ({ day, text })),
      nextBefore: journal.nextBefore,
    };
  },
  auto: ({ cycle }, { query }) => {
    const diary = query ? cycle.lookupDiary(query) : null;
    return diary ? { ok: true, kind: 'diary', ...diary } : null;
  },
};

function readOwnerResource(deps, ctx) {
  const handler = Object.hasOwn(OWNER_VIEWS, ctx.rawKind) ? OWNER_VIEWS[ctx.rawKind] : null;
  return handler ? handler(deps, ctx) : null;
}

function buildContextItems(
  deps,
  { input, selfBrief, diary, appointments, inventory, letters, letterAccess, workspace, limit },
) {
  const { memory, selfKnowledge, assetSummary, letterShelf, modelIdentity, warn } = deps;
  const items = [];

  if (selfBrief) {
    items.push({
      id: 'self-cognition',
      kind: 'identity',
      source: '千星自我认识（资料目录）',
      path: 'summary',
      value: selfKnowledge.contextValue(),
    });
    try {
      const observed = modelIdentity?.(input.sessionId) ?? null;
      if (observed) {
        items[0].value.上轮记录模型 = observed;
      }
    } catch {
      warn('上一轮模型记录暂时不可读。');
    }
  }

  if (!limit) {
    return items;
  }

  if (diary) {
    const diaryText = diary.text;
    const memoryText = [...diaryText].length <= 220
      ? diaryText
      : '全文较长，请用 qx_read_local_memory 查「' + diary.day + ' 日记」。';
    items.push({
      id: 'diary-' + diary.day,
      kind: 'diary',
      source: diary.day + ' 本机生活日记',
      path: 'life',
      value: { 类别: '日记回顾，不是独立事实', 日期: diary.day, 记忆: memoryText },
    });
  }
  if (appointments) {
    items.unshift({
      id: 'world-appointments',
      kind: 'commitment',
      source: '本机活动与约定',
      path: 'life',
      value: { 类别: '约定，非完成事实', 记忆: appointments },
    });
  }
  if (inventory.memory) {
    const { total, active: activeCount } = memory.status();
    const scopedCount = memory.sessionRecords(input.sessionId).length;
    items.push({
      id: 'local-memory-inventory',
      kind: 'count',
      source: '本机已迁记忆',
      path: 'summary',
      value: {
        类别: '本机记忆状态',
        存档: total,
        可召回: activeCount,
        ...(scopedCount ? { 另有本会话补记: scopedCount } : {}),
        说明: '未命中不等于没有记忆。要查本机记忆或挂载笔记，使用 qx_read_local_memory。',
      },
    });
  }
  if (inventory.assets && assetSummary) {
    items.push({
      id: 'local-asset-inventory',
      kind: 'count',
      source: '生活资产',
      path: 'summary',
      value: assetSummary(),
    });
  }
  if (letters) {
    items.unshift(projectLetterInventory({ letterShelf, letterAccess }));
  }
  if (workspace) {
    const hit = workspace.items[0];
    items.unshift({
      id: 'workspace-note',
      kind: 'reference',
      source: hit ? hit.file : '工作区笔记',
      line: hit?.line,
      path: hit ? 'workspace' : 'summary',
      value: workspaceNoteValue(workspace),
    });
  }
  return items;
}

function fitsHostReference(projected) {
  const out = JSON.stringify(projected.map(item => item.value));
  if (out.length > 2048) {
    return null;
  }
  if ([...out].length > 1024) {
    return null;
  }
  if (estimatedReferenceTokens(out, 'qx-life') > 1024) {
    return null;
  }
  return out;
}

function makeReprojector(
  deps,
  {
    input,
    limit,
    follow,
    overview,
    gate,
    semanticHits,
    items,
    diary,
    appointments,
    inventory,
    letters,
    workspace,
    recallSeen,
  },
) {
  const { cycle, hip, recallLimit, pendingTargets, selection } = deps;
  const directory = items.find(item => item.id === 'self-cognition');
  const rest = directory ? items.filter(item => item !== directory) : items;

  // The same turn can change a fact after its first request. Reuse the
  // selected topic and cached ranks; do not repeat vector or workspace I/O.
  return () => {
    if (cycle.recallPaused()) {
      return null;
    }

    const currentLimit = Math.min(limit, recallLimit());
    const executed = Boolean(currentLimit && follow !== 'inventory');
    let rows = [];
    if (executed) {
      const recallText = follow === 'history' ? '以前都发生了什么？' : gate.query;
      rows = hip.recall(recallText, {
        rankedIds: [...semanticHits.keys()],
        limit: currentLimit,
        session: input.sessionId,
      });
    }

    const projected = [...rest];
    const stats = {};
    appendRecallItems(projected, rows, {
      overview,
      mode: gate.mode,
      semanticHits,
      pendingTargets: rows.length
        ? pendingTargets({ channel: 'web', scope: input.sessionId, nativeId: input.qxMessageId })
        : undefined,
      stats,
    });

    // The fixed self directory has its own budget. It must not crowd out retrieved facts,
    // yet the combined envelope must still fit the host's 1024-char / 1024-token ceiling.
    if (directory) {
      projected.unshift(directory);
    }
    let encoded = projected.length ? fitsHostReference(projected) : null;
    while (projected.length > 1 && !encoded) {
      const dropped = projected.pop();
      if (dropped && dropped !== directory && executed && stats.added > 0) {
        stats.added--;
        stats.trimmed = (stats.trimmed ?? 0) + 1;
      }
      encoded = fitsHostReference(projected);
    }

    const proofs = projected
      .filter(item => item !== directory)
      .map(({ value, ...proof }) => proof);

    // appendRecallItems splits candidate rows into added (injected), trimmed (token/char budget),
    // and duplicate (same id already projected). Keep budgetTrimmed separate from filtered so
    // budget truncation is not conflated with non-budget filtering/dedupe.
    const trimmed = executed ? (stats.trimmed ?? 0) : null;
    recallSeen.executed = executed;
    recallSeen.hits = executed ? rows.length : null;
    recallSeen.budgetTrimmed = trimmed;
    recallSeen.filtered = executed
      ? Math.max(0, rows.length - (stats.added ?? 0) - (stats.trimmed ?? 0))
      : null;
    recallSeen.injected = stats.added;
    recallSeen.sources = [
      ...(executed ? ['memory.lexical'] : []),
      ...(semanticHits.size ? ['memory.semantic'] : []),
      ...(diary ? ['life.diary'] : []),
      ...(appointments ? ['life.appointment'] : []),
      ...(inventory.memory && limit ? ['memory.inventory'] : []),
      ...(inventory.assets && limit ? ['life.assets'] : []),
      ...(letters && limit ? ['private.letters'] : []),
      ...(workspace ? ['workspace.note'] : []),
    ];
    recallSeen.policyOutcome = executed ? (rows.length ? 'selected' : 'empty') : 'skipped';
    noteTurnEvidence({
      recall: recallSeen,
      candidates: {
        selected: executed ? rows.length : null,
        budgetTrimmed: trimmed,
        actuallyInput: stats.added,
      },
    });

    if (!encoded) {
      selection.delete(input.sessionId);
      return null;
    }
    selection.set(input.sessionId, proofs);
    if (selection.size > 32) {
      selection.delete(selection.keys().next().value);
    }
    return encoded;
  };
}

function evaluateTurnSignals(deps, input, paused) {
  const { recallLimit, letterShelf } = deps;
  const permitted = workspacePermission(input.text);
  const gate = evaluateAutoRecall({
    input: permitted.allowed ? input : { ...input, text: permitted.text },
    scope: { kind: 'private', id: input.sessionId, persona: 'qx' },
  });
  const eligible = gate.enabled && !paused;
  const query = eligible ? gate.query : input.text;

  let follow;
  if (typeof input.qxMemoryFollowUp === 'string') {
    follow = input.qxMemoryFollowUp;
  } else {
    follow = input.qxMemoryFollowUp?.kind;
  }

  const letterAccess = letterTurnAccess(input.text);
  const inventory = eligible ? inventoryIntent(query) : { memory: false, assets: false };
  if (eligible && !gate.historyOverview && (follow === 'history' || follow === 'inventory')) {
    inventory.memory = true;
  }
  const letters =
    eligible &&
    !letterAccess.stop &&
    mentionsLetters(query) &&
    typeof letterShelf === 'function';
  const overview = eligible && (gate.historyOverview || follow === 'history');
  const limit = eligible ? recallLimit() : 0;
  const recallOptOut = gate.reason === 'owner-opt-out' || isNoRecallTurn(input.text);
  const refuseAll =
    recallOptOut && !letterAccess.stop && !letterAccess.inventoryOnly && !letterAccess.blocked.size;
  const noRecall = refuseAll || letterAccess.stop;

  let workspaceTerm = null;
  if (eligible && permitted.allowed && limit) {
    workspaceTerm = workspaceQuery(gate.query);
  }

  let topic = null;
  const topicAllowed =
    eligible &&
    permitted.allowed &&
    limit &&
    !letters &&
    !overview &&
    !inventory.memory &&
    !inventory.assets &&
    (gate.mode !== 'ambient' || /^还记得/u.test(gate.query));
  if (topicAllowed) {
    topic = gate.query;
  }

  return {
    permitted,
    gate,
    eligible,
    follow,
    letterAccess,
    inventory,
    letters,
    overview,
    limit,
    refuseAll,
    noRecall,
    workspaceTerm,
    topic,
  };
}

function createRecallSeen() {
  return {
    executed: false,
    hits: null,
    filtered: null,
    budgetTrimmed: null,
    injected: null,
    sources: [],
    policyOutcome: null,
    timedOut: false,
    semanticStatus: 'disabled',
    rerankStatus: 'disabled',
  };
}

function resolveRecallSource(memory, { id, status }) {
  if (status === 'current') {
    return memory.current(id);
  }
  return memory.history(id)?.record;
}

function recallOwner(memory, hip, query, options) {
  return hip.recall(query, options).flatMap(item => {
    const row = resolveRecallSource(memory, item);
    if (!row) {
      return [];
    }
    return row.status === item.status && row.text === item.text ? [row] : [];
  });
}

function recallRefsValid(memory, refs) {
  if (!Array.isArray(refs) || !refs.length) {
    return true;
  }
  return refs.every(ref => {
    if (!ref || typeof ref.id !== 'string' || typeof ref.status !== 'string') {
      return false;
    }
    const fresh = resolveRecallSource(memory, ref);
    return (
      fresh?.version === ref.version &&
      fresh?.status === ref.status &&
      (fresh?.sourceEvicted ?? null) === (ref.sourceEvicted ?? null)
    );
  });
}

async function qqRecallOwner(deps, query, criteria, turn, explicit = false, signal) {
  const { cycle, dataRoot, memory, hip, pendingTargets } = deps;
  if (cycle.recallPaused()) {
    return null;
  }
  if (await lifePermission(dataRoot, signal) === 'workspace') {
    return null;
  }
  let gate;
  if (explicit) {
    gate = { enabled: true, query };
  } else {
    gate = evaluateAutoRecall({
      input: { channel: 'qq', personaId: 'qx', sessionId: 'qq-owner', text: query },
      scope: { kind: 'private', id: 'qq-owner', persona: 'qx' },
      options: { webChannel: 'qq' },
    });
  }
  if (!gate.enabled) {
    return null;
  }

  const precise = explicit || !!criteria;
  const picks = recallOwner(memory, hip, gate.query, {
    ...criteria,
    explicitTopic: explicit,
    limit: explicit ? 6 : (precise ? 3 : 2),
  });
  const selected = appendRecallItems([], picks, {
    mode: precise ? 'explicit' : 'ambient',
    max: precise ? 480 : 230,
    pendingTargets: pendingTargets(turn && { ...turn, channel: 'qq' }),
  });
  const items = selected.map(item => item.value);
  const delivered = new Set(selected.map(item => item.id));
  const refs = picks
    .filter(row => delivered.has(row.id))
    .map(row => ({
      id: row.id,
      version: row.version,
      status: row.status,
      sourceEvicted: row.sourceEvicted ?? null,
    }));
  return {
    texts: items.map(item => JSON.stringify(item)),
    items,
    refs,
    stillActive: () => !cycle.recallPaused() && recallRefsValid(memory, refs),
  };
}

function normalizeOwnerReadInput(input) {
  let rawKind = 'auto';
  if (typeof input.view === 'string') {
    rawKind = input.view;
  } else if (typeof input.kind === 'string') {
    rawKind = input.kind;
  }

  const query = typeof input.query === 'string' ? input.query.trim().slice(0, 400) : '';
  const offset = Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0;
  const limitArg = Number.isSafeInteger(input.limit) && input.limit > 0
    ? Math.min(50, input.limit)
    : 12;
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined;
  return { rawKind, query, offset, limitArg, id };
}

async function readOwnerWorkspace(deps, { id, query, signal, turnText }) {
  if (!workspacePermission(turnText).allowed) {
    return { ok: false, kind: 'workspace', error: '本轮不查工作区。' };
  }
  try {
    const result = await readWorkspaceView(
      { dataRoot: deps.dataRoot },
      { lookup: { id }, query, signal, mode: 'local' },
    );
    return toOwnerResult('workspace', result);
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return { ok: false, kind: 'workspace', error: '工作区暂时不可读' };
  }
}

async function readOwnerMemory(deps, { rawKind, input, query, turn, signal }) {
  const mergedCriteria = {
    ...(input.criteria && typeof input.criteria === 'object' && !Array.isArray(input.criteria)
      ? input.criteria
      : {}),
    ...(input.period ? { period: input.period } : {}),
    ...(input.subject ? { subject: input.subject } : {}),
    ...(input.world ? { world: input.world } : {}),
    ...(input.certainty ? { certainty: input.certainty } : {}),
    ...(rawKind === 'history' ? { period: 'history' } : {}),
  };
  const effectiveQuery = query || (rawKind === 'history' ? '以前都发生了什么？' : '');
  if (!effectiveQuery) {
    return { ok: false, kind: 'memory', error: '请带上想查的主题、人物或时间段' };
  }
  const found = await qqRecallOwner(
    deps,
    effectiveQuery,
    Object.keys(mergedCriteria).length ? mergedCriteria : undefined,
    turn,
    true,
    signal,
  );
  if (!found) {
    return { ok: false, kind: 'memory', error: '回忆已暂停' };
  }
  return {
    ok: true,
    kind: rawKind === 'history' ? 'history' : 'memory',
    items: found.items,
    refs: found.refs,
    stillActive: found.stillActive,
  };
}

// Channel adapter for QQ owner life reads; delegates shared resource views
// (letters, workspace, gallery/artwork, notebook) to private-tools.mjs.
async function ownerReadLife(deps, input = {}, signal, turn) {
  const { cycle, dataRoot } = deps;
  const { rawKind, query, offset, limitArg, id } = normalizeOwnerReadInput(input);
  signal?.throwIfAborted();

  const refFromQuery = parseLetterRef(query);
  const mentionsLetterShelf = /信匣|目录|几封|有哪些信|全部信|所有信/u.test(query);
  const wantsLetter =
    rawKind === 'letter' ||
    rawKind === 'letters' ||
    (rawKind === 'auto' &&
      (!!refFromQuery || /(?:第\s*[一二三四五六七八九十\d]+\s*封信|信匣)/u.test(query)));
  const workspace = workspaceQuery(query);
  const wantsWorkspace = !wantsLetter && (rawKind === 'workspace' || !!workspace);

  if (await lifePermission(dataRoot, signal) === 'workspace' && !wantsWorkspace) {
    return { ok: false, kind: rawKind, error: '当前只开放已指定的生活工作区。' };
  }

  const turnText = typeof turn?.text === 'string' ? turn.text : '';
  const letterAccess = wantsLetter ? letterTurnAccess(turnText) : null;
  const recallView =
    wantsLetter || ['auto', 'memory', 'history', 'diary', 'notebook'].includes(rawKind);
  if (recallView && cycle.recallPaused()) {
    return {
      ok: false,
      kind: rawKind,
      error: '记忆召回当前已暂停；暂停期间不查旧事，其他生活能力仍可用。',
    };
  }
  if (
    recallView &&
    !letterAccess?.stop &&
    !letterAccess?.inventoryOnly &&
    !letterAccess?.blocked?.size &&
    isNoRecallTurn(turnText)
  ) {
    return { ok: false, kind: rawKind, error: '本轮不查看旧事。' };
  }
  if (wantsLetter) {
    return readOwnerLetter(deps, {
      rawKind,
      input,
      offset,
      limitArg,
      refFromQuery,
      mentionsLetterShelf,
      letterAccess,
      signal,
    });
  }
  if (wantsWorkspace) {
    return readOwnerWorkspace(deps, {
      id,
      query: workspace ?? query,
      signal,
      turnText,
    });
  }

  const resource = readOwnerResource(deps, { rawKind, input, query, offset, limitArg, id });
  if (resource) {
    return resource;
  }
  return readOwnerMemory(deps, { rawKind, input, query, turn, signal });
}

function isPrivateContextInput(input, webSession) {
  return (
    input.channel === 'web' &&
    input.personaId === 'qx' &&
    webSession(input.sessionId) &&
    !input.contextScope &&
    (!input.account || input.account === 'local') &&
    (!input.origin || input.origin.channel === 'web')
  );
}

function storePrivateTurn(deps, { input, sig, permission, route, paused }) {
  const turn = {
    workspace: sig.permitted.allowed,
    explicitWorkspace: !!sig.workspaceTerm,
    topic: sig.topic,
    letters: new Map(),
    selfRead: !!deps.readLetter && !paused && !sig.noRecall &&
      !sig.letterAccess.inventoryOnly,
    letterAccess: sig.letterAccess,
    messageId: input.qxMessageId,
    userText: input.text,
    binding: route.binding,
    noRecall: sig.noRecall,
    refuseAll: sig.refuseAll,
    paused,
    permission,
  };
  deps.toolTurns.set(input.sessionId, turn);
  if (deps.toolTurns.size > 32) {
    deps.toolTurns.delete(deps.toolTurns.keys().next().value);
  }
  return turn;
}

async function loadTurnWorkspace(dataRoot, input, sig) {
  if (!sig.workspaceTerm && !sig.topic) {
    return null;
  }
  const term = sig.workspaceTerm || sig.topic;
  const mode = sig.workspaceTerm ? 'local' : 'topic';
  return await readWorkspaceNotes(dataRoot, term, input.signal, mode);
}

async function isCurrentPrivateTurn(deps, input, turn) {
  const currentSessionId = await deps.trusted();
  return input.sessionId === currentSessionId &&
    turn === deps.toolTurns.get(input.sessionId);
}

async function collectSemanticHits(deps, { input, query, limit, recallSeen, search }) {
  const semanticHits = new Map();
  if (!search) {
    return semanticHits;
  }
  const { settings, rankSessionNotes, warn } = deps;
  const [cloudHits, noteIds] = await Promise.all([
    settings.enabled()
      ? runCloudSearch(settings, query, limit, input.signal, recallSeen, warn)
      : new Map(),
    rankSessionNotes
      ? rankSessionNotes(input.sessionId, query, limit, input.signal)
      : [],
  ]);
  for (const [key, value] of cloudHits) {
    semanticHits.set(key, value);
  }
  for (const noteId of noteIds) {
    semanticHits.set(noteId, null);
  }
  if (noteIds.length && recallSeen.semanticStatus === 'disabled') {
    recallSeen.semanticStatus = 'used';
  }
  input.signal?.throwIfAborted();
  return semanticHits;
}

function planTurnRecall(deps, { input, sig, workspace }) {
  const { cycle, world } = deps;
  const limit = sig.limit;
  const diary = sig.eligible ? cycle.lookupDiary(input.text) : null;
  const appointments = sig.eligible ? appointmentContext(input.text, world.snapshot) : null;
  const search =
    limit > 0 &&
    !sig.overview &&
    !workspace &&
    !sig.inventory.memory &&
    !sig.inventory.assets &&
    !sig.letters &&
    !diary &&
    !appointments;
  return { limit, diary, appointments, search };
}

function adjustRecallAfterSearch(deps, { input, search, workspace, planned }) {
  const { cycle, world, recallLimit } = deps;
  let { limit, diary, appointments } = planned;
  if (cycle.recallPaused()) {
    limit = 0;
    diary = null;
    appointments = null;
  } else if (search || workspace) {
    limit = Math.min(limit, recallLimit());
    if (search) {
      diary = cycle.lookupDiary(input.text);
      appointments = appointmentContext(input.text, world.snapshot);
    }
  }
  return { limit, diary, appointments };
}

async function buildPrivateContext(deps, input) {
  const { ctx, dataRoot, cycle, selfKnowledge, selection, toolTurns, webSession } = deps;
  if (!isPrivateContextInput(input, webSession)) {
    return null;
  }
  input.signal?.throwIfAborted();

  const recallSeen = createRecallSeen();
  noteTurnEvidence({ recall: { ...recallSeen } });
  selection.delete(input.sessionId);
  toolTurns.delete(input.sessionId);

  const paused = cycle.recallPaused();
  const sig = evaluateTurnSignals(deps, input, paused);
  if (!sig.gate.enabled) {
    noteTurnEvidence({ recall: { ...recallSeen, policyOutcome: 'skipped' } });
  }

  const selfBrief = selfKnowledge.brief();
  const route = await ctx.memory.localFacts(input.sessionId, { scopeOnly: true });
  input.signal?.throwIfAborted();
  if (route.binding == null) {
    noteTurnEvidence({ recall: { ...recallSeen, policyOutcome: 'selection-unavailable' } });
    return null;
  }

  const permission = await lifePermission(dataRoot, input.signal);
  input.signal?.throwIfAborted();

  const turn = storePrivateTurn(deps, { input, sig, permission, route, paused });
  if (sig.refuseAll) {
    return null;
  }

  const workspace = await loadTurnWorkspace(dataRoot, input, sig);
  if (permission === 'workspace') {
    if (!workspace || !(await isCurrentPrivateTurn(deps, input, turn))) {
      return null;
    }
    input.signal?.throwIfAborted();
    return JSON.stringify([workspaceNoteValue(workspace)]);
  }

  if ((workspace || sig.letters) && !(await isCurrentPrivateTurn(deps, input, turn))) {
    return null;
  }
  input.signal?.throwIfAborted();

  const planned = planTurnRecall(deps, { input, sig, workspace });
  const semanticHits = await collectSemanticHits(deps, {
    input,
    query: sig.gate.query,
    limit: planned.limit,
    recallSeen,
    search: planned.search,
  });
  const adjusted = adjustRecallAfterSearch(deps, {
    input,
    search: planned.search,
    workspace,
    planned,
  });

  const items = buildContextItems(deps, {
    input,
    selfBrief,
    diary: adjusted.diary,
    appointments: adjusted.appointments,
    inventory: sig.inventory,
    letters: sig.letters,
    letterAccess: sig.letterAccess,
    workspace,
    limit: adjusted.limit,
  });
  turn.reproject = makeReprojector(deps, {
    input,
    limit: adjusted.limit,
    follow: sig.follow,
    overview: sig.overview,
    gate: sig.gate,
    semanticHits,
    items,
    diary: adjusted.diary,
    appointments: adjusted.appointments,
    inventory: sig.inventory,
    letters: sig.letters,
    workspace,
    recallSeen,
  });
  return turn.reproject();
}

export function createPrivateContext(deps) {
  return {
    qqRecall: (query, criteria, turn, explicit, signal) =>
      qqRecallOwner(deps, query, criteria, turn, explicit, signal),
    recallRefsValid: refs => recallRefsValid(deps.memory, refs),
    ownerRead: (input, signal, turn) => ownerReadLife(deps, input, signal, turn),
    context: input => buildPrivateContext(deps, input),
  };
}
