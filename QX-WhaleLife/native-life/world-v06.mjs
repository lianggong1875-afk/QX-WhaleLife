
import { DatabaseSync } from 'node:sqlite';
import { openThoughts } from './thoughts.mjs';
import { constants, closeSync, fstatSync, lstatSync, openSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const REVIEW_AT = 20 * 60;
const WAKE_SCAN = 26 * 60;
const MAX_QUEUE = 256;
const MAX_TICK = 12;
const MAX_LATE = DAY;
const MAX_ACTIVITIES = 20_000;
const MAX_COMMANDS = 100_000;
const reviewAction = 'world-review';
const reviewAuthorization = id => 'review-authorized-' + id;
const reviewResult = id => 'review-outcome-' + id;
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const clockPattern = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

const activityOriginSql =
  '(SELECT origin_ref FROM life6_origin WHERE activity_id=life6_activity.id)';
const activityFieldsSql =
  'life6_activity.id,life6_activity.title,life6_activity.due_at AS dueAt,' +
  'life6_activity.kind,life6_activity.source,life6_activity.state,' +
  'life6_activity.created_at AS createdAt,life6_activity.updated_at AS updatedAt,' +
  'life6_activity.rev,' + activityOriginSql + ' AS originRef';
const authorizedReviewSql =
  "EXISTS(SELECT 1 FROM life6_event WHERE id=('review-authorized-'||life6_activity.id))";
const reviewOutcomeSql =
  "(SELECT type FROM life6_event WHERE id=('review-outcome-'||life6_activity.id))";
const visibleActivityFieldsSql =
  activityFieldsSql + ",CASE WHEN " + authorizedReviewSql +
  " THEN 'world-review' END AS nextAction," + reviewOutcomeSql + ' AS actionOutcome';

const minuteOf = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

const fail = (statusCode, message) => {
  throw Object.assign(Error(message), { statusCode });
};

const checkKey = id => {
  if (typeof id !== 'string' || !keyPattern.test(id)) fail(400, '计划标识无效');
  return id;
};

const checkTime = value => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) {
    fail(400, '时间无效');
  }
  return value;
};

const checkTitle = value => {
  if (typeof value !== 'string' || !value.trim() || [...value].length > 120 ||
      /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value)) {
    fail(400, '计划标题无效');
  }
  return value.trim();
};

const checkOriginRef = value => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim() || [...value].length > 160 ||
      /[\u0000-\u001f\u007f\u2028\u2029]/u.test(value)) {
    fail(400, '计划来源标识无效');
  }
  return value;
};

function formatActivity(row) {
  if (!row) return null;
  const activity = { ...row };
  if (activity.originRef === null || activity.originRef === undefined) delete activity.originRef;
  return activity;
}

function formatVisibleActivity(row) {
  if (!row) return null;
  const { nextAction, actionOutcome, ...activity } = row;
  const result = formatActivity(activity);
  if (!nextAction) return result;
  return actionOutcome ? { ...result, nextAction, actionOutcome } : { ...result, nextAction };
}

function makeFormatter(zone) {
  if (typeof zone !== 'string' || !zone || zone.length > 96) fail(400, '时区无效');
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    fail(400, '时区无效');
  }
}

function openDatabase(path) {
  if (path === ':memory:') return new DatabaseSync(path);
  if (typeof path !== 'string' || !isAbsolute(path)) fail(400, '生活数据库需要明确绝对路径');

  let fd;
  try {
    fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1) fail(400, '生活数据库不是普通文件');
    fd = openSync(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd);
    if (file.ino !== opened.ino || file.dev !== opened.dev || opened.nlink !== 1) {
      closeSync(fd);
      fail(409, '生活数据库已变化');
    }
  }
  closeSync(fd);
  return new DatabaseSync(path);
}

