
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

/**
 * Owner-private, offline and port-independent. No model, command, socket or real
 * delivery capability. All genuine side effects are local SQLite rows in one
 * fenced transaction; crash recovery does not require replaying unknown effects.
 */
export function createLifeEngine(path, { now = Date.now, timeZone = 'Asia/Shanghai' } = {}) {
  if (typeof now !== 'function') fail(400, '无效时间源');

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

  const formatterCache = new Map([[timeZone, makeFormatter(timeZone)]]);
  const db = openDatabase(path);

  try {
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
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, rev INTEGER NOT NULL,
        origin_ref TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS life6_activity_due ON life6_activity(state,due_at,id);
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
    if (!activityColumns.some(column => column.name === 'origin_ref')) {
      db.exec('ALTER TABLE life6_activity ADD COLUMN origin_ref TEXT');
    }
    db.exec('CREATE INDEX IF NOT EXISTS life6_activity_origin ON life6_activity(origin_ref)');
    db.prepare('INSERT OR IGNORE INTO life6_policy VALUES(1,0,?,?,?,0)')
      .run('23:00', '07:00', timeZone);
  } catch (error) {
    db.close();
    throw error;
  }

  const getPolicy = db.prepare(
    'SELECT paused,quiet_start AS quietStart,quiet_end AS quietEnd,zone AS timeZone,rev ' +
    'FROM life6_policy WHERE singleton=1'
  );
  const savePolicy = db.prepare(
    'UPDATE life6_policy SET paused=?,quiet_start=?,quiet_end=?,zone=?,rev=rev+1 ' +
    'WHERE singleton=1 AND rev=?'
  );
  const actFields = 'id,title,due_at AS dueAt,kind,source,state,created_at AS createdAt,' +
    'updated_at AS updatedAt,rev,origin_ref AS originRef';
  const authorizedReview = "EXISTS(SELECT 1 FROM life6_event WHERE id=('review-authorized-'||life6_activity.id))";
  const reviewOutcome = "(SELECT type FROM life6_event WHERE id=('review-outcome-'||life6_activity.id))";
  const visibleFields = actFields + ",CASE WHEN " + authorizedReview +
    " THEN 'world-review' END AS nextAction," + reviewOutcome + ' AS actionOutcome';

  const waitingReviews = db.prepare(
    'SELECT ' + actFields + " FROM life6_activity WHERE state='due' AND " + authorizedReview +
    ' AND ' + reviewOutcome + ' IS NULL ORDER BY due_at,id LIMIT ' + MAX_TICK
  );
  const getEvent = db.prepare('SELECT 1 FROM life6_event WHERE id=?');
  const getActivity = db.prepare('SELECT ' + actFields + ' FROM life6_activity WHERE id=?');
  const getActivityWithReview = db.prepare(
    'SELECT ' + actFields + ',' + authorizedReview + ' AS runsReview FROM life6_activity WHERE id=?'
  );
  const insertActivity = db.prepare(
    'INSERT INTO life6_activity ' +
    '(id,title,due_at,kind,source,state,created_at,updated_at,rev,origin_ref) ' +
    "VALUES(?,?,?,?,?,'scheduled',?,?,1,?)"
  );
  const moveActivity = db.prepare(
    'UPDATE life6_activity SET state=?,updated_at=?,rev=rev+1 WHERE id=? AND rev=? AND state=?'
  );
  const editActivity = db.prepare(
    "UPDATE life6_activity SET title=?,due_at=?,state='scheduled',updated_at=?,rev=rev+1 " +
    "WHERE id=? AND rev=? AND state IN('scheduled','due','missed') AND " + reviewOutcome + ' IS NULL'
  );
  const titleMatches = db.prepare(
    'SELECT ' + actFields + ',' + authorizedReview + ' AS runsReview FROM life6_activity ' +
    "WHERE title=? AND state IN('scheduled','due','missed') ORDER BY due_at,id LIMIT 2"
  );
  const originActivity = db.prepare(
    'SELECT ' + visibleFields + ' FROM life6_activity WHERE origin_ref=? ' +
    'ORDER BY created_at DESC,id LIMIT 1'
  );
  const readCommand = db.prepare(
    'SELECT signature,activity_id AS activityId FROM life6_command WHERE id=?'
  );
  const writeCommand = db.prepare('INSERT INTO life6_command VALUES(?,?,?)');
  const commandCount = db.prepare('SELECT count(*) AS n FROM life6_command');
  const upcoming = db.prepare(
    'SELECT ' + actFields + " FROM life6_activity WHERE state='scheduled' AND due_at<=? " +
    'ORDER BY due_at,id LIMIT ' + MAX_TICK
  );
  const pending = db.prepare(
    "SELECT count(*) AS n FROM life6_activity WHERE state IN('scheduled','due','missed')"
  );
  const existing = db.prepare('SELECT count(*) AS n FROM life6_activity');
  const soonest = db.prepare(
    "SELECT due_at AS dueAt FROM life6_activity WHERE state='scheduled' ORDER BY due_at,id LIMIT 1"
  );
  const anyDue = db.prepare("SELECT 1 FROM life6_activity WHERE state='due' LIMIT 1");
  const timeline = db.prepare(
    'SELECT ' + visibleFields + ' FROM life6_activity ' +
    "WHERE state IN('scheduled','due','missed') " +
    "ORDER BY (state='scheduled'),due_at,id LIMIT 128"
  );
  const done = db.prepare(
    'SELECT ' + visibleFields + " FROM life6_activity WHERE state IN('cancelled','completed') " +
    'ORDER BY updated_at DESC,id LIMIT 24'
  );
  const events = db.prepare(
    'SELECT id,activity_id AS activityId,type,class,source,at,local_date AS localDate ' +
    "FROM life6_event WHERE type<>'owner-authorized-review' ORDER BY at DESC,id LIMIT 32"
  );
  const fromDay = " FROM life6_event e WHERE local_date=? " +
    "AND type IN('became-due','became-missed','owner-completed')" +
    " AND NOT EXISTS(SELECT 1 FROM life6_event WHERE id=('review-authorized-'||e.activity_id))";
  const hasDaySource = db.prepare('SELECT 1' + fromDay + ' LIMIT 1');
  const daySources = db.prepare('SELECT id,type' + fromDay + ' ORDER BY at,id LIMIT 257');
  const insertEvent = db.prepare('INSERT INTO life6_event VALUES(?,?,?,?,?,?,?)');
  const getDiary = db.prepare('SELECT state FROM life6_diary WHERE local_date=?');
  const diaries = db.prepare(
    "SELECT local_date AS date,at,body,receipt_ids AS receiptIds,state " +
    "FROM life6_diary WHERE state='active' ORDER BY local_date DESC LIMIT 14"
  );
  const addDiary = db.prepare("INSERT INTO life6_diary VALUES(?,?,?,?,'active')");
  const withdrawDiary = db.prepare(
    "UPDATE life6_diary SET state='withdrawn' WHERE local_date=? AND state='active'"
  );
  const lastTick = db.prepare('SELECT last_at AS at FROM life6_tick WHERE singleton=1');
  const saveTick = db.prepare(
    'INSERT INTO life6_tick VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET last_at=excluded.last_at'
  );

  const listeners = new Set();

  function subscribe(callback) {
    if (typeof callback !== 'function') fail(400, '无效活动监听');
    listeners.add(callback);
    return () => listeners.delete(callback);
  }

  function tx(fn, write = true) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    let result;
    try {
      result = fn();
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
    if (write) {
      for (const listener of listeners) {
        try {
          listener();
        } catch (error) {
          process.emitWarning(
            error instanceof Error ? error : String(error),
            'LifeListenerWarning'
          );
        }
      }
    }
    return result;
  }

  const settings = () => {
    const row = getPolicy.get();
    return { ...row, paused: Boolean(row.paused) };
  };

  function local(at, zone) {
    let format = formatterCache.get(zone);
    if (!format) {
      format = makeFormatter(zone);
      if (formatterCache.size > 7) formatterCache.clear();
      formatterCache.set(zone, format);
    }
    const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]));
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

  function writeEvent(activityId, id, type, category, source, at, currentPolicy) {
    insertEvent.run(id, activityId, type, category, source, at,
      local(at, currentPolicy.timeZone).date);
  }

  // Only search from when an action could actually happen. Calendar edges are
  // still examined in elapsed minutes, including repeated or missing DST time.
  function nextAllowed(from, currentPolicy, date, before = Infinity) {
    const floor = Math.floor(from / MINUTE) * MINUTE;
    for (let offset = 0; offset <= WAKE_SCAN; offset += 1) {
      const at = offset === 0 ? from : floor + offset * MINUTE;
      if (at >= before) return null;
      const found = local(at, currentPolicy.timeZone);
      if (date && found.date !== date) return null;
      if ((!date || found.minute >= REVIEW_AT) && !quiet(found.minute, currentPolicy)) return at;
    }
    return null;
  }

  function describe(at, currentPolicy, today = local(at, currentPolicy.timeZone),
      last = lastTick.get()?.at ?? 0, plan = soonest.get()?.dueAt ?? null) {
    const state = phase(currentPolicy, today.minute);
    if (state === 'paused') return { state, nextAt: null, reason: 'paused' };
    const from = Math.max(at, last);
    let nextAt = null;
    const owesReview = Boolean(waitingReviews.get());
    if (owesReview || plan !== null) {
      const due = owesReview ? from : Math.max(from, plan);
      nextAt = nextAllowed(due, currentPolicy) ?? due + WAKE_SCAN * MINUTE;
    }
    if (nextAt !== at && !getDiary.get(today.date) && hasDaySource.get(today.date)) {
      nextAt = nextAllowed(from, currentPolicy, today.date, nextAt ?? Infinity) ?? nextAt;
    }
    let reason;
    if (state === 'quiet') reason = 'quiet';
    else if (nextAt === at) reason = 'ready';
    else if (nextAt === null) reason = 'idle';
    else reason = 'scheduled';
    return { state, nextAt, reason };
  }

  function policy(input) {
    if (input === undefined) return settings();
    if (!input || typeof input !== 'object' ||
        Object.keys(input).some(key =>
          !['paused', 'quietStart', 'quietEnd', 'timeZone', 'rev'].includes(key))) {
      fail(400, '生活设置无效');
    }
    if (input.paused !== undefined && typeof input.paused !== 'boolean') fail(400, '暂停设置无效');
    const badQuietStart = input.quietStart !== undefined && !clockPattern.test(input.quietStart);
    const badQuietEnd = input.quietEnd !== undefined && !clockPattern.test(input.quietEnd);
    if (badQuietStart || badQuietEnd) fail(400, '安静时段格式为 HH:MM');
    if (input.timeZone !== undefined) makeFormatter(input.timeZone);

    return tx(() => {
      const old = settings();
      const rev = input.rev ?? old.rev;
      if (rev !== old.rev) fail(409, '生活设置已变化，请刷新后重试');
      const updates = Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined)
      );
      const next = { ...old, ...updates };
      savePolicy.run(Number(next.paused), next.quietStart, next.quietEnd, next.timeZone, rev);
      return settings();
    });
  }

  function schedule(input) {
    const { id = randomUUID(), source = 'owner', kind = 'appointment', nextAction } = input ?? {};
    const originRef = checkOriginRef(input?.originRef);
    if (nextAction !== undefined &&
        (nextAction !== reviewAction || source !== 'owner' || kind !== 'appointment')) {
      fail(400, '不支持此自动安排');
    }
    checkKey(id);
    const at = checkTime(now());
    const title = checkTitle(input?.title);
    const due = checkTime(input?.dueAt);
    if (!['appointment', 'plan'].includes(kind) || !['owner', 'local-policy'].includes(source)) {
      fail(400, '计划类型或来源无效');
    }

    return tx(() => {
      const old = getActivity.get(id);
      if (old) {
        const sameAuthorization = Boolean(getEvent.get(reviewAuthorization(id))) === Boolean(nextAction);
        if (old.title === title && old.dueAt === due && old.source === source && old.kind === kind &&
            sameAuthorization) {
          return formatActivity(old);
        }
        fail(409, '重复计划标识对应了不同的内容');
      }
      if (due < at - MAX_LATE || due > at + 366 * DAY) fail(400, '安排时间超出范围');
      if (existing.get().n >= MAX_ACTIVITIES || pending.get().n >= MAX_QUEUE) {
        fail(409, '生活计划已达上限，请先整理计划');
      }
      insertActivity.run(id, title, due, kind, source, at, at, originRef);
      const currentPolicy = settings();
      writeEvent(id, 'plan-' + id, 'owner-scheduled', 'plan',
        source === 'owner' ? 'owner' : 'local scheduler', at, currentPolicy);
      if (nextAction) {
        writeEvent(id, reviewAuthorization(id), 'owner-authorized-review', 'plan', 'owner', at, currentPolicy);
      }
      return formatActivity(getActivity.get(id));
    });
  }

  function change(id, next, expectedRevision) {
    checkKey(id);
    const at = checkTime(now());
    return tx(() => {
      const old = getActivity.get(id);
      if (!old) fail(404, '没有这项计划');
      if (expectedRevision !== undefined && expectedRevision !== old.rev) {
        fail(409, '计划已变化，请刷新后重试');
      }
      if (old.state === next) return formatActivity(old);
      if (!['scheduled', 'due', 'missed'].includes(old.state) ||
          (next === 'completed' && !['due', 'missed'].includes(old.state))) {
        fail(409, '计划不能这样更改');
      }
      moveActivity.run(next, at, id, old.rev, old.state);
      writeEvent(id, next + '-' + id, 'owner-' + next,
        next === 'completed' ? 'owner-reported' : 'plan', 'owner', at, settings());
      return formatActivity(getActivity.get(id));
    });
  }

  function reschedule(id, input) {
    checkKey(id);
    const at = checkTime(now());
    const due = checkTime(input?.dueAt);
    if (due < at - MAX_LATE || due > at + 366 * DAY) fail(400, '安排时间超出范围');
    return tx(() => {
      const row = getActivity.get(id);
      if (!row) fail(404, '没有这项计划');
      const title = input?.title === undefined ? row.title : checkTitle(input.title);
      const changed = Number.isSafeInteger(input?.rev) &&
        editActivity.run(title, due, at, id, input.rev).changes;
      if (!changed) fail(409, '计划已变化，请刷新后重试');
      writeEvent(id, 'rescheduled-' + id + '-' + (row.rev + 1),
        'owner-rescheduled', 'plan', 'owner', at, settings());
      return formatActivity(getActivity.get(id));
    });
  }

  /**
   * Dedicated owner-chat edits: avoid matching titles against a clipped UI
   * snapshot, and fence repeated inbox delivery across runtime restarts.
   */
  function changeByTitle({ action, title, dueAt, receiptId } = {}, allowReview = true) {
    checkKey(receiptId);
    const checkedTitle = checkTitle(title);
    const at = checkTime(now());
    if (!['cancel', 'reschedule'].includes(action)) fail(400, '无效的约定操作');
    const due = action === 'reschedule' ? checkTime(dueAt) : null;
    const signature = JSON.stringify([action, checkedTitle, due]);

    return tx(() => {
      const prior = readCommand.get(receiptId);
      if (prior) {
        if (prior.signature !== signature) fail(409, '重复消息对应了不同的约定操作');
        if (prior.activityId === null) return null;
        return formatActivity(getActivity.get(prior.activityId));
      }
      if (due !== null && (due < at - MAX_LATE || due > at + 366 * DAY)) {
        fail(400, '安排时间超出范围');
      }
      if (commandCount.get().n >= MAX_COMMANDS) {
        fail(409, '约定操作收据已达上限，停止接收新的更改');
      }
      const rows = titleMatches.all(checkedTitle);
      if (rows.length !== 1 || (!allowReview && rows[0].runsReview)) {
        writeCommand.run(receiptId, signature, null);
        return null;
      }
      const row = rows[0];
      if (action === 'cancel') {
        if (!moveActivity.run('cancelled', at, row.id, row.rev, row.state).changes) {
          writeCommand.run(receiptId, signature, null);
          return null;
        }
        writeEvent(row.id, 'cancelled-' + row.id, 'owner-cancelled', 'plan', 'owner', at, settings());
      } else {
        if (!editActivity.run(row.title, due, at, row.id, row.rev).changes) {
          writeCommand.run(receiptId, signature, null);
          return null;
        }
        writeEvent(row.id, 'rescheduled-' + row.id + '-' + (row.rev + 1),
          'owner-rescheduled', 'plan', 'owner', at, settings());
      }
      writeCommand.run(receiptId, signature, row.id);
      return formatActivity(getActivity.get(row.id));
    });
  }

  function changeById({ id, action, rev, dueAt, receiptId } = {}, allowReview = true) {
    checkKey(receiptId);
    checkKey(id);
    if (!['cancel', 'reschedule'].includes(action)) fail(400, '无效的约定操作');
    const due = action === 'reschedule' ? checkTime(dueAt) : null;
    const at = checkTime(now());
    const signature = JSON.stringify(['id', id, action, due]);

    return tx(() => {
      const prior = readCommand.get(receiptId);
      if (prior) {
        if (prior.signature !== signature) fail(409, '重复消息对应了不同的约定操作');
        if (prior.activityId === null) return null;
        return formatActivity(getActivity.get(prior.activityId));
      }
      if (due !== null && (due < at - MAX_LATE || due > at + 366 * DAY)) {
        fail(400, '安排时间超出范围');
      }
      if (commandCount.get().n >= MAX_COMMANDS) {
        fail(409, '约定操作收据已达上限，停止接收新的更改');
      }
      const row = getActivityWithReview.get(id);
      const canChange = row && (allowReview || !row.runsReview) &&
        (rev === undefined || row.rev === rev) &&
        ['scheduled', 'due', 'missed'].includes(row.state);
      if (!canChange) {
        writeCommand.run(receiptId, signature, null);
        return null;
      }
      if (action === 'cancel') {
        if (!moveActivity.run('cancelled', at, row.id, row.rev, row.state).changes) {
          writeCommand.run(receiptId, signature, null);
          return null;
        }
        writeEvent(row.id, 'cancelled-' + row.id, 'owner-cancelled', 'plan', 'owner', at, settings());
      } else {
        if (!editActivity.run(row.title, due, at, row.id, row.rev).changes) {
          writeCommand.run(receiptId, signature, null);
          return null;
        }
        writeEvent(row.id, 'rescheduled-' + row.id + '-' + (row.rev + 1),
          'owner-rescheduled', 'plan', 'owner', at, settings());
      }
      writeCommand.run(receiptId, signature, row.id);
      return formatActivity(getActivity.get(row.id));
    });
  }

  function findByOrigin(originRef) {
    if (typeof originRef !== 'string' || !originRef) return null;
    const row = originActivity.get(originRef);
    return row ? formatVisibleActivity(row) : null;
  }

  function tick({ reviewNow = false } = {}) {
    if (typeof reviewNow !== 'boolean') fail(400, '回顾选项无效');
    const at = checkTime(now());

    return tx(() => {
      const currentPolicy = settings();
      const currentLocal = local(at, currentPolicy.timeZone);
      const lastRun = lastTick.get()?.at ?? 0;

      if (currentPolicy.paused || quiet(currentLocal.minute, currentPolicy)) {
        const { nextAt, reason } = describe(at, currentPolicy, currentLocal, lastRun);
        return { changed: 0, reviewed: false, nextAt, reason };
      }
      if (at < lastRun) {
        return { changed: 0, reviewed: false, nextAt: lastRun, reason: 'clock-regressed' };
      }

      let changed = 0;
      for (const row of upcoming.all(at)) {
        const nextState = at - row.dueAt >= MAX_LATE ? 'missed' : 'due';
        moveActivity.run(nextState, at, row.id, row.rev, row.state);
        writeEvent(row.id, nextState + '-' + row.id + '-' + (row.rev + 1),
          'became-' + nextState, 'observed', 'local scheduler', at, currentPolicy);
        changed += 1;
      }

      let reviewed = false;
      const plan = soonest.get()?.dueAt ?? null;
      const caughtUp = plan === null || plan > at;
      // Don't seal a review before the existing wake has processed the rest of the backlog.
      const requested = caughtUp ? waitingReviews.all() : [];
      const eligible = requested.find(row => at - row.dueAt < MAX_LATE);
      const priorDiary = getDiary.get(currentLocal.date);
      if (caughtUp && (eligible || reviewNow || currentLocal.minute >= REVIEW_AT) && !priorDiary) {
        const allSources = daySources.all(currentLocal.date);
        const evidence = allSources.slice(0, 256);
        if (evidence.length) {
          const dueCount = evidence.filter(item => item.type === 'became-due').length;
          const missedCount = evidence.filter(item => item.type === 'became-missed').length;
          const doneCount = evidence.filter(item => item.type === 'owner-completed').length;
          const body = '从本地凭据回顾：' + dueCount + ' 项到期、' + missedCount + ' 项错过、' +
            doneCount + ' 项由你确认完成。' +
            (allSources.length > evidence.length ? '记录太多，本次只整理其中一部分。' : '到期不代表完成。');
          addDiary.run(currentLocal.date, at, body, JSON.stringify(evidence.map(item => item.id)));
          writeEvent(null, 'diary-' + currentLocal.date, 'local-review', 'observed',
            'local evidence review', at, currentPolicy);
          reviewed = true;
        }
      }

      for (const row of requested) {
        let outcome;
        if (at - row.dueAt >= MAX_LATE) {
          moveActivity.run('missed', at, row.id, row.rev, 'due');
          outcome = 'local-action-missed';
        } else if (reviewed && row.id === eligible?.id) {
          moveActivity.run('completed', at, row.id, row.rev, 'due');
          outcome = 'local-action-completed';
        } else if (reviewed || priorDiary?.state === 'active') {
          outcome = 'local-action-already-reviewed';
        } else {
          outcome = priorDiary?.state === 'withdrawn'
            ? 'local-action-review-withdrawn'
            : 'local-action-no-evidence';
        }
        writeEvent(row.id, reviewResult(row.id), outcome, 'observed',
          'local scheduler', at, currentPolicy);
      }

      if (changed || reviewed || requested.length) saveTick.run(at);
      const { nextAt, reason } = describe(at, currentPolicy, currentLocal, lastRun, plan);
      return { changed, reviewed, nextAt, reason };
    });
  }

  function snapshot() {
    const at = checkTime(now());
    return tx(() => {
      const currentPolicy = settings();
      const last = lastTick.get()?.at ?? null;
      const { state, nextAt } = describe(at, currentPolicy,
        local(at, currentPolicy.timeZone), last ?? 0);
      const activities = [...timeline.all(), ...done.all()].map(formatVisibleActivity);
      return {
        now: at,
        timeZone: currentPolicy.timeZone,
        policy: currentPolicy,
        nextAt,
        state,
        pending: pending.get().n,
        lastRunAt: last,
        activities,
        diaries: diaries.all().map(row => ({ ...row, receiptIds: JSON.parse(row.receiptIds) })),
        events: events.all().map(row => ({ ...row })),
        budget: { executionMode: 'local-only', maxActivitiesPerWake: MAX_TICK, externalCalls: 0 },
      };
    }, false);
  }

  function roomSnapshot() {
    const at = checkTime(now());
    return tx(() => {
      const currentPolicy = settings();
      const { state, nextAt } = describe(at, currentPolicy);
      return {
        now: at,
        timeZone: currentPolicy.timeZone,
        state,
        nextAt,
        due: Boolean(anyDue.get()),
      };
    }, false);
  }

  function state() {
    const currentPolicy = settings();
    const at = checkTime(now());
    return phase(currentPolicy, local(at, currentPolicy.timeZone).minute);
  }

  const nextWake = () => tx(() => describe(checkTime(now()), settings()).nextAt, false);
  const recentEvents = () => events.all();

  function revokeDiary(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, '日记日期无效');
    const at = checkTime(now());
    return tx(() => {
      if (!withdrawDiary.run(date).changes) fail(404, '没有这则可撤回日记');
      writeEvent(null, 'withdraw-' + date, 'diary-withdrawn', 'observed',
        'owner request', at, settings());
      return { withdrawn: true };
    });
  }

  const thoughts = openThoughts(db, now, tx, at => local(at, settings().timeZone));

  return {
    thoughts,
    snapshot,
    roomSnapshot,
    state,
    nextWake,
    recentEvents,
    schedule,
    reschedule,
    changeByTitle,
    changeById,
    findByOrigin,
    cancel: (id, rev) => change(id, 'cancelled', rev),
    complete: (id, rev) => change(id, 'completed', rev),
    policy,
    tick,
    revokeDiary,
    subscribe,
    close: () => {
      listeners.clear();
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
        'LifeSchedulerWarning'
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

