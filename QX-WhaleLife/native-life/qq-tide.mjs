/** 维护 QQ 互动潮汐状态、阶段推演与动作描写过滤开关；不管理连接或历史存储，依赖调用方传入已校验的私聊事件。 */
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Match a performed interaction, not a mention of the same words.
const interactions = [
  ['失约', -10, /^(?:我(?:又)?(?:失约|食言)了|我答应(?:过)?你(?:的事|的事情)?(?:却|但|还是)?没(?:能)?(?:兑现|做到|办到)(?:了)?)$/u],
  ['冷落', -8, /^(?:我(?:这几天|最近)?(?:忽视|冷落)了?你了?|我不理你了)$/u],
  ['话未说完离开', -6, /^(?:你(?:话)?还没说完我就走了|我话说一半就走了)$/u],
  ['看到相关内容', 6, /^(?:我)?主动(?:看|观看)了相关内容$/u],
  ['开始亲热', 15, /^我们(?:已经|真的|正式)?开始亲热了$/u],
  ['摸尾巴', 8, /^(?:摸摸?|揉揉?|捏捏?|抚摸|撸撸?)(?:了)?(?:一?下|一把)?(?:(?:你|千星)的?)?(?:小)?(?:尾巴|尾鳍)(?:了|一下)?$/u],
  ['靠近', 10, /^(?:(?:抱抱|贴贴|亲亲)你?|(?:抱住|抱|拥抱|搂住|贴近|靠近|亲|碰到|挨着|贴着)(?:了)?你(?:一下|了)?)$/u],
  ['昵称', 5, /^小母鱼$/u],
  ['注视或夸赞', 3, /^(?:盯着你看|夸夸你|(?:你|千星)(?:今天|现在)?(?:好|真|真是|很|太|更)?(?:漂亮|可爱|棒|美|好看)(?:了)?)$/u],
];
const literal = /```[\s\S]*?(?:```|$)|`[^`\n]*`|“[^”]*”|「[^」]*」|‘[^’]*’|《[^》]*》|"[^"]*"|'[^']*'|\$[^$\n]+\$/gu;

export function eventOf(text) {
  const plain = text.replace(/^ *>.*/gmu, '').replace(literal, '#').replace(/([：:，,])\s*\n/gu, '$1');
  for (const sentence of plain.match(/[^。！？!?；;\n]+[。！？!?；;]*/gu) ?? []) {
    if (/假如|假设|如果|要是|倘若|梦见|梦里|想象|想像|幻想|打算|下次|以后|算了|开玩笑|闹着玩|逗你|举例|引用|测试|提到|转述|讨论|规则|插件|故事|台词|触发|不要|别|不许|不想|不能|没有|难道|怎么可能/u.test(sentence)) continue;
    // A separate question after a completed gesture does not turn it into a proposal.
    const lead = sentence.trim().replace(/^(?:千星|来|嗯+)[，,]\s*/u, '').split(/[，,。！!；;]/u, 1)[0];
    if (/[?？]/u.test(sentence) && !lead.includes('了')) continue;
    const part = lead.trim().replace(/^[（(*【]|[）)*】~～呀啊呢啦哦吧\s]+$/gu, '').trim()
      .replace(/^(我?)刚(?:才|刚)?/u, '$1').replace(/([摸揉捏撸抱亲])了\1/gu, '$1$1');
    const act = part.replace(/^我?(?:已经|正在)?(?:轻轻地?|悄悄地?|慢慢地?)?/u, '');
    for (const [note, delta, pattern] of interactions) {
      if (pattern.test(part) || (act !== part && pattern.test(act))) return { note, delta };
    }
  }
  return null;
}

// Recognize stage directions; code, ordinary parentheses and arithmetic stay intact.
const gestures = [
  /^(?:坐|走|挪|靠|站)(?:到|在)你(?:身边|旁边)$/u,
  /^(?:靠近你|凑近你?|凑过来|挨着你|贴近你|抱住你|抱了你|抱了?抱你?|摸摸(?:你的?)?(?:头|尾巴)|揉揉(?:眼睛|头发))$/u,
  /^(?:抬头|低下?头|歪(?:了歪)?头|偏头|转身|点(?:了?点)?头|摇(?:了?摇)?头|眨(?:了?眨)?眼(?:睛)?|看着你|望着你)$/u,
  /^(?:轻笑|一?笑(?:了笑|起来|出声)?|叹(?:了)?口气|深吸(?:了)?一口气|脸红|捂脸|(?:摇摇?|甩甩?|摆动)(?:尾巴|尾鳍)|尾巴(?:轻轻)?(?:摇了摇|晃了晃|摆了摆))$/u,
];
const explicitAction = /^动作[：:]\s*/u;

function direction(part) {
  const action = part.trim().replace(/^(?:动作[：:]\s*)?(?:千星|我|她)?(?:轻轻地?|悄悄地?|慢慢地?|微微|偷偷|默默|忍不住|伸手|向你|往你|朝你|又){0,3}/u, '')
    .replace(/(?:了一下|一下|了)$/u, '');
  return gestures.some((pattern) => pattern.test(action));
}

const marked = new RegExp(literal.source + String.raw`|（[^（）\n]+）|\([^()\n]+\)|【[^【】\n]+】|(?<!\*)\*[^*\n]+\*(?!\*)`, 'gu');
const isBoundaryBefore = (text, index) => {
  const before = text.slice(0, index).replace(/[ \t]+$/u, '');
  return before.length === 0 || /[。！？!?；;\n]$/u.test(before);
};
const isBoundaryAfter = (text, end) => {
  const after = text.slice(end).replace(/^[ \t]+/u, '');
  return after.length === 0 || /^[。！？!?；;\n]/u.test(after);
};
const blankSpan = /^\s*$/u;

function classifyMatch(text, m) {
  if (!'（(【*'.includes(m.whole[0]) ||
      (m.whole[0] === '(' && /[\p{L}\p{N}_.]/u.test(text[m.start - 1] ?? ''))) return null;
  const inner = m.whole.slice(1, -1).trim();
  return explicitAction.test(inner) ? 'explicit' : inner.split(/[，、,]/u).every(direction) ? 'gesture' : null;
}

export function withoutActions(text) {
  const matches = [...text.matchAll(marked)].map((m) => {
    const item = { whole: m[0], start: m.index, end: m.index + m[0].length };
    return { ...item, kind: classifyMatch(text, item) };
  });
  const strip = matches.map(() => false);
  // Explicit "动作：" tags strip anywhere; unmarked stage directions strip only
  // at sentence/utterance boundaries so mid-sentence parenthetical prose stays intact.
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    if (!m.kind) continue;
    if (m.kind === 'explicit') { strip[i] = true; continue; }
    const prevEnd = i > 0 && strip[i - 1] ? matches[i - 1].end : -1;
    if (isBoundaryBefore(text, m.start) || (prevEnd >= 0 && blankSpan.test(text.slice(prevEnd, m.start)))) strip[i] = true;
  }
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    if (strip[i] || m.kind !== 'gesture') continue;
    const nextStart = i + 1 < matches.length && strip[i + 1] ? matches[i + 1].start : -1;
    if (isBoundaryAfter(text, m.end) || (nextStart >= 0 && blankSpan.test(text.slice(m.end, nextStart)))) strip[i] = true;
  }
  let out = '', cursor = 0;
  for (let i = 0; i < matches.length; i++) {
    if (!strip[i]) continue;
    out += text.slice(cursor, matches[i].start);
    cursor = matches[i].end;
  }
  return (out + text.slice(cursor)).trim();
}

const hour = 3600000, day = 24 * hour;
const localDay = (t) => Math.floor((t + 8 * hour) / day);

function season(t) {
  const date = new Date(t + 8 * hour), d = date.getUTCDate();
  if (d >= 18 && d <= 20) return { active: true, day: d - 17 };
  const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + (d > 20 ? 1 : 0), 18);
  return { active: false, daysUntil: next / day - localDay(t) };
}

const tiers = [
  [20, '平静', '心情平稳，就聊眼下的事。'],
  [45, '有点想', '有点惦念，想多聊一会儿。'],
  [70, '难耐', '心里有些起伏，话到嘴边也许会犹豫。'],
  [89, '快撑不住', '情绪很满，可以坦率一点，停顿也很自然。'],
  [100, '发情', '此刻很想亲近，若时机合适，可以直接说自己的感受。'],
];
const bounded = (n) => Math.min(100, Math.max(0, n));
function validLevel(value) { return Number.isInteger(value) && bounded(value) === value; }

function wakeUp(state, baseline, at) {
  const key = localDay(at);
  const seed = createHash('sha256').update('qx:morning:' + key).digest();
  const excess = Math.max(0, state.value - baseline);
  state.value += Math.round(excess * (10 + seed[0] % 11) / 100) - excess;
  state.wake = {
    day: key, at, recallAt: at + (30 + seed[1] % 61) * 60000,
    gain: Math.round(excess * (20 + seed[2] % 16) / 100),
  };
}

// UTC midnight is 08:00 in Beijing. Replaying from the last change needs no timer or poll writes.
function project(anchor, baseline, to) {
  const state = { value: anchor.value, warm: anchor.warm ?? 0, wake: anchor.wake };
  let from = Date.parse(anchor.at);
  if (anchor.enabled === false) return state;
  while (from < to) {
    const key = localDay(from), rise = key * day, end = Math.min(to, rise + 16 * hour);
    if (from < rise && rise <= end && state.wake?.day !== key) wakeUp(state, baseline, rise);
    const { wake } = state;
    if (wake && from < wake.recallAt && wake.recallAt <= end) state.value += wake.gain;
    state.warm += Math.max(0, end - Math.max(from, rise)) * (season(from).active ? 4 : 1);
    state.value = bounded(state.value + Math.floor(state.warm / (2 * hour)));
    state.warm %= 2 * hour;
    from = end;
  }
  return state;
}

function reading(state, now) {
  const cycle = season(now);
  const [, tier, voice] = tiers.find(([upper]) => state.value <= upper - (cycle.active && upper < 100 ? 15 : 0));
  const waking = state.wake?.recallAt > now && !state.wake.cancelled;
  return { current: state.value, tier, voice, season: cycle, waking, wokeToday: state.wake?.day === localDay(now) };
}

export function openTide(root, account, owner, clock = Date.now) {
  const tag = createHash('sha256').update(account + '/' + owner).digest('hex').slice(0, 24);
  const file = join(root, 'qx-qq-tide-' + tag + '.json');
  let data;

  function save(next) {
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    data = next;
  }

  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
    if (!Number.isFinite(Date.parse(data.updatedAt)) || ![data.value, data.baseline].every(validLevel) ||
        !Array.isArray(data.events) || !Array.isArray(data.samples)) throw Error('无法读取潮汐记录');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const at = new Date(clock()).toISOString();
    save({
      value: 12, baseline: 12, updatedAt: at, enabled: true,
      actions: false, details: false, events: [], samples: [{ at, value: 12 }],
    });
  }

  const anchor = () => ({ at: data.updatedAt, value: data.value, warm: data.warm, wake: data.wake, enabled: data.enabled });
  const now = () => Math.max(clock(), Date.parse(data.updatedAt));
  const cancelWake = (state, time) => {
    if (state.wake?.recallAt > time) state.wake = { ...state.wake, gain: 0, cancelled: true };
  };

  const CHANGE_OPS = {
    event(state, before, time, input) {
      let { delta } = input, tally = data.tally;
      if (delta > 0) {
        const date = new Date(time + 8 * hour).toISOString().slice(0, 10);
        const bucket = tally?.[date] ?? {}, count = bucket[input.note] ?? 0;
        delta = Math.max(1, Math.round(delta * Math.max(1, 4 - count) / 4));
        tally = { [date]: { ...bucket, [input.note]: count + 1 } };
      }
      state.value = bounded(before + delta);
      return { note: input.note, tally };
    },
    wake(state, _before, time) {
      if (state.wake?.day === localDay(time)) return null;
      wakeUp(state, data.baseline, time);
      return { note: '睡醒' };
    },
    enabled(state, _before, time, input) { cancelWake(state, time); return { enabled: input }; },
    reset(state, _before, time) {
      state.value = data.baseline;
      state.warm = 0;
      cancelWake(state, time);
      return { note: '回到初始值' };
    },
    value(state, _before, time, input) {
      state.value = input;
      state.warm = 0;
      cancelWake(state, time);
      return { note: '手动调整' };
    },
  };

  function change(time, option, input) {
    const state = project(anchor(), data.baseline, time), before = state.value;
    const patch = CHANGE_OPS[option](state, before, time, input);
    if (!patch) return state;
    const at = new Date(time).toISOString();
    const enabled = patch.enabled ?? data.enabled, tally = patch.tally ?? data.tally;
    const events = patch.note
      ? [{ at, note: patch.note, delta: state.value - before }, ...data.events].slice(0, 200)
      : data.events;
    const samples = [...data.samples, { at, ...state, enabled }].slice(-300);
    save({ ...data, ...state, enabled, events, samples, tally, updatedAt: at });
    return state;
  }

  const SET_OPS = {
    actions: (v) => { if (typeof v !== 'boolean') return false; save({ ...data, actions: v }); return true; },
    details: (v) => { if (typeof v !== 'boolean') return false; save({ ...data, details: v }); return true; },
    enabled: (v) => {
      if (typeof v !== 'boolean') return false;
      if (v !== data.enabled) change(now(), 'enabled', v);
      return true;
    },
    viewed: () => { change(now(), 'event', { note: '看到相关内容', delta: 6 }); return true; },
    wake: () => { change(now(), 'wake'); return true; },
    reset: () => { change(now(), 'reset'); return true; },
    value: (v) => { if (!validLevel(v)) return false; change(now(), 'value', v); return true; },
  };

  return {
    // OneBot has already verified the private peer and claimed this message's durable receipt.
    accept(text) {
      if (!data.enabled) return;
      const event = eventOf(text), time = now();
      return reading(event ? change(time, 'event', event) : project(anchor(), data.baseline, time), time);
    },
    prompt(turn) {
      if (!turn || !data.enabled) return;
      const mood = turn.waking ? '刚睡醒，先顺着眼下的话题。' : turn.voice;
      const style = data.actions ? '需要时可以自然地带一点动作描写。' : '只说对话，不写动作旁白。';
      return '此刻的潮汐 ' + turn.current + '/100 · ' + turn.tier + '。' + mood +
        '只是当下的表达倾向，不替彼此决定意愿，也不必报出数值。' + style;
    },
    get actions() { return data.actions; },
    set(option, value) {
      if (!Object.hasOwn(SET_OPS, option) || !SET_OPS[option](value)) throw Error('无效潮汐设置');
    },
    snapshot() {
      const time = now(), { enabled, actions, details, events, baseline } = data;
      const { voice, ...current } = reading(project(anchor(), baseline, time), time);
      const changes = [...data.samples, anchor()].map((entry) => ({ entry, ts: Date.parse(entry.at) }));
      let index = -1;
      const history = Array.from({ length: 73 }, (_, n) => {
        const stamp = time - (72 - n) * hour;
        while (index + 1 < changes.length && changes[index + 1].ts <= stamp) index++;
        return index < 0 ? null : project(changes[index].entry, baseline, stamp).value;
      });
      return { ...current, enabled, actions, details, history, events: details ? events.slice(0, 5) : [] };
    },
  };
}

