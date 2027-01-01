import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, realpath, readFile, unlink, rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openArbiter} from '../../continuity/arbiter.mjs';
import {claim, semanticFixture} from '../../continuity/tests/semantic-fixture.mjs';
import {openTaskExchange} from './task-exchange.mjs';
import {startRunnerHttp} from './runner-http.mjs';
import {callRunner} from '../dsh-adapter/runner-client.mjs';

const owner = {kind: 'private', id: 'qx-owner'}, other = {kind: 'private', id: 'other-private'}, token = 'x'.repeat(48);
const projectScope = () => ({current: true, binding: 'initial'});
const offer = {worker: 'dsh_worker', claimId: 'offer', directory: 'C:\\synthetic\\project', preset: 'read-only', sandbox: 'read-only', approval: 'ask',
  source: 'p_0123456789abcd', label: '合成工程'};
async function waitForOffer(runner) {
  for (let i = 0; i<60; i++) {const peer = runner.receiver(); if (peer)return peer; await delay(10);}
  throw Error('project offer not received');
}
test('Direct project observations share the private ledger, not the task queue, and have their own owner grant', async() => {
  const box = openTaskExchange(':memory:', {scope: owner, runnerToken: token, clock: () => 10});
  const runner = await startRunnerHttp(box, {projectScope});
  const call = (action, request, secret = token) => callRunner({endpoint: runner.url, token: secret, action, request});
  const job = box.submit(owner, {id: 'job', title: 'Existing QX job', summary: 'This must not change'});
  try {
    assert.equal(runner.project(owner), null);
    const watch = call('watch', offer);
    const peer = await waitForOffer(runner);
    assert.equal(peer.project.label, offer.label); assert.equal(peer.directory, offer.directory);
    assert.throws(() => runner.approveProject(other, peer.key, 'initial'), /scope-mismatch/u);
    assert.throws(() => runner.dispatch(owner, job, peer.key), /no-matching-receiver/u);
    assert.equal(runner.project(owner), null);
    assert.throws(() => runner.approveProject(owner, peer.key), /project-scope-required/u);
    runner.approveProject(owner, peer.key, 'initial');
    const grant = (await watch).value.grant;
    const active = runner.project(owner); assert.equal(active.key, grant); assert.equal(active.activity, null);
    assert.equal(active.directory, offer.directory);
    const p = {worker: offer.worker, grant, sequence: 1, status: 'ended'};
    assert.equal((await call('progress', p, 'y'.repeat(48))).status, 401);
    assert.equal((await call('progress', {...p, worker: 'different_worker'})).status, 409);
    assert.equal((await call('progress', {...p, grant: 'unapproved'})).status, 409);
    assert.equal((await call('progress', {...p, transcript: 'not accepted'})).code, 'invalid-request');
    const unsupported = await fetch(runner.url+'/qx/v1/progress', {method: 'POST',
      headers: {authorization: 'Bearer '+token, 'content-type': 'application/json'}, body: JSON.stringify({...p, transcript: 'not accepted'})});
    assert.equal(unsupported.status, 409);
    assert.equal((await call('progress', p)).ok, true);
    const first = runner.project(owner);
    assert.deepEqual(first.activity, {status: 'ended', at: 10}); assert.ok(first.revision>active.revision);
    assert.equal((await call('progress', p)).ok, true);
    assert.deepEqual(runner.project(owner), first);
    assert.equal((await call('progress', {...p, status: 'failed'})).status, 409);
    assert.throws(() => runner.editProject(owner, grant, active.revision, 'stale'), /project-changed/u);
    runner.editProject(owner, grant, first.revision, '仅主人简记');
    const edited = runner.project(owner);
    assert.equal(edited.note, '仅主人简记');
    assert.throws(() => runner.editProject(other, grant, edited.revision, 'cross-scope'), /scope-mismatch/u);
    const d = {worker: offer.worker, grant};
    assert.equal((await call('decision', d)).value, null);
    runner.editProject(owner, grant, edited.revision, 'Explicit engineering decision', true);
    assert.equal((await call('decision', d)).value, 'Explicit engineering decision');
    assert.equal((await call('decision', {...d, worker: 'different_worker'})).status, 409);
    assert.equal((await call('decision', d, 'y'.repeat(48))).status, 401);
    runner.editProject(owner, grant, runner.project(owner).revision, 'Unshared correction');
    assert.equal((await call('decision', d)).value, null);
    runner.editProject(owner, grant, runner.project(owner).revision, null);
    assert.equal((await call('decision', d)).value, null);
    const withdrawn = runner.project(owner);
    assert.equal(withdrawn.note, ''); assert.equal(withdrawn.activity, null);
    assert.equal((await call('progress', p)).ok, true);
    assert.deepEqual(runner.project(owner), withdrawn);
    const next = {...p, sequence: 2, status: 'stopped'};
    assert.equal((await call('progress', next)).ok, true);
    assert.equal((await call('progress', p)).status, 409);
    assert.equal(runner.project(owner).activity.status, 'stopped');
    assert.deepEqual(box.receipt(owner, 'job'), job);
    runner.revokeProject(owner, grant); assert.equal(runner.project(owner), null);
    assert.equal((await call('progress', {...next, sequence: 3})).status, 409);
    const renewal = call('watch', offer), nextPeer = await waitForOffer(runner);
    runner.approveProject(owner, nextPeer.key, 'initial');
    assert.notEqual((await renewal).value.grant, grant);
    assert.equal((await call('progress', {...next, sequence: 3})).status, 409);
    assert.equal(runner.project(owner).activity.status, 'stopped');
  } finally {await runner.close(); box.close();}
});

