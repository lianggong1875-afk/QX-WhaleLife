/** 私人信匣提及检测、当轮访问拒绝门禁与按页读取逻辑；禁止自动预读信件正文，仅在模型按需调工具且未遭显式拒绝时分页放行。 */
// Daily letter metadata detection, turn-access gating, and paged reading.
// No automatic body pre-reading. The read tool honors the current turn and any explicit session hold.
import { PRIVATE_SECRET_RE as secrets } from './format.mjs';

// 单字“信”要在书信称谓中，不能拿别的词中间的一两个字当作提及信匣。
const letterSource = /(?:私人信[匣箱]|信匣|信件|书信|旧信|(?:把|将)信(?=念给|读给|翻开|打开|发给|传给)|(?:^|[^\p{L}\p{N}])信[里中]|(?:来|封|给(?:你|我|自己)(?:(?:留|寄|写)(?:下|了|过|的)*|的)|我写的|我的|你留的|你写的|(?:读|看|拆开?|打开)(?:一下)?)信(?=$|[^\p{L}\p{N}]|[里中上的了呢吗吧呀啊给我你还都能请再先要写说讲读看有是]|打开|正文|原文|内容|标题|数量))/u;
export const quotePattern = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`\n]*`/gu;
const clauseSplit = /([，,。；;！!？?\n]+|但是?|不过|可是|而非|而不是)/u;

// Strip leading meta-modifiers ("别忘了…", "不用再问我…") before testing whether the
// remainder actually negates a read/recall action. This cleanly separates reminders
// ("别忘了看信" -> "看信") from compound refusals ("别忘了今天别读第一封信" -> "今天别读第一封信",
// "不用问我也别读信" -> "也别读信") without maintaining separate clause whitelists.
const metaLead = /^(?:(?:请|你|千星|记得|注意)[，, ]*)*(?:(?:别|不要|切勿)(?:忘了|忘记|漏了?|错过)|(?:不用|不必|不需要|无需|别)(?:再)?(?:问(?:我)?|征求(?:我)?|请示(?:我)?|等(?:我)?|经过我|等我(?:说|同意|批准|点头)|我(?:说|提|提醒|点名|批准|同意)))(?:了|吗|呢|呀|啊|也|就|都|便|还|可以(?!不)|能(?!不)|会(?!不)|应该|直接|自己)*/u;
export const reportedClause = /^(?:(?:他|她|别人|有人|朋友|对方|刚才有人)(?:跟我|对我|跟你)?(?:说|问|讲|提到)|(?:如果|假如|假设)(?:我|你|有人)?(?:说|问))/u;
// Explicit double-negation of a refusal ("不是不让你读", "并非不能看", "没有不让读") is not a refusal.
export const doubleNegClause = /(?:不是|并非|没(?:有)?说|并没有|没有|并非不)(?:不让|不要|不许|不能|禁止|拦着)/u;
export function stripMetaPrefix(clause) {
  let cur = clause.trim(), next;
  while ((next = cur.replace(metaLead, '').trim()) !== cur)cur = next;
  return cur;
}

