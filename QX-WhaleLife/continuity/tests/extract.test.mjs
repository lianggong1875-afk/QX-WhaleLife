import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, statSync, linkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createLifeContextRows, extractDialogue, lifeContextRows, parseDialogueFile, paragraphChunks, openDialogue} from '../extract.mjs';

const scope = 'native-desktop-owner', session = 'web_'+'a'.repeat(32);
const native = {scope, source: 'whalelife', session, sourceId: session};
const msg = (id, role = 'user', text = '你好……\r\n  又来啦！ ') =>
  ({id, ts: '2026-01-04T19:30:00+08:00', type: 'message', role, text,
    origin: {plugin: 'core', platform: '控制台', channel: 'web', action: role === 'user' ? '接收消息' : '生成回复'},
    channel: 'web', account: 'local', peer: session, session, persona_id: 'qx', persona_revision: 'rev',
    timezone: 'Asia/Shanghai', summary_id: 'p_abc', external_message_id: role === 'user' ? 'web_0123456789' : undefined});
const options = (source, extra = {}) => ({source, scope, sourceId: 'trusted-export', ownerConfirmed: true, purpose: 'life', ...extra});

test('a sent life contact continues the conversation without becoming a sample or a fact', () => {
  const contact = {...msg('life_1', 'assistant', '要不要一起去看看花园？'), qx_life_contact: true,
    origin: {channel: 'web', plugin: 'qx-life', action: '自主联系'}};
  const rows = [contact, {...contact, id: 'x', role: 'user'}, {...contact, id: 'y', withdrawn: true},
    {...contact, id: 'z', origin: {plugin: 'other', channel: 'web'}}];
  assert.deepEqual(lifeContextRows(rows, session), [contact]);
  assert.equal(extractDialogue(rows, native).filter(x => x.eligible).length, 0);
});
test('WhaleLife v0.1.22 console input and final text are preserved, no synthetic times or private fields', () => {
  const body = ' 真是的……\r\n\r\n  “我？！”🌠\n';
  const values = [msg('one', 'user', body), {...msg('two', 'assistant'), request_usage: {model: 'omitted'}, ts: null},
    {...msg('three'), ts: '2025-02-29T12:00:00Z'}, {...msg('four'), ts: 0}, {...msg('five'), ts: '2025-01-01'}];
  const result = extractDialogue(values, native);
  assert.deepEqual(result.map(x => x.kind), ['user', 'assistant', 'user', 'user', 'user']);
  assert.equal(result[0].text, body);
  assert.equal(result[0].ts, values[0].ts);
  assert.ok(result.slice(1).every(r => r.ts === null));
  assert.equal(result[0].ref.rowId, 'one');
  assert.equal(result[0].ref.line, 1);
  assert.equal(result[0].ref.messageId, 'web_0123456789');
  assert.ok(!result[1].ref.messageId);
  assert.ok(!JSON.stringify(result).includes('omitted'));
  const chunks = paragraphChunks(result[0], 9);
  assert.equal(chunks.length, 2);
  assert.equal(chunks.map(c => c.text).join(''), body);
  for (const {ref, text} of chunks)assert.equal(body.slice(ref.start, ref.end), text);
  assert.equal(paragraphChunks(result[0], 2)[0].oversize, true);
  assert.equal(paragraphChunks(result[0], 2)[0].text, ' 真是的……\r\n\r\n  ');
});
test('only a local QX handoff marks the request and reply, not words or unrelated tools', () => {
  const question = msg('issue', 'user', '看一下刚才那件事。'), echo = msg('echo', 'assistant', '那只银铃又响了两声。');
  const receipt = {type: 'tool', name: 'qx_dsh_handoff', session, peer: session, account: 'local', channel: 'web',
    persona_id: 'qx', origin: {plugin: 'qx-life'}, transient: true, result: {id: 'one', status: 'succeeded'}};
  const before = msg('life', 'user', '这几天常听你提到 qx_dsh_handoff。');
  const otherTool = {...receipt, name: 'qx_read_local_memory'};
  const after = msg('mine', 'user', '帮我记下这一点：今天确定了新的颜色。');
  const next = msg('reply', 'assistant', '记好了。');
  const raw = [before, question, otherTool, receipt, echo, after, next];
  const snapshot = structuredClone(raw);
  assert.deepEqual(lifeContextRows(raw, session), [before, otherTool, after, next]);
  assert.deepEqual(raw, snapshot);
  assert.deepEqual(lifeContextRows([question, receipt, after, next], session), [after, next]);
  assert.deepEqual(lifeContextRows([receipt, echo, after], session), [after]);
  const second = 'web_'+'b'.repeat(32);
  for (const foreign of [{session: second}, {peer: second}, {account: 'other'}, {persona_id: 'other'},
    {channel: 'qq'}, {context_scope: 'task'}, {origin: {plugin: 'other'}}, {name: 'not_qx_dsh_handoff'}]) {
    const input = [question, {...receipt, ...foreign}, echo, after];
    assert.deepEqual(lifeContextRows(input, session), input);
  }
  const foreign = [{...echo, session: second}, {...echo, channel: 'qq'}, {...echo, persona_id: 'other'}];
  assert.deepEqual(lifeContextRows([question, receipt, ...foreign, echo, after], session), [...foreign, after]);
  const append = msg('continued', 'user', '补一句，先听完。');
  const marked = [question, receipt, append, echo].map(row => ({...row, qx_turn: question.id}));
  assert.deepEqual(lifeContextRows([...marked, after, next], session), [marked[2], after, next]);
  assert.deepEqual(lifeContextRows([marked[2], marked[1], marked[3]], session), [marked[2]]);
  assert.deepEqual(lifeContextRows(marked.slice(0, 3).concat([{...next, qx_turn: after.id}]), session),
    [marked[2], {...next, qx_turn: after.id}]);
  const oldNudge = {...append, external_message_id: 'nudge_0123456789'};
  assert.deepEqual(lifeContextRows([question, receipt, oldNudge, echo, after], session), [oldNudge, after]);
});
test('old web appends require exact native input receipt, unlike new chats after cancelled work', async() => {
  const host = mkdtempSync(join(tmpdir(), 'qx-old-append-'));
  const root = join(host, 'logs', 'executions', session);
  const time = i => '2026-12-16T23:12:58.'+String(i).padStart(3, '0')+'Z';
  const receipt = (ts) => ({type: 'tool', name: 'qx_dsh_handoff', session, peer: session, account: 'local', channel: 'web',
    persona_id: 'qx', origin: {plugin: 'qx-life'}, transient: true, ts});
  const work = msg('queued', 'user', '工程进度怎么样？');
  const supplemental = {...msg('continued', 'user', '补充：只看状态。'), external_message_id: 'web_append_123', ts: time(41)};
  const echo = msg('project-echo', 'assistant', '合成云雀的银铃被卡住了。');
  const fresh = {...msg('independent', 'user', '茶馆开门没有？'), external_message_id: 'web_life_567', ts: time(81)};
  const life = msg('ordinary-life', 'assistant', '它今天照常开门。');
  const raw = [work, receipt(time(35)), supplemental, echo, work, receipt(time(70)), fresh, life];
  const write = (started, append, matchTime) => writeFileSync(join(root, started.replace(/\D/gu, '')+'_'+'a'.repeat(32)+'.jsonl'),
    [['start', {kind: 'conversation', origin: {plugin: 'core', channel: 'web'}, trigger: 'not provenance'}],
      ['context', {persona: 'qx'}], ['tool_start', {tool: 'qx_dsh_handoff', origin: {plugin: 'qx-life'}}],
      ['input_appended', {message_id: append.external_message_id, received_at: matchTime}]]
      .map(([kind, data], seq) => JSON.stringify({seq, ts: started, kind, data})).join('\n')+'\n');
  try {
    assert.deepEqual(await createLifeContextRows(host)(raw, session), [supplemental, echo, fresh, life], 'absent proof does not guess');
    mkdirSync(root, {recursive: true});
    write(time(11), supplemental, supplemental.ts);
    write(time(61), fresh, time(82));
    assert.deepEqual(await createLifeContextRows(host)(raw, session), [supplemental, fresh, life]);
  } finally {rmSync(host, {recursive: true, force: true});}
});
test('all non-conversation channels stay outside private speech and are classified without payload', () => {
  const event = {...msg('x'), text: 'EXCLUDED_CANARY'};
  const variations = [
    [{type: 'system'}, 'system'], [{type: 'tool', args: {k: 'excluded'}}, 'tool-call'], [{type: 'tool', result: {}}, 'tool-result'],
    [{role: 'tool', tool_call_id: 'f'}, 'tool-result'], [{tool_calls: [{id: 'x'}]}, 'tool-call'],
    [{role: 'background'}, 'background'], [{type: 'plugin_context', group_id: 'foo'}, 'plugin'],
    [{kind: 'summary'}, 'summary'], [{surfaceOp: {op: 'replace'}}, 'summary'],
    [{context_scope: 'task'}, 'automation'], [{kind: 'engineering_report'}, 'engineering'],
    [{kind: 'virtual_activity'}, 'virtual'], [{type: 'channel_receipt'}, 'receipt'],
    [{type: 'unknown'}, 'pending'], [{role: 'newRole'}, 'pending'], [{type: 'diary'}, 'diary'],
    [{origin: {plugin: 'hostile'}}, 'plugin'], [{metadata: {branch: 'engineering'}}, 'pending'],
    [{source: {kind: 'cron'}}, 'automation'], [{channel: 'qq'}, 'foreign'], [{groupId: 'Q1'}, 'foreign'],
    [{metadata: {conversationType: 'group'}}, 'foreign'], [{transient: true}, 'automation'],
    [{peer: 'somebody'}, 'pending'], [{persona_id: 'another'}, 'pending'],
    [{origin: null}, 'pending'], [{context_excluded: true}, 'pending'], [{deleted: true}, 'pending'],
    [{source: 'mystery'}, 'pending'], [{tool_protocol_original: 'x'}, 'pending'],
    [{text: 'Bearer EXCLUDED_CANARY'}, 'private'], [{text: '工程报告：EXCLUDED_CANARY'}, 'engineering'],
  ];
  const projected = extractDialogue(variations.map(([variant]) => ({...event, ...variant})), native);
  assert.deepEqual(projected.map(r => r.kind), variations.map(x => x[1]));
  assert.ok(projected.every(x => x.text === '' && x.role === null && !x.eligible));
  assert.ok(!JSON.stringify(projected).includes('EXCLUDED_CANARY'));
  assert.equal(extractDialogue([null], native)[0].kind, 'pending');
});

