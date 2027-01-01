import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {zstdCompressSync} from 'node:zlib';
import {preflight, importArchive, incrementalSync, verifyArchive, recentMessages, queryHistory, memoryPlan, readZstdLines} from './legacy-qq-import.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
const T0 = Date.UTC(2026, 11, 1, 1, 0, 0);
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qx-legacy-qq-')), data = path.join(root, 'data');
  const sessionDir = path.join(data, 'sessions', 'root', 'session-a'); fs.mkdirSync(sessionDir, {recursive: true});
  const room = path.join(data, 'worlds', 'default', 'room'); fs.mkdirSync(room, {recursive: true});
  const img = Buffer.from('synthetic inbound image'); const hex = sha(img), attDir = path.join(data, 'attachments', 'v1', 'objects', hex.slice(0, 2)); fs.mkdirSync(attDir, {recursive: true}); fs.writeFileSync(path.join(attDir, hex), img);
  fs.writeFileSync(path.join(room, 'art.png'), Buffer.from('synthetic outgoing image'));
  const owner = '10001', account = 'bot-test';
  const id = t => ({channel: 'qq', accountId: account, conversationId: owner, conversationType: 'private', speakerId: 'qq:'+owner, speakerName: '主人', conversationName: '主人', platformMessageId: t});
  const ev = (seq, turn, type, data, extra = {}) => ({type, seq, time: T0+seq*1000, data, ...extra});
  const events = [
    ev(1, 1, 'turn/start', {turn: 1}),
    ev(2, 1, 'user/message', {id: 'm1', source: {kind: 'user', identity: id('p1'), sentAt: T0+2000}, content: [{type: 'text', text: '【QQ「主人」，chatId 10001】\n早安千星'}]}, {surfaceOp: 'append'}),
    {type: 'dsh-world-channel-context', seq: 3, time: T0+3000, data: {source: {kind: 'dsh-world-channel-context', form: 'recall', forMessageId: 'm1'}, content: [{type: 'image', attachment: {attachmentId: 'sha256:'+hex, mediaType: 'image/png'}}]}},
    ev(4, 1, 'assistant/message', {turn: 1, message: {role: 'assistant', content: [{type: 'text', text: '早安'}]}}),
    ev(5, 1, 'turn/end', {turn: 1, reason: {kind: 'completed'}}),
    ev(6, 2, 'turn/start', {turn: 2}),
    ev(7, 2, 'user/message', {id: 'm-old', source: {kind: 'user', identity: id('p-old'), sentAt: T0+7000}, content: [{type: 'text', text: '【QQ「主人」，chatId 10001】\n被撤回重放'}]}, {surfaceOp: 'append'}),
    ev(8, 2, 'assistant/message', {turn: 2, message: {role: 'assistant', content: [{type: 'text', text: '旧分支回复'}]}}),
    ev(9, 2, 'turn/end', {turn: 2, reason: {kind: 'completed'}}),
    ev(10, 3, 'turn/start', {turn: 3}),
    ev(11, 3, 'user/message', {id: 'm-rewind', source: {kind: 'dsh-rewind'}, content: [{type: 'text', text: '[rewind control]'}]}, {surfaceOp: {op: 'replace', startSeq: 7, endSeq: 9}}),
    ev(12, 3, 'assistant/message', {turn: 3, message: {role: 'assistant', content: [{type: 'text', text: '重放后的新回复'}]}}),
    ev(13, 3, 'turn/end', {turn: 3, reason: {kind: 'completed'}}),
    ev(14, 4, 'turn/start', {turn: 4}),
    ev(15, 4, 'user/message', {id: 'm-group', source: {kind: 'user', identity: {...id('p-g'), conversationType: 'group', conversationId: 'g1', speakerId: 'qq:20002', speakerName: '群友', conversationName: '测试群'}, sentAt: T0+15000}, content: [{type: 'text', text: '【QQ群「测试群」 群友 说，chatId g1】\n群里说一句'}]}, {surfaceOp: 'append'}),
    ev(16, 4, 'assistant/message', {turn: 4, message: {role: 'assistant', content: [{type: 'text', text: '群里收到'}]}}),
    ev(17, 4, 'turn/end', {turn: 4, reason: {kind: 'completed'}}),
    {type: 'tool/call', seq: 18, time: T0+18000, data: {turn: 4, callId: 'img1', name: 'qq_send_image', arguments: JSON.stringify({image: 'art', to: 'private:'+owner})}},
    {type: 'tool/result', seq: 19, time: T0+19000, data: {message: {role: 'tool', toolCallId: 'img1', content: [{type: 'text', text: '已发到 QQ'}]}}},
    {type: 'tool/call', seq: 20, time: T0+20000, data: {turn: 4, callId: 'img2', name: 'qq_send_image', arguments: JSON.stringify({image: 'art', to: 'private:'+owner})}},
    {type: 'tool/result', seq: 21, time: T0+21000, data: {message: {role: 'tool', toolCallId: 'img2', content: [{type: 'text', text: '没发出去：不知道发给谁'}]}}},
    ev(22, 5, 'turn/start', {turn: 5}),
    ev(23, 5, 'user/message', {id: 'm2', source: {kind: 'user', identity: id('p2'), sentAt: T0+23000}, content: [{type: 'text', text: '【QQ「主人」，chatId 10001】\n昨天我们说到哪'}]}, {surfaceOp: 'append'}),
    ev(24, 5, 'assistant/message', {turn: 5, message: {role: 'assistant', content: [{type: 'text', text: '上次说到晚安'}]}}),
    ev(25, 5, 'turn/end', {turn: 5, reason: {kind: 'completed'}}),
    ev(26, 6, 'turn/start', {turn: 6}),
    ev(27, 6, 'user/message', {id: 'm3', source: {kind: 'user', identity: id('p3'), sentAt: T0+27000}, content: [{type: 'text', text: '【QQ「主人」，chatId 10001】\n我喜欢甜豆花'}]}, {surfaceOp: 'append'}),
    ev(28, 6, 'assistant/message', {turn: 6, message: {role: 'assistant', content: [{type: 'text', text: '记住啦'}]}}),
    ev(29, 6, 'turn/end', {turn: 6, reason: {kind: 'completed'}}),
  ];
  // Real DSH writes a dsh-rewind control event, then a generic user copy in the new branch.
  const assistantTurn3 = events.findIndex(e => e.type === 'assistant/message' && e.data?.turn === 3);
  for (let i = assistantTurn3; i<events.length; i++) {events[i].seq++; events[i].time += 1000;}
  events.splice(assistantTurn3, 0, {type: 'user/message', seq: 12, time: T0+12000, data: {id: 'm-replay', source: {kind: 'user'}, content: [{type: 'text', text: '被撤回重放'}]}, surfaceOp: 'append'});
  const header = {type: 'session', version: 4, id: 's1', createdAt: T0, cwd: room, origin: {channel: 'qq'}};
  const lines = [JSON.stringify(header), ...events.map(x => JSON.stringify(x))].join('\n')+'\n';
  const file = path.join(sessionDir, 'session.v4.jsonl.zstd');
  // Deliberately split at an arbitrary byte, including through a JSON line, to prove frame carry works.
  const bytes = Buffer.from(lines, 'utf8'), mid = Math.floor(bytes.length/2);
  fs.writeFileSync(file, Buffer.concat([zstdCompressSync(bytes.subarray(0, mid)), zstdCompressSync(bytes.subarray(mid))]));
  const archive = path.join(root, 'archive.sqlite');
  const memory = path.join(root, 'existing.jsonl'); fs.writeFileSync(memory, [{id: 'e1', text: '早安千星'}, {id: 'e2', text: '我不喜欢甜豆花'}].map(x => JSON.stringify(x)).join('\n')+'\n');
  return {root, data, file, room, archive, memory, events, owner, account};
}
function appendNewFrame(f) {
  const ev = (seq, turn, type, data, extra = {}) => ({type, seq, time: T0+seq*1000, data, ...extra});
  const next = [
    ev(31, 7, 'turn/start', {turn: 7}),
    ev(32, 7, 'user/message', {id: 'm4', source: {kind: 'user', identity: {channel: 'qq', accountId: f.account, conversationId: f.owner, conversationType: 'private', speakerId: 'qq:'+f.owner, speakerName: '主人', platformMessageId: 'p4'}, sentAt: T0+31000}, content: [{type: 'text', text: '【QQ「主人」，chatId 10001】\n睡了吗'}]}, {surfaceOp: 'append'}),
    ev(33, 7, 'assistant/message', {turn: 7, message: {role: 'assistant', content: [{type: 'text', text: '还没，正要睡'}]}}),
    ev(34, 7, 'turn/end', {turn: 7, reason: {kind: 'completed'}}),
  ];
  fs.appendFileSync(f.file, zstdCompressSync(Buffer.from(next.map(x => JSON.stringify(x)).join('\n')+'\n')));
}

