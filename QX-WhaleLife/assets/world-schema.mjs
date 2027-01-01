/** 旧版 DSH World / Room 存档结构的纯只读解析与字段映射；不读写磁盘或调度任务，仅产出标准化的位置、日程与记录投影。 */
// Read-only projection of DSH World v0.8.10–0.8.11 / Room 0.1.0.
// Upstream provenance, MIT notice, and unsupported legacy formats: WORLD-IMPORT.md.
import {createHash} from 'node:crypto';

export const HOUR = 3_600_000;
export const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const label = (text, max = 120) => typeof text === 'string' && text.trim() && text.isWellFormed()
  && !/[\p{Cc}\p{Cf}]/u.test(text) && text.length <= max;
const names = {
  room: ['屋子中间', -1, -.6, 0], kitchen: ['厨房', -2.55, -.65, 0], table: ['餐桌', .6, -.3, 0],
  sofa: ['扶手椅', 1.62, -.66, 0], desk: ['书桌', 2.78, -.72, 0], mirror: ['传送镜前', 1.75, 1.25, 0],
  bed: ['床上', -.5, .45, .15], window: ['窗边', -1.35, .95, .15], garden: ['菜圃', -3, 3.6, -.3],
  blossom: ['樱花树下', -4.6, 3.3, -.3], line: ['晾衣绳', 5, 4.3, -.3], bench: ['长椅', -5.7, .6, -.3],
  lawn: ['前院', 1, -3.6, -.3], mailbox: ['信箱', 8.6, -.5, -.3], gate: ['院门口', 9.1, .6, -.3],
};
export const places = Object.freeze(Object.fromEntries(Object.entries(names).map(([k, [v]]) => [k, v])));
export const weatherTypes = Object.freeze(['sunny', 'cloudy', 'rain']);
const timePattern = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;
export function validDay(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(text))return false;
  const date = new Date(text+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text;
}
export function utcMs(text) {
  const match = typeof text === 'string' && text.length <= 29 && timePattern.exec(text);
  if (!match || !validDay(match[1]) || text.endsWith('-00:00'))return null;
  const ms = Date.parse(text);
  return Number.isSafeInteger(ms) && ms >= -62135596800000 && ms<253402272000000 ? ms : null;
}
// Use the same IANA zone as the owner UI, not TZ of the Node process (including historical offsets).
const china = new Intl.DateTimeFormat('en-US', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
  timeZoneName: 'longOffset'});
export function beijing(ms) {
  const p = Object.fromEntries(china.formatToParts(ms).map(({type, value}) => [type, value]));
  return p.year.padStart(4, '0')+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute+':'+p.second+'.'+p.fractionalSecond+p.timeZoneName.slice(3);
}
export function atFields(at) {
  const ms = utcMs(at);
  return ms === null ? null : {at, utc: new Date(ms).toISOString(), beijing: beijing(ms)};
}
export function origin(asset, pointer = '') {
  return {id: asset.id, name: asset.name, hash: asset.hash, pointer};
}
const pathToken = key => key.replaceAll('~', '~0').replaceAll('/', '~1');
function unknown(obj, keys, path, issue) {
  for (const key of Object.keys(obj))if (!keys.includes(key)) {
    const token = label(key, 80) ? pathToken(key) : '[field]';
    issue('unmapped', path+'/'+token);
  }
}

