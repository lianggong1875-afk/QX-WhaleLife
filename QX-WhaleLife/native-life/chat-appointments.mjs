
import { createHash } from 'node:crypto';

const DAY_MS = 86_400_000;
const CST_OFFSET_MS = 8 * 3_600_000;
const CHINESE_DIGITS = '零一二三四五六七八九';

export function cstMinute(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/u.test(value)) return null;
  const normalized = value.replace(' ', 'T');
  const at = Date.parse(normalized + ':00+08:00');
  if (!Number.isFinite(at)) return null;
  return new Date(at + 8 * 3_600_000).toISOString().slice(0, 16) === normalized ? at : null;
}

export const isOwnerChat = record =>
  record?.type === 'message' &&
  record.role === 'user' &&
  record.channel === 'web' &&
  record.origin?.channel === 'web' &&
  record.origin?.plugin === 'core' &&
  record.origin?.platform === '控制台' &&
  record.account === 'local' &&
  record.persona_id === 'qx' &&
  !record.context_scope &&
  typeof record.session === 'string' &&
  /^web_[A-Za-z0-9_-]{1,92}$/u.test(record.session) &&
  typeof record.external_message_id === 'string' &&
  /^web_[a-zA-Z0-9_-]{4,40}$/u.test(record.external_message_id);

const pad = value => String(value).padStart(2, '0');

function number(token) {
  if (/^\d{1,2}$/u.test(token)) return Number(token);
  const word = token.replaceAll('〇', '零').replaceAll('两', '二');
  if (word.length === 1 && CHINESE_DIGITS.includes(word)) return CHINESE_DIGITS.indexOf(word);
  const tens = /^([一二三四五]?)十([一二三四五六七八九]?)$/u.exec(word);
  if (tens) {
    return 10 * (tens[1] ? CHINESE_DIGITS.indexOf(tens[1]) : 1) +
      CHINESE_DIGITS.indexOf(tens[2]);
  }
  if (/^零[一二三四五六七八九]$/u.test(word)) return CHINESE_DIGITS.indexOf(word[1]);
  return NaN;
}

// Resolve relative dates against the attested *receipt*, never the process
// clock. A replay tomorrow must still describe the very same appointment.
function stamp(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 && value < 253402000000000 ? value : null;
  }
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(value) ||
      cstMinute(value.slice(0, 16)) === null) {
    return null;
  }
  return stamp(Date.parse(value));
}