test('The project card survives reopen, but only a new exact approval projects it', async() => {
  const root = await realpath(tmpdir()), stage = await mkdtemp(join(root, 'qx-dsh-progress-'));
  assert.equal(dirname(await realpath(stage)), root);
  const filename = join(stage, 'only-test-ledger.sqlite');
  const text = '持久经历 不应写入工程库';
  async function open(secret, work) {
    const memory = openArbiter(stage, 'native-desktop-owner');
    if (!memory.hasLedger())memory.recordOwnerNote({kind: 'history', text});
    const box = openTaskExchange(filename, {scope: owner, runnerToken: secret, clock: () => 21,
      experiences: {current: memory.current, search: memory.searchOwnerNotes}});
    const runner = await startRunnerHttp(box, {projectScope});
    const post = (action, request) => callRunner({endpoint: runner.url, token: secret, action, request});
    try {await work(runner, post);} finally {await runner.close(); box.close(); memory.close();}
  }
  let retired;
  try {
    await open(token, async(runner, post) => {
      const wait = post('watch', offer);
      const peer = await waitForOffer(runner); runner.approveProject(owner, peer.key, 'initial');
      retired = (await wait).value.grant;
      assert((await post('progress', {worker: offer.worker, grant: retired, sequence: 1, status: 'ended'})).ok);
      const {revision} = runner.project(owner);
      runner.editProject(owner, retired, revision, '保留这条简记', true);
      assert.equal((await post('decision', {worker: offer.worker, grant: retired})).value, '保留这条简记');
      const [{id, version}] = runner.findExperiences(owner, retired, text);
      runner.shareExperience(owner, retired, {id, version, share: true, publication: 0});
      assert.deepEqual((await post('experiences', {worker: offer.worker, grant: retired})).value, [text]);
    });
    assert(!(await readFile(filename)).includes(Buffer.from(text)), 'no duplicate experience in the engineering ledger');
    await open('z'.repeat(48), async(runner, post) => {
      const delayed = {worker: offer.worker, grant: retired, sequence: 2, status: 'failed'};
      assert.equal(runner.project(owner), null);
      assert.equal((await post('progress', delayed)).status, 409);
      let wait = post('watch', {...offer, source: 'different_project'});
      let peer = await waitForOffer(runner); runner.approveProject(owner, peer.key, 'initial');
      assert.equal((await wait).ok, true);
      assert.equal((await post('decision', {worker: offer.worker, grant: retired})).status, 409);
      assert.equal((await post('decision', {worker: offer.worker, grant: peer.key})).value, null);
      assert.equal(runner.project(owner).note, ''); assert.equal(runner.project(owner).activity, null);
      runner.revokeProject(owner, peer.key);
      wait = post('watch', offer); peer = await waitForOffer(runner); runner.approveProject(owner, peer.key, 'initial');
      assert.equal((await wait).ok, true);
      const restored = runner.project(owner);
      assert.equal(restored.note, '保留这条简记');
      assert.equal(runner.findExperiences(owner, peer.key, text)[0].text, text);
      assert.deepEqual((await post('experiences', {worker: offer.worker, grant: peer.key})).value, [],
        'reopening the same ledger does not re-publish a previous selection');
      assert.equal((await post('decision', {worker: offer.worker, grant: peer.key})).value, null,
        'Re-approving the project is not permission to re-share a private saved decision.');
      runner.editProject(owner, peer.key, restored.revision, '更正：改用蓝色状态灯', true);
      assert.equal((await post('decision', {worker: offer.worker, grant: peer.key})).value, '更正：改用蓝色状态灯');
      assert.equal((await post('decision', {worker: offer.worker, grant: retired})).status, 409);
      assert.deepEqual(runner.project(owner).activity, {status: 'ended', at: 21});
      assert.equal((await post('progress', delayed)).status, 409);
    });
  } finally {await unlink(filename); await unlink(join(stage, 'qx-memory.sqlite')); await rmdir(stage);}
});