function yard(raw, issue) {
  if (!object(raw) || Object.keys(raw).length>256)return null;
  const changes = {};
  let items = 0;
  for (const key of Object.keys(raw).sort()) {
    const chunk = raw[key];
    if (!/^-?\d{1,8},-?\d{1,8}$/.test(key) || !object(chunk)
       || !Array.isArray(chunk.added) || !Array.isArray(chunk.removed))return null;
    const prefix = '/changes/'+key;
    unknown(chunk, ['added', 'removed'], prefix, issue);
    items += chunk.added.length+chunk.removed.length;
    if (items>4096 || !chunk.removed.every(id => label(id)))return null;
    const added = [];
    for (const [i, thing] of chunk.added.entries()) {
      if (!object(thing) || !label(thing.id) || !label(thing.kind, 40) || Object.hasOwn(Object.prototype, thing.kind)
         || typeof thing.variant === 'string' && Object.hasOwn(Object.prototype, thing.variant)
         || !Array.isArray(thing.at) || thing.at.length<2 || thing.at.length>3 || !thing.at.every(Number.isFinite)
         || (thing.rot !== undefined && !Number.isFinite(thing.rot))
         || (thing.scale !== undefined && (!Number.isFinite(thing.scale) || thing.scale <= 0 || thing.scale>100))
         || (thing.variant !== undefined && !label(thing.variant, 40)))return null;
      const keys = ['id', 'kind', 'at', 'rot', 'scale', 'variant'];
      unknown(thing, keys, prefix+'/added/'+i, issue);
      added.push(Object.fromEntries(keys.filter(k => Object.hasOwn(thing, k)).map(k => [k, thing[k]])));
    }
    changes[key] = {added, removed: chunk.removed};
  }
  return changes;
}

// Never invent a cottage, patch missing times or execute data from a foreign version.
export function parseCottage(value, issue) {
  const bad = (path, code = 'invalid-cottage') => {issue(code, path); return null;};
  if (!object(value))return bad('');
  unknown(value, ['seed', 'generator', 'at', 'since', 'pot', 'laundry', 'crop', 'weather', 'changes'], '', issue);
  if (value.generator !== 1)return bad('/generator', 'unsupported-generator');
  if (!Number.isSafeInteger(value.seed))return bad('/seed');
  if (typeof value.at !== 'string' || !Object.hasOwn(places, value.at))return bad('/at');
  if (utcMs(value.since) === null)return bad('/since', 'invalid-time');
  const changes = yard(value.changes, issue);
  if (!changes)return bad('/changes');
  const {seed, generator, at, since, pot, laundry, crop, weather} = value;
  const out = {seed, generator, at, since, changes, pot: null, laundry: null, crop: null, weather: {kind: 'sunny', since: null}};
  if (pot != null) {
    if (!object(pot) || !label(pot.dish) || utcMs(pot.readyAt) === null)return bad('/pot');
    unknown(pot, ['dish', 'readyAt'], '/pot', issue);
    out.pot = {dish: pot.dish, readyAt: pot.readyAt};
  }
  if (laundry != null) {
    if (!object(laundry) || (laundry.dryAt !== undefined && utcMs(laundry.dryAt) === null))return bad('/laundry');
    unknown(laundry, ['dryAt'], '/laundry', issue);
    out.laundry = {dryAt: laundry.dryAt ?? null};
  }
  if (weather != null) {
    if (!object(weather) || !weatherTypes.includes(weather.kind) || utcMs(weather.since) === null)return bad('/weather');
    unknown(weather, ['kind', 'since'], '/weather', issue);
    out.weather = {kind: weather.kind, since: weather.since};
  }
  if (crop != null) {
    if (!object(crop) || !label(crop.name) || !Number.isFinite(crop.growth) || crop.growth<0 || crop.growth>48)return bad('/crop');
    unknown(crop, ['name', 'sownAt', 'wateredUntil', 'countedAt', 'growth'], '/crop', issue);
    for (const key of ['sownAt', 'wateredUntil', 'countedAt'])if (utcMs(crop[key]) === null)return bad('/crop/'+key, 'invalid-time');
    if (utcMs(crop.countedAt)<utcMs(crop.sownAt) || utcMs(crop.wateredUntil)<utcMs(crop.sownAt))return bad('/crop', 'inconsistent-crop-time');
    const {name, sownAt, wateredUntil, countedAt, growth} = crop;
    out.crop = {name, sownAt, wateredUntil, countedAt, growth};
  }
  return out;
}

