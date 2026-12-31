import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withNativeEdge } from '../../acceptance/starmap-edge.mjs';
import { openAssetVault } from '../../assets/vault.mjs';
import { writeWorld } from '../../assets/world-import.mjs';

function ripeGarden(root) {
  const vault = openAssetVault(root);
  const start = Date.now() - 49 * 3600000;
  try {
    let world = writeWorld(vault, { action: 'create', revision: 0 }, { now: start });
    for (const [action, value, hours] of [['go', 'garden', 0], ['sow', 'private-crop', 0], ['water', undefined, 24]]) {
      const { worldId, revision } = world;
      world = writeWorld(vault, { action, value, worldId, revision }, { now: start + hours * 3600000 });
    }
    return world;
  } finally {
    vault.close();
  }
}

async function checkGarden({ root, api, session, assets, pose, evaluate, expect }) {
  const privateCrop = /private-crop/;
  const { worldId, revision } = ripeGarden(root);
  await pose('garden');
  const scene = await api('/plugins/qx-life/room-snapshot', { view: 'home' });
  assert.equal(scene.garden, 'ripe');
  assert.doesNotMatch(JSON.stringify(scene), privateCrop);
  const memories = async () => {
    const { notes } = await api('/plugins/qx-life/memory', { action: 'read' });
    return notes.filter(note => note.origin === '菜圃操作凭据');
  };
  const changeRequest = { action: 'worldWrite', remember: true };
  const harvest = { ...changeRequest, change: { worldId, revision, action: 'harvest' } };
  const conflict = error => error.actual === 409;
  await assert.rejects(assets({ ...harvest, session: 'web_' + '0'.repeat(32) }), conflict);
  await assert.rejects(assets({
    ...changeRequest, change: { worldId, revision, action: 'go', value: 'room' },
  }), error => error.actual === 400);
  assert.equal((await memories()).length, 0);
  await evaluate("document.getElementById('qx-garden').click()");
  const garden = "document.querySelector('dialog[open] iframe[title=菜圃与存档]')?.contentDocument";
  const element = selector => garden + "?.querySelector('" + selector + "')";
  await expect(element('[data-world=harvest]') + '?.getClientRects().length > 0');
  assert.equal(await evaluate(element('#garden-remember') + '.checked'), false);
  await evaluate(element('#garden-remember') + '.click()');
  await evaluate(element('[data-world=harvest]') + '.click()');
  await expect(element('#status') + "?.textContent.includes('已记入当前私聊')");
  assert.equal(await evaluate(element('#garden-remember') + '.checked'), false);
  await expect(element('#world-inventory') + "?.textContent.includes('private-crop')");
  await evaluate(element('[data-world=sow]') + '.click()');
  await expect(element('#crop-name') + "?.textContent === '番茄'");
  await evaluate("document.querySelector('dialog[open] iframe[title=菜圃与存档]').closest('dialog').close()");
  await assert.rejects(assets(harvest), conflict);
  const notes = await memories();
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /收获/);
  assert.doesNotMatch(notes[0].text, privateCrop);
  const { id, rev } = notes[0];
  await api('/plugins/qx-life/memory', { action: 'forgetEvidence', session, id, rev });
  assert.equal((await memories()).length, 0);
  assert.equal((await assets({ action: 'read', view: 'garden' })).world.cottage.crop.name, '番茄');
  console.log('Garden, opt-in evidence, session isolation and withdrawal verified');
}