export function readWhen(input, reference) {
  if (typeof input !== 'string') return null;
  const now = stamp(reference);
  const trimmed = input.trim();
  const date = /^(今天|明天|后天|(?:本|下)周[一二三四五六日天]|\d{4}-\d{2}-\d{2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号])\s*/u
    .exec(trimmed);
  if (!date) return null;

  let day = date[1];
  const fullDate = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]$/u.exec(day);
  if (fullDate) {
    if (!fullDate[1] && now === null) return null;
    const year = fullDate[1] ?? new Date(now + CST_OFFSET_MS).getUTCFullYear();
    day = year + '-' + pad(fullDate[2]) + '-' + pad(fullDate[3]);
  } else if (!day.includes('-')) {
    if (now === null) return null;
    const shifted = new Date(now + CST_OFFSET_MS);
    let delta = ['今天', '明天', '后天'].indexOf(day);
    if (delta === -1) {
      const weekDay = (shifted.getUTCDay() + 6) % 7;
      delta = '一二三四五六日'.indexOf(day[2].replace('天', '日')) -
        weekDay + (day.startsWith('下') ? 7 : 0);
    }
    day = new Date(shifted.getTime() + delta * DAY_MS).toISOString().slice(0, 10);
  }

  const clock = /^(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(?:(\d{1,2})[:：](\d{2})(?![\d:：])|([\d零〇一二两三四五六七八九十]{1,3})[点时](半|一刻|三刻|钟|[\d零〇一二三四五六七八九十]{1,3}分)?(?![\d:：零〇一二两三四五六七八九十分半刻钟]))/u
    .exec(trimmed.slice(date[0].length));
  if (!clock) return null;

  const [, period, digitalHour, digitalMinute, spokenHour, part] = clock;
  let hour = number(digitalHour ?? spokenHour);
  let minute;
  if (digitalMinute !== undefined) {
    minute = Number(digitalMinute);
  } else if (!part || part === '钟') {
    minute = 0;
  } else if (part === '半') {
    minute = 30;
  } else if (part === '一刻') {
    minute = 15;
  } else if (part === '三刻') {
    minute = 45;
  } else {
    minute = number(part.slice(0, -1));
  }

  if (!Number.isInteger(hour) || hour > 23 || !Number.isInteger(minute) || minute > 59) return null;
  if (!period && spokenHour && hour >= 1 && hour <= 12) return null;
  if (period === '凌晨' && hour > 5) return null;
  if ((period === '早上' || period === '上午') && (hour < 1 || hour > 11)) return null;
  if (period === '中午' && hour !== 11 && hour !== 12) return null;
  if (['下午', '傍晚', '晚上'].includes(period)) {
    if (hour === 0 || hour === 12) return null;
    if (hour < 12) hour += 12;
    if ((period === '下午' && hour > 18) ||
        (period === '傍晚' && (hour < 16 || hour > 19)) ||
        (period === '晚上' && hour < 18)) {
      return null;
    }
  }

  let dueAt = cstMinute(day + ' ' + pad(hour) + ':' + pad(minute));
  if (fullDate && !fullDate[1] && now !== null && (dueAt === null || dueAt <= now)) {
    const nextYear = (new Date(now + CST_OFFSET_MS).getUTCFullYear() + 1) + '-' +
      pad(fullDate[2]) + '-' + pad(fullDate[3]);
    dueAt = cstMinute(nextYear + ' ' + pad(hour) + ':' + pad(minute));
  }
  if (dueAt === null || (now !== null && dueAt <= now)) return null;
  return { dueAt, rest: trimmed.slice(date[0].length + clock[0].length).trim() };
}

const cstDayOf = ms => new Date(ms + CST_OFFSET_MS).toISOString().slice(0, 10);

function resolveDateCue(text, reference) {
  if (typeof text !== 'string') return { dueAt: null, day: null };
  const iso = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/u.exec(text);
  if (iso) {
    const dueAt = cstMinute(iso[0]);
    if (dueAt !== null) return { dueAt, day: cstDayOf(dueAt) };
  }
  const anchor = /(今天|明天|后天|(?:本|下)周[一二三四五六日天]|\d{4}-\d{2}-\d{2}|(?:\d{4}年)?\d{1,2}月\d{1,2}[日号])/u
    .exec(text);
  if (!anchor) return { dueAt: null, day: null };
  const when = readWhen(text.slice(anchor.index), reference);
  if (when) return { dueAt: when.dueAt, day: cstDayOf(when.dueAt) };

  const token = anchor[1];
  const now = stamp(reference);
  if (/^\d{4}-\d{2}-\d{2}$/u.test(token)) return { dueAt: null, day: token };
  const fullDate = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]$/u.exec(token);
  if (fullDate && (fullDate[1] || now !== null)) {
    const year = fullDate[1] ?? new Date(now + CST_OFFSET_MS).getUTCFullYear();
    return { dueAt: null, day: year + '-' + pad(fullDate[2]) + '-' + pad(fullDate[3]) };
  }
  if (now === null) return { dueAt: null, day: null };
  const shifted = new Date(now + CST_OFFSET_MS);
  let delta = ['今天', '明天', '后天'].indexOf(token);
  if (delta === -1) {
    const weekDay = (shifted.getUTCDay() + 6) % 7;
    delta = '一二三四五六日'.indexOf(token[2].replace('天', '日')) -
      weekDay + (token.startsWith('下') ? 7 : 0);
  }
  return {
    dueAt: null,
    day: new Date(shifted.getTime() + delta * DAY_MS).toISOString().slice(0, 10),
  };
}