// Only the visual parameters cross into Home. Names stay in the private World view.
const varieties = [
  ['tomato', '番茄', ['西红柿', '樱桃番茄', '圣女果'], 'vine', 0xe94c30, 1, 1],
  ['pepper', '辣椒', ['红辣椒', '小米椒'], 'vine', 0xe53322, .84, 2.8],
  ['green-pepper', '青椒', ['甜椒'], 'vine', 0x86b632, .85, 1.4],
  ['aubergine', '茄子', ['紫茄'], 'vine', 0x763d99, .94, 2.1],
  ['cucumber', '黄瓜', ['小黄瓜'], 'vine', 0x4a9b45, 1.1, 3.8],
  ['lettuce', '生菜', ['白菜', '小白菜', '青菜'], 'rosette', 0xa5ce58, .36, 1],
  ['carrot', '胡萝卜', ['红萝卜'], 'root', 0xf18427, .55, 1.8],
  ['radish', '樱桃萝卜', ['水萝卜'], 'root', 0xd9345b, .42, 1],
  ['strawberry', '草莓', [], 'berry', 0xe63847, .46, 1.2],
  ['sunflower', '向日葵', ['葵花'], 'flower', 0xffb822, 1.2, 1],
  ['herb', '香草', ['薄荷', '罗勒'], 'herb', 0x629b48, .69, 1],
];
export const cropOptions = Object.fromEntries(varieties.map(([id, name]) => [id, name]));

export function cropModel(style) {
  return typeof style === 'string' && /^glb:[a-f0-9]{64}$/.test(style) ? style.slice(4) : null;
}

function appearance(crop) {
  const model = cropModel(crop.style);
  if (model) return { ...appearance({ name: crop.name }), model };
  const variety = varieties.find(([id, name, aliases]) => crop.style
    ? crop.style === id : crop.name === name || aliases.includes(crop.name));
  if (!variety) return { form: 'herb', tone: 0x81ab55, height: .76, aspect: 1 };
  const [, , , form, tone, height, aspect] = variety;
  return { form, tone, height, aspect };
}

export function grownHours(state, now) {
  const crop = state.crop;
  const end = state.weather.kind === 'rain' ? now : Math.min(now, utcMs(crop.wateredUntil));
  return Math.min(48, crop.growth+Math.max(0, end-utcMs(crop.countedAt))/HOUR);
}
export function viewCottage(state, now) {
  const {at, since, crop, pot, laundry, weather} = state;
  const hour = Number(beijing(now).slice(11, 13));
  let light = 'dusk';
  if (hour < 5 || hour >= 20) light = 'night';
  else if (hour < 8) light = 'dawn';
  else if (hour < 17) light = 'day';
  const view = {...state, light, placeName: places[at], position: names[at].slice(1),
    sinceBeijing: beijing(utcMs(since)), durationMs: Math.max(0, now-utcMs(since)),
    clockBehind: now<Math.max(utcMs(since), utcMs(weather.since) ?? 0, utcMs(crop?.countedAt) ?? 0)};
  if (pot)view.pot = {...pot, ready: now >= utcMs(pot.readyAt), readyBeijing: beijing(utcMs(pot.readyAt))};
  if (laundry)view.laundry = {...laundry, dry: laundry.dryAt !== null && now >= utcMs(laundry.dryAt)};
  if (crop) {
    const growth = grownHours(state, now);
    const ageHours = Math.max(0, now-utcMs(crop.sownAt))/HOUR;
    view.crop = {...crop, appearance: appearance(crop), growth, ageHours, ageDays: ageHours/24, growthDays: growth/24,
      storedGrowth: crop.growth, storedCountedAt: crop.countedAt,
      countedAt: new Date(Math.max(now, utcMs(crop.countedAt))).toISOString(), sownBeijing: beijing(utcMs(crop.sownAt)),
      stage: growth >= 48 ? 'ripe' : growth >= 8 ? 'growing' : 'sprout',
      thirsty: growth<48 && weather.kind !== 'rain' && now>utcMs(crop.wateredUntil)};
  }
  return view;
}

