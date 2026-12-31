/** 私有作息规划与本地轻量节律状态机，仅在宿主 tick 上运行，不接管 life6 日程。 */
import { randomUUID } from 'node:crypto';
import { clean, fields, fail, revision, privateStore, timestamp } from './private-store.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const HHMM_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const PENDING_STATUSES = new Set(['planned', 'due', 'active', 'paused']);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS qx_rhythm_state(
    owner TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
    daily_at TEXT NOT NULL,
    last_day TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    rest_until INTEGER NOT NULL,
    last_chat TEXT NOT NULL,
    last_activity TEXT NOT NULL,
    activity TEXT CHECK(activity IS NULL OR json_valid(activity))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_rhythm_interest(
    owner TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    updated INTEGER NOT NULL,
    suggested INTEGER,
    finished INTEGER NOT NULL DEFAULT 0,
    unanswered INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner,id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_rhythm_receipt(
    owner TEXT NOT NULL,
    rev INTEGER NOT NULL,
    event TEXT NOT NULL,
    at INTEGER NOT NULL,
    title TEXT NOT NULL,
    note TEXT NOT NULL,
    evidence TEXT NOT NULL,
    activity_id TEXT,
    PRIMARY KEY(owner,rev)
  ) STRICT;
`;

function toLocalIso(ms) {
  return new Date(ms + 8 * HOUR).toISOString();
}

function isUnansweredOffer(activity) {
  return (
    activity?.source === 'local-policy' &&
    activity.startedAt == null &&
    (activity.status === 'planned' || activity.status === 'due')
  );
}

// Bound the JSON transport cost as well as characters. Do not scan huge stale recaps.
function contextString(value) {
  let result = '';
  let bytes = 0;
  let count = 0;
  for (const ch of value ?? '') {
    count += 1;
    bytes += Buffer.byteLength(JSON.stringify(ch)) - 2;
    if (count > 120 || bytes > 256) {
      break;
    }
    result += ch;
  }
  return result;
}

function interestKey(title) {
  return title.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ');
}

function scheduleTime(at, now) {
  if (timestamp(at) < now - 60_000 || at > now + 366 * DAY) {
    fail('invalid-time');
  }
  return Math.max(at, now);
}

function requireActivityState(activity, ...validStatuses) {
  if (!activity || !validStatuses.includes(activity.status)) {
    fail('invalid-state');
  }
}

function prepareQueries(db) {
  return {
    getState: db.prepare(`SELECT rev, enabled, daily_at AS dailyAt, last_day AS lastDay,
      updated_at AS updatedAt, rest_until AS restUntil, last_chat AS lastChat,
      last_activity AS lastActivity, activity
      FROM qx_rhythm_state WHERE owner = ?`),
    putState: db.prepare(`INSERT INTO qx_rhythm_state VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner) DO UPDATE SET
        rev = excluded.rev, enabled = excluded.enabled, daily_at = excluded.daily_at,
        last_day = excluded.last_day, updated_at = excluded.updated_at, rest_until = excluded.rest_until,
        last_chat = excluded.last_chat, last_activity = excluded.last_activity, activity = excluded.activity`),
    listInterests: db.prepare(`SELECT title, updated AS updatedAt, suggested AS lastSuggestedAt, finished, unanswered
      FROM qx_rhythm_interest WHERE owner = ? ORDER BY updated DESC, id`),
    pickCandidate: db.prepare(`SELECT id, title FROM qx_rhythm_interest
      WHERE owner = ? AND unanswered < 2 AND updated >= ? AND updated <= ?
        AND (suggested IS NULL OR suggested <= ?)
      ORDER BY suggested IS NOT NULL, suggested, updated DESC, id LIMIT 1`),
    hasInterest: db.prepare('SELECT 1 FROM qx_rhythm_interest WHERE owner = ? AND id = ?'),
    upsertInterest: db.prepare(`INSERT INTO qx_rhythm_interest(owner, id, title, updated) VALUES(?, ?, ?, ?)
      ON CONFLICT(owner, id) DO UPDATE SET title = excluded.title, updated = excluded.updated, unanswered = 0`),
    deleteInterest: db.prepare('DELETE FROM qx_rhythm_interest WHERE owner = ? AND id = ?'),
    touchInterest: db.prepare('UPDATE qx_rhythm_interest SET unanswered = 0, updated = ? WHERE owner = ? AND id = ?'),
    finishInterest: db.prepare(
      'UPDATE qx_rhythm_interest SET finished = finished + 1, unanswered = 0, updated = ?, suggested = ? WHERE owner = ? AND id = ?'
    ),
    markSuggested: db.prepare(
      'UPDATE qx_rhythm_interest SET suggested = ?, unanswered = unanswered + 1 WHERE owner = ? AND id = ?'
    ),
    insertReceipt: db.prepare('INSERT INTO qx_rhythm_receipt VALUES(?, ?, ?, ?, ?, ?, ?, ?)'),
    listReceipts: db.prepare(`SELECT rev, event, at, title, note, evidence, activity_id AS activityId
      FROM qx_rhythm_receipt WHERE owner = ? AND rev < ? ORDER BY rev DESC LIMIT ?`),
  };
}

function readState(ctx) {
  const row = ctx.queries.getState.get(ctx.owner);
  if (!row) {
    return {
      rev: 0,
      enabled: false,
      dailyAt: '09:00',
      lastDay: '',
      updatedAt: 0,
      restUntil: 0,
      lastChat: '',
      lastActivity: '',
      activity: null,
    };
  }
  return {
    ...row,
    enabled: row.enabled === 1,
    activity: row.activity ? JSON.parse(row.activity) : null,
  };
}

function saveState(ctx, state, at) {
  state.rev += 1;
  state.updatedAt = at;
  ctx.queries.putState.run(
    ctx.owner,
    state.rev,
    Number(state.enabled),
    state.dailyAt,
    state.lastDay,
    at,
    state.restUntil,
    state.lastChat,
    state.lastActivity,
    state.activity ? JSON.stringify(state.activity) : null
  );
}

function recordReceipt(ctx, state, at, event, { title = '', note = '', evidence = 'owner-request', activityId = null } = {}) {
  saveState(ctx, state, at);
  ctx.queries.insertReceipt.run(ctx.owner, state.rev, event, at, title, note, evidence, activityId);
  return { rev: state.rev, event, at, title, note, evidence, activityId };
}

function readReceipts(ctx, opts = {}) {
  fields(opts, 'before', 'limit');
  const { before = Number.MAX_SAFE_INTEGER, limit = 12 } = opts;
  if (!Number.isSafeInteger(before) || before < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    fail();
  }
  ctx.stamp();
  return ctx.queries.listReceipts.all(ctx.owner, before, limit).map((row) => ({ ...row }));
}

function buildSnapshot(ctx) {
  const state = readState(ctx);
  const items = readReceipts(ctx);
  return {
    ...state,
    resting: state.restUntil > ctx.stamp(),
    interests: ctx.queries.listInterests.all(ctx.owner).map((row) => ({ ...row })),
    latest: items[0] ?? null,
    receipts: items,
    timeZone: 'Asia/Shanghai',
  };
}

function associateInterest(ctx, title, at) {
  const id = interestKey(title);
  const exists = ctx.queries.hasInterest.get(ctx.owner, id);
  if (!exists && ctx.queries.listInterests.all(ctx.owner).length >= 64) {
    fail('interest-full');
  }
  ctx.queries.upsertInterest.run(ctx.owner, id, title, at);
  return id;
}

function activateActivity(ctx, state, op, at, allowedStatuses) {
  fields(op, 'action', 'rev');
  const activity = state.activity;
  requireActivityState(activity, ...allowedStatuses);
  state.restUntil = 0;
  activity.status = 'active';
  activity.startedAt ??= at;
  activity.resumedAt = at;
  state.lastActivity = activity.title;
  if (activity.interestId) {
    ctx.queries.touchInterest.run(at, ctx.owner, activity.interestId);
  }
  return { title: activity.title, activityId: activity.id, evidence: 'owner-reported' };
}

function settleActiveActivity(ctx, state, op, at, isPause) {
  fields(op, 'action', 'rev', 'note', ...(isPause ? ['at'] : []));
  const activity = state.activity;
  requireActivityState(activity, 'active');
  const note = clean(op.note, 240, true);
  if (isPause) {
    activity.status = 'paused';
    activity.pausedAt = at;
    activity.at = op.at === undefined ? null : scheduleTime(op.at, at);
    activity.bookmark = note;
  } else {
    activity.status = 'completed';
    activity.endedAt = at;
    delete activity.bookmark;
    if (activity.interestId) {
      ctx.queries.finishInterest.run(at, at, ctx.owner, activity.interestId);
    }
  }
  state.lastActivity = activity.title;
  return { title: activity.title, note, activityId: activity.id, evidence: 'owner-reported' };
}

const WRITE_HANDLERS = {
  configure(_ctx, state, op) {
    fields(op, 'action', 'rev', 'enabled', 'dailyAt');
    if (typeof op.enabled !== 'boolean' || typeof op.dailyAt !== 'string' || !HHMM_RE.test(op.dailyAt)) {
      fail();
    }
    state.enabled = op.enabled;
    state.dailyAt = op.dailyAt;
    return { note: state.enabled ? `每日 ${state.dailyAt}（北京时间）` : '自主安排已关闭' };
  },
  cue(_ctx, state, op) {
    // Owner-written bookmark: updates state revision without appending receipt history.
    fields(op, 'action', 'rev', 'note');
    state.lastChat = clean(op.note, 120, false, true);
    return null;
  },
  interest(ctx, _state, op, at) {
    fields(op, 'action', 'rev', 'title');
    const title = clean(op.title, 100);
    associateInterest(ctx, title, at);
    return { title };
  },
  retire(ctx, state, op, at) {
    fields(op, 'action', 'rev', 'title');
    const title = clean(op.title, 100);
    const key = interestKey(title);
    if (!ctx.queries.deleteInterest.run(ctx.owner, key).changes) {
      fail('not-found');
    }
    const receipt = { title };
    const activity = state.activity;
    if (isUnansweredOffer(activity) && activity.interestId === key) {
      activity.status = 'cancelled';
      activity.endedAt = at;
      receipt.activityId = activity.id;
    }
    return receipt;
  },
  plan(ctx, state, op, at) {
    fields(op, 'action', 'rev', 'title', 'at', 'interest');
    if (state.activity && PENDING_STATUSES.has(state.activity.status)) {
      fail('activity-unfinished');
    }
    const title = clean(op.title, 100);
    const due = scheduleTime(op.at, at);
    if (op.interest !== undefined && typeof op.interest !== 'string') {
      fail();
    }
    const interestId = op.interest ? associateInterest(ctx, clean(op.interest, 100), at) : null;
    state.activity = {
      id: randomUUID(),
      title,
      at: due,
      interestId,
      status: 'planned',
      source: 'owner',
      createdAt: at,
    };
    return { title, activityId: state.activity.id };
  },
  resume(_ctx, state, op, at) {
    fields(op, 'action', 'rev');
    if (state.restUntil <= at) {
      fail('invalid-state');
    }
    state.restUntil = 0;
    return {};
  },
  start(ctx, state, op, at) {
    if (op.reading === true) {
      fields(op, 'action', 'rev', 'reading');
      if (state.restUntil > at) fail('invalid-state');
      WRITE_HANDLERS.plan(ctx, state, { action: 'plan', rev: op.rev, title: '阅读', at }, at);
      state.activity.kind = 'reading';
      return activateActivity(ctx, state, { action: 'start', rev: op.rev }, at, ['planned']);
    }
    return activateActivity(ctx, state, op, at, ['planned', 'due', 'paused']);
  },
  continue(ctx, state, op, at) {
    return activateActivity(ctx, state, op, at, ['paused', 'due']);
  },
  pause(ctx, state, op, at) {
    return settleActiveActivity(ctx, state, op, at, true);
  },
  finish(ctx, state, op, at) {
    return settleActiveActivity(ctx, state, op, at, false);
  },
  cancel(_ctx, state, op, at) {
    fields(op, 'action', 'rev');
    const activity = state.activity;
    requireActivityState(activity, 'planned', 'paused', 'due', 'active');
    activity.status = 'cancelled';
    activity.endedAt = at;
    return { title: activity.title, activityId: activity.id };
  },
  rest(_ctx, state, op, at) {
    fields(op, 'action', 'rev', 'until');
    state.restUntil = scheduleTime(op.until ?? at + 6 * HOUR, at);
    if (state.restUntil <= at) {
      fail('invalid-time');
    }
    const activity = state.activity;
    if (activity?.status === 'active') {
      activity.status = 'paused';
      activity.pausedAt = at;
      activity.at = null;
      return { title: activity.title, activityId: activity.id };
    }
    return {};
  },
};

function applyWrite(ctx, op) {
  if (!op || typeof op.action !== 'string') {
    fail();
  }
  return ctx.atomic(() => {
    const state = readState(ctx);
    const at = ctx.stamp();
    revision(op.rev, state.rev);
    if (at < state.updatedAt) {
      fail('clock-regressed');
    }
    const handler = Object.hasOwn(WRITE_HANDLERS, op.action) ? WRITE_HANDLERS[op.action] : null;
    if (!handler) {
      fail();
    }
    const receipt = handler(ctx, state, op, at);
    if (op.action === 'cue') {
      saveState(ctx, state, at);
      return buildSnapshot(ctx);
    }
    recordReceipt(ctx, state, at, op.action, receipt);
    return buildSnapshot(ctx);
  });
}

// Re-evaluate under the lock so concurrent console processes cannot issue duplicate wakes.
function decideTick(ctx, state, now) {
  if (!state.enabled) {
    return { skip: 'disabled' };
  }
  if (now < state.updatedAt) {
    return { skip: 'clock-regressed' };
  }
  if (now < state.restUntil) {
    return { skip: 'resting' };
  }
  const local = toLocalIso(now);
  const day = local.slice(0, 10);
  const primary = day > state.lastDay && local.slice(11, 16) >= state.dailyAt;
  const activity = state.activity;
  if (activity?.status === 'active') {
    return { skip: 'in-progress' };
  }
  if (isUnansweredOffer(activity) && now - activity.at >= DAY) {
    return { event: 'expired', day };
  }
  if (activity?.status === 'due') {
    return { skip: 'awaiting-choice' };
  }
  if (activity?.status === 'planned' || activity?.status === 'paused') {
    if (activity.at !== null && activity.at <= now) {
      return { event: 'due', primary, day };
    }
    if (activity.status === 'paused' && activity.at === null && primary) {
      return { event: 'continue-offer', primary, day };
    }
    return { skip: 'not-due' };
  }
  if (!primary) {
    return { skip: 'not-due' };
  }
  // A suggestion ages out; two unanswered offers silence an interest until renewed.
  const choice = ctx.queries.pickCandidate.get(ctx.owner, now - 30 * DAY, now, now - 3 * DAY);
  return choice ? { event: 'suggested', choice, primary, day } : { skip: 'idle' };
}

function buildTickContext(state, info, pending) {
  const activity = state.activity;
  let unfinishedSource = typeof info.unfinished === 'string' ? info.unfinished : '';
  if (activity && PENDING_STATUSES.has(activity.status)) {
    unfinishedSource = [activity.title, activity.bookmark].filter(Boolean).join(' · ');
  }
  const chatSource = state.lastChat || (typeof info.lastChat === 'string' ? info.lastChat : '');
  return {
    lastActivity: contextString(state.lastActivity),
    lastChat: contextString(chatSource),
    unfinished: contextString(unfinishedSource),
    pending,
  };
}

function runTick(ctx, info = {}) {
  fields(info, 'available', 'pending', 'lastChat', 'unfinished');
  if (info.available !== true) {
    return { changed: false, status: 'quiet' };
  }
  const pending = info.pending ?? 0;
  if (!Number.isSafeInteger(pending) || pending < 0) {
    fail();
  }
  const first = decideTick(ctx, readState(ctx), ctx.stamp());
  if (first.skip) {
    return { changed: false, status: first.skip };
  }
  return ctx.atomic(() => {
    const state = readState(ctx);
    const now = ctx.stamp();
    const decision = decideTick(ctx, state, now);
    if (decision.skip) {
      return { changed: false, status: decision.skip };
    }
    const context = buildTickContext(state, info, pending);
    if (decision.primary) {
      state.lastDay = decision.day;
    }
    if (decision.event === 'expired') {
      state.activity.status = 'expired';
      state.activity.endedAt = now;
    } else if (decision.event === 'suggested') {
      const { title, id } = decision.choice;
      state.activity = {
        id: randomUUID(),
        title,
        interestId: id,
        status: 'planned',
        source: 'local-policy',
        createdAt: now,
        at: now + 90 * 60000,
      };
      ctx.queries.markSuggested.run(now, ctx.owner, id);
    } else {
      state.activity.status = 'due';
    }
    const receipt = recordReceipt(ctx, state, now, decision.event, {
      activityId: state.activity.id,
      title: state.activity.title,
      evidence: 'local-policy',
    });
    if (decision.event === 'expired') {
      return { changed: true, status: 'expired', receipt };
    }
    return { changed: true, status: decision.primary ? 'primary' : 'follow-up', receipt, context };
  });
}

export function openRhythm(options = {}) {
  const { db, owner, atomic, stamp, close } = privateStore(options, SCHEMA);
  const ctx = {
    owner,
    atomic,
    stamp,
    queries: prepareQueries(db),
  };
  return Object.freeze({
    presence() {
      const { restUntil, activity } = readState(ctx);
      if (restUntil > ctx.stamp()) return 'resting';
      if (activity?.status === 'active' && activity.kind === 'reading') return 'reading';
      return PENDING_STATUSES.has(activity?.status) ? activity.status : null;
    },
    view: () => atomic(() => buildSnapshot(ctx), false),
    write: (op) => applyWrite(ctx, op),
    receipts: (opts) => readReceipts(ctx, opts),
    tick: (info) => runTick(ctx, info),
    close,
  });
}