// Structural negation: prohibitive negators allow a short intervening adverbial
// phrase before the reading verb (so modifiers like "偷偷/擅自/私自/背着我" work
// without an ever-growing adverb whitelist), while bare "不" stays tightly bound.
const readVerb = /(?:重试|试试|念|看见|看到|读|查|翻|看|碰|打开|拆开|展开|发给|传给|交给|(?:发送|发|传|交|提供)(?:给|到)(?:模型|供应商|对话|上下文))/u;
// Note: exclude polar-question fragments ("能不能"/"可不可以"/"要不要"/"想不想") inside the intervening span.
const directNeg = new RegExp(
  '(?:(?:(?<!要|需)不要|(?<!用)不用|不必|(?<!需)不需要|(?<!想)不想|别再|别|不许|禁止|不准|请勿|无需|暂缓|没(?:有)?让|没叫|先不)(?:(?!(?:能不|可不|要不|想不|会不|问我))[^，,。；;！!？?\\n]){0,14}'
  +'|(?<![要需能可会该用是])不(?:让?你(?:自己)?)?(?:再|重新|继续|接着|去|来|帮我|给我|先|(?<!能)能|(?<!可)可|许|准|得|该)?(?:(?:把|将)[^，,。；;！!？?\\n]{0,20})?)'
  +readVerb.source, 'u'
);
const deferredTime = /(?:以后再说|等(?:一)?会儿?再|等一下再|稍后再|下次再|晚点再|改天再|明天再)(?:读|看|翻|打开|拆|念|查|说|提)?/u;
const letterAction = /(?:打开|拆开|拆信|读(?!过(?!去))|念|翻开|翻阅|查阅|查看|看一?看|看一[下遍]|看(?=那|这|第|两|二|信)|朗读|回看|看看)/u;
const scopedLetterNeg = /第\s*(?:[一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封/u;
const inventoryClause = /(?:读|念|看|查)(?:第.{1,5}封信?)?的?(?:标题|目录)$|(?:只|仅|光)(?:告诉|说|报|确认|问|看|要|听|查).{0,10}(?:几封|多少封?|数量|封数|有无|有没有|是否|标题|目录)|(?:只|就)(?:要|看|问|听)?(?:标题|目录)|有几封就告诉我几封|(?:只是?|就)(?:问|想确认|确认).{0,8}(?:有没有|在不在|有多少|有几封|存不存在)/u;
const countQuestion = /(?:信匣|私人信[匣箱]|信件|书信|信里).{0,8}(?:有)?(?:几封|多少封?|封数|数量|有没有)|(?:^|[^\p{L}\p{N}])(?:有几封信|多少封信|几封信)/u;
const letterNoun = /(?:信匣|信件|书信|旧信|来信|那封|这封)|(?<![短微电])信(?!息|号|用)/u;
const bareBodyRefusal = /^(?:今天|现在|这会儿|这轮|暂时|先|也|就|都|请|你|千万)*(?:不要|不用|不必|不需要|不想|别再|别|不许|禁止|不准|请勿|无需|暂缓|先不)(?:让?你)?(?:再|去|先)?(?:(?:把|将)?(?:它|它们|正文|原文|内容|里面))?(?:打开|拆开|拆|读|翻开|翻阅|看|念|展开)(?:一下|看看|了|吧)?$/u;

export function isScopedLetterNegation(body) {
  return scopedLetterNeg.test(body) && directNeg.test(body);
}

function clauseRefusesLetter(clause) {
  if (reportedClause.test(clause))return false;
  const body = stripMetaPrefix(clause);
  if (!body || doubleNegClause.test(body))return false;
  if (directNeg.test(body) || deferredTime.test(body))return true;
  const when = body.search(/以后|回头|下次|稍后|晚点|等会|等一下|[明后改]天/u);
  return when >= 0 && when<body.search(letterAction);
}

export function parseOrdinal(s) {
  if (typeof s === 'number')return Number.isSafeInteger(s) && s>0 ? s : -1;
  if (typeof s !== 'string')return -1;
  const raw = s.normalize('NFKC').trim();
  if (/^[1-9]\d*$/u.test(raw))return Number(raw);
  const digit = v => '零一二三四五六七八九十'.indexOf(v);
  if (raw.length === 1)return digit(raw);
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(raw);
  if (!tens) return -1;
  const [, left, right] = tens;
  return (left ? digit(left) : 1) * 10 + (right ? digit(right) : 0);
}
const ordinal = parseOrdinal;

// Lightweight check for whether an owner utterance mentions the private letter shelf
// so automatic context can expose metadata/inventory only (never letter bodies).
export function mentionsLetters(query) {
  if (typeof query !== 'string')return false;
  const raw = query.normalize('NFKC').trim();
  if (!raw || reportedClause.test(raw) || /如果.{0,12}(?:说|问)|假设|(?:这|那)是.{0,8}(?:例句|例子)/u.test(raw))return false;
  const stripped = raw.replace(quotePattern, ' ');
  if (/(?:写[一二两三四五六七八九十\d]*封信|别人的信)/u.test(stripped) && !/(?:信匣|私人信)/u.test(stripped))return false;
  return letterSource.test(stripped) ||
    /(?:给未来的我|(?:以前|过去|曾经)的你?给(?:现在|以后)的?我?留下(?:来)?的?|留给未来的我)/u.test(stripped) ||
    /第\s*(?:[一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封(?!装|面|信号|信息)/u.test(stripped);
}

// 分页与跟进至多稍后读到这次已经指定并核对的同一份原件。
function selectedLetter(number, readLetter, pin) {
  let item;
  try {item = readLetter(number, pin);}
  catch (error) {if (error?.code !== 'stale-letter')throw error;}
  if (!item?.body || secrets.test(item.body) || pin?.id && (item.id !== pin.id || item.rev !== pin.rev))return null;
  return item;
}

// Per-turn explicit letter restrictions: blanket refusal, inventory/title-only scope,
// exclusive allowlist ("只读第一封信"), or per-ordinal block ("别读第一封信").
// Ordinary chat and non-refusal mentions leave autonomous tool reading open.
const holdLead = /^(?:(?:以后|今后|请|你|千星)\s*)*(?:不要再|别再)(?:帮我)?/u;
const reopenLead = /^(?:现在)?(?:我允许你|允许你|你可以|可以|请你?)(?:重新|再|继续)?(?:帮我)?/u;

function standingLetterChanges(text) {
  const command = text.trim().replace(/[。!]+$/u, '').trim();
  const refusal = holdLead.exec(command);
  const lead = refusal ?? reopenLead.exec(command);
  const request = command.slice(lead?.[0].length ?? 0);
  const verb = letterAction.exec(request);
  if (verb?.index !== 0) return [];
  const target = request.slice(verb[0].length).trim().replace(/了$/u, '').replace(/^一下/u, '');
  const letter = parseLetterRef(target);
  if (letter && /^第[^封]+封信?$/u.test(target)) return [{ block: !!refusal, ordinals: [letter.number] }];
  if (lead && /^(?:我的|你的|自己的)?(?:信件?|旧信|书信|(?:私人)?信[匣箱])$/u.test(target)) return [{ block: !!refusal, ordinals: null }];
  return [];
}

export function letterTurnAccess(text) {
  if (typeof text !== 'string' || !text.trim())return {read: true, allowed: null, blocked: new Set(), stop: false, inventoryOnly: false, changes: []};
  const normalized = text.normalize('NFKC');
  const changes = standingLetterChanges(normalized);
  const stripped = normalized.replace(quotePattern, ' ');
  const blocked = new Set();
  let allowed = null, stop = false, inventoryOnly = false, exclusive = false, hasRefusal = false, asksInventory = false, modelRefusal = false;
  const clauses = stripped.split(clauseSplit).filter((_, i) => i % 2 === 0).map(clause => clause.trim());
  const mentionsLetterContext = clauses.some(c => !reportedClause.test(c) && (
    letterNoun.test(c) || scopedLetterNeg.test(c) || mentionsLetters(c)
  ));
  for (const clause of clauses) {
    if (reportedClause.test(clause))continue;
    const body = stripMetaPrefix(clause);
    if (!body)continue;
    const nums = new Set();
    for (const match of body.matchAll(/第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封(?!装|面|信号|信息)/gu)) {
      const n = ordinal(match[1]); if (n>0)nums.add(n);
    }
    if (/(?<!第)(?:那|这)?(?:两|二|2)\s*封(?!装|面|信号|信息)信?/u.test(body)) {nums.add(1); nums.add(2);}
    if (/(?:不要|别|不许|禁止|不准|不|没(?:有)?让|先不).{0,20}(?:发给?|传给?|交给?|提供给?).{0,6}(?:模型|对话|上下文)/u.test(body)) {
      stop = true; modelRefusal = true; continue;
    }
    if (inventoryClause.test(body) && !directNeg.test(body)) {
      inventoryOnly = true; continue;
    }
    if (!directNeg.test(body) && countQuestion.test(body)) {
      asksInventory = true;
    }
    if (clauseRefusesLetter(body) || /先放(?:一放|着|下)/u.test(body)) {
      hasRefusal = true;
      if (nums.size)for (const n of nums)blocked.add(n);
      else if (letterNoun.test(body) || (mentionsLetterContext && bareBodyRefusal.test(body)))stop = true;
      continue;
    }
    if (/(?:只|仅|光)(?:读|翻开|翻阅|打开|拆开|念|查阅|看)/u.test(body) && nums.size) {
      exclusive = true;
      allowed ??= new Set(); for (const n of nums)allowed.add(n);
      continue;
    }
    if (exclusive && nums.size && /(?:读|翻开|翻阅|打开|拆开|念|查阅|看(?!见|到?标题))/u.test(body)) {
      allowed ??= new Set(); for (const n of nums)allowed.add(n);
    }
  }
  if (stop && asksInventory && !modelRefusal && !allowed && !blocked.size) {
    inventoryOnly = true;
  }
  if (inventoryOnly && !allowed && !modelRefusal)return {read: false, allowed: null, blocked, stop: false, inventoryOnly: true, changes};
  if (stop)return {read: false, allowed: null, blocked, stop: true, inventoryOnly: false, changes};
  if (allowed) {
    for (const n of blocked)allowed.delete(n);
  }
  return {read: !(hasRefusal && !allowed && !blocked.size), allowed, blocked, stop: false, inventoryOnly: false, changes};
}

export function parseLetterRef(query) {
  if (typeof query !== 'string')return null;
  const clean = query.normalize('NFKC').trim();
  const match = clean.match(/^(?:请)?(?:读|读取|打开|查看|翻开|看)?(?:一下)?第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,3})\s*封信?(?:\s*第\s*([一二三四五六七八九十]{1,3}|[1-9]\d{0,2})\s*页)?[?。!！\s]*$/u);
  if (!match)return null;
  const number = parseOrdinal(match[1]);
  const page = match[2] ? parseOrdinal(match[2]) : 1;
  if (number<1 || number>9999 || page<1 || page>999)return null;
  return {number, page};
}

export function letterPage(query, pins, readLetter, selfRead = false, access = null, letterShelf) {
  const ref = parseLetterRef(query);
  return ref ? readLetterPage(ref, pins, readLetter, selfRead, access, letterShelf) : null;
}

export function holdsLetter(hold, id) {
  return !!hold && hold.all !== hold.exceptions.includes(id);
}

// 两个入口按同一份当轮序号表解释选择；持久暂停始终跟随原件 ID。
export function letterRestriction(access, id, ordinal) {
  if (!access) return null;
  if (access.stop) return ['owner-opt-out', '本轮不展开信件正文。主人明确拒绝了当轮读信。'];
  if (access.inventoryOnly) return ['owner-opt-out', '本轮只查看信匣目录，不展开信件正文。'];
  if (access.holdUnavailable) return ['unavailable', '本轮不展开这封信：读信设置暂时无法核对。'];
  if (access.ordinals && id) ordinal = access.ordinals.get(id);
  if (access.blocked?.has(ordinal) || (!ordinal && access.blocked?.size))
    return ['owner-opt-out', '本轮不展开这封信。主人明确拒绝了这一封。'];
  if (access.allowed && !access.allowed.has(ordinal)) return ['letter-not-selected', '本轮不展开这封信。'];
  if (holdsLetter(access.hold, id)) return ['owner-opt-out', '本轮不展开这封信：主人此前明确说过不要再读，需主人明确重新允许。'];
  return null;
}

export function readLetterPage({ number, page, id }, pins, readLetter, selfRead, access, letterShelf) {
  let 来源 = number ? '私人信匣 · 第' + number + '封信' : '私人信匣';
  const notRead = (status, 说明) => ({
    content: { 来源, 状态: '没有读取正文', 说明 },
    receipt: { status },
  });
  const selected = id && letterShelf?.().items?.find(row => row.id === id);
  if (id) {
    if (!selected || (number !== undefined && number !== selected.ordinal)) {
      return notRead('letter-unavailable', '这个信件标识与当前信匣不符，没有读取其他信件。');
    }
    number = selected.ordinal;
    来源 = '私人信匣 · 第' + number + '封信';
  }
  const previous = selected ? [...pins.values()].find(pin => pin.id === id) : pins.get(number);
  let pin = previous ?? selected;
  if (access?.ordinals || access?.hold?.all || access?.hold?.exceptions.length) {
    // Resolve once through metadata, and read that exact letter even if its ordinal changes.
    pin ??= letterShelf?.(number)?.ref;
    if (!pin) return notRead('letter-unavailable', '没有找到这一封信，未读取正文。');
  }
  const restriction = letterRestriction(access, pin?.id, number);
  if (restriction) return notRead(...restriction);
  if (!previous && !selfRead) return notRead('letter-not-selected', '本轮不展开这封信。');
  const item = selectedLetter(number, readLetter, pin);
  if (!item) return notRead('letter-unavailable', '这封信已变动或暂时无法读取。');
  if (!previous) pins.set(number, { id: item.id, rev: item.rev });
  const chars = [...item.body];
  const pages = Math.ceil(chars.length / 3000);
  const pageNumber = page === 'last' ? pages : page;
  if (pageNumber > pages) {
    return {
      content: { 来源, 状态: '页码超出范围', 总页数: pages, 说明: '没有这一页，信件仍在。' },
      receipt: { status: 'letter-page-not-found' },
    };
  }
  return {
    content: { 来源, 页码: pageNumber, 总页数: pages,
      信件原文: chars.slice((pageNumber - 1) * 3000, pageNumber * 3000).join('') },
    receipt: { letterPages: 1 },
  };
}

const documentKey = 'letter-reading-hold';

function reviseHold(saved, { block, ordinals }) {
  if (!ordinals) return { all: block, exceptions: [] };
  const exceptions = new Set(saved.exceptions);
  for (const id of ordinals) {
    if (block === saved.all) exceptions.delete(id);
    else exceptions.add(id);
  }
  return { all: saved.all, exceptions: [...exceptions].sort() };
}

/** Use the host's session document for explicit holds; a tool call never changes it. */
export function createLetterPolicy({ memory, letterShelf, warn }) {
  const pending = new Map();
  const unsaved = new Map();
  async function load(session) {
    const document = await memory.readDocument(session, documentKey);
    const { data } = document;
    if (document.revision !== null && (!data || typeof data.all !== 'boolean' || !Array.isArray(data.exceptions) ||
        data.exceptions.some(id => typeof id !== 'string'))) throw Error('Invalid letter hold document');
    return document;
  }
  function record(session, changes) {
    // The next owner turn can save a refusal left pending by a transient write failure.
    if (!changes.length && !unsaved.has(session)) return;
    changes = changes.map(({ block, ordinals }) => ({
      block, ordinals: ordinals?.map(n => letterShelf?.(n)?.ref?.id).filter(Boolean) ?? null,
    }));
    const update = async () => {
      const edits = [...(unsaved.get(session) ?? []), ...changes];
      try {
        const { binding } = await memory.localFacts(session, { scopeOnly: true });
        if (binding == null) return;
        const { revision, data } = await load(session);
        const before = data ?? { all: false, exceptions: [] };
        const after = edits.reduce(reviseHold, before);
        if (JSON.stringify(after) !== JSON.stringify(before)) {
          await memory.saveDocument(session, { key: documentKey, revision, data: after });
        }
        unsaved.delete(session);
      } catch {
        const holds = edits.filter(change => change.block);
        if (holds.length) unsaved.set(session, holds);
        warn('本次信匣读信设置未能保存。');
      }
    };
    const write = Promise.resolve(pending.get(session)).then(update).finally(() => {
      if (pending.get(session) === write) pending.delete(session);
    });
    pending.set(session, write);
  }
  async function access(session, current = letterTurnAccess('')) {
    try {
      await pending.get(session);
      const { data } = await load(session);
      const hold = (unsaved.get(session) ?? []).reduce(reviseHold, data ?? { all: false, exceptions: [] });
      const ordinals = (current.allowed || current.blocked?.size) && letterShelf
        ? new Map(letterShelf().items.map(row => [row.id, row.ordinal])) : undefined;
      return { ...current, hold, ordinals };
    } catch {
      return { ...current, holdUnavailable: true };
    }
  }
  return { record, access };
}
