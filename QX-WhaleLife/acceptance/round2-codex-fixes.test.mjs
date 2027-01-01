// Focused regression tests for Round 2 review findings:
// - P1-01: natural-language letter & recall access (reminders, compound refusals, double negations,
//          polar questions, deferred reading, multi-target mixed allow/deny, reported speech, autonomy)
// - P1-02: QQ conversation continuity across auto-recall, tool calls, empty queries, pause/resume,
//          model switch, restart, memory retraction, and budget-based history selection (no slice(-3))
// - P1-03: arbiter cache mutation isolation, cross-connection invalidation, transaction rollback,
//          clock advance/rewind, expiry/future boundaries, and multi-owner isolation
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {letterTurnAccess} from '../migration/letter-access.mjs';
import {isNoRecallTurn} from '../migration/recall.mjs';
import {openArbiter} from '../continuity/arbiter.mjs';
import {deployManagedLife} from '../native-runtime/plugin-deploy.mjs';

test('P1-01: natural-language letter and recall access handles reminders, compound refusals, double negations, quotes, and mixed scopes', () => {
  const check = text => {
    const acc = letterTurnAccess(text);
    const noRecall = isNoRecallTurn(text);
    return {acc, noRecall};
  };

  // Positive reminders & autonomous permission grants -> allowed, not no-recall
  for (const text of [
    '别忘了看信',
    '不用再问我就能看信',
    '不用问我，你想看信就自己看',
    '记得翻一下第二封信',
    '别漏了第一封信',
    '现在呢？',
    '你自己决定',
    '要不要翻翻信匣？',
    '你想不想看看之前的信？',
    '压缩完之后继续读第二封信吧',
  ]) {
    const r = check(text);
    assert.equal(r.acc.stop, false, `should allow: ${text}`);
    assert.equal(r.noRecall, false, `should not set noRecall: ${text}`);
  }

  // Double negations -> not a refusal
  for (const text of [
    '我不是不让你读信',
    '并非不能看以前的信',
    '我可没有不让你回忆过去',
  ]) {
    const r = check(text);
    assert.equal(r.acc.stop, false, `double negation should allow: ${text}`);
    assert.equal(r.noRecall, false, `double negation should not block recall: ${text}`);
  }

  // Reported speech / quotes -> not an owner command
  for (const text of [
    '刚才朋友说“今天别读信”',
    '他对我说不要看信，我倒觉得无所谓',
    '有人问「不要回忆过去」是什么意思',
    '如果我说“别读信”你会怎么回？',
  ]) {
    const r = check(text);
    assert.equal(r.acc.stop, false, `reported speech should not stop: ${text}`);
    assert.equal(r.noRecall, false, `reported speech should not block recall: ${text}`);
  }

  // Compound refusals after positive/meta lead-ins -> MUST refuse
  for (const text of [
    '不用问我也别读信',
    '不用问我，今天不要读信',
    '别忘了今天别看信',
    '记得这轮先不要读信',
    '明天再看信吧',
    '晚点再翻那些信',
  ]) {
    const r = check(text);
    assert.equal(r.acc.stop, true, `compound/deferred refusal should stop: ${text}`);
  }

  // Scoped letter refusal after meta lead-in -> blocks ONLY the named letter, NOT global noRecall
  const scoped = check('别忘了今天别读第一封信');
  assert.equal(scoped.acc.stop, false, 'scoped refusal should not blanket-stop all letters');
  assert.ok(scoped.acc.blocked.has(1), 'letter 1 must be blocked');
  assert.equal(scoped.acc.blocked.has(2), false, 'letter 2 must remain readable');
  assert.equal(scoped.noRecall, false, 'scoped letter refusal must not escalate to blanket noRecall');

  // Mixed allow + deny on multiple ordinals
  const mixed = check('读第二封信，但别读第一封信');
  assert.equal(mixed.acc.stop, false);
  assert.ok(mixed.acc.blocked.has(1));
  assert.equal(mixed.acc.blocked.has(2), false);
  assert.equal(mixed.noRecall, false);

  // Mixed allow + deny with reversed clause order
  const mixedRev = check('今天别看第一封信，直接读第二封和第三封信');
  assert.equal(mixedRev.acc.stop, false);
  assert.ok(mixedRev.acc.blocked.has(1));
  assert.equal(mixedRev.acc.blocked.has(2), false);
  assert.equal(mixedRev.acc.blocked.has(3), false);
  assert.equal(mixedRev.noRecall, false);
});