// Decouple status descriptions from scheduler inputs: no job/options/session objects cross this boundary.
export function projectLife(value, asset, now, issue, worldId) {
  const plans = [], out = {plans, version: null, source: origin(asset)};
  if (!object(value) || value.version !== 1) {issue('unsupported-life', '/version'); return out;}
  out.version = 1;
  unknown(value, ['version', 'homeSessionId', 'alarm', 'roomSilence', 'greeting', 'review', 'spend', 'delivering',
    'lastFlashAt', 'partnerContact', 'unansweredPings', 'dayPlan', 'dayPlanPrompted'], '', issue);
  const noteText = note => typeof note === 'string' ? note.replace(/[\r\n\t]+/gu, ' ').trim() : null;
  const record = (type, data, path, labelText, details = {}) => {
    const time = object(data) ? atFields(data.at) : null;
    if (!time) {issue('invalid-plan', path); return;}
    const source = origin(asset, path);
    const id = digest(worldId, 'plan', path, data.at, labelText);
    plans.push({id, type, title: labelText, ...time, source, ...details,
      disposition: 'review-only', scheduled: false, overdue: !details.wakeDelivered && utcMs(data.at) <= now});
  };
  if (value.alarm !== undefined) {
    const a = value.alarm;
    const note = noteText(a?.note);
    if (!object(a) || !['plan', 'fallback'].includes(a.source) || note !== '' && !label(note, 1000) || utcMs(a.setAt) === null)issue('invalid-plan', '/alarm');
    else {
      unknown(a, ['source', 'at', 'setAt', 'note'], '/alarm', issue);
      record(a.source, a, '/alarm', note || (a.source === 'fallback' ? '旧屋默认晨间唤醒' : '旧屋未命名提醒'));
    }
  }
  if (value.dayPlan !== undefined) {
    const plan = value.dayPlan;
    const setAt = object(plan) ? atFields(plan.setAt) : null;
    if (!setAt || !validDay(plan.day) || !Array.isArray(plan.items) || !Array.isArray(plan.delivered))issue('invalid-plan', '/dayPlan');
    else {
      unknown(plan, ['day', 'setAt', 'items', 'delivered'], '/dayPlan', issue);
      const delivered = new Set(), seen = new Set();
      for (const [i, raw] of plan.delivered.entries()) {
        const at = utcMs(raw);
        if (at === null)issue('invalid-plan', '/dayPlan/delivered/'+i);
        else delivered.add(at);
      }
      out.dayPlan = {day: plan.day, setAt: setAt.at, source: origin(asset, '/dayPlan')};
      for (const [i, item] of plan.items.entries()) {
        const path = '/dayPlan/items/'+i, at = object(item) ? utcMs(item.at) : null, note = noteText(item?.note);
        if (at === null || seen.has(at) || !label(note, 1000)) {issue('invalid-plan', path); continue;}
        seen.add(at);
        unknown(item, ['at', 'note'], path, issue);
        // v0.8.11's delivered set proves a wake acknowledgement, not activity completion.
        record('daily', item, path, note, {day: plan.day, wakeDelivered: delivered.has(at)});
      }
    }
  }
  for (const [key, known] of Object.entries({
    roomSilence: ['at', 'setAt'], greeting: ['at', 'kind'], review: ['at', 'day'],
    delivering: ['messageId', 'sessionId', 'sentAt', 'what', 'scheduledAt', 'source', 'flash', 'job', 'dayPrompt', 'dayItems', 'day'],
    spend: ['day', 'yuan', 'reminded', 'turns']
  }))if (object(value[key]))unknown(value[key], known, '/'+key, issue);
  if (value.roomSilence !== undefined)record('silence', value.roomSilence, '/roomSilence', '旧屋静默检查');
  if (value.review !== undefined) {
    if (validDay(value.review?.day))record('review', value.review, '/review', '复盘 '+value.review.day);
    else issue('invalid-plan', '/review/day');
  }
  if (value.greeting !== undefined) {
    const kind = value.greeting?.kind;
    if (['arrival', 'return'].includes(kind))record(kind, value.greeting, '/greeting', kind === 'arrival' ? '首次到家' : '旧屋重启');
    else issue('invalid-plan', '/greeting/kind');
  }
  if (value.delivering !== undefined) {
    const pending = value.delivering;
    issue('delivery-uncertain', '/delivering');
    if (object(pending)) {
      if (object(pending.job))unknown(pending.job, ['alarm', 'review', 'greeting', 'silence', 'dayPlan'], '/delivering/job', issue);
      const title = noteText((pending.job?.alarm ?? pending.job?.dayPlan)?.note);
      record('uncertain', {at: pending.scheduledAt}, '/delivering', label(title, 1000) ? title : '旧屋投递中，结果未知');
    }
  }
  if (Array.isArray(value.spend?.turns)) {
    for (const [n, turn] of value.spend.turns.entries()) {
      if (!object(turn))issue('invalid-turn', '/spend/turns/'+n);
      else unknown(turn, ['at', 'trigger', 'steps', 'yuan', 'hit', 'miss', 'out', 'tools', 'ended'], '/spend/turns/'+n, issue);
    }
    out.unfinishedTurns = value.spend.turns.filter(t => t?.ended === false && utcMs(t.at) !== null)
      .slice(-25).map(t => ({...atFields(t.at), disposition: 'review-only', scheduled: false}));
  }
  return out;
}