test('DSH user/message and assistant/message need private attestation, surface append, live human attribution and completed text', () => {
  const block = text => [{type: 'text', text}];
  const user = (i, source = {kind: 'user'}) => ({seq: i, type: 'user/message', time: 1750000000000, surfaceOp: 'append',
    data: {id: 'u'+i, role: 'user', source, content: block('喝杯热可可？')}});
  const reply = i => ({seq: i, type: 'assistant/message', time: 1750000000001, surfaceOp: 'append',
    data: {turn: i, message: {id: 'a'+i, role: 'assistant', content: [{type: 'reasoning', text: 'HIDDEN'}, ...block('可可！')]}}});
  const broken = reply(6); broken.data.interrupted = true;
  const call = reply(7); call.data.message.content = [{type: 'tool_call', name: 'never-emit'}];
  const input = [user(0), reply(1), user(2, {kind: 'plugin'}), reply(3), {...user(4), surfaceOp: {op: 'replace'}}, user(5),
    broken, call, user(8, {kind: 'user', identity: {channel: 'qq', conversationType: 'group'}}), reply(9)];
  assert.throws(() => extractDialogue(input, options('dsh', {ownerConfirmed: false})), /授权/u);
  assert.ok(extractDialogue(input, options('dsh', {purpose: 'engineering'})).every(x => !x.eligible));
  const result = extractDialogue(input, options('dsh'));
  assert.deepEqual(result.filter(x => x.eligible).map(x => x.text), ['喝杯热可可？', '可可！', '喝杯热可可？']);
  assert.equal(result[0].ts, input[0].time);
  assert.equal(result[7].kind, 'tool-call');
  assert.ok(!JSON.stringify(result).includes('HIDDEN'));
  const delegated = parseDialogueFile('events.json', JSON.stringify({header: {id: 'e', origin: 'subagent'}, events: input}), 'dsh');
  assert.ok(extractDialogue(delegated, options('dsh')).every(x => !x.eligible));
  assert.equal(extractDialogue([reply(0)], options('dsh'))[0].kind, 'pending');
});