test('readZstdLines 支持多帧和跨帧的多字节字符', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qx-zstd-')), file = path.join(dir, 'x.zstd'), text = '第一行\n汉字边界\n', b = Buffer.from(text); fs.writeFileSync(file, Buffer.concat([zstdCompressSync(b.subarray(0, 8)), zstdCompressSync(b.subarray(8))]));
  const r = readZstdLines(file); assert.equal(r.frames, 2); assert.equal(r.lines.join('\n')+'\n', text);
});

test('预检只读统计，不写目标；导入、撤回去重、附件、范围与连续性', () => {
  const f = fixture(); const report = preflight({dataRoot: f.data}); assert.equal(fs.existsSync(f.archive), false);
  assert.equal(report.owner, f.owner); assert.equal(report.ownerPrivateIncoming, 4); assert.equal(report.groupIncoming, 1); assert.equal(report.otherPrivate, 0);
  assert.equal(report.incomingTotal, 5); assert.equal(report.rewoundOriginal, 1); assert.equal(report.activeReplayed, 1); assert.equal(report.finalReplyCandidates, 5); assert.equal(report.legacyImageCalls, 2); assert.equal(report.legacyClaimed, 1); assert.equal(report.legacyFailed, 1);
  assert.equal(report.attachmentRefs, 1); assert.equal(report.uniqueAttachments, 2); assert.equal(report.missingAttachments, 0); assert.equal(report.duplicatePlatformIds, 0); assert.ok(report.textBytes>0); assert.ok(report.estimatedPayloadBytes >= report.textBytes);
  const imported = importArchive({dataRoot: f.data, out: f.archive}); assert.equal(imported.ok, true); assert.equal(imported.messagesAffected, 5+5+2);
  const v = verifyArchive({out: f.archive}); assert.equal(v.ok, true, v.errors.join('; ')); assert.equal(v.counts.activeReplayed, 1); assert.equal(v.counts.attachments, 3); assert.equal(v.counts.uniqueAttachments, 2); assert.equal(v.counts.legacyClaimedSent, 1);
  const recent = recentMessages({out: f.archive, limit: 8}); assert.deepEqual(recent.messages.map(x => x.text), ['早安千星', '早安', '被撤回重放', '重放后的新回复', '昨天我们说到哪', '上次说到晚安', '我喜欢甜豆花', '记住啦']); assert.ok(recent.messages.every(x => !x.text.includes('群里')));
  const ownerHistory = queryHistory({out: f.archive, query: '重放', type: 'private', limit: 20}); assert.equal(ownerHistory.items.length, 2); const replayed = ownerHistory.items.find(x => x.origin_kind === 'qq-user'); assert.equal(replayed.platform_message_id, 'p-old'); assert.equal(replayed.status, 'delivered');
  const group = queryHistory({out: f.archive, type: 'group', conversationId: 'g1'}); assert.equal(group.items.length, 2); assert.equal(queryHistory({out: f.archive, query: '睡了吗'}).items.length, 0);
});