export async function browser({ url, cookie, api, session, root }, upstream, profile, edge) {
  const WebSocket = createRequire(join(upstream, 'package.json'))('ws');
  // Software WebGL can block script evaluation while preparing the 3D scene.
  const options = { url, cookie, profile, edge, WebSocket, evaluationTimeout: 45000 };
  await withNativeEdge(options, async ({ cdp, evaluate, expect }) => {
    await cdp('Network.setBlockedURLs', { urls: ['https://*', 'wss://*'] });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 720, height: 540, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: url + '/plugins/qx-life/assets.html#room' });
    await expect("document.querySelector('[data-panel=room]')?.classList.contains('home-active')");
    assert.equal(await evaluate("!!document.querySelector('#asset-room-frame iframe')"), false);
    await cdp('Page.navigate', { url: url + '/plugins/qx-life/life.html' });
    async function openRoom() {
      await expect("typeof document.querySelector('[data-view=room]')?.onclick === 'function'");
      await evaluate("document.querySelector('[data-view=room]').click()");
      await expect("location.pathname === '/plugins/home/studio'");
    }
    await openRoom();
    await expect("document.getElementById('home-progress')");
    if (await evaluate("document.documentElement.dataset.welcome === '1'")) {
      for (const action of ['continue', 'start']) {
        const button = "document.querySelector('dialog[open] [data-do=" + action + "]:enabled')";
        await expect('!!' + button);
        await evaluate(button + '.click()');
      }
    }
    async function ready() {
      for (let i = 0; i < 120; i++) {
        if (await evaluate("document.documentElement.dataset.homeState === 'ready'")) break;
        await delay(500);
      }
      assert.equal(await evaluate('document.documentElement.dataset.homeState'), 'ready',
        await evaluate("document.getElementById('home-progress')?.textContent"));
    }
    await ready();
    assert(await evaluate("Array.from(document.querySelectorAll('canvas')).some(c => c.width && c.height)"));
    const world = async (action, fields = {}) => api('/plugins/qx-life/world', { action, session, ...fields });
    const policy = async paused => {
      const { world: { policy: current } } = await world('read');
      return world('policy', { paused, rev: current.rev, quietStart: '00:00', quietEnd: '00:00' });
    };
    const pose = async kind => {
      const label = "document.getElementById('resident-status').dataset";
      await expect(label + ".world === '" + kind + "' && " + label + ".destination === '" + kind + "'");
    };
    await policy(false);
    async function recall(recallPaused) {
      const route = '/plugins/qx-life/private';
      const { life } = await api(route, { action: 'read' });
      const settings = {
        revision: life.revision, enabled: false, autoMemory: false, modelId: '', dailyAt: '23:59', recallPaused,
      };
      await api(route, { action: 'lifeSettings', session, settings });
      const status = "document.getElementById('resident-status').title.includes('记忆召回已暂停')";
      await expect(status + ' === ' + recallPaused);
    }
    await recall(true);
    await recall(false);
    const assets = fields => api('/plugins/qx-life/assets-state', { session, ...fields });
    let { rhythm } = await assets({ action: 'read' });
    async function change(action, fields = {}) {
      const change = { action, rev: rhythm.rev, ...fields };
      ({ rhythm } = await assets({ action: 'rhythmWrite', change }));
    }
    await change('plan', { title: 'private-test-activity', at: Date.now() + 600000 });
    await pose('window');
    await change('start');
    await pose('desk');
    await change('rest');
    await pose('sofa');
    await change('resume');
    await change('continue');
    await pose('desk');
    const snapshot = await api('/plugins/qx-life/room-snapshot', { view: 'home' });
    assert.equal(snapshot.rhythm, 'active');
    assert.doesNotMatch(JSON.stringify(snapshot), /private-test-activity/);
    await change('finish', { note: 'private-progress' });
    await pose('living');
    const title = 'private-test-appointment';
    const plan = await world('plan', { title, dueAt: Date.now() + 600000 });
    const pending = plan.world.activities.find(row => row.title === title);
    await pose('window');
    const due = await world('reschedule', { id: pending.id, rev: pending.rev, dueAt: Date.now() - 1000 });
    const task = due.world.activities.find(row => row.id === pending.id);
    assert.equal(task.state, 'due');
    await pose('desk');
    assert.equal(await evaluate("document.body.innerText.includes('private-test-appointment')"), false);
    await policy(true);
    await pose('living');
    await policy(false);
    await pose('desk');
    const before = await world('read');
    assert.equal(before.world.events.filter(row => row.type === 'owner-completed').length, 0);
    const confirmed = await world('complete', { id: task.id, rev: task.rev });
    assert.equal(confirmed.evidenceSaved, true);
    await pose(confirmed.world.diaries.length ? 'window' : 'sofa');
    assert.equal((await world('read')).world.events.filter(row => row.type === 'owner-completed').length, 1);
    console.log('World and rhythm poses verified');
    await checkGarden({ root, api, session, assets, pose, evaluate, expect });
    await pose(confirmed.world.diaries.length ? 'window' : 'sofa');
    await evaluate("document.getElementById('qx-activity').click()");
    await expect("location.hash === '#rhythm-heading' && document.getElementById('rhythm-heading')");
    await expect("!document.querySelector('[data-tab=room]').disabled");
    await evaluate("document.querySelector('[data-tab=room]').click()");
    await expect("document.querySelector('[data-panel=room]').classList.contains('home-active')");
    await expect("document.getElementById('cupboard').getClientRects().length > 0");
    assert.equal(await evaluate("document.querySelector('[data-world=decorate]').getClientRects().length"), 0);
    assert.equal(await evaluate("!!document.querySelector('#asset-room-frame iframe')"), false);
    const historyLength = await evaluate('history.length');
    await evaluate("document.querySelector('a[href*=room]').click()");
    await expect("location.pathname === '/plugins/home/studio'");
    assert.equal(await evaluate('history.length'), historyLength + 1);
    await ready();
    await evaluate("document.getElementById('life-open').click()");
    await expect("location.hash === '#schedule-heading' && !!document.getElementById('schedule-heading')");
    await openRoom();
    console.log('Home reopened');
    await ready();
    await evaluate("document.getElementById('qx-memory').click()");
    await expect("location.hash === '#memory' && document.getElementById('view-memory')?.hidden === false");
    await evaluate("document.querySelector('[data-view=journal]').click()");
    await expect("document.getElementById('view-journal')?.hidden === false");
  });
}