test('World ConversationRecord v1 does not treat mixed channel turns, pending sends or interrupted replies as private', () => {
  const row = (n, role = 'user', turnId = 'home:1') => ({schemaVersion: 1, recordId: 'r'+n, worldId: 'world', sourceSeq: n,
    sourceSessionId: 'home', sourceMessageId: 'm'+n, role, turnId, occurredAt: '2026-02-21T12:00:12Z',
    status: 'complete', content: '复习，晚安！'});
  const rows = [row(1), row(2, 'assistant'), row(3, 'assistant', 'home:2'), {...row(4), conversationType: 'group'},
    row(5, 'assistant'), row(6), {...row(7, 'assistant'), wechatDelivery: {status: 'pending'}},
    {...row(8, 'assistant'), status: 'interrupted'}, {...row(9), channel: 'qq', speakerId: 'qq:a', conversationType: 'private'}];
  const out = extractDialogue(rows, options('world'));
  assert.deepEqual(out.filter(r => r.eligible).map(x => x.ref.rowId), ['r1', 'r2', 'r6']);
  assert.equal(out[6].kind, 'receipt');
  assert.equal(extractDialogue([{body: 'Not a chat', day: '2026-04-02', state: 'saved'}], options('diary'))[0].kind, 'diary');
  assert.equal(extractDialogue(parseDialogueFile('日记.md', '正文', 'diary'), options('diary'))[0].ts, null);
});