// Free-form Chinese prose reminders are intentionally NOT parsed directly here;
// the LLM handles natural-language intent via the traceable qx_life_plan tool.
// Only explicit deterministic owner commands mutate World directly.
export function parseOwnerAppointment(rawText, receiptId, referenceTime) {
  if (typeof rawText !== 'string' || rawText.length > 225 ||
      /[\u0000-\u001f\u007f\u2028\u2029]/u.test(rawText)) {
    return null;
  }
  const text = rawText.trim();
  const datetime = '(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2})';
  const added = new RegExp('^(?:帮我)?约定 ' + datetime + ' (.{1,120})$', 'u').exec(text);
  if (added) {
    const dueAt = cstMinute(added[1]);
    if (dueAt !== null) return { action: 'schedule', title: added[2], dueAt, id: receiptId };
  }
  const moved = new RegExp('^改约定 (.{1,120}) 到 ' + datetime + '$', 'u').exec(text);
  if (moved) {
    const dueAt = cstMinute(moved[2]);
    if (dueAt !== null) return { action: 'reschedule', title: moved[1], dueAt, receiptId };
  }
  const canceled = /^取消约定 (.{1,120})$/u.exec(text);
  if (canceled) return { action: 'cancel', title: canceled[1], receiptId };
  const review = /^(?:千星[，,：:\s]+)?(?:请)?(?:帮我)?安排\s*(.+?)\s*自动整理本机活动回顾[。!！]?$/u
    .exec(text);
  if (review) {
    const parsed = readWhen(review[1], referenceTime);
    if (parsed && !parsed.rest) {
      return {
        action: 'schedule',
        title: '自动整理本机活动回顾',
        dueAt: parsed.dueAt,
        id: receiptId,
        nextAction: 'world-review',
      };
    }
  }
  return null;
}

function isActiveOwnerAppointment(record) {
  return record?.kind === 'appointment' &&
    record.source === 'owner' &&
    !record.nextAction &&
    ['scheduled', 'due', 'missed'].includes(record.state);
}

function collectOriginRefs(item) {
  const refs = [];
  if (typeof item.originRef === 'string' && item.originRef) refs.push(item.originRef);
  if (typeof item.claim?.originRef === 'string' && item.claim.originRef) refs.push(item.claim.originRef);
  for (const sourceIds of [item.sourceIds, item.claim?.evidenceIds]) {
    if (!Array.isArray(sourceIds)) continue;
    for (const ref of sourceIds) {
      if (typeof ref === 'string' && ref) refs.push(ref);
    }
  }
  return [...new Set(refs)];
}

function matchByOrigin(world, pool, item) {
  if (typeof world.findByOrigin !== 'function') return [];
  const matchedIds = new Set();
  for (const originRef of collectOriginRefs(item)) {
    const found = world.findByOrigin(originRef);
    if (found && typeof found.id === 'string') matchedIds.add(found.id);
  }
  return pool.filter(record => matchedIds.has(record.id));
}

function matchLegacyCommitment(pool, item, source) {
  const referenceTime = item.observedAt ?? item.createdAt ?? source?.at;
  const parsed = parseOwnerAppointment(item.text, 'sem-probe', referenceTime);
  const cue = parsed?.dueAt != null
    ? { dueAt: parsed.dueAt, day: cstDayOf(parsed.dueAt) }
    : resolveDateCue(item.text, referenceTime);

  let matches = [];
  if (parsed?.title) matches = pool.filter(record => record.title === parsed.title);
  if (!matches.length) matches = pool.filter(record => record.title && item.text.includes(record.title));
  // Time cues may narrow same-title candidates, but NEVER authorize cancelling an unrelated title.
  if (matches.length > 1 && cue.dueAt !== null) {
    const exact = matches.filter(record => record.dueAt === cue.dueAt);
    if (exact.length) matches = exact;
  }
  if (matches.length > 1 && cue.day) {
    const sameDay = matches.filter(record => cstDayOf(record.dueAt) === cue.day);
    if (sameDay.length) matches = sameDay;
  }
  return matches;
}

