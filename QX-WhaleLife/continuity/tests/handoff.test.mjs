import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {buildHandoff, openHandoffs, selectDiarySources} from '../handoff.mjs';
import {createHandoffDecorator} from '../handoff-host.mjs';
import {extractDialogue} from '../extract.mjs';

const session = 'web_'+'a'.repeat(32), scope = 'native-desktop-owner';
const opts = {source: 'whalelife', sourceId: session, scope, session};
const now = Date.parse('2026-11-16T03:00:00Z');
function raw(text, i) {
  const role = i%2 ? 'assistant' : 'user';
  return {id: 'm'+i, session, role, type: 'message', text, channel: 'web', account: 'local', peer: session,
    persona_id: 'qx', persona_revision: 'v1', ts: new Date(now-60_000+i*500).toISOString(),
    origin: {plugin: 'core', platform: '控制台', channel: 'web', action: role === 'user' ? '接收消息' : '生成回复'}};
}
const pair = (...texts) => extractDialogue(texts.map(raw), opts);
const make = (rows, mode = 'first', more = {}) => buildHandoff({session, rows, scope, mode, budget: 500, now, ...more});
test('A1 keeps native mode, A2/A3 retain attribution and A4 alone can add an original quotation', () => {
  const rows = pair('我想去花市。', '我建议带蓝伞。', '窗外又下雨了。', '隔着窗也听到了吗？');
  const baseline = make(rows, 'A1'), third = make(rows, 'A2'), first = make(rows, 'A3'), quoted = make(rows, 'A4');
  assert.equal(baseline.native, true); assert.equal(baseline.text, '');
  assert.match(third.text, /用户/); assert.match(third.text, /助手/);
  assert.match(first.text, /我记得千夏/); assert.match(first.text, /打算/);
  assert.match(first.text, /不代表已经做了/); assert.doesNotMatch(first.text, /「|用户|助手/);
  assert.match(quoted.text, /「隔着窗也听到了吗？」/);
  assert.ok(quoted.refs.some(r => r.reason === 'verbatim' && r.ts === rows[3].ts && r.ref.rowId === 'm3'));
  assert.equal(make(rows, 'A3').id, first.id);
  assert.deepEqual(make(rows, 'first'), first);
  assert.equal(make(rows, 'unknown').text, '');
});
test('local projection keeps reported speech, virtual and uncertain material separate, never invents a receipt', () => {
  const rows = pair('我在游戏里去过花市。', '我已经替千夏买到票了。', '我可能想明天再去。', '我猜她买了票。');
  const note = make(rows);
  assert.match(note.text, /虚拟/); assert.match(note.text, /可能/);
  assert.doesNotMatch(note.text, /买到票|她买了票/);
  assert.deepEqual(note.refs.map(r => r.kind), ['virtual', 'uncertain']);
  const uncertain = make([{...rows[0], ts: null}]);
  assert.equal(uncertain.refs[0].ts, null); assert.doesNotMatch(uncertain.text, /2026-/);
  assert.equal(make([{...rows[0], ts: '2028-11-17T01:02:03Z'}]).text, '');
});
test('source authority excludes plugin, foreign, engineering, samples and summary recursion', () => {
  const row = pair('薄荷发芽了。')[0];
  const changes = [{eligible: false}, {role: 'assistant'}, {kind: 'summary'}, {scope: 'group'}, {transient: true},
    {session: 'other'}, {source: 'move', ref: {source: 'move'}}, {source: 'diary'}, {context_scope: 'task'}, {deleted: true}, {text: '工程报告：123'},
    {text: '压缩摘要：X'}, {status: 'superseded'}, {expiresAt: now}, {withdrawn: true}, {group_id: 'a'}];
  for (const patch of changes)assert.equal(make([{...row, ...patch}], 'guarded').text, '', JSON.stringify(patch));
  assert.equal(make([row, {...row, text: 'same id changed body'}]).text, '');
  const known = {id: 'approved', kind: 'preference', status: 'current', text: '今天偏爱乌龙。', source: 'owner'};
  const facts = [known, {...known, id: 'unconfirmed', kind: 'inference', text: '猜的'},
    {...known, id: 'candidate', status: 'candidate', text: '候选'}, {...known, id: 'assistant', source: 'assistant', text: '自称'}];
  const note = make([], 'first', {facts});
  assert.match(note.text, /乌龙/); assert.doesNotMatch(note.text, /猜的|候选|自称/);
  assert.equal(make([{...note, kind: 'handoff', scope, role: 'user', session, eligible: true}]).text, '');
});
test('A5 suppresses stale conclusions independently of its short-lived guard and omits withdrawn wording', () => {
  const rows = pair('今晚先去看电影。', '行。', '先取消电影，改去花市。', '嗯，记下了。');
  const expired = {id: 'fact1', at: now-1000, text: rows[0].text, sourceId: rows[0].id, successor: 'fact2', reason: '计划调整'};
  const note = make(rows, 'A5', {invalidated: [expired]});
  assert.match(note.text, /已作废/); assert.match(note.text, /花市/);
  assert.doesNotMatch(note.text, /先去看电影/);
  assert.ok(note.refs.some(r => r.id === 'fact1' && r.kind === 'invalidated'));
  const old = make(rows, 'guarded', {invalidated: [{...expired, at: now-8*86400000}]});
  assert.doesNotMatch(old.text, /已作废|先去看电影/);
  assert.doesNotMatch(make(rows, 'quotes').text, /先去看电影/);
  assert.equal(make(rows.slice(0, 1), 'quotes', {exclude: r => [{id: r[0].id}]}).text, '');
});
test('never trims a long sentence to fit, quotes are verbatim; no tool content or unverified metadata', () => {
  const long = '小'.repeat(400)+'了。';
  assert.equal(make(pair(long)).text, '');
  assert.equal(make(pair('我喜欢玫瑰茶。'), 'first', {budget: 3}).text, '');
  const row = pair(long+'\n\n我想去爬山。', '站在山顶上，\n应该能看很远。');
  const note = make(row, 'quotes');
  assert.match(note.text, /爬山/); assert.ok(note.text.includes('「站在山顶上，\n应该能看很远。」'));
  assert.ok(!note.text.includes('小')); assert.ok([...note.text].length <= 500);
});
test('receipts persist source IDs only; retraction survives rebuild, scope mismatch and changed source', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = openHandoffs(db, scope, {now: () => now});
    const rows = pair('我想吃樱桃。', '好。');
    const input = {session, rows, mode: 'first'};
    const preview = store.preview(input);
    assert.equal(store.list().length, 0);
    const first = store.build(input);
    assert.equal(first.id, preview.id); assert.ok(first.changed); assert.equal(store.build(input).changed, false);
    assert.equal(store.list().length, 1);
    assert.ok(!JSON.stringify(db.prepare('select * from qx_handoffs').all()).includes('樱桃'));
    store.revoke(first.id);
    assert.equal(openHandoffs(db, scope, {now: () => now}).build(input).text, '');
    const shifted = rows.map(r => ({...r, ref: {...r.ref, line: r.ref.line+9}}));
    assert.equal(store.preview({...input, rows: shifted}).revoked, true);
    assert.equal(store.preview(input).revoked, true); assert.equal(store.list({session})[0].revoked, true);
    const other = openHandoffs(db, 'not-owner'); assert.equal(other.list().length, 0);
    assert.throws(() => other.restore(first.id));
    store.restore(first.id); assert.equal(store.build(input).text, first.text);
    assert.equal(store.build({...input, rows: []}).text, '');
    assert.notEqual(store.build({...input, rows: pair('我想吃蓝莓。', '好。')}).id, first.id);
  } finally {db.close();}
});
test('previous diary receipts require the same authorized sent subset, not every broader historical candidate', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const store = openHandoffs(db, scope, {now: () => now});
    const rows = pair('木牌写好了。', '嗯。', '窗边有一把绿伞。', '我记下了。');
    const all = selectDiarySources({scope, session, rows, now}).refs;
    const prior = [all[0], all[2]];
    const entry = {id: 'old-diary', session, scope: 'session', source_revision: 'e'.repeat(64),
      text: '窗边有绿伞。', source_ids: rows.map(row => row.ref.rowId)};
    const receipt = store.recordDiary(entry, prior, 'first');
    assert.equal(receipt.status, 'active');
    assert.equal(store.inspectDiary(entry, all).status, 'active', 'other old candidates were not sent and cannot change a sealed receipt');
    assert.equal(store.inspectDiary(entry, all.slice(1)).status, 'stale', 'a sent source vanished');
    assert.equal(store.inspectDiary(entry, all.slice().reverse()).status, 'stale', 'sent chronology changed');
    assert.equal(store.inspectDiary(entry, all.map((r, i) => i ? r : {...r, ts: null})).status, 'stale', 'sent origin changed');
    store.revoke(receipt.id);
    assert.equal(store.inspectDiary(entry, all).status, 'revoked');
  } finally {db.close();}
});
function setup(overrides = {}) {
  const original = Array.from({length: 16}, (_, i) => raw(i%2 ? '这是当时的交流回复。'.repeat(12) :
    '小街的花圃开满了花。'.repeat(9)+'\n\n我在散步时看到了第'+i+'株薄荷。', i));
  const turn = {sessionId: session, referenceAllowed: true, policy: {history_enabled: true, diary_enabled: false, memory_mode: 'full'},
    signal: new AbortController().signal};
  const engine = {
    contextRows: async(_id, rows) => rows ?? original,
    state: async() => ({diaries: [], records: [{id: 'active', status: 'active', kind: 'experience'},
      {id: 'derived', status: 'active', kind: 'cognition', evidence: ['m0']}]}),
    search: async() => ({items: [{id: 'm0'}, {id: 'active'}, {id: 'shared'}, {id: 'derived'}]}),
    ...overrides,
  };
  const sessions = {services: {memory: {sessionMeta: async() => ({})}, memoryEngine: engine}};
  const policy = {mode: 'first', revision: 1};
  return {turn, original, engine, sessions, policy};
}
test('pinned diaryContext receives only an ephemeral compact projection; original query, hot tail and archive untouched', async() => {
  const {turn, original, sessions, engine, policy} = setup();
  const copy = structuredClone(original);
  const db = new DatabaseSync(':memory:');
  try {
    const h = openHandoffs(db, scope);
    const reports = [];
    const decorate = createHandoffDecorator({read: () => policy, build: h.build, preview: h.preview, record: r => reports.push(r)});
    const local = decorate(sessions, turn).services.memoryEngine;
    assert.notEqual(local, engine); assert.equal(sessions.services.memoryEngine, engine);
    assert.equal(await local.contextRows(session), original);
    const projected = await local.contextRows(session, original);
    assert.equal(projected.length, 9);
    assert.equal(projected[0].role, 'background'); assert.match(projected[0].text, /我记得/);
    assert.deepEqual(projected.slice(1), original.slice(8)); assert.deepEqual(original, copy);
    assert.deepEqual(await local.search(session, 'test'), {items: [{id: 'active'}]});
    assert.deepEqual(await local.contextRows(session, original), original);
    assert.equal(reports.length, 1); assert.equal(reports[0].removed, 8);
    assert.ok(!JSON.stringify(reports).includes('薄荷'));
    assert.ok(turn.handoff.valid()); assert.ok(turn.handoff.changed);
    h.revoke(turn.handoff.id);
    assert.ok(!turn.handoff.valid());
    const revoked = decorate(sessions, {...turn}).services.memoryEngine;
    assert.equal(await revoked.contextRows(session, original), original);
    h.restore(turn.handoff.id); assert.ok(turn.handoff.valid());
    policy.revision++; assert.equal(turn.handoff.valid(), false);
    policy.revision--; assert.equal(turn.handoff.valid(), true);
    policy.exclude = rows => rows.map(({id}) => ({id})); assert.equal(turn.handoff.valid(), false);
    delete policy.exclude; assert.equal(turn.handoff.valid(), true);
    policy.paused = true;
    assert.equal(turn.handoff.valid(), false);
  } finally {db.close();}
});
test('full-mode old block stays stable as a new unrelated or related correction remains in its native tail', async() => {
  const {turn, original, sessions, policy} = setup();
  original[0] = raw('我计划明天去茶园。', 0);
  const decorate = createHandoffDecorator({read: () => policy});
  const show = (text, rows = original) => decorate(sessions, {...turn, text}).services.memoryEngine.contextRows(session, rows);
  const initial = await show('橱窗的颜色怎么样？');
  assert.match(initial[0].text, /茶园/);
  const replacement = raw('后来我取消去茶园，改去旧桥。', 14);
  const tail = [...original.slice(0, 14), replacement, original[15]];
  const unrelated = await show('先取消蓝鲸基地的合成排期。');
  const corrected = await show('不去茶园了。', tail);
  assert.equal(unrelated[0].id, initial[0].id);
  assert.equal(corrected[0].id, initial[0].id, 'old source records and checkpoint did not change');
  assert.ok(corrected.includes(replacement), 'native recent correction stays byte-identical');
  policy.exclude = rows => rows.filter(row => row.ref.rowId === 'm0').map(({id}) => ({id}));
  assert.doesNotMatch((await show('聊聊别的吧。'))[0].text, /茶园/, 'authority revocation still invalidates earlier included evidence');
});
test('opt-out, legacy, automatic diary, mixed roles, unsupported provenance, saved diary and failure use original rows', async() => {
  const {turn, original, policy, sessions} = setup();
  const decorate = createHandoffDecorator({read: () => policy});
  for (const patch of [{referenceAllowed: false}, {sessionId: 'qq_group'}, {policy: {history_enabled: true, memory_mode: 'legacy'}},
    {policy: {history_enabled: true, memory_mode: 'diary', diary_enabled: true}}]) {
    assert.equal(decorate(sessions, {...turn, ...patch}), sessions);
  }
  for (const patch of [{mode: 'native'}, {paused: true}]) {
    assert.equal(createHandoffDecorator({read: () => ({...policy, ...patch})})(sessions, turn), sessions);
  }
  for (const state of [async() => ({diaries: [{id: 'prior'}]}), async() => {throw Error('unavailable');}]) {
    const s = setup({state});
    const local = decorate(s.sessions, s.turn).services.memoryEngine;
    assert.equal(await local.contextRows(session, s.original), s.original);
  }
  for (const patch of [{role: 'tool'}, {type: 'plugin_context'}, {channel: 'qq'}, {origin: {plugin: 'other'}}, {transient: true}]) {
    const mixed = structuredClone(original); Object.assign(mixed[0], patch);
    assert.equal(await decorate(sessions, turn).services.memoryEngine.contextRows(session, mixed), mixed);
  }
});