test('owner move pairs, labelled lines and UTF-8 JSONL keep line refs, fail closed on ambiguity or malformed input', () => {
  const move = [{id: 'p1', user: ' 好呀。 ', assistant: '嗯！'}, {id: 'p2', 千夏: '今天？', 千星: '我在。'},
    {messages: [{role: 'user', text: '第三条\n原文'}, {role: 'assistant', text: '来了'}]},
    {messages: [{role: 'assistant', text: 'GROUP'}], groupId: 'foreign'},
    {kind: 'history', role: 'user', text: 'NOT A QUOTE'}, {text: 'private'}];
  const out = extractDialogue(move, options('move'));
  assert.equal(out.filter(r => r.eligible).length, 6);
  assert.deepEqual(out.slice(0, 2).map(r => r.text), [' 好呀。 ', '嗯！']);
  assert.equal(out[4].ref.part, 1);
  assert.equal(out[4].text, '第三条\n原文');
  const labelled = parseDialogueFile('交流样本.md', '摘要\n千夏： 真的？ \r\n千星：当然！', 'move');
  assert.deepEqual(extractDialogue(labelled, options('move')).map(x => x.kind), ['pending', 'user', 'assistant']);
  const jsonl = parseDialogueFile('交流.JSONL', '\uFEFF \r\n'+JSON.stringify(move[0])+'\r\n', 'move');
  assert.equal(extractDialogue(jsonl, options('move'))[0].ref.line, 2);
  assert.throws(() => parseDialogueFile('archive.jsonl', 'HIDDEN', 'world'), e => !e.message.includes('HIDDEN'));
  assert.throws(() => parseDialogueFile('archive.jsonl', 'null', 'world'));
  assert.throws(() => parseDialogueFile('archive.exe', '[]', 'world'));
  assert.throws(() => parseDialogueFile('archive.json', '[]', ['world']), /资料类型/u);
  assert.throws(() => parseDialogueFile('archive.md', '[]', 'dsh'));
});

