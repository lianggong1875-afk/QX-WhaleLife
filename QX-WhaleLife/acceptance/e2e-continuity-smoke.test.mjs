// QX-WhaleLife 多回合 + 并发读写端到端冒烟测试。
// 只使用真实模块（openArbiter / openContinuitySettings / openHippocampus）与 os.tmpdir() 隔离目录；
// 不读真实数据库、不调用模型、不发任何外部网络请求。所有夹具与断言都只看公开行为。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {Worker} from 'node:worker_threads';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {openArbiter} from '../continuity/arbiter.mjs';
import {openContinuitySettings, QX_OWNER} from '../continuity/settings.mjs';
import {openHippocampus} from '../continuity/hippocampus.mjs';
import {claim, semanticFixture} from '../continuity/tests/semantic-fixture.mjs';
import {appendRecallItems, recallValue} from '../memory/cloud.mjs';

const DAY = 86_400_000;
const START = Date.parse('2026-01-05T04:00:00Z');
const SESSION = 'web_'+'9'.repeat(32);

// —— 全局网络闸：整个测试文件运行期间，任何 fetch / http / https / net / tls 出网都会被记下并抛错 ——
const NET_CALLS = [];
const NET_ORIGINALS = [];
function blockNet(target, key, label) {
  NET_ORIGINALS.push([target, key, target[key]]);
  target[key] = (...args) => {
    const first = args[0] ?? '';
    const where = typeof first === 'string' ? first : first.url ?? first.hostname ?? first.host ?? first.port ?? '';
    NET_CALLS.push(label+' '+String(where).slice(0, 120));
    throw new Error('冒烟测试禁止发起外部网络请求：'+label);
  };
}
blockNet(globalThis, 'fetch', 'fetch');
blockNet(http, 'request', 'http.request');
blockNet(http, 'get', 'http.get');
blockNet(https, 'request', 'https.request');
blockNet(https, 'get', 'https.get');
blockNet(net, 'connect', 'net.connect');
blockNet(net, 'createConnection', 'net.createConnection');
blockNet(tls, 'connect', 'tls.connect');
after(() => {
  for (let i = NET_ORIGINALS.length-1; i >= 0; i--) {const [target, key, original] = NET_ORIGINALS[i]; target[key] = original;}
  NET_ORIGINALS.length = 0;
  assert.deepEqual(NET_CALLS, [], '冒烟测试全程不允许出现外部网络调用');
});

function msgRow(n, text, ts, extra = {}) {
  return {id: 'event-'+n, session: SESSION, peer: SESSION, account: 'local', channel: 'web', type: 'message', role: 'user',
    persona_id: 'qx', external_message_id: 'web_user_'+n,
    origin: {channel: 'web', plugin: 'core', platform: '控制台', action: '接收消息'}, text, ts, ...extra};
}

function bootStack(root, now) {
  const memory = openArbiter(root, QX_OWNER, {now});
  let settings = null;
  try {
    settings = openContinuitySettings(root);
    const hip = openHippocampus(settings.db, QX_OWNER, {memory, now});
    let closed = false;
    return {memory, settings, hip, close() {
      if (closed)return; closed = true; try {settings.close()} finally {memory.close()}
    }};
  } catch (error) {
    try {settings?.close()} catch {}
    try {memory.close()} catch {}
    throw error;
  }
}

// LIFO 清理：先登记的（临时目录 rm）最后跑，随后登记的资源先 close；重复 close 是幂等的。
function trackClose(t) {
  const closers = [];
  t.after(() => {
    let first = null;
    for (const fn of closers.reverse()) {try {fn()} catch (e) {first ??= e;}}
    if (first)throw first;
  });
  return fn => closers.push(fn);
}

