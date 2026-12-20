// Regression tests for R3a, R3b, R3c, and R4 architectural rectification.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createLifeEngine } from '../native-life/world.mjs';
import { cstMinute, syncCancelledCommitments } from '../native-life/chat-appointments.mjs';
import { mountQQ } from '../native-life/onebot.mjs';
import { deployManagedLife } from '../native-runtime/plugin-deploy.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test('R3a: legacy World SQLite without origin_ref migrates cleanly and syncCancelledCommitments uses originRef & reports failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-r85-r3a-'));
  try {
    const legacyDbPath = join(dir, 'world-legacy.sqlite');
    const seed = new DatabaseSync(legacyDbPath);
    seed.exec(`
      CREATE TABLE life6_policy (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), paused INTEGER NOT NULL CHECK(paused IN(0,1)),
        quiet_start TEXT NOT NULL, quiet_end TEXT NOT NULL, zone TEXT NOT NULL, rev INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE life6_activity (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, due_at INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN('plan','appointment')),
        source TEXT NOT NULL CHECK(source IN('owner','local-policy')),
        state TEXT NOT NULL CHECK(state IN('scheduled','due','missed','cancelled','completed')),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, rev INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE life6_event (
        id TEXT PRIMARY KEY, activity_id TEXT REFERENCES life6_activity(id),
        type TEXT NOT NULL, class TEXT NOT NULL CHECK(class IN('plan','observed','owner-reported','hypothetical','external')),
        source TEXT NOT NULL, at INTEGER NOT NULL, local_date TEXT NOT NULL
      ) STRICT;
      CREATE TABLE life6_diary (
        local_date TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL, receipt_ids TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN('active','withdrawn'))
      ) STRICT;
      CREATE TABLE life6_command (
        id TEXT PRIMARY KEY, signature TEXT NOT NULL, activity_id TEXT REFERENCES life6_activity(id)
      ) STRICT;
      CREATE TABLE life6_tick (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_at INTEGER NOT NULL
      ) STRICT;
    `);
    const baseAt = Date.parse('2026-12-18T04:00:00.000Z');
    const legacyDue = cstMinute('2026-12-20 09:00');
    seed.prepare("INSERT INTO life6_policy VALUES(1,0,'23:00','07:00','Asia/Shanghai',0)").run();
    seed.prepare(
      "INSERT INTO life6_activity VALUES('legacy-1','老日程',?,'appointment','owner','scheduled',?,?,1)",
    ).run(legacyDue, baseAt, baseAt);
    seed.prepare(
      "INSERT INTO life6_event VALUES('plan-legacy-1','legacy-1','owner-scheduled','plan','owner',?,'2026-12-18')",
    ).run(baseAt);
    seed.close();

    const migrated = createLifeEngine(legacyDbPath, { now: () => baseAt });
    try {
      const legacyRow = migrated.snapshot().activities.find((entry) => entry.id === 'legacy-1');
      assert.ok(legacyRow, 'legacy activity must survive migration');
      assert.equal(legacyRow.title, '老日程');
      assert.equal(legacyRow.originRef, undefined);
    } finally {
      migrated.close();
    }

    const inspectDb = new DatabaseSync(legacyDbPath);
    const cols = inspectDb.prepare('PRAGMA table_info(life6_activity)').all();
    const originTable = inspectDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='life6_origin'").get();
    inspectDb.close();
    assert.equal(cols.length, 9, 'life6_activity must stay strictly 9 columns for backward rollback compatibility');
    assert.ok(originTable, 'origin_ref must live in side table life6_origin');

    // P0-RB: A DB previously altered to 10 columns (from 7914002) auto-downgrades cleanly back to 9 columns while keeping originRef,
    // and an old 9-value positional INSERT (as used in 2b5b63e / 64929fe) succeeds on the resulting DB.
    const tenColPath = join(dir, 'world-10col.sqlite');
    const seed10 = new DatabaseSync(tenColPath);
    seed10.exec(`
      CREATE TABLE life6_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1), paused INTEGER NOT NULL CHECK(paused IN(0,1)), quiet_start TEXT NOT NULL, quiet_end TEXT NOT NULL, zone TEXT NOT NULL, rev INTEGER NOT NULL) STRICT;
      CREATE TABLE life6_activity (id TEXT PRIMARY KEY, title TEXT NOT NULL, due_at INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN('plan','appointment')), source TEXT NOT NULL CHECK(source IN('owner','local-policy')), state TEXT NOT NULL CHECK(state IN('scheduled','due','missed','cancelled','completed')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, rev INTEGER NOT NULL, origin_ref TEXT) STRICT;
      CREATE INDEX life6_activity_origin ON life6_activity(origin_ref);
      CREATE TABLE life6_event (id TEXT PRIMARY KEY, activity_id TEXT REFERENCES life6_activity(id), type TEXT NOT NULL, class TEXT NOT NULL CHECK(class IN('plan','observed','owner-reported','hypothetical','external')), source TEXT NOT NULL, at INTEGER NOT NULL, local_date TEXT NOT NULL) STRICT;
      CREATE TABLE life6_diary (local_date TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL, receipt_ids TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN('active','withdrawn'))) STRICT;
      CREATE TABLE life6_command (id TEXT PRIMARY KEY, signature TEXT NOT NULL, activity_id TEXT REFERENCES life6_activity(id)) STRICT;
      CREATE TABLE life6_tick (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_at INTEGER NOT NULL) STRICT;
    `);
    seed10.prepare("INSERT INTO life6_policy VALUES(1,0,'23:00','07:00','Asia/Shanghai',0)").run();
    seed10.prepare("INSERT INTO life6_activity VALUES('old-a1','合成旧约定',?,'appointment','owner','scheduled',?,?,1,NULL)").run(legacyDue, baseAt, baseAt);
    seed10.prepare("INSERT INTO life6_activity VALUES('new-a2','合成新约定',?,'appointment','owner','scheduled',?,?,1,'web-new-src')").run(legacyDue + 3600_000, baseAt, baseAt);
    seed10.close();

    const upgraded = createLifeEngine(tenColPath, { now: () => baseAt });
    try {
      assert.equal(upgraded.findByOrigin('web-new-src')?.id, 'new-a2');
      assert.equal(upgraded.snapshot().activities.length, 2);
    } finally {
      upgraded.close();
    }
    const oldCompatDb = new DatabaseSync(tenColPath);
    try {
      assert.equal(oldCompatDb.prepare('PRAGMA table_info(life6_activity)').all().length, 9);
      // Exact positional 9-value INSERT from 2b5b63e:world.mjs:103 must prepare and run cleanly
      oldCompatDb.prepare("INSERT INTO life6_activity VALUES(?,?,?,?,?,'scheduled',?,?,1)")
        .run('rollback-a3', '回退后第三条约定', legacyDue + 7200_000, 'appointment', 'owner', baseAt, baseAt);
      const count = oldCompatDb.prepare('SELECT COUNT(*) AS n FROM life6_activity').get().n;
      assert.equal(count, 3);
    } finally {
      oldCompatDb.close();
    }

    // Two same-title appointments on different dates with distinct originRef
    const world = createLifeEngine(':memory:', { now: () => baseAt });
    try {
      const a1 = world.schedule({
        id: 'appt-water-1',
        title: '喝水',
        dueAt: cstMinute('2026-12-19 10:00'),
        originRef: 'web-src-1',
      });
      const a2 = world.schedule({
        id: 'appt-water-2',
        title: '喝水',
        dueAt: cstMinute('2026-12-20 10:00'),
        originRef: 'web-src-2',
      });

      const warnings = [];
      const source = { id: 'sem-cancel-1', at: baseAt };
      const targets = [
        { slot: 0, kind: 'commitment', text: '把补充水分取消了', sourceIds: ['web-src-1'] },
      ];
      const args = { operations: [{ action: 'cancel', target: 0 }] };

      const first = syncCancelledCommitments(world, source, targets, args, (msg) => warnings.push(msg));
      assert.equal(first.synced, 1);
      assert.equal(first.failed, 0);
      assert.equal(warnings.length, 0);
      assert.equal(world.findByOrigin('web-src-1')?.state, 'cancelled');
      assert.equal(world.findByOrigin('web-src-2')?.state, 'scheduled');
      assert.equal(world.snapshot().activities.find((entry) => entry.id === a1.id)?.state, 'cancelled');
      assert.equal(world.snapshot().activities.find((entry) => entry.id === a2.id)?.state, 'scheduled');

      // Idempotent on world.changeById replay with the same receiptId; second sync leaves web-src-2 scheduled
      const expectedReceipt = 'sem-' + createHash('sha256')
        .update(JSON.stringify([source.id, a1.id]))
        .digest('hex')
        .slice(0, 44);
      const replayById = world.changeById({ id: a1.id, action: 'cancel', rev: a1.rev, receiptId: expectedReceipt }, false);
      assert.equal(replayById?.id, a1.id);
      assert.equal(replayById?.state, 'cancelled');
      const secondSync = syncCancelledCommitments(world, source, targets, args, () => {});
      assert.equal(secondSync.synced, 0);
      assert.equal(secondSync.failed, 1);
      assert.equal(world.findByOrigin('web-src-1')?.state, 'cancelled');
      assert.equal(world.findByOrigin('web-src-2')?.state, 'scheduled');

      // Stale/null changeById reports failed: 1 and invokes warn
      const staleWorld = {
        snapshot: () => world.snapshot(),
        findByOrigin: (ref) => world.findByOrigin(ref),
        changeById: () => null,
      };
      const staleWarnings = [];
      const failedOutcome = syncCancelledCommitments(
        staleWorld,
        { id: 'sem-cancel-2', at: baseAt },
        [{ slot: 0, kind: 'commitment', text: '把补充水分取消了', sourceIds: ['web-src-2'] }],
        { operations: [{ action: 'cancel', target: 0 }] },
        (msg) => staleWarnings.push(msg),
      );
      assert.equal(failedOutcome.synced, 0);
      assert.equal(failedOutcome.failed, 1);
      assert.equal(staleWarnings.length, 1);
      assert.equal(world.findByOrigin('web-src-2')?.state, 'scheduled');
    } finally {
      world.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('R3b: QQ owner appointment tool validates original time and commits through World', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-r85-r3b-'));
  const prevPersona = process.env.QX_QQ_PERSONA;
  const baseAt = Date.parse('2026-12-18T04:00:00.000Z');
  const world = createLifeEngine(':memory:', { now: () => baseAt });
  const control = new AbortController();

  try {
    const hostDir = join(dir, 'host');
    await mkdir(hostDir, { recursive: true });
    const deployed = await deployManagedLife(hostDir, projectRoot, 'r85-r3b');
    await deployed?.commit();
    const { createQQTurnRunner } = await import(
      pathToFileURL(join(hostDir, 'plugins', 'qx-life', 'qq-turn.mjs')).href
    );
    const personaPath = join(dir, 'qx.md');
    await writeFile(personaPath, '我是千星。\n');
    process.env.QX_QQ_PERSONA = personaPath;

    const owner = '10001';
    const rooms = new Map([
      ['private:' + owner, { key: 'private:' + owner, rows: [] }],
      ['private:20002', { key: 'private:20002', rows: [] }],
      ['group:30003', { key: 'group:30003', rows: [] }],
    ]);
    let llmCalls = [];
    let scriptQueue = [];

    const qqState = { approved: 'm1', paused: false, remaining: null, lastRecall: false, tide: null };
    const runner = createQQTurnRunner({
      ctx: {
        llm: {
          async chat(req) {
            llmCalls.push({
              results: req.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content)),
              tools: (req.tools ?? []).map((entry) => entry.function.name),
              messages: req.messages,
            });
            const next = scriptQueue.shift();
            return typeof next === 'function' ? next(req) : (next ?? { text: '好的' });
          },
        },
        logger: { warn() {}, info() {} },
      },
      normal: {
        world,
        thoughts: world.thoughts,
        async qqRecall() {
          return { texts: [], items: [], refs: [], stillActive: () => true };
        },
        recallRefsValid: () => true,
      },
      rooms,
      roomOf: (msg) => rooms.get(msg.kind + ':' + msg.peer),
      pictureKey: (key) => key,
      owner,
      ownerScope: 'owner:' + owner,
      shared: false,
      crossModel: true,
      publicVoice: '公开群聊。',
      organize: null,
      control,
      lifeStamp: (value) => 'life:' + value,
      currentModel: () => ({
        provider: { id: 'm1', context_window: 16384 },
        version: 1,
        selected: { id: 'm1', name: 'm1', requested: 'm1' },
      }),
      hasBudget: () => qqState.remaining === null || qqState.remaining > 0,
      canSpend: () => qqState.remaining === null || qqState.remaining > 1,
      s: qqState,
    });

    async function run(msg, responses) {
      llmCalls = [];
      scriptQueue = [...responses];
      const room = rooms.get(msg.kind + ':' + msg.peer);
      room.rows.push({
        id: msg.message,
        at: msg.at,
        sender: msg.sender,
        text: msg.text,
        status: 'pending',
        answer: '',
        context: '',
        recalled: false,
      });
      return runner.runTurn(msg);
    }

    // 1. Group chat must NOT expose qx_owner_appointment
    await run(
      { kind: 'group', peer: '30003', sender: owner, message: 'g-1', text: '明天上午十点提醒我喝水', at: baseAt },
      [{ text: '群里收到' }],
    );
    assert.equal(llmCalls[0].tools.includes('qx_owner_appointment'), false);

    // 2. Private non-owner must NOT expose qx_owner_appointment
    await run(
      { kind: 'private', peer: '20002', sender: '20002', message: 'p-other-1', text: '明天上午十点提醒我喝水', at: baseAt },
      [{ text: '你好' }],
    );
    assert.equal(llmCalls[0].tools.includes('qx_owner_appointment'), false);

    // 3. Private owner exposes qx_owner_appointment and rejects missing quote
    const missingQuoteOut = await run(
      { kind: 'private', peer: owner, sender: owner, message: 'p-bad-1', text: '明天记得交电费', at: baseAt },
      [{
        text: '',
        toolCalls: [{
          id: 'call-bad-1',
          name: 'qx_owner_appointment',
          arguments: JSON.stringify({ action: 'create', title: '交电费', when: '20号下午三点' }),
        }],
      }],
    );
    assert.equal(llmCalls[0].tools.includes('qx_owner_appointment'), true);
    assert.equal(missingQuoteOut?.status, 'generated');
    assert.equal(world.snapshot().activities.length, 0);

    // 4. Rejects unmatched quote not present in msg.text without ghosting the user
    const unmatchedQuoteOut = await run(
      { kind: 'private', peer: owner, sender: owner, message: 'p-bad-2', text: '明天记得交电费', at: baseAt },
      [{
        text: '',
        toolCalls: [{
          id: 'call-bad-2',
          name: 'qx_owner_appointment',
          arguments: JSON.stringify({
            action: 'create', title: '交电费', when: '20号下午三点',
            quote: '完全不存在的原话',
          }),
        }],
      }],
    );
    assert.equal(unmatchedQuoteOut?.status, 'generated');
    assert.equal(world.snapshot().activities.length, 0);

    const debris = '</｜｜DSML｜｜invoke>\n\n</｜｜DSML｜｜invoke>\n</｜｜DSML｜｜calls>';
    const ask = { kind: 'private', peer: owner, sender: owner, text: '你还记得吗', at: baseAt };
    const recovered = await run({ ...ask, message: 'dsml' }, [{ text: debris }, { text: '我记得' }]);
    assert.equal(recovered.text, '我记得');
    assert.equal(llmCalls.length, 2);
    assert.deepEqual(llmCalls[1].tools, []);
    const mixed = await run({ ...ask, message: 'mixed' }, [{ text:
      '我记得<||DSML||calls><||DSML||invoke><||DSML||parameter>private</||DSML||parameter></||DSML||invoke></||DSML||calls>呀'
    }]);
    assert.equal(mixed.text, '我记得呀');
    assert.equal(llmCalls.length, 1);
    const example = '写法是 `<||DSML||calls>`。\n```js\nconst tag = "<||DSML||calls>";\n```\n这是普通代码。';
    const shown = await run({ ...ask, message: 'protocol-example' }, [{ text: example }]);
    assert.equal(shown.text, example);
    const interrupted = await run({ ...ask, message: 'truncated-parameter' }, [
      { text: '我记得。<||DSML||invoke name="model" <||DSML||parameter>未结束参数' },
    ]);
    assert.equal(interrupted.text, '我记得。');
    const ended = await run({ ...ask, message: 'end-marker' }, [{ text: '前一句。<|im_end|>后一句。' }]);
    assert.equal(ended.text, '前一句。后一句。');
    const standalone = await run({ ...ask, message: 'standalone' }, [
      { text: '前面。</||DSML||invoke>后面。<||DSML||invoke/><||DSML||calls><||DSML||parameter>不发送。</||DSML||calls>还有。' },
    ]);
    assert.equal(standalone.text, '前面。后面。还有。');
    const broken = await run({ ...ask, message: 'twice' }, [{ text: debris }, { text: debris }]);
    assert.equal(broken, null);
    assert.equal(llmCalls.length, 2);

    const oldBody = '记得<||DSML||parameter>历史协议内容</||DSML||parameter>。'+example;
    rooms.get('private:' + owner).rows.push({
      id: 'saved-protocol-example', sender: owner, text: '之前的例子', status: 'sent',
      answer: oldBody, context: shown.context,
    });
    const cleanedContinuation = await run({ ...ask, message: 'continuation' }, [
      { text: '看过。<||DSML||parameter>续轮协议内容</||DSML||parameter>',
        toolCalls: [{ id: 'ordinary-example', name: 'qx_thought', arguments: '{"action":"list"}' }] },
      req => {
        const assistant = req.messages.filter(row => row.role === 'assistant');
        assert.ok(assistant.some(row => row.content === '记得。'+example));
        assert.ok(assistant.some(row => row.tool_calls?.[0]?.id === 'ordinary-example' && row.content === '看过。'));
        assert.doesNotMatch(JSON.stringify(assistant), /历史协议内容|续轮协议内容/u);
        return { text: example };
      },
    ]);
    assert.equal(cleanedContinuation.text, example);
    const thoughtRead = { id: 'ordinary-read', name: 'qx_thought', arguments: '{"action":"list"}' };
    const recoveredAfterTool = await run({ ...ask, message: 'tool-blank' }, [
      { text: '', toolCalls: [thoughtRead] }, { text: '' }, { text: '查完了。' },
    ]);
    assert.equal(recoveredAfterTool.text, '查完了。');
    assert.equal(llmCalls.length, 3);
    assert.deepEqual(llmCalls[2].tools, []);
    assert.equal(llmCalls[2].results.length, 1);
    const stillBlank = await run({ ...ask, message: 'tool-still-blank' }, [
      { text: '', toolCalls: [thoughtRead] }, { text: '' }, { text: '' },
    ]);
    assert.equal(stillBlank, null);
    assert.equal(llmCalls.length, 3);

    const source = { author: 'qx', origin: 'qq', ref: 'qq:delayed' };
    const { id } = world.thoughts.change('owner:' + owner, source, { action: 'add', text: '稍后画画', minutes: 90 });
    world.thoughts.change('owner:' + owner, source, { action: 'add', text: '私人正文', visibility: 'self' });
    const text = '这句小说台词“明天早上八点提醒我喝水”写得好吗？别真的设提醒';
    const message = key => ({ kind: 'private', peer: owner, sender: owner, message: key, text, at: baseAt });
    const tool = (name, args) => ({ id: name, name, arguments: JSON.stringify(args) });
    for (const action of ['get', 'list', 'ready']) {
      const toolCalls = [tool('qx_thought', { action, id })];
      await run(message(action), [{ text: '', toolCalls }, { text: '查过了' }]);
      const [result] = llmCalls[1].results;
      if (action === 'get') assert.equal(result.item.id, id);
      if (action === 'list') assert.equal(result.items.find(item => item.id === id).trigger.kind, 'delay');
      if (action === 'ready') assert.deepEqual(result.items, []);
    }
    for (const quote of ['喝水', text]) {
      const toolCalls = [
        tool('qx_thought', { action: 'list' }),
        tool('qx_owner_appointment', { action: 'create', title: '喝水', when: '明天早上八点', quote }),
      ];
      await run(message('pair' + quote.length), [{ text: '', toolCalls }, { text: '只聊小说' }]);
      const [list, appointment] = llmCalls[1].results;
      assert.ok(list.items.some(item => item.id === id));
      assert.doesNotMatch(JSON.stringify(list), /私人正文/u);
      assert.equal(appointment.ok, false);
      assert.equal(world.snapshot().activities.length, 0);
    }

    const negated = '明天早上八点不要提醒我喝水';
    await run({ ...message('negative-untyped'), text: negated }, [
      { text: '', toolCalls: [tool('qx_owner_appointment', { title: '喝水', when: '明天早上八点', quote: negated })] },
      { text: '没有设提醒。' },
    ]);
    assert.equal(llmCalls[1].results[0].ok, false);
    assert.equal(world.snapshot().activities.length, 0);

    // 5. Valid quote writes traceable owner appointment to world
    const okOut = await run(
      { kind: 'private', peer: owner, sender: owner, message: 'p-ok-1', text: '20号下午三点记得交电费呀', at: baseAt },
      [
        {
          text: '',
          toolCalls: [{
            id: 'call-ok-1',
            name: 'qx_owner_appointment',
            arguments: JSON.stringify({
              action: 'create', title: '交电费',
              when: '20号下午三点', at: '2026-12-20 15:00',
              quote: '20号下午三点记得交电费呀',
            }),
          }],
        },
        { text: '好，已经记下 12 月 20 日下午三点交电费啦' },
      ],
    );
    assert.equal(okOut?.status, 'generated');
    assert.equal(okOut?.text, '好，已经记下 12 月 20 日下午三点交电费啦');

    const expectedOrigin = 'qq-' + createHash('sha256')
      .update(JSON.stringify(['private:' + owner, 'p-ok-1']))
      .digest('hex')
      .slice(0, 48);
    const saved = world.findByOrigin(expectedOrigin);
    assert.ok(saved, 'appointment must be indexed by qq-... originRef');
    assert.equal(saved.kind, 'appointment');
    assert.equal(saved.source, 'owner');
    assert.equal(saved.title, '交电费');
    assert.equal(saved.originRef, expectedOrigin);
    const fixtureRun = (key, text, ...responses) => run({ ...message(key), text }, responses);
    const propose = (text, args) => ({ text: '', toolCalls: [
      tool('qx_owner_appointment', { quote: text, ...args }),
    ] });
    const regular = { action: 'create', title: '喝水', when: '明天八点', at: '2026-12-19 08:00' };
    const unsupported = [
      '明天八点不要提醒我喝水。', '我不是让你明天八点提醒我喝水。',
      '小说里的人说明天八点提醒我喝水。', '如果我让你明天八点提醒我，你会怎么做？',
      '明天八点提醒我喝水，算了，还是别提醒了。',
    ];
    for (const [index, request] of unsupported.entries()) {
      await fixtureRun('no-op-' + index, request, { text: '没有新增提醒。' });
      assert.equal(world.snapshot().activities.length, 1, request);
    }
    const positive = '明天八点提醒我喝水。';
    const ambiguous = await fixtureRun('wrong-clock', positive,
      propose(positive, { ...regular, at: '2026-12-19 07:00' }), { text: '' });
    assert.match(ambiguous.text, /原话中的时间/);
    assert.equal(world.snapshot().activities.length, 1, 'the normalized time cannot override the received phrase');
    const lostResponse = () => { throw Error('simulated model disconnect after write'); };
    const afterDisconnect = await fixtureRun('water', positive, propose(positive, regular), lostResponse);
    assert.match(afterDisconnect.text, /已记下.*喝水.*2026-12-19 08:00/);
    assert.equal(llmCalls.length, 2, 'the failed writing continuation is not retried');
    await fixtureRun('water', positive, propose(positive, regular), { text: '好了' });
    const atWater = () => world.snapshot().activities.filter(row => row.title === '喝水');
    assert.equal(atWater().length, 1, 'the same source does not create a second reminder');
    const reworded = '别忘了后天八点提醒我喝水。';
    await fixtureRun('water-next', reworded, propose(reworded, {
      ...regular, when: '后天八点', at: '2026-12-20 08:00',
    }), { text: '好了' });
    assert.equal(atWater().length, 2);
    const conflicting = '取消之前那个喝水提醒。';
    await fixtureRun('ambiguous-cancel', conflicting,
      propose(conflicting, { action: 'cancel', title: '喝水' }), { text: '' });
    assert.equal(llmCalls[1].results[0].ok, false);
    assert.ok(atWater().every(row => row.state === 'scheduled'));
    const cancel = '取消明天八点那个喝水提醒。';
    await fixtureRun('real-cancel', cancel,
      propose(cancel, { action: 'cancel', title: '喝水', targetWhen: '明天八点' }), { text: '好了' });
    assert.equal(atWater().find(row => row.dueAt === cstMinute('2026-12-19 08:00')).state, 'cancelled');
    const revise = '原来八点的提醒改成九点。';
    await fixtureRun('real-reschedule', revise,
      propose(revise, { action: 'reschedule', targetWhen: '八点', when: '九点', at: '2026-12-20 09:00' }),
      { text: '好了' });
    assert.equal(atWater().find(row => row.state === 'scheduled').dueAt, cstMinute('2026-12-20 09:00'));
    const correction = '我要的是提醒，不是取消。明天八点提醒我喝水。';
    const corrected = propose(correction, regular);
    await fixtureRun('correction', correction,
      { ...corrected, toolCalls: [...corrected.toolCalls, { ...corrected.toolCalls[0], id: 'parallel' }] },
      { text: '没有改动。' });
    assert.equal(llmCalls[1].results.filter(row => !row.ok).length, 2);
    assert.equal(atWater().length, 2, 'parallel contradictory operations did not add another World row');
    await fixtureRun('correction', correction, corrected, { text: '已重新设好。' });
    assert.equal(atWater().filter(row => row.state === 'scheduled').length, 2, 'user correction is a real create');

    for (const reason of ['content_filter', 'aborted']) {
      const ended = await fixtureRun('halt-' + reason, '换个话题。', { text: '', finish_reason: reason });
      assert.equal(ended, null);
      assert.equal(llmCalls.length, 1, 'an explicitly interrupted response does not start a new request');
    }

    const budgetText = '后天早上九点提醒我浇花。';
    qqState.remaining = 2;
    await fixtureRun('budget-2', budgetText, propose(budgetText, {
      action: 'create', title: '浇花', when: '后天早上九点',
    }), { text: '九点收到。' });
    assert.equal(qqState.remaining, 0, 'the admitted tool has exactly its second reserved request');
    assert.equal(world.snapshot().activities.find(row=>row.title==='浇花')?.state,'scheduled');
    const verified = await run({
      ...message('no-budget-direct'), text: '约定 2026-12-20 09:00 浇花',
      appointment: { ok: true, action: 'schedule', title: '浇花', 时间: '2026-12-20 09:00' },
    }, []);
    assert.match(verified.text, /已记下.*浇花/);
    assert.equal(llmCalls.length, 0);
    qqState.remaining = null;

    await t.test('fully formed positive model proposal is not independent proof of intent', {
      todo: 'One model can still assign the wrong intent to authenticated natural-language text.',
    }, async () => {
      const negative = '明天早上八点不要提醒我喝水';
      const prior = atWater().length;
      await fixtureRun('typed-model-error', negative,
        propose(negative, { ...regular, when: '明天早上八点' }), { text: '' });
      assert.equal(atWater().length, prior, 'a wrongly inferred intent remains an explicit limitation');
    });
  } finally {
    control.abort();
    world.close();
    if (prevPersona === undefined) delete process.env.QX_QQ_PERSONA;
    else process.env.QX_QQ_PERSONA = prevPersona;
    await rm(dir, { recursive: true, force: true });
  }
});

