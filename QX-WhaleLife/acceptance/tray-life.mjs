// Companion to installer/Test-QX-TrayLifecycle.ps1. All fixtures are disposable.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {createLifeEngine} from '../native-life/world.mjs';
import {openTide} from '../native-life/qq-tide.mjs';
import {openRhythm} from '../assets/rhythm.mjs';
import {openAssetVault} from '../assets/vault.mjs';
import {readWorld, writeWorld} from '../assets/world-import.mjs';

function overnight() {
  const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base, 'qx-local-clock-'));
  const night = Date.parse('2026-12-16T23:00:00+08:00'), hour = 3600000, morning = night+10*hour;
  let at = night, world, tide, vault, rhythm, attempts = 0;
  const scope = 'web:clock', author = {author: 'qx', origin: 'web', ref: 'web:fixture'};
  const leaveThought = text => world.thoughts.change(scope, author, {action: 'add', text, visibility: 'share', minutes: 90});
  const now = () => at, iso = n => new Date(n).toISOString();
  const network = globalThis.fetch;
  globalThis.fetch = () => {attempts++; throw Error('offline');};
  const open = () => {
    world = createLifeEngine(join(dir, 'world.sqlite'), {now});
    vault = openAssetVault(dir, 'sample');
    tide = openTide(dir, '99', '101', now);
    rhythm = openRhythm({db: vault.db, now});
  };
  function close() {rhythm?.close(); vault?.close(); world?.close(); world = vault = rhythm = null;}
  const act = (action, rest = {}) => rhythm.write({action, rev: rhythm.view().rev, ...rest});
  const observe = () => {
    const tick = world.tick();
    const state = world.snapshot();
    rhythm.tick({available: state.state === 'available'});
    return {tick, events: state.events, diaries: state.diaries, current: tide.snapshot(),
      thoughts: world.thoughts.ready(scope), garden: readWorld(vault, {now: at}), activity: rhythm.view().activity, notes: rhythm.receipts()};
  };
  try {
    open();
    const cottage = {at: 'garden', seed: 117, generator: 1, since: iso(at), changes: {},
      crop: {name: '番茄', sownAt: iso(at), wateredUntil: iso(at+24*hour), countedAt: iso(at), growth: 0}};
    const p = vault.previewFiles([{name: '小屋/cottage.json', bytes: Buffer.from(JSON.stringify(cottage))}], 'cottage');
    assert.equal(vault.confirm(p.batchId, p.digest).verified, true);
    tide.set('value', 72);
    const {contact} = world.thoughts;
    assert.ok(contact.configure(scope, {rev: 0, settings: {...contact.view(scope).settings, enabled: true}}));
    const {id} = leaveThought('再见面时聊聊木棉');
    assert.ok(id);
    const expired = world.thoughts.change(scope, author, {action: 'add', text: '过时就算了', visibility: 'share', ttlMinutes: 30});
    assert.ok(expired.ok);
    world.schedule({title: '约好散步', dueAt: at+hour});
    world.schedule({title: '已过期', dueAt: at-16*hour});
    act('configure', {enabled: true, dailyAt: '09:00'});
    act('plan', {title: '画一张木棉', at}); act('start'); act('pause', {note: '左侧背景还没画'});
    assert.equal(world.tick().changed, 0);
    close(); at = morning; open();
    const first = observe();
    assert.equal(first.garden.cottage.crop.growth, 10);
    assert.equal(first.tick.changed, 2);
    assert.equal(first.diaries.length, 0);
    for (const name of ['became-due', 'became-missed'])assert.equal(first.events.filter(e => e.type === name).length, 1);
    assert.equal(first.current.wokeToday, true);
    // 12 baseline + 8 on waking + 1 from the two awake hours; +17 at 09:02.
    assert.equal(first.current.current, 21);
    assert.equal(first.current.waking, true);
    assert.deepEqual(first.thoughts.map(x => x.id), [id]);
    assert.equal(world.thoughts.view(scope).find(x => x.id === expired.id).status, 'expired');
    assert.equal(world.thoughts.contact.begin(scope), undefined);
    assert.equal(world.thoughts.contact.view(scope).reason, 'warmup');
    assert.equal(first.activity.bookmark, '左侧背景还没画');
    assert.equal(first.activity.status, 'due');
    assert.equal(first.notes.filter(x => x.event === 'continue-offer').length, 1);
    close(); open();
    const again = observe();
    assert.equal(again.tick.changed, 0);
    for (const key of ['events', 'diaries', 'current', 'garden', 'thoughts', 'activity', 'notes'])assert.deepEqual(again[key], first[key]);
    const {worldId, revision} = first.garden;
    const watered = writeWorld(vault, {worldId, revision, action: 'water'}, {now: at});
    at -= hour;
    const back = observe();
    assert.equal(back.tick.reason, 'clock-regressed');
    assert.equal(back.garden.cottage.clockBehind, true);
    assert.throws(() => writeWorld(vault, {worldId, revision: watered.revision, action: 'water'}, {now: at}), /clock-behind/u);
    at = morning;
    const resumed = observe();
    assert.equal(resumed.garden.cottage.crop.growth, 10);
    for (const key of ['events', 'diaries', 'current', 'thoughts', 'activity', 'notes'])assert.deepEqual(resumed[key], first[key]);
    at += 5*60000;
    const afterWake = tide.snapshot().current;
    assert.equal(afterWake, 38);
    assert.equal(world.thoughts.contact.begin(scope), undefined);
    assert.equal(world.thoughts.contact.view(scope).reason, 'waiting');

    // Leave the processes open overnight but make the cloud and messaging unavailable.
    at = night+24*hour;
    const later = leaveThought('昨夜的念头先留着');
    assert.ok(later.ok);
    world.schedule({title: '晨间计划', dueAt: at+hour});
    at = morning+24*hour;
    const offline = observe();
    assert.equal(offline.tick.changed, 1);
    assert.equal(offline.garden.cottage.crop.growth, 34);
    assert.equal(offline.diaries.length, 0);
    assert.equal(offline.thoughts.length, 2);
    assert.equal(world.thoughts.contact.begin(scope, 'changed'), undefined);
    at += 5*60000;
    const replayed = Number(!!world.thoughts.contact.begin(scope));
    assert.equal(replayed, 0, 'missed opportunities must not be replayed');
    const fresh = world.thoughts.change(scope, author, {action: 'add', text: '晨光刚好', visibility: 'share'});
    assert.ok(fresh.ok);
    at += 2*60000;
    const offer = world.thoughts.contact.begin(scope);
    assert.equal(offer?.item.id, fresh.id, 'a new thought should still be considered');
    world.thoughts.contact.finish(offer, 'silent');
    assert.equal(observe().tick.changed, 0);
    assert.equal(attempts, 0);
    return {clockSimulated: true, fromHour: 23, toHour: 9, cropHours: first.garden.cottage.crop.growth,
      wakeSettled: first.current.wokeToday, tide: [first.current.current, afterWake],
      due: first.events.filter(e => e.type === 'became-due').length, missed: first.events.filter(e => e.type === 'became-missed').length,
      repeated: again.tick.changed, bookmark: !!first.activity.bookmark, diaries: first.diaries.length,
      offlineOvernight: {cropHours: offline.garden.cottage.crop.growth, due: offline.tick.changed, thoughts: offline.thoughts.length,
        replayed, freshOpportunity: !!offer}, clockRollback: true, networkAttempts: attempts};
  } finally {
    globalThis.fetch = network;
    close();
    assert.equal(dirname(realpathSync(dir)), base);
    rmSync(dir, {recursive: true});
  }
}