test('增量幂等、历史续聊和已有记忆去重/冲突计划', () => {
  const f = fixture(); importArchive({dataRoot: f.data, out: f.archive});
  const first = incrementalSync({dataRoot: f.data, out: f.archive}); assert.equal(first.changedFiles, 0); assert.equal(first.messagesAffected, 0);
  appendNewFrame(f); const second = incrementalSync({dataRoot: f.data, out: f.archive}); assert.equal(second.changedFiles, 1); assert.equal(second.changedSessions, 1); assert.equal(second.messagesAffected, 2); assert.equal(fs.readFileSync(f.archive).length>0, true);
  const third = incrementalSync({dataRoot: f.data, out: f.archive}); assert.equal(third.changedFiles, 0); assert.equal(third.messagesAffected, 0);
  const recent = recentMessages({out: f.archive, limit: 4}); assert.deepEqual(recent.messages.map(x => x.text), ['昨天我们说到哪', '上次说到晚安', '我喜欢甜豆花', '记住啦'].slice(-2).concat(['睡了吗', '还没，正要睡']));
  const v = verifyArchive({out: f.archive}); assert.equal(v.ok, true); assert.equal(v.counts.incoming, 6); assert.equal(v.counts.finalReplyCandidates, 6);
  const plan = memoryPlan({out: f.archive, existing: f.memory}); assert.deepEqual(plan.summary, {messagesConsidered: 5, uniqueCandidateTexts: 5, add: 3, duplicate: 1, conflict: 1});
  assert.equal(plan.plan.find(x => x.action === 'review_conflict').existingId, 'e2'); assert.equal(plan.plan.filter(x => x.action === 'skip_duplicate').length, 1);
});