test('R3c-1: deployed private-context.mjs inventoryOnly returns count without 目录 titles or readLetter() calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-r85-r3c-ctx-'));
  try {
    const hostDir = join(dir, 'host');
    const dataRoot = join(dir, 'data');
    await mkdir(hostDir, { recursive: true });
    await mkdir(dataRoot, { recursive: true });

    const deployed = await deployManagedLife(hostDir, projectRoot, 'r85-r3c-ctx');
    await deployed?.commit();

    const deployedContextPath = join(hostDir, 'plugins', 'qx-life', 'private-context.mjs');
    const { createPrivateContext } = await import(pathToFileURL(deployedContextPath).href);

    let readLetterCalls = 0;
    const sessionId = 'web_11111111111111111111111111111111';
    const ctxApi = createPrivateContext({
      ctx: {
        memory: {
          localFacts: async () => ({ binding: 'b1' }),
        },
      },
      dataRoot,
      world: { snapshot: () => ({ now: Date.now(), activities: [] }) },
      memory: {
        status: () => ({ total: 0, active: 0 }),
        sessionRecords: () => [],
      },
      settings: { enabled: () => false },
      rankSessionNotes: null,
      cycle: { recallPaused: () => false, lookupDiary: () => null },
      hip: { recall: () => [] },
      selfKnowledge: { brief: () => null, contextValue: () => ({}) },
      selection: new Map(),
      toolTurns: new Map(),
      letterPolicy: { access: async (_session, turn) => turn },
      recallLimit: () => 6,
      pendingTargets: () => new Set(),
      trusted: async () => sessionId,
      webSession: (id) => /^web_[a-f0-9]{32}$/u.test(id),
      warn: () => {},
      assetSummary: () => ({}),
      letterShelf: () => ({
        count: 2,
        items: [
          { ordinal: 1, title: '第一封私密信标题' },
          { ordinal: 2, title: '第二封私密信标题' },
        ],
      }),
      readLetter: () => {
        readLetterCalls += 1;
        throw new Error('readLetter must not be called for inventoryOnly');
      },
    });

    const rawContext = await ctxApi.context({
      channel: 'web',
      personaId: 'qx',
      sessionId,
      text: '信匣里有几封信，别打开',
      qxMessageId: 'web_msg_inv_1',
    });
    assert.ok(rawContext, 'context() must return serialized letter inventory');
    const parsed = JSON.parse(rawContext);
    assert.equal(Array.isArray(parsed), true);
    const letterItem = parsed.find((item) => item.类别 === '私人信匣状态');
    assert.ok(letterItem, 'letter inventory item missing');
    assert.equal(letterItem.已保存封数, 2);
    assert.equal('目录' in letterItem, false, 'inventoryOnly must not expose 目录');
    assert.equal(rawContext.includes('第一封私密信标题'), false);
    assert.equal(rawContext.includes('第二封私密信标题'), false);
    assert.equal(readLetterCalls, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('R3c-2: onebot ownerTarget().send succeeds at 100k qq_receipts with no inbound message and preserves recent/uncertain rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qx-r85-r3c-qq-'));
  let client1;
  let client2;
  try {
    function makeFakeWS() {
      return class FakeWS extends EventEmitter {
        static OPEN = 1;
        readyState = 1;
        constructor() {
          super();
          queueMicrotask(() => this.emit('open'));
        }
        send(raw, cb) {
          const frame = JSON.parse(raw);
          if (frame.action === 'get_login_info') {
            queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify({
              echo: frame.echo, status: 'ok', retcode: 0, data: { user_id: 10001 },
            })), false));
          } else if (frame.action === 'get_status') {
            queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify({
              echo: frame.echo, status: 'ok', retcode: 0, data: { online: true, good: true },
            })), false));
          } else if (frame.action === 'send_private_msg') {
            queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify({
              echo: frame.echo, status: 'ok', retcode: 0, data: { message_id: 888001 },
            })), false));
          }
          cb?.();
        }
        terminate() {
          this.readyState = 3;
        }
      };
    }

    const qqConfig = {
      url: 'ws://127.0.0.1:3303/',
      accessToken: 'tok',
      account: '10001',
      allowPrivate: new Set(['20002']),
      groups: new Map(),
      reply: true,
      ownerOnly: true,
    };

    // Case A: DB seeded at exactly 100,000 rows (including 500 uncertain) before mountQQ
    const dbPath1 = join(dir, 'qq-100k.sqlite');
    const seed1 = new DatabaseSync(dbPath1);
    seed1.exec(`CREATE TABLE qq_receipts (
      account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL,
      status TEXT NOT NULL, receipt TEXT, updated INTEGER NOT NULL,
      PRIMARY KEY(account,kind,peer,id)
    );`);
    seed1.exec('BEGIN');
    const ins1 = seed1.prepare("INSERT INTO qq_receipts VALUES ('10001','private','20002',?,?,NULL,?)");
    for (let i = 0; i < 99_500; i++) ins1.run('old-' + i, 'observed', 1000 + i);
    for (let i = 0; i < 500; i++) ins1.run('unc-' + i, 'uncertain', 500 + i);
    seed1.exec('COMMIT');
    seed1.close();

    client1 = mountQQ({
      WebSocket: makeFakeWS(),
      config: qqConfig,
      database: dbPath1,
      keepHistory: false,
      runTurn: async () => null,
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(client1.status({ counts: false }).state, 'ready');
    const sent1 = await client1.ownerTarget().send('out-100k-1', '早安', '{}', () => true);
    assert.equal(sent1, 'sent');
    client1.close();
    client1 = null;

    const verify1 = new DatabaseSync(dbPath1);
    const uncCount1 = verify1.prepare("SELECT COUNT(*) AS n FROM qq_receipts WHERE status = 'uncertain'").get().n;
    const recentOld1 = verify1.prepare("SELECT COUNT(*) AS n FROM qq_receipts WHERE id = 'old-99499'").get().n;
    verify1.close();
    assert.equal(uncCount1, 500, 'uncertain rows must not be pruned');
    assert.equal(recentOld1, 1, 'most recent finished rows must survive pruning');

    // Case B: Seed 99,999 rows so 1st outbound send reaches 100,000 and 2nd outbound send
    // exercises ensureReceiptCapacity() directly inside ownerTarget().send() with NO inbound msg.
    const dbPath2 = join(dir, 'qq-99999.sqlite');
    const seed2 = new DatabaseSync(dbPath2);
    seed2.exec(`CREATE TABLE qq_receipts (
      account TEXT NOT NULL, kind TEXT NOT NULL, peer TEXT NOT NULL, id TEXT NOT NULL,
      status TEXT NOT NULL, receipt TEXT, updated INTEGER NOT NULL,
      PRIMARY KEY(account,kind,peer,id)
    );`);
    seed2.exec('BEGIN');
    const ins2 = seed2.prepare("INSERT INTO qq_receipts VALUES ('10001','private','20002',?,?,NULL,?)");
    for (let i = 0; i < 99_499; i++) ins2.run('obs-' + i, 'observed', 1000 + i);
    for (let i = 0; i < 500; i++) ins2.run('unc-' + i, 'uncertain', 500 + i);
    seed2.exec('COMMIT');
    seed2.close();

    client2 = mountQQ({
      WebSocket: makeFakeWS(),
      config: qqConfig,
      database: dbPath2,
      keepHistory: false,
      runTurn: async () => null,
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const target2 = client2.ownerTarget();
    assert.ok(target2);
    assert.equal(await target2.send('out-edge-1', '第一条主动消息', '{}', () => true), 'sent');
    assert.equal(client2.status({ counts: false }).ledgerFull, true);
    assert.equal(await target2.send('out-edge-2', '第二条主动消息', '{}', () => true), 'sent');
    client2.close();
    client2 = null;

    const verify2 = new DatabaseSync(dbPath2);
    const uncCount2 = verify2.prepare("SELECT COUNT(*) AS n FROM qq_receipts WHERE status = 'uncertain'").get().n;
    const recentObs2 = verify2.prepare("SELECT COUNT(*) AS n FROM qq_receipts WHERE id = 'obs-99498'").get().n;
    const out1 = verify2.prepare("SELECT status FROM qq_receipts WHERE id = 'life:out-edge-1'").get();
    const out2 = verify2.prepare("SELECT status FROM qq_receipts WHERE id = 'life:out-edge-2'").get();
    verify2.close();
    assert.equal(uncCount2, 500, 'uncertain rows must remain untouched during outbound prune');
    assert.equal(recentObs2, 1, 'recent rows must remain untouched during outbound prune');
    assert.equal(out1?.status, 'sent');
    assert.equal(out2?.status, 'sent');
  } finally {
    client1?.close();
    client2?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('R4: non-test production .mjs/.ts files contain zero imports of verify-*', async () => {
  async function collectProductionFiles(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          ['node_modules', '.git', 'benchmarks', 'tests'].includes(entry.name) ||
          /^verify-/u.test(entry.name)
        ) {
          continue;
        }
        out.push(...(await collectProductionFiles(fullPath)));
      } else if (
        /\.(?:mjs|ts)$/iu.test(entry.name) &&
        !/\.test\.(?:mjs|ts)$/iu.test(entry.name)
      ) {
        out.push(fullPath);
      }
    }
    return out;
  }

  const files = await collectProductionFiles(projectRoot);
  assert.ok(files.length > 50, 'expected production files to scan');
  const importPattern = /(?:import\s+(?:[^'"]*from\s+)?|import\s*\(\s*|require\s*\(\s*)['"][^'"]*verify-[^'"]*['"]/gu;
  const offenders = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const matches = source.match(importPattern);
    if (matches?.length) {
      offenders.push({ file, matches });
    }
  }
  assert.deepEqual(offenders, [], 'Production code must not import verify-* modules');
});

test('P1-CANCEL: syncCancelledCommitments never cancels an unrelated appointment sharing the same dueAt (Variants A & B)', () => {
  const baseAt = Date.parse('2026-12-18T04:00:00.000Z');
  const dueAt = cstMinute('2026-12-19 15:00');
  const world = createLifeEngine(':memory:', { now: () => baseAt });
  try {
    world.schedule({
      id: 'cat-food-1',
      title: '给猫买粮',
      dueAt,
      kind: 'appointment',
      source: 'owner',
      originRef: 'unrelated-source',
    });

    // Variant A: no origin/source on unrelated commitment sharing exact same timestamp
    const warnsA = [];
    const resA = syncCancelledCommitments(
      world,
      { id: 'sem-var-a', at: baseAt },
      [{ slot: 0, kind: 'commitment', text: '明天下午三点去医院复诊', observedAt: baseAt }],
      { operations: [{ action: 'cancel', target: 0 }] },
      (msg) => warnsA.push(msg),
    );
    assert.equal(resA.synced, 0);
    assert.equal(resA.failed, 1);
    assert.equal(warnsA.length, 1);
    assert.equal(world.snapshot().activities.find((a) => a.id === 'cat-food-1')?.state, 'scheduled');

    // Variant B: explicit originRef that cannot be found must NOT fall back to title or time
    const warnsB = [];
    const resB = syncCancelledCommitments(
      world,
      { id: 'sem-var-b', at: baseAt },
      [{ slot: 0, kind: 'commitment', text: '明天下午三点去医院复诊', originRef: 'gone-owner-source', observedAt: baseAt }],
      { operations: [{ action: 'cancel', target: 0 }] },
      (msg) => warnsB.push(msg),
    );
    assert.equal(resB.synced, 0);
    assert.equal(resB.failed, 1);
    assert.equal(warnsB.length, 1);
    assert.equal(world.snapshot().activities.find((a) => a.id === 'cat-food-1')?.state, 'scheduled');

    // Variant B2: even if title text happens to match, an explicit missing originRef must fail closed instead of guessing
    const warnsB2 = [];
    const resB2 = syncCancelledCommitments(
      world,
      { id: 'sem-var-b2', at: baseAt },
      [{ slot: 0, kind: 'commitment', text: '明天下午三点给猫买粮', originRef: 'gone-owner-source', observedAt: baseAt }],
      { operations: [{ action: 'cancel', target: 0 }] },
      (msg) => warnsB2.push(msg),
    );
    assert.equal(resB2.synced, 0);
    assert.equal(resB2.failed, 1);
    assert.equal(warnsB2.length, 1);
    assert.equal(world.snapshot().activities.find((a) => a.id === 'cat-food-1')?.state, 'scheduled');
  } finally {
    world.close();
  }
});
