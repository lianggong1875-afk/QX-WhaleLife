// Used only by probe-upstream.mjs --race, inside its disposable boot fixture.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openContinuitySettings, QX_OWNER} from './settings.mjs';
import {openArbiter} from './arbiter.mjs';
import {openHandoffs} from './handoff.mjs';
import {installContinuity} from './native-bridge.mjs';

export async function runRaces({app, root, data, web, wire, visible, contextPolicy, matchingHistory}) {
  assert.ok(app.runtime.list().some(r => r.id === 'qx-life' && r.status === 'active'));
  await mkdir(join(root, 'race-data'));
  const settings = openContinuitySettings(data);
  const notes = openHandoffs(settings.db, QX_OWNER);
  const originalPersona = app.config.personas.qx.file;
  const reports = [];
  const stop = installContinuity(app, data, {publish: e => reports.push(e), contextPolicy, matchingHistory});
  const lifetime = new AbortController();
  const policy = contextPolicy(app.config.memory);
  const fresh = () => app.sessions.current({create: true});
  let pending;
  // Real host calls this AFTER its compression decision but BEFORE llm.chat.
  // Mutate through a second SQLite connection at that exact boundary, not a
  // timer-based guess. The independent plugin remains active in parallel.
  const release = app.sessions.contextProviders.register('qx-proof-change', lifetime.signal, () => {
    const change = pending; pending = undefined;
    return Promise.resolve(change?.()).then(() => undefined);
  });
  try {
    settings.update({...settings.read(), mode: 'first', cache: true});
    const id = await fresh();
    for (let n = 0; n<8; n++) {
      const text = '白色石板两边的山茶花开了，浅浅一层积雪还没有完全消失。'.repeat(6)+'\n\n我在小巷看到第'+n+'朵花。';
      await web(text, id);
    }
    const failures = [];
    async function expectNoRequest(operation, change) {
      const count = wire.length;
      let seen = false;
      pending = () => {change(); seen = true;};
      await assert.rejects(web('继续看窗外的雪。', id));
      assert.ok(seen && pending === undefined);
      assert.equal(wire.length, count);
      failures.push(operation);
    }
    let noteId;
    await expectNoRequest('late-revoke', () => {
      noteId = notes.list({session: id})[0]?.id;
      assert.ok(noteId);
      notes.revoke(noteId);
    });
    assert.ok(notes.list({session: id}).some(x => x.id === noteId && x.revoked));
    notes.restore(noteId);
    await expectNoRequest('late-policy-change', () => {
      settings.update({...settings.read(), mode: 'third'});
    });
    settings.update({...settings.read(), mode: 'first'});
    await expectNoRequest('late-recall-pause', () => {
      settings.db.prepare('UPDATE qx_private_options SET paused=1 WHERE id=1').run();
    });
    settings.db.prepare('UPDATE qx_private_options SET paused=0 WHERE id=1').run();
    const resumed = await web('嗯。', id);
    assert.ok(visible(resumed, '旧对话交接'));
    assert.ok((await app.memory.readSession(id)).some(x => x.text?.includes('第0朵花')));
    const archive = await fresh();
    await app.sessions.updateContext(archive, {...policy, history_scope: 'persona'});
    const prior = '紫杉山谷的旧名字是白栎滩。';
    await web(prior, archive);
    const control = await web('接着聊', await fresh());
    assert.ok(visible(control, '白栎滩') && visible(control, '千星交流衔接'));
    assert.ok(control.messages.at(-2).content.startsWith('【本轮插件参考资料】仅作背景'));
    assert.equal(control.messages.at(-1).content, '接着聊');
    const old = await fresh();
    await app.sessions.updateContext(old, {...policy, history_scope: 'persona'});
    const marker = '斜阳下的小岛原名是孤鸿台。';
    await web(marker, old);
    const nextFile = 'race-data/other-persona.md';
    await writeFile(join(root, nextFile), '合成的第二版人格，只用来验证历史范围。', {flag: 'wx'});
    app.config.personas.qx.file = nextFile;
    const next = await fresh();
    await app.sessions.updateContext(next, {...policy, history_scope: 'persona'});
    const changed = await web('接着聊', next);
    assert.ok(!visible(changed, '孤鸿台'), 'cross-session replay ignored history_scope:persona');
    assert.ok(reports.filter(e => e.stage === 'continuity-projection' && e.compressed).length >= 4);
    // A -> B -> A in one archive: an old A row must not reappear via another
    // session even though its persona revision happens to match again.
    await web('合成的新一版只谈落雨桥。', old);
    app.config.personas.qx.file = originalPersona;
    await web('刚才说的是照月亭。', old);
    const afterSwitch = await web('接着聊', await fresh());
    assert.ok(visible(afterSwitch, '照月亭'), 'a legitimate latest A topic was lost');
    assert.ok(!visible(afterSwitch, '孤鸿台') && !visible(afterSwitch, '落雨桥'),
      'A-B-A switched back resurrected a non-contiguous persona revision');
    await app.runtime.action('qx-life', 'stop');
    const stages = reports.length;
    const disabled = await web('接着聊', await fresh());
    assert.ok(!visible(disabled, '千星交流衔接') && !visible(disabled, '照月亭'));
    assert.equal(reports.length, stages);
    await app.runtime.action('qx-life', 'start');
    await web('新话题是青鸟亭。', old);
    const enabled = await web('接着聊', await fresh());
    assert.ok(visible(enabled, '青鸟亭') && visible(enabled, '千星交流衔接'));
    const direct = await fresh(), ledger = openArbiter(data, QX_OWNER);
    try {
      const original = '我平时喜欢青竹杯。';
      const fact = ledger.write({kind: 'preference', text: original, id: 'cup-synthetic'});
      await web(original, direct);
      assert.ok(visible(await web('这杯茶怎么样？', direct), '青竹杯'));
      const count = wire.length;
      pending = () => ledger.retire(fact.id);
      await assert.rejects(web('接着说吧。', direct));
      assert.equal(pending, undefined);
      assert.equal(wire.length, count);
      assert.ok(!visible(await web('下一件事吧。', direct), '青竹杯'));
      assert.ok((await app.memory.readSession(direct)).some(x => x.text === original));
      assert.ok(!visible(await web('接着聊', await fresh()), '青竹杯'));
      failures.push('late-ledger-retire');
      async function expectNoExpiredHistory(addDuringRead) {
        const expiry = await fresh();
        const marker = addDuringRead ? '橙花色' : '桔梗色';
        const observation = `我最近用过${marker}的窗帘。`;
        await web(observation, expiry);
        const ttl = 320; // Below the pinned provider context-hook cap of 500 ms.
        let deadline, recent;
        const register = () => {
          deadline = Date.now()+ttl;
          recent = ledger.write({kind: 'state', text: observation, id: `curtain-${marker}`, expiresAt: deadline});
        };
        const engine = app.memoryEngine;
        const readContext = engine.contextRows;
        if (addDuringRead) {
          engine.contextRows = function(session, ...args) {
            if (session === expiry && !recent)register();
            return readContext.call(this, session, ...args);
          };
        } else register();
        try {
          const countBeforeExpiry = wire.length;
          let crossed = false;
          pending = async() => {
            assert.ok(ledger.current(recent?.id), 'expiry must occur after context read');
            await new Promise(resolve => setTimeout(resolve, Math.max(0, deadline-Date.now()+20)));
            crossed = ledger.current(recent.id) == null;
          };
          const sent = await web('接下来谈什么？', expiry).then(() => true, () => false);
          assert.ok(crossed && pending === undefined, 'the provider hook must cross the TTL');
          assert.equal(wire.length, countBeforeExpiry, addDuringRead ? 'newly observed expired context was dispatched' : 'expired context was dispatched');
          assert.equal(sent, false);
          assert.ok(!visible(await web('接下来谈花？', expiry), marker));
          assert.ok((await app.memory.readSession(expiry)).some(x => x.text === observation));
        } finally {engine.contextRows = readContext;}
      }
      await expectNoExpiredHistory(false);
      failures.push('late-ledger-expiry');
      await expectNoExpiredHistory(true);
      failures.push('late-created-ledger-expiry');
    } finally {ledger.close();}
    return {rejectedBeforeWire: failures, resumed: true, rawPreserved: true, controlRecalled: true,
      priorPersonaSuppressed: true, contiguousHistoryOnly: true, disabledStopsBridge: true, restartResumesBridge: true};
  } finally {
    app.config.personas.qx.file = originalPersona;
    pending = undefined;
    lifetime.abort(); release(); stop(); settings.close();
  }
}