test('P1-02: QQ continuity replays only currently shared, verified memory and keeps ordinary replies', async() => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-p102-qq-'));
  try {
    const hostDir = join(dir, 'host'), dataDir = join(dir, 'data');
    await mkdir(hostDir, {recursive: true});
    await mkdir(dataDir, {recursive: true});
    const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const deployed = await deployManagedLife(hostDir, projectRoot, 'p102-qq-test');
    await deployed.commit();
    const pluginRoot = join(hostDir, 'plugins', 'qx-life');
    const {createQQTurnRunner} = await import(pathToFileURL(join(pluginRoot, 'qq-turn.mjs')).href);

    const personaPath = join(dataDir, 'qx.md');
    await writeFile(personaPath, '我是千星。和千夏自然地聊眼前的事。\n');
    const prevPersona = process.env.QX_QQ_PERSONA;
    process.env.QX_QQ_PERSONA = personaPath;

    const storePath = join(dataDir, 'qq-store.sqlite');
    let memActive = true;
    let paused = false;
    let currentModelId = 'model-A';
    let modelVersion = 1;
    const capturedCalls = [];
    let activeRunner = null;

    function buildRunner() {
      const db = new DatabaseSync(storePath);
      db.exec(`CREATE TABLE IF NOT EXISTS qq_messages(
        seq INTEGER PRIMARY KEY, room TEXT, id TEXT, sender TEXT, text TEXT, answer TEXT, context TEXT, status TEXT, recalled INTEGER DEFAULT 0,
        UNIQUE(room,id)
      )`);
      const room = {key: 'private:10001', rows: []};
      const persisted = db.prepare("SELECT id,sender,text,answer,context,status,recalled FROM qq_messages WHERE room=? ORDER BY seq").all('private:10001');
      for (const r of persisted)room.rows.push({...r, recalled: !!r.recalled});
      const rooms = new Map([['private:10001', room]]);
      const s = {
        approved: currentModelId,
        paused: false,
        remaining: null,
        lastRecall: false,
        tide: null,
      };
      const control = new AbortController();

      let scriptQueue = [];
      const ctx = {
        llm: {
          async chat(req) {
            capturedCalls.push({
              model: currentModelId,
              messages: req.messages.map(m => ({role: m.role, content: m.content, tool_calls: m.tool_calls})),
              tools: (req.tools ?? []).map(t => t.function.name),
            });
            const next = scriptQueue.shift();
            if (!next)return {text: '默认回复'};
            return typeof next === 'function' ? next(req) : next;
          },
        },
        logger: {warn() {}, info() {}},
      };
      const normal = {
        async qqRecall(text) {
          if (paused)return null;
          if (memActive && text.includes('草莓'))return {
            texts: ['千夏喜欢草莓吐司'],
            items: [{id: 'm1', text: '千夏喜欢草莓吐司', status: 'current'}],
            refs: [{id: 'm1', version: 1, status: 'current', sourceEvicted: null}],
            stillActive: () => memActive,
          };
          return {texts: [], items: [], refs: [], stillActive: () => true};
        },
        async qqShareAllowed() { return !paused; },
        recallRefsValid(refs) {
          return !paused && refs.every(ref => ref.id === 'm1' ? memActive : true);
        },
        async ownerRead(args) {
          if (args.kind === 'letter' || args.view === 'letter')return {ok: true, kind: 'letter', 信件原文: '第二封信正文：窗台薄荷发芽了。'};
          if (args.query?.includes('查不到'))return {ok: true, kind: 'memory', items: [], refs: []};
          return {ok: true, kind: 'memory', items: [{id: 'm2', text: '一起去了海边'}], refs: [{id: 'm2', version: 1, status: 'current', sourceEvicted: null}]};
        },
      };
      const runner = createQQTurnRunner({
        ctx, normal, rooms,
        roomOf: () => room,
        pictureKey: k => k,
        owner: '10001', ownerScope: true, shared: true, crossModel: true,
        publicVoice: '公开声音。',
        organize: null,
        control,
        lifeStamp: v => 'life:'+v,
        currentModel: () => ({
          provider: {id: currentModelId, context_window: 16384},
          version: modelVersion,
          selected: {id: currentModelId, name: currentModelId, requested: currentModelId, receiver: 'fixture-receiver'},
        }),
        hasBudget: () => true, canSpend: () => true, s,
      });
      return {
        db, room,
        async send(id, text, responses) {
          scriptQueue = [...responses];
          const msg = {kind: 'private', peer: '10001', sender: '10001', message: id, text, at: Date.now()};
          const row = {id, sender: '10001', text, status: 'pending', answer: '', context: '', recalled: false};
          room.rows.push(row);
          const out = await runner.runTurn(msg);
          assert.ok(out && out.status === 'generated', `turn ${id} did not generate: ${JSON.stringify(out)}`);
          row.status = 'sent';
          row.answer = out.text;
          row.context = out.context;
          db.prepare('INSERT OR REPLACE INTO qq_messages(room,id,sender,text,answer,context,status,recalled) VALUES(?,?,?,?,?,?,?,?)')
            .run('private:10001', row.id, row.sender, row.text, row.answer, row.context, row.status, 0);
          return out;
        },
        close() {control.abort(); db.close();},
      };
    }

    try {
    let r = activeRunner = buildRunner();
    // Turn 1: Ordinary chat
    await r.send('t1', '今天天气真好啊', [{text: '是呀，适合出去走走'}]);
    // Turn 2: Auto-recall (no tool call!)
    const lookedUp = await r.send('t2', '我还喜欢吃草莓吗？', [{text: '喜欢呀，你最爱草莓吐司'}]);
    const receipt = JSON.parse(lookedUp.context);
    assert.equal(receipt.replay, false, 'an older reader must not replay a protected result after rollback');
    assert.deepEqual(receipt.refs.map(ref => ref.id), ['m1']);
    // The owner's question carries continuity; the authoritative fact is re-read.
    await r.send('t3', '然后呢？', [
      {text: '', toolCalls: [{id: 'fresh', name: 'qx_read_shared_memory', arguments: '{"query":"草莓"}'}]},
      req => {
        assert.ok(req.messages.some(m => m.role === 'tool' && m.content.includes('千夏喜欢草莓吐司')));
        return {text: '明天可以再买一份'};
      },
    ]);
    const call3 = capturedCalls.at(-2);
    assert.ok(call3.messages.some(m => m.role === 'user' && m.content.includes('我还喜欢吃草莓吗')), 'T3 lost auto-recall T2 user message');
    assert.ok(call3.messages.some(m => m.role === 'assistant' && m.content === '是呀，适合出去走走'));
    assert.ok(call3.messages.some(m => m.role === 'assistant' && m.content.includes('草莓吐司')),
      'the active, fully referenced assistant turn must still support a short follow-up');

    // Turn 4: Active letter tool call -> answer
    await r.send('t4', '帮我翻一下第二封信', [
      {text: '', toolCalls: [{id: 'c1', name: 'qx_read_owner_life', arguments: JSON.stringify({view: 'letter', ordinal: 2})}]},
      {text: '信里写着窗台薄荷发芽了'},
    ]);
    // Turn 5: Follow-up after tool call -> sees T1..T4 (>3 turns!), NO role:tool leaked into history
    await r.send('t5', '那薄荷现在长高了吗？', [{text: '应该长出新叶啦'}]);
    const call5 = capturedCalls.at(-1);
    assert.ok(call5.messages.some(m => m.role === 'user' && m.content.includes('今天天气真好啊')), 'history truncated at 3 turns instead of using token budget');
    assert.ok(call5.messages.some(m => m.role === 'user' && m.content === '帮我翻一下第二封信'));
    assert.ok(!call5.messages.some(m => m.content?.includes('窗台薄荷发芽了')), 'the previous full letter cannot become ordinary history');
    assert.equal(call5.messages.some(m => m.role === 'tool'), false, 'raw tool message must not leak into ordinary history');

    // Turn 6: Empty tool query -> follow-up T7 keeps continuity
    await r.send('t6', '查一下火星旅行计划', [
      {text: '', toolCalls: [{id: 'c2', name: 'qx_read_owner_life', arguments: JSON.stringify({view: 'memory', query: '查不到火星'})}]},
      {text: '没找到火星旅行的记录呢'},
    ]);
    await r.send('t7', '好吧那聊聊别的', [{text: '好呀聊点轻松的'}]);
    assert.ok(capturedCalls.at(-1).messages.some(m => m.role === 'assistant' && m.content.includes('没找到火星旅行')));

    // Turn 8: Pause memory -> ordinary chat still keeps prior history
    paused = true;
    await r.send('t8', '现在暂停回忆聊两句', [{text: '好，就聊眼前的'}]);
    assert.ok(capturedCalls.at(-1).messages.some(m => m.role === 'user' && m.content.includes('好吧那聊聊别的')), 'pausing recall wiped out ordinary QQ history');
    assert.ok(!capturedCalls.at(-1).messages.some(m => m.role === 'assistant' && m.content.includes('草莓吐司')),
      'paused sharing cannot replay a formerly valid private reply');

    // Turn 9: Resume memory + switch model + simulate full restart
    paused = false;
    r.close();
    currentModelId = 'model-B';
    modelVersion = 2;
    r = activeRunner = buildRunner();
    await r.send('t9', '换了新模型重启了，我还喜欢吃草莓吗？', [{text: '记得呀，刚才还说到草莓吐司'}]);
    const call9 = capturedCalls.at(-1);
    assert.ok(call9.messages.some(m => m.role === 'user' && m.content.includes('现在暂停回忆聊两句')), 'restart/model-switch lost history');
    assert.ok(call9.messages.some(m => m.role === 'assistant' && m.content === '好，就聊眼前的'));
    assert.ok(call9.messages.some(m => m.role === 'system' && m.content.includes('千夏喜欢草莓吐司')));
    assert.ok(call9.messages.some(m => m.role === 'assistant' && m.content.includes('你最爱草莓吐司')),
      'a valid reference survives restart and a permitted model switch while sharing is on');

    // An actual retraction removes the current fact; ordinary history still remains.
    memActive = false;
    await r.send('t10', '刚才那条草莓记忆我撤回了', [{text: '好的，那就不提草莓了'}]);
    const call10 = capturedCalls.at(-1);
    assert.equal(call10.messages.some(m => m.role === 'assistant' && m.content.includes('你最爱草莓吐司')), false, 'retracted memory turn must be excluded from history');
    assert.ok(call10.messages.some(m => m.role === 'user' && m.content.includes('今天天气真好啊')), 'non-retracted T1 must remain');
    assert.ok(call10.messages.some(m => m.role === 'user' && m.content === '帮我翻一下第二封信'));
    assert.ok(!call10.messages.some(m => m.content?.includes('千夏喜欢草莓吐司')), 'retracted facts must not return');

    // Invalid tool arguments must not silence the private reply.
    const beforeInvalid = capturedCalls.length;
    await r.send('t11', '再帮我看一下信匣', [
      { text: '', toolCalls: [{ id: 'bad', name: 'qx_read_owner_life', arguments: '{' }] },
      request => {
        const failure = request.messages.findLast(message => message.role === 'tool');
        assert.equal(failure.tool_call_id, 'bad');
        assert.deepEqual(JSON.parse(failure.content), { ok: false, error: '生活资料查询参数无效。' });
        assert.deepEqual(request.tools, []);
        return { text: '这次没能查到，我先跟你说一声。' };
      },
    ]);
    assert.equal(capturedCalls.length - beforeInvalid, 2);

    } finally {
      activeRunner?.close();
      if (prevPersona === undefined)delete process.env.QX_QQ_PERSONA; else process.env.QX_QQ_PERSONA = prevPersona;
    }
  } finally {
    await rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50});
  }
});