function assertLedgerClean(stack) {
  assert.equal(stack.settings.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(stack.settings.db.prepare('PRAGMA foreign_key_check').all(), []);
}

test('场景1：多回合写入→召回→修订取代→重开 SQLite 后默认只召回新版、历史模式可追溯旧版', t => {
  const root = mkdtempSync(join(tmpdir(), 'qx-e2e-multi-'));
  const onClose = trackClose(t);
  onClose(() => rmSync(root, {recursive: true, force: true}));
  let at = START;
  const now = () => at;
  let stack = bootStack(root, now);
  onClose(() => stack.close());

  const writer = semanticFixture(stack.memory, QX_OWNER, now);
  let serial = 0;
  const write = (text, ...operations) => {
    const row = msgRow(serial++, text, at);
    return writer.approve(row, ...operations);
  };

  // 连续 4 轮写入：两条偏好、一条共同约定、一条事件
  const coffee = '我平时喜欢喝美式咖啡。';
  const r1 = write(coffee, claim('preference', coffee));
  assert.equal(r1.status, 'applied'); assert.ok(r1.id); assert.equal(r1.kind, 'preference');
  const oldId = r1.id;

  at += 60_000;
  const pen = '我平时偏爱用钢笔写日记。';
  const r2 = write(pen, claim('preference', pen));
  assert.equal(r2.status, 'applied'); assert.ok(r2.id);
  const penId = r2.id;

  at += 60_000;
  const plan = '我们说好这周六去湖边看白鹭。';
  const r3 = write(plan, claim('commitment', plan, {subject: 'joint'}));
  assert.equal(r3.status, 'applied'); assert.ok(r3.id); assert.equal(r3.kind, 'commitment');

  at += 60_000;
  const balcony = '我周末整理了阳台的花架。';
  const r4 = write(balcony, claim('event', balcony));
  assert.equal(r4.status, 'applied'); assert.ok(r4.id); assert.equal(r4.kind, 'event');

  // 修订前：按偏好召回命中旧版咖啡偏好
  assert.deepEqual(stack.hip.recall('我喜欢喝什么咖啡？', {rankedIds: [oldId]}).map(x => x.id), [oldId]);

  // 第 5 轮：新版本取代旧偏好
  at += 60_000;
  const newCoffee = '我现在更喜欢喝手冲咖啡了。';
  const revised = writer.approve(msgRow(serial++, newCoffee, at),
    {...claim('preference', newCoffee), action: 'revise', record: oldId});
  assert.equal(revised.status, 'applied');
  assert.equal(revised.changed, true);
  const newId = revised.id ?? revised.record?.id;
  assert.ok(newId); assert.notEqual(newId, oldId);

  // 取代后的当前视图与历史：旧版保留为 superseded，新版为 current
  assert.equal(stack.memory.current(oldId), null);
  assert.equal(stack.memory.current(newId)?.text, newCoffee);
  const beforeReopen = stack.memory.records({history: true});
  assert.equal(beforeReopen.find(x => x.id === oldId)?.status, 'superseded');
  assert.equal(beforeReopen.find(x => x.id === newId)?.status, 'current');
  assert.deepEqual(stack.memory.history(oldId).changes.map(x => x.action), ['created', 'superseded']);
  assert.equal(stack.hip.explain(oldId).record.status, 'superseded');
  const counts = stack.memory.status().counts;
  assert.equal(counts.current, 4);
  assert.equal(counts.superseded, 1);
  assert.equal(stack.memory.status().total, 5);

  // 关闭全部 SQLite 连接再重新打开
  stack.close();
  assert.deepEqual(readdirSync(root).sort(), ['qx-memory.sqlite']);
  stack = bootStack(root, now);
  const memory = stack.memory, hip = stack.hip;

  // 默认召回：只有新版
  const def = hip.recall('我现在喜欢喝什么咖啡？', {rankedIds: [newId, oldId]});
  assert.deepEqual(def.map(x => x.id), [newId]);
  assert.equal(def[0].status, 'current');
  assert.ok(!def.some(x => x.id === oldId));

  // 历史模式：旧版（superseded）与新版（current）都追溯得到
  const hist = hip.recall('以前我喜欢喝什么咖啡？', {period: 'history', rankedIds: [newId, oldId]});
  assert.deepEqual(new Set(hist.map(x => x.id)), new Set([oldId, newId]));
  assert.equal(hist.find(x => x.id === oldId)?.status, 'superseded');
  assert.equal(hist.find(x => x.id === newId)?.status, 'current');
  const histNoRanked = hip.recall('以前我喜欢喝什么咖啡？', {period: 'history'});
  assert.ok(histNoRanked.some(x => x.id === oldId) && histNoRanked.some(x => x.id === newId));

  // 重开后其余事实完好、状态无脏
  assert.equal(hip.explain(oldId).record.status, 'superseded');
  assert.deepEqual(memory.history(oldId).changes.map(x => x.action), ['created', 'superseded']);
  assert.ok(hip.recall('钢笔写日记', {rankedIds: [penId]}).some(x => x.id === penId));
  assert.equal(memory.status().counts.current, 4);
  assert.equal(memory.status().counts.superseded, 1);
  assert.equal(memory.status().counts.candidate, 0);
  assert.equal(memory.status().total, 5);
  assertLedgerClean(stack);
  assert.deepEqual(NET_CALLS, []);
});

test('场景2：同一数据库下私聊 owner 与群聊 owner 严格隔离，非 owner 不能读或改写私聊记忆', t => {
  const root = mkdtempSync(join(tmpdir(), 'qx-e2e-isolation-'));
  const onClose = trackClose(t);
  onClose(() => rmSync(root, {recursive: true, force: true}));
  const at = START+5*60_000;
  const now = () => at;

  const ownerStack = bootStack(root, now);
  onClose(() => ownerStack.close());
  const groupMemory = openArbiter(root, 'qq-group-218', {now});
  onClose(() => groupMemory.close());
  const groupSettings = openContinuitySettings(root);
  onClose(() => groupSettings.close());
  const groupHip = openHippocampus(groupSettings.db, 'qq-group-218', {memory: groupMemory, now});
  assert.ok(groupHip);

  const {memory, hip} = ownerStack;

  // owner 私聊写入一条私有偏好
  const ownerText = '我平时喜欢喝陈皮普洱。';
  const writer = semanticFixture(memory, QX_OWNER, now);
  const owned = writer.approve(msgRow(1, ownerText, at-30_000), claim('preference', ownerText));
  assert.equal(owned.status, 'applied');
  const prefId = owned.id;
  assert.ok(prefId);
  assert.equal(memory.status().total, 1);

  // 群聊/外部来源的回合不能混入 owner 账本
  const twice = memory.records({history: true, includeCandidates: true}).length;
  const rejectedRows = [
    {...msgRow(91, '群里有人冒充我说喜欢陈皮普洱。', at-20_000), channel: 'qq'},
    {...msgRow(92, '群里有人冒充我说喜欢陈皮普洱。', at-20_000), groupId: '218', peer: 'group-218'},
    {...msgRow(93, '群里有人冒充我说喜欢陈皮普洱。', at-20_000), context_scope: 'communal'},
    {...msgRow(94, '群里有人冒充我说喜欢陈皮普洱。', at-20_000), metadata: {identity: {groupId: 7}}},
  ];
  for (const row of rejectedRows) {
    assert.equal(writer.prepare(row).status, 'ignored', '群聊来源回合不得进入 owner 语义队列');
  }
  assert.equal(memory.records({history: true, includeCandidates: true}).length, twice);

  // 另一个 owner（群聊分区）往同一数据库写自己的内容
  const groupText = '群里大家约好周六去爬山。';
  const groupNote = groupMemory.recordOwnerNote({kind: 'commitment', text: groupText});
  assert.equal(groupNote.inserted, true);
  assert.ok(groupNote.id);
  assert.equal(groupMemory.status().total, 1);
  assert.equal(groupMemory.current(groupNote.id)?.text, groupText);

  // 双向查询互不可见
  assert.deepEqual(memory.search(groupText), []);
  assert.deepEqual(groupMemory.search(ownerText), []);
  assert.deepEqual(hip.recall(groupText, {rankedIds: [groupNote.id]}), []);
  assert.deepEqual(groupHip.recall(ownerText, {rankedIds: [prefId]}), []);
  assert.equal(groupMemory.current(prefId), null);
  assert.equal(memory.records({history: true}).some(x => x.id === groupNote.id), false);
  assert.equal(groupMemory.records({history: true}).some(x => x.id === prefId), false);
  // owner 自己的记录仍可正常召回
  assert.ok(hip.recall('陈皮普洱', {rankedIds: [prefId]}).some(x => x.id === prefId));

  // 跨 owner 复用海马体连接会被拒绝
  assert.throws(() => openHippocampus(groupSettings.db, 'qq-group-218', {memory, now}), /记忆账户不匹配/u);
  assert.throws(() => openHippocampus(ownerStack.settings.db, QX_OWNER, {memory: groupMemory, now}), /记忆账户不匹配/u);

  // 非 owner 对 owner 记录的改、删、恢复、审核、修订全部失败
  assert.throws(() => groupMemory.correct(prefId, {text: '篡改'}), /记录已变化，请重新核对/u);
  assert.throws(() => groupMemory.retire(prefId), /记录已变化，请重新核对/u);
  assert.throws(() => groupMemory.restore(prefId), /记录已变化，请重新核对/u);
  assert.throws(() => groupMemory.review(prefId, false), /原始记录不存在或已撤回/u);
  assert.throws(() => groupHip.revise(prefId, {action: 'correct', text: '篡改'}), /记忆已变化/u);

  // 篡改尝试之后 owner 权威记忆原样不动
  assert.equal(memory.current(prefId)?.text, ownerText);
  assert.equal(memory.history(prefId).changes.length, 1);
  assert.equal(memory.status().total, 1);
  assert.equal(groupMemory.status().total, 1);
  assert.ok(hip.recall('陈皮普洱', {rankedIds: [prefId]}).some(x => x.id === prefId));
  assert.deepEqual(readdirSync(root).sort(), ['qx-memory.sqlite']);
  assertLedgerClean(ownerStack);
  assert.deepEqual(NET_CALLS, []);
});

test('场景3：临时否定 state 遮蔽冲突偏好但不删除原记录，过期后偏好自动恢复', t => {
  // 说明：海马体 masking 只作用于无 claim 的 legacy/owner 手记行；这里走公开的
  // recordOwnerNote（写入偏好）+ preview/import（写入带过期时间的临时 state）路线。
  const root = mkdtempSync(join(tmpdir(), 'qx-e2e-masking-'));
  const onClose = trackClose(t);
  onClose(() => rmSync(root, {recursive: true, force: true}));
  let at = START+10*60_000;
  const now = () => at;
  const stack = bootStack(root, now);
  onClose(() => stack.close());
  const {memory, hip} = stack;

  // 1) 持久偏好（无 claim 手记）
  const prefText = '我喜欢咖啡。';
  const pref = memory.recordOwnerNote({kind: 'preference', text: prefText});
  assert.equal(pref.inserted, true);
  const prefId = pref.id;
  assert.ok(prefId);
  assert.deepEqual(hip.recall('我喜欢咖啡吗？', {rankedIds: [prefId]}).map(x => x.id), [prefId]);

  // 2) 导入一条短期否定状态：最近睡眠不好，暂时不喝咖啡
  const stateText = '我最近睡眠不好，暂时不喝咖啡。';
  const stateAt = at;
  const files = [{name: 'preferences.jsonl', text: JSON.stringify({kind: 'state', scope: 'private', status: 'current',
    text: stateText, observedAt: new Date(stateAt).toISOString()})+'\n'}];
  const preview = memory.preview(files);
  assert.ok(preview?.digest);
  const receipt = memory.import(files, preview.digest);
  assert.equal(receipt.inserted, 1);
  const stateRow = memory.records().find(r => r.kind === 'state');
  assert.ok(stateRow, '导入的临时 state 应成为当前记录');
  assert.equal(stateRow.text, stateText);
  assert.equal(stateRow.status, 'current');
  assert.equal(stateRow.expiresAt, stateAt+7*DAY);
  const stateId = stateRow.id;

  // state 有效期内：召回只看得到 state；冲突标记为 temporary；偏好原记录仍在
  const masked = hip.recall('我喜欢咖啡吗？');
  assert.deepEqual(masked.map(x => x.id), [stateId]);
  assert.equal(masked[0].kind, 'state');
  assert.ok(hip.recall('最近睡眠不好暂时不喝咖啡').some(x => x.id === stateId));
  const conflicts = hip.view().conflicts;
  assert.equal(conflicts.length, 1);
  const conflict = conflicts[0];
  assert.equal(conflict.kind, 'temporary');
  assert.equal(conflict.status, 'temporary');
  assert.equal(conflict.text, '暂时按最近的状态处理，偏好仍保留。');
  assert.equal(conflict.id, stateId);
  assert.ok(conflict.evidence.includes(prefId) && conflict.evidence.includes(stateId));
  assert.equal(memory.current(prefId)?.text, prefText, '遮蔽不是删除：持久偏好必须原样保留');
  assert.equal(memory.records().find(x => x.id === prefId)?.status, 'current');
  assert.ok(memory.status().counts.current >= 2);

  // 3) 时间推进到 7 天有效期终点（expiresAt 处即不再生效）：偏好自动恢复
  at = stateAt+7*DAY;
  const restored = hip.recall('我喜欢咖啡吗？', {rankedIds: [prefId]});
  assert.deepEqual(restored.map(x => x.id), [prefId]);
  const after = hip.recall('我喜欢咖啡吗？');
  assert.ok(!after.some(x => x.id === stateId), '过期的 state 不应再出现在默认召回里');
  assert.equal(hip.view().conflicts.length, 0);
  const archived = hip.archive('睡眠不好');
  assert.ok(archived.some(x => x.id === stateId && x.status === 'expired'));
  assert.equal(memory.current(prefId)?.text, prefText);
  assertLedgerClean(stack);
  assert.deepEqual(NET_CALLS, []);
});

function workerSource() {
  const arbiter = new URL('../continuity/arbiter.mjs', import.meta.url).href;
  const settings = new URL('../continuity/settings.mjs', import.meta.url).href;
  const hippocampus = new URL('../continuity/hippocampus.mjs', import.meta.url).href;
  const fixture = new URL('../continuity/tests/semantic-fixture.mjs', import.meta.url).href;
  return [
    "import {parentPort,workerData as d} from 'node:worker_threads';",
    "import {openArbiter} from "+JSON.stringify(arbiter)+";",
    "import {openContinuitySettings,QX_OWNER} from "+JSON.stringify(settings)+";",
    "import {openHippocampus} from "+JSON.stringify(hippocampus)+";",
    "import {claim,semanticFixture} from "+JSON.stringify(fixture)+";",
    "globalThis.fetch=()=>{throw new Error('冒烟测试禁止外部网络请求')};",
    "const errors=[],out={};let steps=0,memory=null,settings=null;",
    "const at=d.at,now=()=>at;",
    "try{",
    "  memory=openArbiter(d.root,QX_OWNER,{now});",
    "  settings=openContinuitySettings(d.root);",
    "  const hip=openHippocampus(settings.db,QX_OWNER,{memory,now});",
    "  const writer=semanticFixture(memory,QX_OWNER,now);",
    "  const row=t=>({...d.base,id:t.id,external_message_id:t.ext,text:t.text,ts:t.ts});",
    "  if(d.role==='dup'||d.role==='unique'){",
    "    for(const t of d.turns){",
    "      try{",
    "        const r=writer.approve(row(t),claim(t.kind,t.text,t.opts??{}));",
    "        out[t.id]={status:r.status,id:r.id??(r.record?r.record.id:null)};",
    "        steps++;",
    "      }catch(e){errors.push(d.role+' '+t.id+': '+String((e&&e.message)||e));}",
    "    }",
    "  }else if(d.role==='reader'){",
    "    for(let i=0;i<d.loops;i++){",
    "      try{",
    "        const a=hip.recall('我喜欢喝什么？',{limit:5});",
    "        const b=memory.records({history:true});",
    "        const c=memory.records();",
    "        if(!Array.isArray(a)||!Array.isArray(b)||!Array.isArray(c))throw new Error('读取结果不是数组');",
    "        out.reads=(out.reads??0)+1;out.lastSeen=b.length;steps++;",
    "      }catch(e){errors.push('reader '+i+': '+String((e&&e.message)||e));}",
    "      await new Promise(r=>setTimeout(r,d.pause??3));",
    "    }",
    "  }else if(d.role==='retract'){",
    "    try{out.retracted=writer.retract('web',d.session,d.target);steps++;}",
    "    catch(e){errors.push('retract: '+String((e&&e.message)||e));}",
    "  }",
    "}catch(e){errors.push('open: '+String((e&&e.stack)||e));}",
    "finally{",
    "  try{if(settings)settings.close();}catch(e){errors.push('close settings: '+String((e&&e.message)||e));}",
    "  try{if(memory)memory.close();}catch(e){errors.push('close memory: '+String((e&&e.message)||e));}",
    "  parentPort.postMessage({role:d.role,steps,errors,out});",
    "}",
  ].join('\n');
}

test('场景4：worker 真并发读写/撤回/重复摄入——无 SQLITE_BUSY 崩溃，重复 turn 不产生重复权威记录', async t => {
  const root = mkdtempSync(join(tmpdir(), 'qx-e2e-concurrent-'));
  const onClose = trackClose(t);
  onClose(() => rmSync(root, {recursive: true, force: true}));
  const at = START+30*60_000;
  const now = () => at;
  const session = 'web_'+'a'.repeat(32);
  const baseRow = {session, peer: session, account: 'local', channel: 'web', type: 'message', role: 'user', persona_id: 'qx',
    origin: {channel: 'web', plugin: 'core', platform: '控制台', action: '接收消息'}};

  // 1) 主线程先建全表 + 预置：一条 owner 基线偏好、一条稍后要被撤回的 web 语义记录
  let initial = bootStack(root, now);
  onClose(() => initial.close());
  const writer0 = semanticFixture(initial.memory, QX_OWNER, now);
  const baseText = '我平时喜欢喝茉莉花茶。';
  const baseNote = initial.memory.recordOwnerNote({kind: 'preference', text: baseText});
  assert.equal(baseNote.inserted, true);
  const seedText = '我每天清晨都会写晨间日记。';
  const seed = writer0.approve({...baseRow, id: 'event-seed', external_message_id: 'web_seed_0001', text: seedText, ts: at-600_000},
    claim('preference', seedText));
  assert.equal(seed.status, 'applied');
  const seedId = seed.id ?? seed.record?.id;
  assert.ok(seedId);
  initial.close();
  assert.deepEqual(readdirSync(root).sort(), ['qx-memory.sqlite']);

  // 2) 5 个独立 worker 同时打开各自 SQLite 连接（真并发）；dup 两个 worker 提交完全相同的 turnId/sourceId
  const dupTurns = [
    {id: 'event-dup-1', ext: 'web_dup_0001', text: '我平时喜欢喝桂花乌龙。', kind: 'preference', ts: at-50_000},
    {id: 'event-dup-2', ext: 'web_dup_0002', text: '我们说好周日去书店。', kind: 'commitment', opts: {subject: 'joint'}, ts: at-40_000},
  ];
  const uniqueTurns = [
    {id: 'event-uniq-1', ext: 'web_uniq_0001', text: '我平时喜欢用檀香味的墨水。', kind: 'preference', ts: at-30_000},
    {id: 'event-uniq-2', ext: 'web_uniq_0002', text: '我们说好下周三去图书馆还书。', kind: 'commitment', opts: {subject: 'joint'}, ts: at-20_000},
    {id: 'event-uniq-3', ext: 'web_uniq_0003', text: '我周末整理了书房的旧书架。', kind: 'event', ts: at-10_000},
  ];
  const specs = [
    {root, at, base: baseRow, role: 'dup', turns: dupTurns},
    {root, at, base: baseRow, role: 'dup', turns: dupTurns},
    {root, at, base: baseRow, role: 'unique', turns: uniqueTurns},
    {root, at, base: baseRow, role: 'reader', loops: 40, pause: 2},
    {root, at, base: baseRow, role: 'retract', session, target: 'event-seed'},
  ];
  const source = workerSource();
  const workerUrl = new URL('data:text/javascript;base64,'+Buffer.from(source, 'utf8').toString('base64'));
  const workers = specs.map(spec => new Worker(workerUrl, {workerData: spec}));
  let outputs;
  try {
    outputs = (await Promise.all(workers.map(w => once(w, 'message')))).map(([message]) => message);
  } finally {
    await Promise.all(workers.map(w => w.terminate()));
  }

  // 3) 并发期间所有 worker 零报错（尤其不得出现 SQLITE_BUSY）
  assert.equal(outputs.length, 5);
  for (const output of outputs) {
    assert.deepEqual(output.errors, [], output.role+' 并发期间报错：'+JSON.stringify(output.errors));
    assert.ok(output.steps>0, output.role+' worker 没有完成任何步骤');
  }
  const readers = outputs.filter(o => o.role === 'reader');
  assert.equal(readers.length, 1);
  assert.ok(readers[0].out.reads>0, 'reader 没读到任何结果');

  // 重复摄入：同一个 turnId/sourceId 的两个并发提交里恰好一个 applied，另一个 duplicate/conflict
  const dupOutputs = outputs.filter(o => o.role === 'dup');
  assert.equal(dupOutputs.length, 2);
  for (const turn of dupTurns) {
    const statuses = dupOutputs.map(o => o.out[turn.id]?.status);
    assert.equal(statuses.filter(s => s === 'applied').length, 1, turn.id+' 应恰好一个 applied，实际 '+JSON.stringify(statuses));
    const loser = statuses.find(s => s !== 'applied');
    assert.ok(['duplicate', 'conflict'].includes(loser), turn.id+' 另一个提交的状态应为 duplicate/conflict，实际 '+loser);
  }
  const uniqueOutput = outputs.find(o => o.role === 'unique');
  for (const turn of uniqueTurns) {
    assert.equal(uniqueOutput.out[turn.id]?.status, 'applied', turn.id+' 独立写入应成功');
  }
  const retractOutput = outputs.find(o => o.role === 'retract');
  assert.equal(retractOutput.out.retracted, true, '预置 web 原话应被撤回');

  // 4) 主线程重开检查：权威记录数量确定、无重复、撤回生效、数据无脏
  const finalStack = bootStack(root, now);
  onClose(() => finalStack.close());
  const {memory, hip} = finalStack;
  const all = memory.records({history: true, includeCandidates: true});
  const kept = [baseText, ...dupTurns.map(x => x.text), ...uniqueTurns.map(x => x.text)];
  for (const text of kept) {
    assert.equal(all.filter(r => r.text === text).length, 1, '重复摄入不应产生重复权威记录：'+text);
  }
  assert.equal(all.length, kept.length, '除预期可见的 6 条外不应出现多余记录');
  assert.ok(!all.some(r => r.text === seedText), '被撤回的语义来源不应继续出现在可见记录里');
  const byText = Object.fromEntries(all.map(r => [r.text, r]));
  assert.equal(byText[baseText].status, 'current');
  for (const turn of dupTurns)assert.equal(byText[turn.text].status, 'current');
  for (const turn of uniqueTurns)assert.equal(byText[turn.text].status, 'current');

  const counts = memory.status().counts;
  assert.equal(counts.current, 6);
  assert.equal(counts.superseded, 1);
  assert.equal(counts.candidate, 0);
  assert.equal(memory.status().total, 7, '总数应含被撤回后保留为 superseded 的那 1 条');
  // 撤回不等于删除：底层 qx_memories 仍保留 superseded 行，原话回执状态为 withdrawn
  assert.equal(finalStack.settings.db.prepare('SELECT status FROM qx_memories WHERE owner=? AND id=?').get(QX_OWNER, seedId)?.status, 'superseded');
  assert.equal(finalStack.settings.db.prepare('SELECT state FROM qx_semantic_receipts WHERE owner=? AND nativeId=?').get(QX_OWNER, 'event-seed')?.state, 'withdrawn');
  assert.equal(memory.current(seedId), null);
  assert.deepEqual(memory.search('晨间日记'), []);

  // 去重后的记录仍可正常召回；被撤回的不出现在默认召回
  const dupPref = byText[dupTurns[0].text];
  const hits = hip.recall('桂花乌龙', {rankedIds: [dupPref.id]});
  assert.deepEqual(hits.map(x => x.id), [dupPref.id]);
  assert.equal(hip.recall('晨间日记', {rankedIds: [seedId]}).length, 0);

  assertLedgerClean(finalStack);
  assert.deepEqual(NET_CALLS, []);
});

test('场景5：极小条数与字符预算下召回严格受限；清零外部凭证后整条链路仍只靠本地', t => {
  // 外部凭证守卫：临时清空常见的云端模型 key，整套写入/召回/预算裁剪不依赖任何外部凭证；结束后恢复
  const CRED_VARS = ['OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
    'GOOGLE_GENERATIVE_AI_API_KEY', 'DASHSCOPE_API_KEY', 'XAI_API_KEY', 'ZHIPU_API_KEY', 'ZHIPUAI_API_KEY',
    'MOONSHOT_API_KEY', 'OPENROUTER_API_KEY', 'SILICONFLOW_API_KEY', 'QWEN_API_KEY', 'GROQ_API_KEY'];
  const saved = {};
  for (const key of CRED_VARS) {if (Object.hasOwn(process.env, key)) {saved[key] = process.env[key]; delete process.env[key];}}

  const root = mkdtempSync(join(tmpdir(), 'qx-e2e-budget-'));
  const onClose = trackClose(t);
  onClose(() => rmSync(root, {recursive: true, force: true}));
  let at = START;
  const now = () => at;
  const stack = bootStack(root, now);
  onClose(() => stack.close());
  const {memory, hip} = stack;

  try {
    // 14 条相似偏好：逐条写入、时间递增
    const ids = [];
    for (let i = 1; i <= 14; i++) {
      at = START+i*60_000;
      const text = '我平时喜欢云杉香味的第'+i+'款蜡烛。';
      const note = memory.recordOwnerNote({kind: 'preference', text});
      assert.equal(note.inserted, true, '第 '+i+' 条应写入');
      ids.push(note.id);
    }
    assert.equal(new Set(ids).size, 14);
    assert.equal(memory.status().total, 14);
    at = START+DAY;

    // 条数预算：limit 严格生效，且被上限截到 12
    const two = hip.recall('云杉', {limit: 2});
    assert.equal(two.length, 2);
    assert.equal(new Set(two.map(x => x.id)).size, 2);
    assert.ok(two.every(x => x.text.includes('云杉')));
    const twelve = hip.recall('云杉', {limit: 999});
    assert.equal(twelve.length, 12, 'limit 超过上限时应被截到 12');
    assert.equal(new Set(twelve.map(x => x.id)).size, 12);
    assert.equal(hip.recall('云杉', {limit: 12}).length, 12);
    assert.deepEqual(hip.recall('云杉', {limit: 0}), [], 'limit=0 时一条都不应返回');

    // 字符预算（ambient=410）：能塞的条数严格受 JSON 序列化长度约束
    const ambient = [];
    const ambientStats = {};
    appendRecallItems(ambient, twelve, {mode: 'ambient', stats: ambientStats});
    assert.equal(ambientStats.duplicate, 0);
    assert.equal(ambientStats.added+ambientStats.trimmed, twelve.length);
    assert.equal(ambient.length, ambientStats.added);
    assert.ok(ambientStats.added>0 && ambientStats.trimmed>0, '极小预算下应有装得下的和装不下的');
    const ambientSize = [...JSON.stringify(ambient.map(item => item.value))].length;
    assert.ok(ambientSize <= 410, 'ambient 预算内超出 410：'+ambientSize);
    // 严格受限：任何一条被裁掉的行，若再硬塞进来都会超出预算
    for (const row of twelve) {
      if (ambient.some(item => item.id === row.id))continue;
      const stretched = [...JSON.stringify([...ambient.map(item => item.value), recallValue(row)])].length;
      assert.ok(stretched>410, '被裁的行 '+row.id+' 其实还塞得下（'+stretched+'），预算没有严格截断');
    }

    // 默认预算（720）：比 ambient 宽，但仍会截断
    const normal = [];
    const normalStats = {};
    appendRecallItems(normal, twelve, {stats: normalStats});
    assert.equal(normalStats.duplicate, 0);
    assert.equal(normalStats.added+normalStats.trimmed, twelve.length);
    assert.ok(normalStats.added>ambientStats.added, '默认预算应比 ambient 装得更多');
    assert.ok(normalStats.trimmed>0);
    const normalSize = [...JSON.stringify(normal.map(item => item.value))].length;
    assert.ok(normalSize <= 720, '默认预算内超出 720：'+normalSize);

    // 已经占满预算的占位条目：一条也塞不进，原占位不被改动
    const filler = 'x'.repeat(380);
    const pinned = [{id: 'pinned', value: {占位: filler}}];
    const pinnedBefore = JSON.stringify(pinned);
    const pinnedStats = {};
    appendRecallItems(pinned, twelve.slice(0, 2), {mode: 'ambient', stats: pinnedStats});
    assert.equal(pinned.length, 1);
    assert.equal(JSON.stringify(pinned), pinnedBefore);
    assert.equal(pinnedStats.added, 0);
    assert.equal(pinnedStats.trimmed, 2);

    assertLedgerClean(stack);
    assert.deepEqual(NET_CALLS, [], '预算与召回链路不应触发任何网络调用');
  } finally {
    for (const [key, value] of Object.entries(saved))process.env[key] = value;
  }
});