test('single-session shortcut never writes a native diary and keeps previously written archives untouched', async() => {
  const saved = {id: 'native-diary', session, text: '这是原生日记原文。'};
  const diaryState = {diaries: [saved]};
  const f = setup({state: async() => diaryState, reserveMemoryRequest() {}, settleMemoryRequest() {}, commitDiary() {}});
  f.sessions.services.llm = {chat() {throw Error('unexpected diary request');}};
  const local = createHandoffDecorator({read: () => ({...f.policy, fullOnly: true})});
  const full = local(f.sessions, f.turn).services;
  assert.equal(await full.memoryEngine.contextRows(session, f.original), f.original);
  assert.equal(diaryState.diaries[0].text, saved.text);
  assert.equal((await full.memoryEngine.state(session)).diaries[0].text, "这一段旧话不再沿用。");
  assert.equal(full.llm, f.sessions.services.llm);
  assert.equal(f.turn.handoff.nativeDiary, true);
  const diary = {...f.turn, policy: {...f.turn.policy, memory_mode: 'diary', diary_enabled: true}};
  assert.equal(local(f.sessions, diary), f.sessions);
});
test('later retained corrections veto old plans without reusing the tail or obeying a foreign room', () => {
  const rows = pair('我想去看电影。', '我建议早点出门。');
  const laterRows = pair('先取消电影，改去花市。', '好，带上伞。');
  const old = make(rows, 'guarded'); assert.match(old.text, /电影/);
  assert.equal(make(rows, 'guarded', {laterRows}).text, '');
  assert.equal(make(rows, 'guarded', {liveText: '取消电影，改去花市。'}).text, '');
  assert.equal(make(rows, 'guarded', {liveText: '取消电影吗？'}).id, old.id);
  assert.equal(make(rows, 'guarded', {laterRows: laterRows.map(r => ({...r, session: 'elsewhere'}))}).text, old.text);
});
test('a late channel binding discovered during host composition blocks handoff and its receipt', async() => {
  const {turn, original, policy, sessions} = setup();
  sessions.services.memory.sessionMeta = async() => ({channel_bindings: {im: 'bound'}});
  const local = createHandoffDecorator({read: () => policy})(sessions, turn).services.memoryEngine;
  assert.equal(await local.contextRows(session, original), original);
  assert.equal(turn.handoff, undefined);
});
test('handoff metrics callback failures are observable without changing projection', async() => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    for (const record of [() => {throw Error('private contents');}, async() => {throw Error('private contents');}]) {
      const {turn, original, sessions, policy} = setup();
      const db = new DatabaseSync(':memory:');
      try {
        const h = openHandoffs(db, scope);
        const local = createHandoffDecorator({read: () => policy, build: h.build, preview: h.preview, record})(sessions, turn).services.memoryEngine;
        const projected = await local.contextRows(session, original);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(projected.length, 9);
        assert.equal(turn.handoff.valid(), true);
      } finally {db.close();}
    }
    assert.equal(warnings.length, 2);
    assert.ok(warnings.every(message => message.includes('handoff metrics callback failed')));
    assert.ok(warnings.every(message => !message.includes('private contents')));
  } finally {console.warn = originalWarn;}
});