export function projectSettings(value, asset, issue) {
  if (!object(value)) {issue('invalid-settings', ''); return null;}
  // No imported system prompt, destination, runtime permission, or on/off bit becomes operative.
  const result = {source: origin(asset), applied: false};
  for (const [key, v] of Object.entries(value)) {
    if (['wakeTime', 'reviewTime'].includes(key) && typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))result[key] = v;
    else if (['dailyBudget', 'coldHours', 'memoryTurns', 'selfMaxChars', 'wikiCatalogMaxChars'].includes(key) && Number.isFinite(v) && v >= 0)result[key] = v;
    else if (['running', 'started', 'cottageEnabled'].includes(key) && typeof v === 'boolean')result[key] = v;
    else if (key === 'resumeAt' && Number.isSafeInteger(v) && v >= 0 && v<253402214400000)result.resumeAt = atFields(new Date(v).toISOString());
    else issue('inactive-setting', '/'+(label(key, 80) ? pathToken(key) : '[field]'));
  }
  return result;
}

const wakeTypes = ['plan', 'fallback', 'first', 'return', 'review', 'silence'];
export function projectRecord(value, type, asset, line, worldId, issue) {
  const pointer = 'line:'+line;
  const invalid = () => {issue('invalid-'+type, pointer); return null;};
  if (!object(value))return invalid();
  const source = origin(asset, pointer);
  if (type === 'wake') {
    const time = atFields(value.deliveredAt);
    if (!time || !wakeTypes.includes(value.source) || utcMs(value.scheduledAt) === null ||
      !Number.isFinite(value.lateMs) || value.lateMs<0)return invalid();
    unknown(value, ['deliveredAt', 'scheduledAt', 'source', 'lateMs'], pointer, issue);
    return {id: digest(worldId, type, time.utc, value.scheduledAt, value.source), type, ...time, source,
      title: '旧屋唤醒记录', scheduledAt: value.scheduledAt, trigger: value.source, lateMs: value.lateMs,
      disposition: 'history-only', status: 'delivered'};
  }
  const time = atFields(value.time);
  if (!time || !label(value.tool, 120) || typeof value.summary !== 'string' || value.summary.length>16_384 ||
    typeof value.outside !== 'boolean' || (value.status !== undefined && !['ok', 'error'].includes(value.status)))return invalid();
  unknown(value, ['time', 'sessionId', 'callId', 'tool', 'summary', 'outside', 'gapBefore', 'status'], pointer, issue);
  // An absent status in an earlier activity log is not evidence of completion.
  const title = Array.from(value.summary.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim()).slice(0, 256).join('') || value.tool;
  return {id: digest(worldId, type, time.utc, value.tool, typeof value.callId === 'string' ? value.callId : '', value.summary, value.outside, value.status ?? 'unknown', value.gapBefore === true), type, ...time,
    source, title, tool: value.tool, outside: value.outside, gapBefore: value.gapBefore === true,
    status: value.status ?? 'unknown', disposition: 'history-only'};
}
