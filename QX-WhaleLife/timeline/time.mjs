/** 时间线时间语义解析、北京时间格式化、文本/路径日期恢复与确定性排序辅助模块；不访问数据库或文件系统。 */
import { beijing, utcMs, validDay } from '../assets/world-schema.mjs';

export const DAY_MS = 86_400_000;

const ISO_DAY_RE = /^(\d{4}-\d{2}-\d{2})$/u;
const ISO_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/u;
const ISO_RANGE_RE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/u;
const PATH_DATE_RE = /(?:^|[^\d])(20\d{2})[-_](0[1-9]|1[0-2])[-_](0[1-9]|[12]\d|3[01])(?:[^\d]|$)/u;
const PATH_COMPACT_DATE_RE = /(?:^|[^\d])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[^\d]|$)/u;
const TEXT_ISO_DATE_RE = /\b(20\d{2}-\d{2}-\d{2})\b/u;
const TEXT_CN_DATE_RE = /(20\d{2})年\s*(0?[1-9]|1[0-2])月\s*(0?[1-9]|[12]\d|3[01])[日号]/u;
const FRONTMATTER_DATE_RE = /^(?:date|created|updated|written|日期|时间|写于)\s*[:：]\s*["']?([^"'\r\n]+)["']?/imu;

const weekdayFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  weekday: 'long',
});

export function isValidMonth(value) {
  return typeof value === 'string' && ISO_MONTH_RE.test(value);
}

export function isSafeMs(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

const FIXED_CST_SINCE_MS = 694_224_000_000; // 1992-01-01T00:00:00Z (no China DST since 1991)
const CST_OFFSET_MS = 8 * 3_600_000;

export function toBeijingIso(ms) {
  if (!isSafeMs(ms)) return null;
  if (ms >= FIXED_CST_SINCE_MS) {
    return new Date(ms + CST_OFFSET_MS).toISOString().slice(0, -1) + '+08:00';
  }
  return beijing(ms);
}

export function toBeijingDay(ms) {
  return isSafeMs(ms) ? beijing(ms).slice(0, 10) : null;
}

export function toBeijingClock(ms) {
  return isSafeMs(ms) ? beijing(ms).slice(11, 16) : null;
}

export function beijingDayStartMs(day) {
  if (!validDay(day)) return null;
  const ms = Date.parse(`${day}T00:00:00+08:00`);
  return Number.isSafeInteger(ms) ? ms : null;
}

export function beijingMonthStartMs(month) {
  if (!isValidMonth(month)) return null;
  const ms = Date.parse(`${month}-01T00:00:00+08:00`);
  return Number.isSafeInteger(ms) ? ms : null;
}

export function formatDayHeading(dayKey) {
  if (!dayKey || dayKey === 'unknown') return '时间待确定';
  if (isValidMonth(dayKey)) {
    const [year, month] = dayKey.split('-');
    return `${year}年${Number(month)}月（约）`;
  }
  if (!validDay(dayKey)) return dayKey;
  const ms = beijingDayStartMs(dayKey);
  const [year, month, day] = dayKey.split('-');
  const weekday = ms === null ? '' : weekdayFmt.format(ms);
  return `${year}年${Number(month)}月${Number(day)}日${weekday ? ' · ' + weekday : ''}`;
}

/**
 * 解析显式传入的日期/时间字符串（ISO 时刻、YYYY-MM-DD、YYYY-MM、YYYY-MM-DD..YYYY-MM-DD）。
 * 绝不把仅含日期的字符串伪造成 00:00 精确时刻。
 */
export function parseExplicitTime(raw) {
  if (raw == null || raw === '') {
    return { occurredAt: null, occurredMs: null, precision: 'unknown', dayKey: 'unknown', timeLabel: '时间待确定' };
  }
  if (typeof raw === 'number' && isSafeMs(raw)) {
    const iso = toBeijingIso(raw);
    const dayKey = iso.slice(0, 10);
    return {
      occurredAt: iso,
      occurredMs: raw,
      precision: 'instant',
      dayKey,
      timeLabel: iso.slice(11, 16),
    };
  }
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) {
    return { occurredAt: null, occurredMs: null, precision: 'unknown', dayKey: 'unknown', timeLabel: '时间待确定' };
  }
  if (/^\d{10,13}$/u.test(text)) {
    const num = Number(text);
    const ms = text.length === 10 ? num * 1000 : num;
    return isSafeMs(ms) ? parseExplicitTime(ms) : null;
  }
  if (ISO_DAY_RE.test(text)) {
    if (!validDay(text)) return null;
    return {
      occurredAt: text,
      occurredMs: beijingDayStartMs(text),
      precision: 'day',
      dayKey: text,
      timeLabel: '当天',
    };
  }
  if (ISO_MONTH_RE.test(text)) {
    const [year, month] = text.split('-');
    return {
      occurredAt: text,
      occurredMs: beijingMonthStartMs(text),
      precision: 'month',
      dayKey: text,
      timeLabel: `${year}年${Number(month)}月`,
    };
  }
  const rangeMatch = ISO_RANGE_RE.exec(text);
  if (rangeMatch) {
    const [, start, end] = rangeMatch;
    if (!validDay(start) || !validDay(end) || start > end) return null;
    return {
      occurredAt: `${start}..${end}`,
      occurredMs: beijingDayStartMs(start),
      precision: 'range',
      dayKey: start,
      timeLabel: `${start} ~ ${end}`,
    };
  }
  const ms = utcMs(text);
  if (ms !== null) {
    const iso = toBeijingIso(ms);
    return {
      occurredAt: iso,
      occurredMs: ms,
      precision: 'instant',
      dayKey: iso.slice(0, 10),
      timeLabel: iso.slice(11, 16),
    };
  }
  // Support `YYYY-MM-DD HH:mm` or `YYYY-MM-DDTHH:mm` in Beijing time
  const localMinute = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/u.exec(text);
  if (localMinute) {
    const [, day, hh, mm, ss = '00'] = localMinute;
    if (!validDay(day)) return null;
    const localMs = Date.parse(`${day}T${hh}:${mm}:${ss}+08:00`);
    if (!isSafeMs(localMs)) return null;
    const iso = toBeijingIso(localMs);
    return {
      occurredAt: iso,
      occurredMs: localMs,
      precision: 'instant',
      dayKey: day,
      timeLabel: `${hh}:${mm}`,
    };
  }
  return null;
}