test('撤回后的旧分支不进入最近续聊；验证能发现附件被篡改', () => {
  const f = fixture(); importArchive({dataRoot: f.data, out: f.archive});
  const recent = recentMessages({out: f.archive, limit: 20}); assert.ok(recent.messages.some(x => x.text === '重放后的新回复')); assert.ok(!recent.messages.some(x => x.text === '旧分支回复')); assert.ok(!recent.messages.some(x => x.origin_kind.includes('group')));
  const imgPath = path.join(f.data, 'worlds', 'default', 'room', 'art.png'); fs.writeFileSync(imgPath, 'tampered'); const v = verifyArchive({out: f.archive}); assert.equal(v.ok, false); assert.ok(v.errors.some(x => x.includes('content hash mismatch')));
});

test('旧 QQ 预检区分附件不存在与实际读取失败', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const image = path.join(f.room, 'art.png');
  const readFile = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === image) throw Object.assign(new Error('fixture denied access'), { code: 'EACCES' });
    return readFile(file, ...args);
  });

  assert.throws(() => preflight({ dataRoot: f.data }), {
    code: 'EACCES',
    message: '旧 QQ 附件无法读取（EACCES）',
  });
  assert.equal(fs.existsSync(f.archive), false);

  fs.unlinkSync(image);
  const report = preflight({ dataRoot: f.data });
  assert.equal(report.mediaSummary.outboundPresent, 0);
  assert.equal(report.mediaSummary.outboundMissing, 1);
});

test('写入失败关闭临时 QQ 档案并清除 SQLite 日志，修正来源后可以重试', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const original = fs.readFileSync(f.file);
  const [header] = readZstdLines(f.file).lines;
  const events = f.events.map(event => event.data?.id === 'm3'
    ? { ...event, data: { ...event.data, id: { invalid: true } } }
    : event);
  const lines = [header, ...events.map(event => JSON.stringify(event))].join('\n') + '\n';
  fs.writeFileSync(f.file, zstdCompressSync(Buffer.from(lines)));

  const options = { dataRoot: f.data, out: f.archive };
  assert.throws(() => importArchive(options), /SQLite parameter/u);
  assert.equal(fs.existsSync(f.archive), false);
  const staged = fs.readdirSync(f.root).filter(name => name.startsWith(path.basename(f.archive) + '.tmp-'));
  assert.deepEqual(staged.map(name => name.endsWith('-journal') ? 'SQLite journal' : 'staged archive'), []);

  fs.writeFileSync(f.file, original);
  assert.equal(importArchive(options).ok, true);
  assert.equal(verifyArchive({ out: f.archive }).ok, true);
});

test('旧 QQ 增量写入失败保留现有档案，修正后可继续同步', (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const options = { dataRoot: f.data, out: f.archive };
  importArchive(options);
  const originalArchive = fs.readFileSync(f.archive);
  const originalSource = fs.readFileSync(f.file);
  const [header] = readZstdLines(f.file).lines;
  const malformed = f.events.map(event => event.data?.id === 'm3'
    ? { ...event, data: { ...event.data, id: { invalid: true } } }
    : event);
  fs.writeFileSync(f.file, zstdCompressSync(Buffer.from(
    [header, ...malformed.map(event => JSON.stringify(event))].join('\n') + '\n',
  )));

  assert.throws(() => incrementalSync(options), /SQLite parameter/u);
  assert.deepEqual(fs.readFileSync(f.archive), originalArchive);
  assert.equal(fs.existsSync(f.archive + '-journal'), false);
  fs.writeFileSync(f.file, originalSource);
  appendNewFrame(f);
  assert.equal(incrementalSync(options).messagesAffected > 0, true);
  assert.equal(verifyArchive({ out: f.archive }).ok, true);
});