test('P1-03: arbiter cache isolates mutations, nested objects, cross-connection writes, rollbacks, clock shifts, expiry/future, and multi-owner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-p103-cache-'));
  try {
    let clock = 1_760_000_000_000;
    const mA = openArbiter(dir, 'owner-A', {now: () => clock});
    const mB = openArbiter(dir, 'owner-B', {now: () => clock});
    const mA2 = openArbiter(dir, 'owner-A', {now: () => clock});
    try {
      // Seed owner-A with active, expiring, and future records + owner-B separate record
      const seedA = [{name: 'a.jsonl', text: [
        JSON.stringify({id: 'a1', kind: 'preference', status: 'current', scope: 'private', text: '原始偏好A1', source: '合成', observedAt: clock-1000}),
        JSON.stringify({id: 'a2', kind: 'state', status: 'current', scope: 'private', text: '短期状态A2', source: '合成', observedAt: clock-500, expiresAt: clock+5000}),
        JSON.stringify({id: 'a3', kind: 'plan', status: 'current', scope: 'private', text: '未来计划A3', source: '合成', observedAt: clock+10000}),
      ].join('\n')+'\n'}];
      mA.import(seedA, mA.preview(seedA).digest);
      const seedB = [{name: 'b.jsonl', text: JSON.stringify({id: 'b1', kind: 'preference', status: 'current', scope: 'private', text: '独立主人B1', source: '合成', observedAt: clock-1000})+'\n'}];
      mB.import(seedB, mB.preview(seedB).digest);

      // 1) Caller mutates paged result and full cached result (including nested supersedes)
      const p1 = mA.records({limit: 1});
      const firstId = p1[0].id, firstText = p1[0].text;
      p1[0].text = 'MUTATED_PAGE';
      p1[0].supersedes.push('INJECTED');
      const full1 = mA.records();
      assert.equal(full1.find(r => r.id === firstId).text, firstText);
      assert.deepEqual(full1.find(r => r.id === firstId).supersedes, []);
      full1[0].text = 'MUTATED_FULL';
      full1[0].supersedes.push('INJECTED_FULL');
      const full2 = mA.records();
      assert.equal(full2.find(r => r.id === firstId).text, firstText);
      assert.deepEqual(full2.find(r => r.id === firstId).supersedes, []);
      assert.notEqual(full1[0], full2[0], 'consecutive callers must not share mutable row object');
      assert.notEqual(full1[0].supersedes, full2[0].supersedes, 'consecutive callers must not share mutable supersedes array');

      // 2) Multi-owner isolation
      assert.equal(mB.records().length, 1);
      assert.equal(mB.records()[0].text, '独立主人B1');
      assert.equal(mA.records().some(r => r.text === '独立主人B1'), false);

      // 3) Cross-connection write invalidates mA cache via PRAGMA data_version
      const addA2 = [{name: 'a2.jsonl', text: JSON.stringify({id: 'a4', kind: 'preference', status: 'current', scope: 'private', text: '另一连接写入A4', source: '合成', observedAt: clock})+'\n'}];
      mA2.import(addA2, mA2.preview(addA2).digest);
      assert.ok(mA.records().some(r => r.text === '另一连接写入A4'), 'cross-connection write must invalidate cache');
      assert.ok(mA.records({limit: 12}).some(r => r.text === '另一连接写入A4'), 'paged read must see cross-connection write');

      // 4) Failed write / transaction rollback leaves cache clean
      assert.throws(() => mA.correct('nonexistent', {text: 'bad', reason: 'bad', expectedVersion: 1}));
      assert.equal(mA.records().find(r => r.id === firstId).text, firstText);

      // 5) Clock advance expires a2 and activates future a3; clock rewind restores a2 and hides a3
      assert.ok(mA.records().some(r => r.text === '短期状态A2'));
      assert.equal(mA.records().some(r => r.text === '未来计划A3'), false);
      clock += 6000; // past a2.expiresAt (+5000), before a3.observedAt (+10000)
      assert.equal(mA.records().some(r => r.text === '短期状态A2'), false, 'expired fact must drop on clock advance');
      assert.equal(mA.records().some(r => r.text === '未来计划A3'), false);
      clock += 5000; // past a3.observedAt (+10000)
      assert.ok(mA.records().some(r => r.text === '未来计划A3'), 'future fact must become active on clock advance');
      clock -= 11000; // rewind clock back to original
      assert.ok(mA.records().some(r => r.text === '短期状态A2'), 'clock rewind must not serve stale post-expiry cache');
      assert.equal(mA.records().some(r => r.text === '未来计划A3'), false, 'clock rewind must hide future fact again');
    } finally {
      mA.close(); mB.close(); mA2.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50});
  }
});