/** 从文件路径中恢复明确日期（如 2026-12-03 或 20261203）；无匹配返回 null。 */
export function extractPathDate(pathText) {
  if (typeof pathText !== 'string' || !pathText) return null;
  const dash = PATH_DATE_RE.exec(pathText);
  if (dash) {
    const day = `${dash[1]}-${dash[2]}-${dash[3]}`;
    if (validDay(day)) return parseExplicitTime(day);
  }
  const compact = PATH_COMPACT_DATE_RE.exec(pathText);
  if (compact) {
    const day = `${compact[1]}-${compact[2]}-${compact[3]}`;
    if (validDay(day)) return parseExplicitTime(day);
  }
  return null;
}

/** 从文本前部（frontmatter / 标题 / 落款）恢复可靠日期；绝不猜年份或靠模糊语义编造。 */
export function extractTextDate(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const head = text.slice(0, 800);
  const fm = FRONTMATTER_DATE_RE.exec(head);
  if (fm) {
    const parsed = parseExplicitTime(fm[1].trim());
    if (parsed && parsed.precision !== 'unknown') return parsed;
    const cnInFm = TEXT_CN_DATE_RE.exec(fm[1]);
    if (cnInFm) {
      const day = `${cnInFm[1]}-${cnInFm[2].padStart(2, '0')}-${cnInFm[3].padStart(2, '0')}`;
      if (validDay(day)) return parseExplicitTime(day);
    }
  }
  const iso = TEXT_ISO_DATE_RE.exec(head);
  if (iso && validDay(iso[1])) return parseExplicitTime(iso[1]);
  const cn = TEXT_CN_DATE_RE.exec(head);
  if (cn) {
    const day = `${cn[1]}-${cn[2].padStart(2, '0')}-${cn[3].padStart(2, '0')}`;
    if (validDay(day)) return parseExplicitTime(day);
  }
  // Check letter signature in tail (last 300 chars) if head had no date
  if (text.length > 800) {
    const tail = text.slice(-300);
    const tailIso = TEXT_ISO_DATE_RE.exec(tail);
    if (tailIso && validDay(tailIso[1])) return parseExplicitTime(tailIso[1]);
    const tailCn = TEXT_CN_DATE_RE.exec(tail);
    if (tailCn) {
      const day = `${tailCn[1]}-${tailCn[2].padStart(2, '0')}-${tailCn[3].padStart(2, '0')}`;
      if (validDay(day)) return parseExplicitTime(day);
    }
  }
  return null;
}

/**
 * 确定性时间线事件排序：
 * - 已知日期永远按日桶排序；未知日期统一排在末尾（desc 与 asc 均稳定置于独立待确定区）。
 * - 同日内：精确时刻按毫秒排序，无精确时刻（day/range）稳定排在当日末尾（desc 时靠前或靠后保持一致），最后按 id 破平。
 */
export function compareTimelineEvents(a, b, sort = 'desc') {
  const aUnknown = a.precision === 'unknown' || a.dayKey === 'unknown';
  const bUnknown = b.precision === 'unknown' || b.dayKey === 'unknown';
  if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
  const dir = sort === 'asc' ? 1 : -1;
  if (aUnknown && bUnknown) {
    const recDiff = ((a.recordedMs ?? 0) - (b.recordedMs ?? 0)) * dir;
    return recDiff || a.id.localeCompare(b.id);
  }
  const aDay = a.dayKey.length === 7 ? `${a.dayKey}-00` : a.dayKey;
  const bDay = b.dayKey.length === 7 ? `${b.dayKey}-00` : b.dayKey;
  if (aDay !== bDay) return aDay.localeCompare(bDay) * dir;

  const aHasClock = a.precision === 'instant' && isSafeMs(a.occurredMs);
  const bHasClock = b.precision === 'instant' && isSafeMs(b.occurredMs);
  if (aHasClock !== bHasClock) {
    // Same day: instant events show their clock time first in desc, after day-level summaries in asc
    return aHasClock ? -dir : dir;
  }
  if (aHasClock && bHasClock && a.occurredMs !== b.occurredMs) {
    return (a.occurredMs - b.occurredMs) * dir;
  }
  const recDiff = ((a.recordedMs ?? 0) - (b.recordedMs ?? 0)) * dir;
  return recDiff || a.id.localeCompare(b.id);
}

export function yearMonthOf(dayKey) {
  if (!dayKey || dayKey === 'unknown') return 'unknown';
  return dayKey.slice(0, 7);
}