export function syncCancelledCommitments(world, source, targets, args, warn) {
  const outcome = { synced: 0, failed: 0, warnings: [] };
  const canMutate = world && (typeof world.cancel === 'function' || typeof world.changeById === 'function');
  if (!world || typeof world.snapshot !== 'function' || !canMutate ||
      !Array.isArray(targets) || !Array.isArray(args?.operations)) {
    return outcome;
  }

  const snapshot = world.snapshot();
  const activities = Array.isArray(snapshot?.activities) ? snapshot.activities : [];
  const active = activities.filter(isActiveOwnerAppointment);
  const cancelledIds = new Set();

  for (const operation of args.operations) {
    if (operation?.action !== 'cancel') continue;
    const item = Number.isInteger(operation.target)
      ? targets[operation.target]
      : targets.find(target => target?.slot === operation.target);
    if (!item || item.kind !== 'commitment' || typeof item.text !== 'string') continue;

    const pool = active.filter(record => !cancelledIds.has(record.id));
    const directId = item.claim?.activityId ?? item.activityId;
    const explicitOriginRef = item.originRef ?? item.claim?.originRef ?? null;
    let matches = directId ? pool.filter(record => record.id === directId) : [];
    const originRefs = collectOriginRefs(item);
    if (!matches.length && originRefs.length) {
      matches = matchByOrigin(world, pool, item);
    }
    if (!matches.length && !directId && !explicitOriginRef) {
      matches = matchLegacyCommitment(pool, item, source);
    }
    if (matches.length !== 1) {
      const warning = matches.length > 1
        ? '语义取消命中多项同名约定，未自动取消以免误删。'
        : '语义取消未找到唯一对应的生活日程。';
      outcome.failed += 1;
      outcome.warnings.push(warning);
      warn?.(warning);
      continue;
    }

    const match = matches[0];
    const receiptId = 'sem-' + createHash('sha256')
      .update(JSON.stringify([source?.id ?? '', match.id]))
      .digest('hex')
      .slice(0, 44);
    try {
      const result = typeof world.changeById === 'function'
        ? world.changeById({ id: match.id, action: 'cancel', rev: match.rev, receiptId }, false)
        : world.cancel(match.id, match.rev);
      if (result === null) {
        const warning = '语义取消同步到生活日程失败。';
        outcome.failed += 1;
        outcome.warnings.push(warning);
        warn?.(warning);
        continue;
      }
      outcome.synced += 1;
      cancelledIds.add(match.id);
    } catch {
      const warning = '语义取消同步到生活日程失败。';
      outcome.failed += 1;
      outcome.warnings.push(warning);
      warn?.(warning);
    }
  }
  return outcome;
}

function withScheduleOrigin(command, receiptId) {
  if (!command || command.action !== 'schedule') return command;
  return { ...command, originRef: receiptId };
}

export function readAppointment(row, referenceTime = row?.ts) {
  if (!isOwnerChat(row)) return null;
  const receiptId = 'web-' + createHash('sha256')
    .update(JSON.stringify([row.session, row.external_message_id]))
    .digest('hex')
    .slice(0, 48);
  const command = parseOwnerAppointment(row.text, receiptId, referenceTime);
  return withScheduleOrigin(command, receiptId);
}

export function readQQAppointment(msg, scopeKey, referenceTime = msg?.at) {
  if (!msg || msg.kind !== 'private' || typeof msg.text !== 'string' ||
      typeof msg.message !== 'string' || !msg.message) {
    return null;
  }
  const receiptId = 'qq-' + createHash('sha256')
    .update(JSON.stringify([scopeKey, msg.message]))
    .digest('hex')
    .slice(0, 48);
  const command = parseOwnerAppointment(msg.text, receiptId, referenceTime);
  return withScheduleOrigin(command, receiptId);
}

export function applyAppointment(world, command, allowReview = true) {
  if (!command) return null;
  const { action, title, dueAt, id } = command;
  if (action === 'schedule') {
    return world.schedule({
      id,
      title,
      dueAt,
      nextAction: command.nextAction,
      originRef: command.originRef ?? command.id,
    });
  }
  if (action === 'cancel' || action === 'reschedule') {
    return world.changeByTitle(command, allowReview);
  }
  return null;
}