test('scoped SQLite projection is rebuildable, deduplicates a moving window, rolls back conflicting batches and never resurrects a source', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const d = openDialogue(db, scope), other = openDialogue(db, 'another-user');
  const pair = [msg('a'), msg('b', 'assistant')];
  const rows = d.ingest(pair, native);
  assert.equal(rows.inserted, 2);
  assert.equal(d.ingest(pair.slice(1), native).inserted, 0);
  assert.equal(d.byId(rows.ids[1]).role, 'assistant');
  assert.equal(other.byId(rows.ids[0]), null);
  assert.throws(() => other.ingest(pair, native), /分区/u);
  assert.throws(() => d.ingest([msg('c'), {...msg('a'), text: 'different'}], native), /冲突/u);
  assert.equal(d.search('你好').length, 2);
  assert.equal(d.rebuild().eligible, 2);
  assert.equal(d.recent({session, limit: 1})[0].id, rows.ids[1]);
  assert.equal(d.recent({session: 'other'}).length, 0);
  d.ingest([{user: '表达样本', assistant: '不错'}], options('move'));
  assert.equal(d.recent().length, 2);
  assert.equal(d.list({source: 'move'}).length, 2);
  assert.equal(d.retract(session).withdrawn, true);
  assert.equal(d.byId(rows.ids[0]), null);
  assert.equal(d.rebuild().eligible, 2);
  assert.equal(d.recent().length, 0);
  assert.throws(() => d.ingest(pair, native), /撤销/u);
});

test('actual local CLI: explicit input+fresh output only, no stdout transcript, refuse aliases, malformed JSON and missing authorization', t => {
  const root = mkdtempSync(join(tmpdir(), 'qx-extract-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const path = join(root, '原始交流.jsonl'), output = join(root, 'index.jsonl');
  const name = fileURLToPath(new URL('../extract-cli.mjs', import.meta.url));
  const run = (...extra) => spawnSync(process.execPath, [name, '--source', 'whalelife', '--input', path, '--output', output, ...extra], {encoding: 'utf8'});
  const raw = JSON.stringify(msg('cli', 'user', 'PRIVATE-CANARY'))+'\n';
  writeFileSync(path, raw);
  assert.equal(run().status, 1); assert.ok(!existsSync(output));
  let result = run('--authorize-private');
  assert.equal(result.status, 0, result.stderr); assert.ok(!result.stdout.includes('PRIVATE-CANARY'));
  assert.equal(JSON.parse(readFileSync(output, 'utf8')).text, 'PRIVATE-CANARY');
  if (process.platform !== 'win32')assert.equal(statSync(output).mode&0o777, 0o600);
  assert.equal(run('--authorize-private').status, 1);
  assert.equal(readFileSync(path, 'utf8'), raw);
  rmSync(output); writeFileSync(path, 'INVALID_CANARY');
  result = run('--authorize-private');
  assert.equal(result.status, 1); assert.ok(!existsSync(output)); assert.ok(!result.stderr.includes('INVALID_CANARY'));
  writeFileSync(path, raw);
  linkSync(path, join(root, 'hardlink.jsonl'));
  assert.equal(run('--authorize-private').status, 1); assert.ok(!existsSync(output));
});


test('wider native refresh and previously hidden intermediate receipt stay anchored to original order without guessing time', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const d = openDialogue(db, scope);
  const original = ['first', 'second', 'third', 'fourth'].map(id => ({...msg(id), ts: null}));
  d.ingest(original.slice(2), native);
  d.ingest(original, native);
  d.ingest([...original.slice(0, 2), {...msg('receipt'), type: 'tool'}, ...original.slice(2)], native);
  assert.deepEqual(d.recent({session}).map(r => r.ref.rowId), original.map(r => r.id));
  assert.deepEqual(d.list({session}).map(r => r.ref.rowId), ['fourth', 'third', 'receipt', 'second', 'first']);
  assert.ok(d.recent({session}).every(x => x.ts === null));
  assert.throws(() => d.ingest(original.reverse(), native), /顺序/u);
  assert.equal(d.recent({session, limit: 1})[0].ref.rowId, 'fourth');
});

test('a full native transcript never crowds out an older imported pair or prevents withdrawal of a pending-only source', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const d = openDialogue(db, scope);
  d.ingest([{user: '一', assistant: '二'}], options('move'));
  d.ingest([{body: '日记不是对话'}], options('diary', {sourceId: 'journal'}));
  d.ingest(Array.from({length: 196}, (_, i) => msg('n'+i)), native);
  assert.deepEqual(d.list({limit: 2, eligible: true, imported: true}).map(r => r.text), ['二', '一']);
  assert.deepEqual(d.importedSources(), [
    {sourceId: 'journal', source: 'diary', total: 1, eligible: 0},
    {sourceId: 'trusted-export', source: 'move', total: 2, eligible: 2}
  ]);
  d.retract('journal'); assert.equal(d.importedSources().length, 1);
});