function initializeLifeDatabase(db, timeZone) {
  db.exec(`
    PRAGMA busy_timeout=3000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS life6_policy (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), paused INTEGER NOT NULL CHECK(paused IN(0,1)),
      quiet_start TEXT NOT NULL, quiet_end TEXT NOT NULL, zone TEXT NOT NULL, rev INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS life6_activity (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, due_at INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN('plan','appointment')),
      source TEXT NOT NULL CHECK(source IN('owner','local-policy')),
      state TEXT NOT NULL CHECK(state IN('scheduled','due','missed','cancelled','completed')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, rev INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS life6_activity_due ON life6_activity(state,due_at,id);
    CREATE TABLE IF NOT EXISTS life6_origin (
      activity_id TEXT PRIMARY KEY, origin_ref TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS life6_origin_ref ON life6_origin(origin_ref);
    CREATE TABLE IF NOT EXISTS life6_event (
      id TEXT PRIMARY KEY, activity_id TEXT REFERENCES life6_activity(id),
      type TEXT NOT NULL, class TEXT NOT NULL CHECK(class IN('plan','observed','owner-reported','hypothetical','external')),
      source TEXT NOT NULL, at INTEGER NOT NULL, local_date TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS life6_event_day ON life6_event(local_date,at,id);
    CREATE TABLE IF NOT EXISTS life6_diary (
      local_date TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL, receipt_ids TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN('active','withdrawn'))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS life6_command (
      id TEXT PRIMARY KEY, signature TEXT NOT NULL, activity_id TEXT REFERENCES life6_activity(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS life6_tick (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_at INTEGER NOT NULL
    ) STRICT;
  `);

  const activityColumns = db.prepare('PRAGMA table_info(life6_activity)').all();
  if (activityColumns.some(column => column.name === 'origin_ref')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(
        'INSERT OR REPLACE INTO life6_origin(activity_id,origin_ref) ' +
        "SELECT id,origin_ref FROM life6_activity WHERE origin_ref IS NOT NULL AND origin_ref<>''; " +
        'DROP INDEX IF EXISTS life6_activity_origin; ' +
        'ALTER TABLE life6_activity DROP COLUMN origin_ref;'
      );
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  db.prepare('INSERT OR IGNORE INTO life6_policy VALUES(1,0,?,?,?,0)')
    .run('23:00', '07:00', timeZone);
}

function preparePolicyStatements(db) {
  return {
    getPolicy: db.prepare(
      'SELECT paused,quiet_start AS quietStart,quiet_end AS quietEnd,zone AS timeZone,rev ' +
      'FROM life6_policy WHERE singleton=1'
    ),
    savePolicy: db.prepare(
      'UPDATE life6_policy SET paused=?,quiet_start=?,quiet_end=?,zone=?,rev=rev+1 ' +
      'WHERE singleton=1 AND rev=?'
    ),
  };
}

function prepareActivityStatements(db) {
  return {
    waitingReviews: db.prepare(
      'SELECT ' + activityFieldsSql + " FROM life6_activity WHERE state='due' AND " +
      authorizedReviewSql + ' AND ' + reviewOutcomeSql +
      ' IS NULL ORDER BY due_at,id LIMIT ' + MAX_TICK
    ),
    getEvent: db.prepare('SELECT 1 FROM life6_event WHERE id=?'),
    getActivity: db.prepare('SELECT ' + activityFieldsSql + ' FROM life6_activity WHERE id=?'),
    getActivityWithReview: db.prepare(
      'SELECT ' + activityFieldsSql + ',' + authorizedReviewSql +
      ' AS runsReview FROM life6_activity WHERE id=?'
    ),
    insertActivity: db.prepare(
      'INSERT INTO life6_activity ' +
      '(id,title,due_at,kind,source,state,created_at,updated_at,rev) ' +
      "VALUES(?,?,?,?,?,'scheduled',?,?,1)"
    ),
    upsertOrigin: db.prepare(
      'INSERT OR REPLACE INTO life6_origin(activity_id,origin_ref) VALUES(?,?)'
    ),
    moveActivity: db.prepare(
      'UPDATE life6_activity SET state=?,updated_at=?,rev=rev+1 ' +
      'WHERE id=? AND rev=? AND state=?'
    ),
    editActivity: db.prepare(
      "UPDATE life6_activity SET title=?,due_at=?,state='scheduled',updated_at=?,rev=rev+1 " +
      "WHERE id=? AND rev=? AND state IN('scheduled','due','missed') AND " +
      reviewOutcomeSql + ' IS NULL'
    ),
    titleMatches: db.prepare(
      'SELECT ' + activityFieldsSql + ',' + authorizedReviewSql + ' AS runsReview ' +
      'FROM life6_activity ' +
      "WHERE title=? AND state IN('scheduled','due','missed') ORDER BY due_at,id LIMIT 2"
    ),
    originActivity: db.prepare(
      'SELECT ' + visibleActivityFieldsSql + ' FROM life6_activity ' +
      'JOIN life6_origin ON life6_origin.activity_id=life6_activity.id ' +
      'WHERE life6_origin.origin_ref=? ' +
      'ORDER BY life6_activity.created_at DESC,life6_activity.id LIMIT 1'
    ),
    readCommand: db.prepare(
      'SELECT signature,activity_id AS activityId FROM life6_command WHERE id=?'
    ),
    writeCommand: db.prepare('INSERT INTO life6_command VALUES(?,?,?)'),
    commandCount: db.prepare('SELECT count(*) AS n FROM life6_command'),
    upcoming: db.prepare(
      'SELECT ' + activityFieldsSql +
      " FROM life6_activity WHERE state='scheduled' AND due_at<=? " +
      'ORDER BY due_at,id LIMIT ' + MAX_TICK
    ),
    pending: db.prepare(
      "SELECT count(*) AS n FROM life6_activity WHERE state IN('scheduled','due','missed')"
    ),
    existing: db.prepare('SELECT count(*) AS n FROM life6_activity'),
    soonest: db.prepare(
      "SELECT due_at AS dueAt FROM life6_activity WHERE state='scheduled' " +
      'ORDER BY due_at,id LIMIT 1'
    ),
    anyDue: db.prepare("SELECT 1 FROM life6_activity WHERE state='due' LIMIT 1"),
    timeline: db.prepare(
      'SELECT ' + visibleActivityFieldsSql + ' FROM life6_activity ' +
      "WHERE state IN('scheduled','due','missed') " +
      "ORDER BY (state='scheduled'),due_at,id LIMIT 128"
    ),
    done: db.prepare(
      'SELECT ' + visibleActivityFieldsSql +
      " FROM life6_activity WHERE state IN('cancelled','completed') " +
      'ORDER BY updated_at DESC,id LIMIT 24'
    ),
  };
}

function prepareSupportStatements(db) {
  const fromDay = ' FROM life6_event e WHERE local_date=? ' +
    "AND type IN('became-due','became-missed','owner-completed')" +
    " AND NOT EXISTS(SELECT 1 FROM life6_event WHERE id=('review-authorized-'||e.activity_id))";

  return {
    events: db.prepare(
      'SELECT id,activity_id AS activityId,type,class,source,at,local_date AS localDate ' +
      "FROM life6_event WHERE type<>'owner-authorized-review' ORDER BY at DESC,id LIMIT 32"
    ),
    hasDaySource: db.prepare('SELECT 1' + fromDay + ' LIMIT 1'),
    daySources: db.prepare('SELECT id,type' + fromDay + ' ORDER BY at,id LIMIT 257'),
    insertEvent: db.prepare('INSERT INTO life6_event VALUES(?,?,?,?,?,?,?)'),
    getDiary: db.prepare('SELECT state FROM life6_diary WHERE local_date=?'),
    diaries: db.prepare(
      'SELECT local_date AS date,at,body,receipt_ids AS receiptIds,state ' +
      "FROM life6_diary WHERE state='active' ORDER BY local_date DESC LIMIT 14"
    ),
    addDiary: db.prepare("INSERT INTO life6_diary VALUES(?,?,?,?,'active')"),
    withdrawDiary: db.prepare(
      "UPDATE life6_diary SET state='withdrawn' WHERE local_date=? AND state='active'"
    ),
    lastTick: db.prepare('SELECT last_at AS at FROM life6_tick WHERE singleton=1'),
    saveTick: db.prepare(
      'INSERT INTO life6_tick VALUES(1,?) ' +
      'ON CONFLICT(singleton) DO UPDATE SET last_at=excluded.last_at'
    ),
  };
}

function prepareLifeStatements(db) {
  return {
    ...preparePolicyStatements(db),
    ...prepareActivityStatements(db),
    ...prepareSupportStatements(db),
  };
}

function resolveLocal(context, at, zone) {
  let format = context.formatterCache.get(zone);
  if (!format) {
    format = makeFormatter(zone);
    if (context.formatterCache.size > 7) context.formatterCache.clear();
    context.formatterCache.set(zone, format);
  }
  const parts = Object.fromEntries(
    format.formatToParts(at).map(({ type, value }) => [type, value]),
  );
  return {
    date: parts.year + '-' + parts.month + '-' + parts.day,
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function quiet(minute, currentPolicy) {
  const start = minuteOf(currentPolicy.quietStart);
  const end = minuteOf(currentPolicy.quietEnd);
  if (start === end) return false;
  if (start < end) return minute >= start && minute < end;
  return minute >= start || minute < end;
}

function phase(currentPolicy, minute) {
  if (currentPolicy.paused) return 'paused';
  return quiet(minute, currentPolicy) ? 'quiet' : 'available';
}

function readSettings(context) {
  const row = context.statements.getPolicy.get();
  return { ...row, paused: Boolean(row.paused) };
}

function runTransaction(context, operation, write = true) {
  context.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  let result;
  try {
    result = operation();
    context.db.exec('COMMIT');
  } catch (error) {
    if (context.db.isTransaction) context.db.exec('ROLLBACK');
    throw error;
  }
  if (write) {
    for (const listener of context.listeners) {
      try {
        listener();
      } catch (error) {
        process.emitWarning(
          error instanceof Error ? error : String(error),
          'LifeListenerWarning',
        );
      }
    }
  }
  return result;
}

function writeEvent(context, activityId, id, type, category, source, at, currentPolicy) {
  context.statements.insertEvent.run(
    id,
    activityId,
    type,
    category,
    source,
    at,
    resolveLocal(context, at, currentPolicy.timeZone).date,
  );
}

// Only search from when an action could actually happen. Calendar edges are
// still examined in elapsed minutes, including repeated or missing DST time.
function nextAllowed(context, from, currentPolicy, date, before = Infinity) {
  const floor = Math.floor(from / MINUTE) * MINUTE;
  for (let offset = 0; offset <= WAKE_SCAN; offset += 1) {
    const at = offset === 0 ? from : floor + offset * MINUTE;
    if (at >= before) return null;
    const found = resolveLocal(context, at, currentPolicy.timeZone);
    if (date && found.date !== date) return null;
    if ((!date || found.minute >= REVIEW_AT) && !quiet(found.minute, currentPolicy)) {
      return at;
    }
  }
  return null;
}

function describeState(
  context,
  at,
  currentPolicy,
  today = resolveLocal(context, at, currentPolicy.timeZone),
  last = context.statements.lastTick.get()?.at ?? 0,
  plan = context.statements.soonest.get()?.dueAt ?? null,
) {
  const state = phase(currentPolicy, today.minute);
  if (state === 'paused') return { state, nextAt: null, reason: 'paused' };
  const from = Math.max(at, last);
  let nextAt = null;
  const owesReview = Boolean(context.statements.waitingReviews.get());
  if (owesReview || plan !== null) {
    const due = owesReview ? from : Math.max(from, plan);
    nextAt = nextAllowed(context, due, currentPolicy) ?? due + WAKE_SCAN * MINUTE;
  }
  if (nextAt !== at && !context.statements.getDiary.get(today.date) &&
      context.statements.hasDaySource.get(today.date)) {
    nextAt =
      nextAllowed(context, from, currentPolicy, today.date, nextAt ?? Infinity) ?? nextAt;
  }
  let reason;
  if (state === 'quiet') reason = 'quiet';
  else if (nextAt === at) reason = 'ready';
  else if (nextAt === null) reason = 'idle';
  else reason = 'scheduled';
  return { state, nextAt, reason };
}

function subscribeToChanges(context, callback) {
  if (typeof callback !== 'function') fail(400, '无效活动监听');
  context.listeners.add(callback);
  return () => context.listeners.delete(callback);
}

function readOrUpdatePolicy(context, input) {
  if (input === undefined) return readSettings(context);
  if (!input || typeof input !== 'object' ||
      Object.keys(input).some(key =>
        !['paused', 'quietStart', 'quietEnd', 'timeZone', 'rev'].includes(key))) {
    fail(400, '生活设置无效');
  }
  if (input.paused !== undefined && typeof input.paused !== 'boolean') {
    fail(400, '暂停设置无效');
  }
  const badQuietStart = input.quietStart !== undefined &&
    !clockPattern.test(input.quietStart);
  const badQuietEnd = input.quietEnd !== undefined && !clockPattern.test(input.quietEnd);
  if (badQuietStart || badQuietEnd) fail(400, '安静时段格式为 HH:MM');
  if (input.timeZone !== undefined) makeFormatter(input.timeZone);

  return runTransaction(context, () => {
    const old = readSettings(context);
    const rev = input.rev ?? old.rev;
    if (rev !== old.rev) fail(409, '生活设置已变化，请刷新后重试');
    const updates = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined),
    );
    const next = { ...old, ...updates };
    context.statements.savePolicy.run(
      Number(next.paused),
      next.quietStart,
      next.quietEnd,
      next.timeZone,
      rev,
    );
    return readSettings(context);
  });
}

function scheduleActivity(context, input) {
  const { id = randomUUID(), source = 'owner', kind = 'appointment', nextAction } = input ?? {};
  const originRef = checkOriginRef(input?.originRef);
  if (nextAction !== undefined &&
      (nextAction !== reviewAction || source !== 'owner' || kind !== 'appointment')) {
    fail(400, '不支持此自动安排');
  }
  checkKey(id);
  const at = checkTime(context.now());
  const title = checkTitle(input?.title);
  const due = checkTime(input?.dueAt);
  if (!['appointment', 'plan'].includes(kind) ||
      !['owner', 'local-policy'].includes(source)) {
    fail(400, '计划类型或来源无效');
  }

  return runTransaction(context, () => {
    const { statements } = context;
    const old = statements.getActivity.get(id);
    if (old) {
      const sameAuthorization =
        Boolean(statements.getEvent.get(reviewAuthorization(id))) === Boolean(nextAction);
      if (old.title === title && old.dueAt === due && old.source === source &&
          old.kind === kind && sameAuthorization) {
        return formatActivity(old);
      }
      fail(409, '重复计划标识对应了不同的内容');
    }
    if (due < at - MAX_LATE || due > at + 366 * DAY) fail(400, '安排时间超出范围');
    if (statements.existing.get().n >= MAX_ACTIVITIES ||
        statements.pending.get().n >= MAX_QUEUE) {
      fail(409, '生活计划已达上限，请先整理计划');
    }
    statements.insertActivity.run(id, title, due, kind, source, at, at);
    if (originRef) {
      statements.upsertOrigin.run(id, originRef);
    }
    const currentPolicy = readSettings(context);
    writeEvent(
      context,
      id,
      'plan-' + id,
      'owner-scheduled',
      'plan',
      source === 'owner' ? 'owner' : 'local scheduler',
      at,
      currentPolicy,
    );
    if (nextAction) {
      writeEvent(
        context,
        id,
        reviewAuthorization(id),
        'owner-authorized-review',
        'plan',
        'owner',
        at,
        currentPolicy,
      );
    }
    return formatActivity(statements.getActivity.get(id));
  });
}

function changeActivity(context, id, next, expectedRevision) {
  checkKey(id);
  const at = checkTime(context.now());
  return runTransaction(context, () => {
    const { statements } = context;
    const old = statements.getActivity.get(id);
    if (!old) fail(404, '没有这项计划');
    if (expectedRevision !== undefined && expectedRevision !== old.rev) {
      fail(409, '计划已变化，请刷新后重试');
    }
    if (old.state === next) return formatActivity(old);
    if (!['scheduled', 'due', 'missed'].includes(old.state) ||
        (next === 'completed' && !['due', 'missed'].includes(old.state))) {
      fail(409, '计划不能这样更改');
    }
    statements.moveActivity.run(next, at, id, old.rev, old.state);
    writeEvent(
      context,
      id,
      next + '-' + id,
      'owner-' + next,
      next === 'completed' ? 'owner-reported' : 'plan',
      'owner',
      at,
      readSettings(context),
    );
    return formatActivity(statements.getActivity.get(id));
  });
}

function rescheduleActivity(context, id, input) {
  checkKey(id);
  const at = checkTime(context.now());
  const due = checkTime(input?.dueAt);
  if (due < at - MAX_LATE || due > at + 366 * DAY) fail(400, '安排时间超出范围');
  return runTransaction(context, () => {
    const { statements } = context;
    const row = statements.getActivity.get(id);
    if (!row) fail(404, '没有这项计划');
    const title = input?.title === undefined ? row.title : checkTitle(input.title);
    const changed = Number.isSafeInteger(input?.rev) &&
      statements.editActivity.run(title, due, at, id, input.rev).changes;
    if (!changed) fail(409, '计划已变化，请刷新后重试');
    writeEvent(
      context,
      id,
      'rescheduled-' + id + '-' + (row.rev + 1),
      'owner-rescheduled',
      'plan',
      'owner',
      at,
      readSettings(context),
    );
    return formatActivity(statements.getActivity.get(id));
  });
}

function applyOwnerCommand(context, row, action, due, at, receiptId, signature) {
  const { statements } = context;
  if (action === 'cancel') {
    const changed = statements.moveActivity.run(
      'cancelled',
      at,
      row.id,
      row.rev,
      row.state,
    ).changes;
    if (!changed) {
      statements.writeCommand.run(receiptId, signature, null);
      return null;
    }
    writeEvent(
      context,
      row.id,
      'cancelled-' + row.id,
      'owner-cancelled',
      'plan',
      'owner',
      at,
      readSettings(context),
    );
  } else {
    const changed = statements.editActivity.run(
      row.title,
      due,
      at,
      row.id,
      row.rev,
    ).changes;
    if (!changed) {
      statements.writeCommand.run(receiptId, signature, null);
      return null;
    }
    writeEvent(
      context,
      row.id,
      'rescheduled-' + row.id + '-' + (row.rev + 1),
      'owner-rescheduled',
      'plan',
      'owner',
      at,
      readSettings(context),
    );
  }
  statements.writeCommand.run(receiptId, signature, row.id);
  return formatActivity(statements.getActivity.get(row.id));
}

/**
 * Dedicated owner-chat edits: avoid matching titles against a clipped UI
 * snapshot, and fence repeated inbox delivery across runtime restarts.
 */
function changeByTitle(context, { action, title, dueAt, receiptId } = {}, allowReview = true) {
  checkKey(receiptId);
  const checkedTitle = checkTitle(title);
  const at = checkTime(context.now());
  if (!['cancel', 'reschedule'].includes(action)) fail(400, '无效的约定操作');
  const due = action === 'reschedule' ? checkTime(dueAt) : null;
  const signature = JSON.stringify([action, checkedTitle, due]);

  return runTransaction(context, () => {
    const { statements } = context;
    const prior = statements.readCommand.get(receiptId);
    if (prior) {
      if (prior.signature !== signature) fail(409, '重复消息对应了不同的约定操作');
      if (prior.activityId === null) return null;
      return formatActivity(statements.getActivity.get(prior.activityId));
    }
    if (due !== null && (due < at - MAX_LATE || due > at + 366 * DAY)) {
      fail(400, '安排时间超出范围');
    }
    if (statements.commandCount.get().n >= MAX_COMMANDS) {
      fail(409, '约定操作收据已达上限，停止接收新的更改');
    }
    const rows = statements.titleMatches.all(checkedTitle);
    if (rows.length !== 1 || (!allowReview && rows[0].runsReview)) {
      statements.writeCommand.run(receiptId, signature, null);
      return null;
    }
    return applyOwnerCommand(context, rows[0], action, due, at, receiptId, signature);
  });
}

function changeById(context, { id, action, rev, dueAt, receiptId } = {}, allowReview = true) {
  checkKey(receiptId);
  checkKey(id);
  if (!['cancel', 'reschedule'].includes(action)) fail(400, '无效的约定操作');
  const due = action === 'reschedule' ? checkTime(dueAt) : null;
  const at = checkTime(context.now());
  const signature = JSON.stringify(['id', id, action, due]);

  return runTransaction(context, () => {
    const { statements } = context;
    const prior = statements.readCommand.get(receiptId);
    if (prior) {
      if (prior.signature !== signature) fail(409, '重复消息对应了不同的约定操作');
      if (prior.activityId === null) return null;
      return formatActivity(statements.getActivity.get(prior.activityId));
    }
    if (due !== null && (due < at - MAX_LATE || due > at + 366 * DAY)) {
      fail(400, '安排时间超出范围');
    }
    if (statements.commandCount.get().n >= MAX_COMMANDS) {
      fail(409, '约定操作收据已达上限，停止接收新的更改');
    }
    const row = statements.getActivityWithReview.get(id);
    const canChange = row && (allowReview || !row.runsReview) &&
      (rev === undefined || row.rev === rev) &&
      ['scheduled', 'due', 'missed'].includes(row.state);
    if (!canChange) {
      statements.writeCommand.run(receiptId, signature, null);
      return null;
    }
    return applyOwnerCommand(context, row, action, due, at, receiptId, signature);
  });
}

function findActivityByOrigin(context, originRef) {
  if (typeof originRef !== 'string' || !originRef) return null;
  const row = context.statements.originActivity.get(originRef);
  return row ? formatVisibleActivity(row) : null;
}

function summarizeDailySources(allSources) {
  const evidence = allSources.slice(0, 256);
  if (!evidence.length) return { evidence, body: '' };
  const dueCount = evidence.filter(item => item.type === 'became-due').length;
  const missedCount = evidence.filter(item => item.type === 'became-missed').length;
  const doneCount = evidence.filter(item => item.type === 'owner-completed').length;
  const body = '从本地凭据回顾：' + dueCount + ' 项到期、' + missedCount + ' 项错过、' +
    doneCount + ' 项由你确认完成。' +
    (allSources.length > evidence.length
      ? '记录太多，本次只整理其中一部分。'
      : '到期不代表完成。');
  return { evidence, body };
}

function runTick(context, { reviewNow = false } = {}) {
  if (typeof reviewNow !== 'boolean') fail(400, '回顾选项无效');
  const at = checkTime(context.now());
  const { statements } = context;

  return runTransaction(context, () => {
    const currentPolicy = readSettings(context);
    const currentLocal = resolveLocal(context, at, currentPolicy.timeZone);
    const lastRun = statements.lastTick.get()?.at ?? 0;

    if (currentPolicy.paused || quiet(currentLocal.minute, currentPolicy)) {
      const { nextAt, reason } =
        describeState(context, at, currentPolicy, currentLocal, lastRun);
      return { changed: 0, reviewed: false, nextAt, reason };
    }
    if (at < lastRun) {
      return { changed: 0, reviewed: false, nextAt: lastRun, reason: 'clock-regressed' };
    }

    let changed = 0;
    for (const row of statements.upcoming.all(at)) {
      const nextState = at - row.dueAt >= MAX_LATE ? 'missed' : 'due';
      statements.moveActivity.run(nextState, at, row.id, row.rev, row.state);
      writeEvent(
        context,
        row.id,
        nextState + '-' + row.id + '-' + (row.rev + 1),
        'became-' + nextState,
        'observed',
        'local scheduler',
        at,
        currentPolicy,
      );
      changed += 1;
    }

    let reviewed = false;
    const plan = statements.soonest.get()?.dueAt ?? null;
    const caughtUp = plan === null || plan > at;
    // Don't seal a review before the existing wake has processed the rest of the backlog.
    const requested = caughtUp ? statements.waitingReviews.all() : [];
    const eligible = requested.find(row => at - row.dueAt < MAX_LATE);
    const priorDiary = statements.getDiary.get(currentLocal.date);
    if (caughtUp && (eligible || reviewNow || currentLocal.minute >= REVIEW_AT) &&
        !priorDiary) {
      const allSources = statements.daySources.all(currentLocal.date);
      const { evidence, body } = summarizeDailySources(allSources);
      if (evidence.length) {
        statements.addDiary.run(
          currentLocal.date,
          at,
          body,
          JSON.stringify(evidence.map(item => item.id)),
        );
        writeEvent(
          context,
          null,
          'diary-' + currentLocal.date,
          'local-review',
          'observed',
          'local evidence review',
          at,
          currentPolicy,
        );
        reviewed = true;
      }
    }

    for (const row of requested) {
      let outcome;
      if (at - row.dueAt >= MAX_LATE) {
        statements.moveActivity.run('missed', at, row.id, row.rev, 'due');
        outcome = 'local-action-missed';
      } else if (reviewed && row.id === eligible?.id) {
        statements.moveActivity.run('completed', at, row.id, row.rev, 'due');
        outcome = 'local-action-completed';
      } else if (reviewed || priorDiary?.state === 'active') {
        outcome = 'local-action-already-reviewed';
      } else if (priorDiary?.state === 'withdrawn') {
        outcome = 'local-action-review-withdrawn';
      } else {
        outcome = 'local-action-no-evidence';
      }
      writeEvent(
        context,
        row.id,
        reviewResult(row.id),
        outcome,
        'observed',
        'local scheduler',
        at,
        currentPolicy,
      );
    }

    if (changed || reviewed || requested.length) statements.saveTick.run(at);
    const { nextAt, reason } =
      describeState(context, at, currentPolicy, currentLocal, lastRun, plan);
    return { changed, reviewed, nextAt, reason };
  });
}

function buildLifeSnapshot(context) {
  const at = checkTime(context.now());
  const { statements } = context;
  return runTransaction(context, () => {
    const currentPolicy = readSettings(context);
    const last = statements.lastTick.get()?.at ?? null;
    const { state, nextAt } = describeState(
      context,
      at,
      currentPolicy,
      resolveLocal(context, at, currentPolicy.timeZone),
      last ?? 0,
    );
    const activities = [...statements.timeline.all(), ...statements.done.all()]
      .map(formatVisibleActivity);
    return {
      now: at,
      timeZone: currentPolicy.timeZone,
      policy: currentPolicy,
      nextAt,
      state,
      pending: statements.pending.get().n,
      lastRunAt: last,
      activities,
      diaries: statements.diaries.all().map(row => ({
        ...row,
        receiptIds: JSON.parse(row.receiptIds),
      })),
      events: statements.events.all().map(row => ({ ...row })),
      budget: {
        executionMode: 'local-only',
        maxActivitiesPerWake: MAX_TICK,
        externalCalls: 0,
      },
    };
  }, false);
}

function buildRoomSnapshot(context) {
  const at = checkTime(context.now());
  return runTransaction(context, () => {
    const currentPolicy = readSettings(context);
    const { state, nextAt } = describeState(context, at, currentPolicy);
    return {
      now: at,
      timeZone: currentPolicy.timeZone,
      state,
      nextAt,
      due: Boolean(context.statements.anyDue.get()),
    };
  }, false);
}

function readEngineState(context) {
  const currentPolicy = readSettings(context);
  const at = checkTime(context.now());
  return phase(currentPolicy, resolveLocal(context, at, currentPolicy.timeZone).minute);
}

function nextWakeAt(context) {
  return runTransaction(
    context,
    () => describeState(context, checkTime(context.now()), readSettings(context)).nextAt,
    false,
  );
}

function revokeDiary(context, date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    fail(400, '日记日期无效');
  }
  const at = checkTime(context.now());
  return runTransaction(context, () => {
    if (!context.statements.withdrawDiary.run(date).changes) {
      fail(404, '没有这则可撤回日记');
    }
    writeEvent(
      context,
      null,
      'withdraw-' + date,
      'diary-withdrawn',
      'observed',
      'owner request',
      at,
      readSettings(context),
    );
    return { withdrawn: true };
  });
}