const emit = report => console.log(JSON.stringify(report));
async function until(fn) {
  for (let n = 0; n<100; n++) {if (await fn())return; await delay(100);}
  throw Error('Timed out waiting for synthetic host state');
}
async function live([upstream, root, expected]) {
  assert.match(basename(root), /^smoke-[a-f0-9]{32}$/u);
  assert.equal(readFileSync(join(root, '.qx-managed'), 'utf8'), 'qx-desktop-temp-v1');
  const endpoint = () => JSON.parse(readFileSync(join(root, 'data', 'native-runtime.json'), 'utf8'));
  const {WebSocketServer} = createRequire(join(upstream, 'package.json'))('ws');
  const local = new WebSocketServer({host: '127.0.0.1', port: 0});
  await once(local, 'listening');
  let socket, links = 0, unexpected = 0;
  local.on('connection', (peer, request) => {
    assert.equal(request.headers.authorization, 'Bearer synthetic-observe');
    socket = peer; links++;
    peer.on('message', raw => {
      const {action, echo} = JSON.parse(raw.toString());
      const data = action === 'get_login_info' ? {user_id: 99} : action === 'get_status' ? {online: true, good: true} : null;
      if (!data)unexpected++;
      peer.send(JSON.stringify({echo, status: 'ok', retcode: 0, data}));
    });
  });
  async function client({url}) {
    assert.match(url, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u);
    const post = (path, body, Cookie = '') => fetch(url+path, {method: 'POST', redirect: 'error',
      headers: {Origin: url, Cookie, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const cookie = (await post('/api/login', {password: ''})).headers.get('set-cookie').split(';')[0];
    return async(route, body) => {
      const r = await post('/plugins/qx-life/'+route, body, cookie);
      assert.equal(r.status, 200, route+': '+body.action);
      return r.json();
    };
  }
  const lines = createInterface({input: process.stdin, terminal: false});
  const events = lines[Symbol.asyncIterator]();
  async function wait(value) {assert.equal((await events.next()).value, value);}
  try {
    const original = endpoint();
    assert.equal(original.pid, Number(expected));
    const call = await client(original);
    const {session, state} = await call('qq', {action: 'locate'});
    assert.equal(state, 'off');
    const {connection} = await call('qq', {session, action: 'connect', connection: null, mode: 'observe',
      url: 'ws://127.0.0.1:'+local.address().port, account: '99', owner: '101', groups: [], accessToken: 'synthetic-observe'});
    const room = () => call('qq', {action: 'read', session, connection, room: 'private:101'});
    await until(async() => (await room()).state === 'ready');
    emit({step: 'attached'});
    await wait('hidden');
    assert.deepEqual(endpoint(), original);
    const {world} = await call('world', {action: 'read'});
    await call('world', {action: 'policy', quietStart: '00:00', quietEnd: '00:00', rev: world.policy.rev});
    const dueAt = Date.now()+1800;
    const {world:plan} = await call('world', {action: 'plan', title: '隔离窗口计时', dueAt});
    assert.ok(plan.now<dueAt && plan.activities.some(row => row.dueAt === dueAt && row.state === 'scheduled'));
    assert.ok(!plan.events.some(e => e.type === 'became-due'));
    socket.send(JSON.stringify({post_type: 'message', self_id: 99, user_id: 101, message_type: 'private', sub_type: 'friend',
      message_id: 751, message: [{type: 'text', data: {text: '晚风合成收件'}}]}));
    await until(async() => (await room()).room.rows?.some(x => x.text === '晚风合成收件'));
    const due = async api => (await api('world', {action: 'read'})).world.events.filter(e => e.type === 'became-due').length;
    await until(async() => await due(call) === 1);
    assert.equal((await room()).talking, false);
    emit({step: 'timer-and-message'});
    await wait('visible');
    assert.deepEqual(endpoint(), original);
    assert.equal((await room()).room.rows.length, 1);
    assert.equal(links, 1);
    emit({step: 'restored'});
    let previous = original;
    for (const step of ['restarted', 'cold']) {
      await wait(step);
      const next = endpoint();
      assert.notEqual(next.instance, previous.instance);
      const cold = await client(next);
      assert.equal((await cold('qq', {action: 'locate'})).state, 'off');
      assert.equal(await due(cold), 1);
      assert.equal(links, 1);
      assert.equal(unexpected, 0);
      previous = next;
      emit({step, scheduledBeforeTimer: true, timerPreserved: true, loopbackOneBot: true, keptSession: true, connections: links,
        coldQQ: 'off', sendRequests: unexpected, realQQ: 0});
    }
  } finally {
    lines.close();
    for (const peer of local.clients)peer.terminate();
    local.close();
  }
}
if (process.argv[2] === '--clock')emit(overnight());
else await live(process.argv.slice(2));