// The caller enforces the host's private web/owner scope. This is a projection
// of existing World rows, not another memory store or an appointment receipt.
export function appointmentContext(query, snapshot) {
  if (typeof query !== 'string' || query.length > 80 ||
      /[\u0000-\u001f\u007f\u2028\u2029]/u.test(query)) {
    return null;
  }
  const body = query.trim().replace(/(?:呀|吗|呢|啊)?[?？。!！]?$/u, '');
  const match = /^(?:千星[，,：: ]+)?(?:请)?(?:帮我)?(?:看一下|看看|查一下|查查|列出|回顾一下)?(?:我们?的?)?(昨天|今天|明天|接下来|近期)?(?:我们?的?)?(.*)$/u
    .exec(body);
  if (!match) return null;
  const [, when, wording] = match;

  const named =
    /^(?:还有哪些|有哪些|还有什么|有什么|有没有|还剩哪些|剩下哪些|未完成的)(?:新的|未完成的|待处理的|没完成的)?(?:安排|约定|日程|提醒|待办(?:事项)?)$/u
      .test(wording) ||
    Boolean(when && /^的(?:安排|约定|日程|提醒|待办(?:事项)?)(?:是什么|有哪些)?$/u.test(wording));
  const missed = /^(?:还)?错过了?(?:哪些|什么)(?:安排|约定|日程|提醒|待办(?:事项)?|事)?$/u
    .test(wording);
  const unfinished =
    /^(?:还)?(?:没做完(?:什么|哪些)(?:事|待办(?:事项)?)?|有(?:什么|哪些)(?:事|待办(?:事项)?)?没做完)$/u
      .test(wording) ||
    Boolean(named && /(?:未完成|没完成|待处理)/u.test(wording));
  if (!named && !missed && !unfinished) return null;

  const view = typeof snapshot === 'function' ? snapshot() : snapshot;
  const now = stamp(view?.now);
  if (!Array.isArray(view?.activities) || now === null) return null;

  const offset = { 昨天: -1, 今天: 0, 明天: 1 }[when];
  const day = offset === undefined
    ? null
    : Math.floor((now + CST_OFFSET_MS) / DAY_MS) + offset;

  const eligible = view.activities.filter(record => {
    if (record?.kind !== 'appointment' || record.source !== 'owner' ||
        (!['scheduled', 'due'].includes(record.state) &&
          (record.state !== 'missed' || record.nextAction)) ||
        typeof record.title !== 'string' || !record.title.trim() ||
        !Number.isSafeInteger(record.dueAt) || stamp(record.dueAt) === null ||
        /(?:[\u0000-\u001f\u007f\u2028\u2029]|(?:api[_ -]?key|password|cookie|token|密钥|密码|验证码)\s*[:：=]|\bBearer\s|\bsk-[\w-]{12,}|-----BEGIN .*PRIVATE KEY-----)/iu
          .test(record.title)) {
      return false;
    }
    if (missed && record.state !== 'missed') return false;
    if (day !== null) return Math.floor((record.dueAt + CST_OFFSET_MS) / DAY_MS) === day;
    if (when === '接下来' || when === '近期') return record.dueAt >= now;
    return true;
  }).sort((left, right) => {
    const priority = record => {
      if (unfinished) {
        if (record.state === 'missed') return 0;
        return record.dueAt <= now ? 1 : 2;
      }
      return Number(record.state === 'missed');
    };
    return priority(left) - priority(right) ||
      (left.state === 'missed' && right.state === 'missed'
        ? right.dueAt - left.dueAt
        : left.dueAt - right.dueAt);
  });

  const rows = eligible.slice(0, 3).map(record => {
    const chars = [...record.title];
    return {
      时间: new Date(record.dueAt + CST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' '),
      事项: chars.length > 52 ? chars.slice(0, 51).join('') + '…' : record.title,
      状态: record.state === 'missed'
        ? '已错过，未确认完成'
        : record.dueAt <= now
          ? '已到时间，未确认完成'
          : '已安排',
    };
  });
  return rows.length
    ? '北京时间 UTC+8；个人约定摘录（最多三项，不代表完成或总数）：' + JSON.stringify(rows)
    : null;
}