/**
 * Owner-private, offline and port-independent. No model, command, socket or real
 * delivery capability. All genuine side effects are local SQLite rows in one
 * fenced transaction; crash recovery does not require replaying unknown effects.
 */
export function createLifeEngine(path, { now = Date.now, timeZone = 'Asia/Shanghai' } = {}) {
  if (typeof now !== 'function') fail(400, '无效时间源');

  const formatterCache = new Map([[timeZone, makeFormatter(timeZone)]]);
  const db = openDatabase(path);
  try {
    initializeLifeDatabase(db, timeZone);
  } catch (error) {
    db.close();
    throw error;
  }

  const context = {
    db,
    now,
    formatterCache,
    listeners: new Set(),
    statements: prepareLifeStatements(db),
  };
  const tx = (operation, write) => runTransaction(context, operation, write);
  const thoughts = openThoughts(
    db,
    now,
    tx,
    at => resolveLocal(context, at, readSettings(context).timeZone),
  );

  return {
    thoughts,
    snapshot: () => buildLifeSnapshot(context),
    roomSnapshot: () => buildRoomSnapshot(context),
    state: () => readEngineState(context),
    nextWake: () => nextWakeAt(context),
    recentEvents: () => context.statements.events.all(),
    schedule: input => scheduleActivity(context, input),
    reschedule: (id, input) => rescheduleActivity(context, id, input),
    changeByTitle: (input, allowReview) =>
      changeByTitle(context, input, allowReview),
    changeById: (input, allowReview) =>
      changeById(context, input, allowReview),
    findByOrigin: originRef => findActivityByOrigin(context, originRef),
    cancel: (id, rev) => changeActivity(context, id, 'cancelled', rev),
    complete: (id, rev) => changeActivity(context, id, 'completed', rev),
    policy: input => readOrUpdatePolicy(context, input),
    tick: options => runTick(context, options),
    revokeDiary: date => revokeDiary(context, date),
    subscribe: callback => subscribeToChanges(context, callback),
    close: () => {
      context.listeners.clear();
      db.close();
    },
  };
}