test('DSH reads only explicitly shared, live revisions from the owner ledger for this grant', async() => {
  const root = await realpath(tmpdir()), stage = await mkdtemp(join(root, 'qx-shared-events-'));
  assert.equal(dirname(await realpath(stage)), root);
  let now = Date.now(), scope = projectScope;
  const m = openArbiter(stage, 'native-desktop-owner', {now: () => now});
  const experiences = {current: m.current, search: m.searchOwnerNotes};
  const box = openTaskExchange(':memory:', {scope: owner, runnerToken: token, experiences});
  const runner = await startRunnerHttp(box, {projectScope: () => scope()});
  const call = (action, request, secret = token) => callRunner({endpoint: runner.url, token: secret, action, request});
  const approve = async(binding = 'initial') => {
    const watch = call('watch', offer), peer = await waitForOffer(runner);
    runner.approveProject(owner, peer.key, binding);
    return (await watch).value.grant;
  };
  try {
    const note = (text, kind = 'history') => m.recordOwnerNote({kind, text});
    for (const tail of ['A', 'B', 'C', 'D', '词'.repeat(240)])note('样例 '+tail);
    note('样例不属于经历', 'preference');
    const unknown = [{owner: 'different-real-account'}, {sessionType: 'group', sessionId: 'Group-000'},
      {origin: {channel: 'qq', scope: 'group'}}, {source: 'letter', sourceType: 'private-letter'},
      {revoked: true}, {routing: {session_type: 'group', account: 'not-the-owner'}}, {sender: 'non-owner'},
      {source: 'chat', role: 'user', session: 'qq_group_41', account: 'other'}, {withdrawn: true},
      {status: 'candidate'}, {status: 'superseded'}, {status: 'current', source: 'owner'},
      {status: 'current', source: '主人手记', origin: 'owner-note', evidence: 'owner-statement'},
      ...Array.from({length: 115}, () => ({source: 'legacy-owner'}))];
    now += 100;
    const files = [{name: '私人手记.jsonl', text: unknown.map((source, i) =>
      JSON.stringify({kind: 'history', text: '样例 来源 '+i, scope: 'private', ...source})).join('\n')}];
    m.import(files, m.preview(files).digest);
    const assumedSource = m.search('来源 11')[0];
    assert.equal(assumedSource.origin, 'import');
    const correction = m.correct(assumedSource.id, {text: '样例 导入资料更正', expectedVersion: assumedSource.version});
    assert.equal(correction.origin, 'import', 'editing an import cannot change its source authority');
    const text = '样例 私聊原句';
    const {id:privateId, status} = semanticFixture(m, 'native-desktop-owner', () => now).approve({
      type: 'message', role: 'user', channel: 'web', account: 'local', persona_id: 'qx', origin: {plugin: 'core', channel: 'web', platform: '控制台'},
      session: 'web_'+'1'.repeat(32), external_message_id: 'web_owner_private', ts: now, text,
    }, claim('history', text));
    assert.equal(status, 'applied');
    const privateEvent = m.current(privateId);
    assert.ok(privateEvent?.active && privateEvent.origin !== 'owner-note');
    const grant = await approve(), d = {worker: offer.worker, grant};
    const read = () => call('experiences', d);
    const options = () => runner.findExperiences(owner, grant, '样例').sort((x, y) => x.text.localeCompare(y.text));
    const publish = ({id, version}, share = true, publication = runner.project(owner).publication) =>
      runner.shareExperience(owner, grant, {id, version, share, publication});
    const [a, b, c, e] = options();
    assert.deepEqual(options().map(r => r.text), ['样例 A', '样例 B', '样例 C', '样例 D']);
    assert.deepEqual((await read()).value, []);
    assert.throws(() => runner.findExperiences(other, grant, '样例'), /scope-mismatch/u);
    assert.throws(() => runner.shareExperience(other, grant, {...a, share: true, publication: 0}), /scope-mismatch/u);
    assert.throws(() => publish(privateEvent));
    assert.throws(() => publish(correction));
    for (const row of m.search('来源'))assert.throws(() => publish(row));
    publish(a); publish(b); publish(c);
    assert.throws(() => publish(e), 'at most three');
    assert.throws(() => publish(a, false, 0), /project-changed/u);
    publish(c, false);
    assert.throws(() => publish(a), 'no duplicate');
    assert.deepEqual((await read()).value, [a.text, b.text]);
    assert.equal((await call('experiences', {...d, worker: 'wrong'})).status, 409);
    assert.equal((await call('experiences', d, 'z'.repeat(48))).status, 401);
    assert.equal((await call('experiences', {...d, id: c.id})).code, 'invalid-request');
    const bypass = await fetch(runner.url+'/qx/v1/experiences', {method: 'POST',
      headers: {authorization: 'Bearer '+token, 'content-type': 'application/json'}, body: JSON.stringify({...d, id: c.id})});
    assert.equal(bypass.status, 409);
    const next = m.correct(a.id, {text: '样例 A 已修订', expectedVersion: a.version});
    assert.deepEqual((await read()).value, [b.text], 'correction is not permission to share replacement');
    assert.throws(() => publish(a));
    publish(b, false);
    assert.deepEqual((await read()).value, [], 'a stale neighbour cannot prevent unsharing');
    const due = m.correct(b.id, {text: b.text, expiresAt: now+2000, expectedVersion: b.version});
    publish(next); publish(due);
    assert.deepEqual((await read()).value, [next.text, due.text]);
    now += 2000;
    assert.deepEqual((await read()).value, [next.text]);
    const retired = m.retire(next.id, {expectedVersion: next.version});
    const restored = m.restore(next.id, {expectedVersion: retired.version});
    assert.deepEqual((await read()).value, [], 'restoring the same ID does not restore publication');
    assert.throws(() => publish(next));
    publish(restored);
    scope = () => ({current: false, binding: 'initial'});
    assert.equal((await read()).status, 409);
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    scope = () => {entered.resolve(); return gate.promise;};
    const pending = read(); await entered.promise;
    try {publish(restored, false);} finally {gate.resolve({current: true, binding: 'initial'});}
    assert.equal((await pending).status, 409, 'in-flight read must not cross withdrawal');
    scope = () => ({current: true, binding: 'initial'});
    assert.deepEqual((await read()).value, []);
    publish(restored);
    runner.editProject(owner, grant, runner.project(owner).revision, 'Bound decision', true);
    assert.equal((await call('decision', d)).value, 'Bound decision');
    scope = () => ({current: true, binding: 'new-epoch'});
    assert.equal((await call('decision', d)).status, 409);
    assert.equal((await read()).status, 409);
    assert.equal(runner.project(owner), null);
    const renewal = await approve('new-epoch'), request = {...d, grant: renewal};
    assert.deepEqual((await call('experiences', request)).value, []);
    assert.throws(() => publish(restored));
    runner.shareExperience(owner, renewal, {id: restored.id, version: restored.version, publication: 0, share: true});
    assert.deepEqual((await call('experiences', request)).value, [restored.text]);
    assert.equal(m.status().batches.find(x => x.batchId === restored.batchId)?.origin, 'owner-note');
    m.withdraw(restored.batchId);
    assert.deepEqual(note(restored.text.toLowerCase()), {inserted: false, active: false, withdrawn: true});
    assert.deepEqual((await call('experiences', request)).value, []);
    assert.deepEqual(runner.project(owner).experiences, []);
  } finally {
    await runner.close(); box.close(); m.close();
    await unlink(join(stage, 'qx-memory.sqlite')); await rmdir(stage);
  }
});