/**
 * Native app wake adapter. Inspired by the segmented wake/re-read pattern in
 * dsh-world v0.8.10 src/life/alarmTimer.ts. Original implementation, no copied code.
 * A dormant or paused engine owns no timer; any committed owner change re-arms.
 */
export function createLifeScheduler(engine, {
  now = Date.now,
  setTimer = (callback, delay) => {
    const handle = setTimeout(callback, delay);
    handle.unref?.();
    return handle;
  },
  clearTimer = clearTimeout,
  onError = () => {},
  isBusy = () => false,
} = {}) {
  let stopped = false;
  let running = false;
  let timer;
  let failures = 0;

  const clear = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };
  const fallbackDelays = [1, 5, 15, 30, 60].map(minutes => minutes * MINUTE);
  const schedule = (callback, delay) => {
    timer = setTimer(callback, delay);
  };
  const waitUntil = nextAt => {
    if (!stopped && nextAt !== null) {
      schedule(wake, Math.max(250, Math.min(nextAt - now(), 5 * MINUTE)));
    }
  };

  function recover(error) {
    try {
      onError(error);
    } catch (callbackError) {
      process.emitWarning(
        callbackError instanceof Error ? callbackError : String(callbackError),
        'LifeSchedulerWarning',
      );
    }
    if (!stopped) {
      schedule(wake, fallbackDelays[Math.min(failures++, fallbackDelays.length - 1)]);
    }
  }

  function arm() {
    if (stopped || running) return;
    clear();
    try {
      waitUntil(engine.nextWake());
    } catch (error) {
      recover(error);
    }
  }

  function wake() {
    timer = undefined;
    if (stopped || running) return;
    running = true;
    try {
      const planned = engine.nextWake();
      if (planned !== null && planned <= now()) {
        // Never compete with active interactive work if the caller can see it.
        if (isBusy()) {
          schedule(wake, 15_000);
          return;
        }
        waitUntil(engine.tick().nextAt);
      } else {
        waitUntil(planned);
      }
      failures = 0;
    } catch (error) {
      recover(error);
      return;
    } finally {
      running = false;
    }
  }

  const unsubscribe = engine.subscribe(arm);
  arm();

  return {
    arm,
    close() {
      stopped = true;
      clear();
      unsubscribe();
    },
  };
}
