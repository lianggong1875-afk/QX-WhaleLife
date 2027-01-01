import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withNativeEdge } from '../../acceptance/starmap-edge.mjs';
import { openAssetVault } from '../../assets/vault.mjs';
import { writeWorld } from '../../assets/world-import.mjs';

function ripeGarden(root, hash) {
  const vault = openAssetVault(root);
  const start = Date.now() - 49 * 3600000;
  try {
    let world = writeWorld(vault, { action: 'create', revision: 0 }, { now: start });
    const operations = [
      ['go', 'garden', 0], ['sow', 'private-crop', 0], ['water', undefined, 24],
      ['go', 'kitchen', 48], ['cook', 'private-meal', 48],
    ];
    for (const [action, value, hours] of operations) {
      const { worldId, revision } = world;
      world = writeWorld(vault, { action, value, worldId, revision,
        ...(action === 'sow' ? { style: 'glb:' + hash } : {}) }, { now: start + hours * 3600000 });
    }
    return world;
  } finally {
    vault.close();
  }
}

function panelControls(frame, evaluate, expect) {
  const element = selector => frame + "?.contentDocument?.querySelector('" + selector + "')";
  const waitEnabled = selector => expect(element(selector) + '?.getClientRects().length > 0 && !' +
    element(selector) + ".matches(':disabled, [inert] *')");
  async function click(selector) {
    await waitEnabled(selector);
    await evaluate(element(selector) + '.click()');
  }
  return { element, waitEnabled, click };
}

async function checkFurniture({ evaluate, expect, pose, api }) {
  const frame = "document.querySelector('dialog[open] iframe[src*=assets]')";
  const { element, click } = panelControls(frame, evaluate, expect);
  async function open(id, label) {
    await evaluate("document.getElementById('placed-list').value='" + id + "';" +
      "document.getElementById('placed-list').dispatchEvent(new Event('change'));true");
    await expect("document.getElementById('qx-furniture').textContent === '" + label + "'");
    await evaluate("document.getElementById('qx-furniture').click()");
  }
  const close = () => evaluate(frame + ".closest('dialog').close()");
  await open('placed-0010', '阅读与进度');
  await click('#begin-reading');
  await pose('desk');
  await expect("document.getElementById('resident-status').title.includes('正在阅读')");
  await close();
  await open('placed-0003', '休息与继续');
  await click('[data-rhythm=rest]');
  await pose('sofa');
  await click('[data-rhythm=resume]');
  await expect(element('[data-rhythm=resume]') + '.hidden');
  await click('[data-rhythm=continue]');
  await expect(element('[data-rhythm=finish]') + '.hidden === false');
  await pose('desk');
  await evaluate("Object.assign(" + element('#rhythm-note') + ",{value:'private-page'});true");
  await click('[data-rhythm=finish]');
  await expect(element('#rhythm-latest') + ".textContent.includes('private-page')");
  await close();
  await open('placed-0014', '做饭与用餐');
  await click('[data-world-destination=kitchen]');
  await expect(element('[data-world-destination=kitchen]') + '.hidden');
  await expect(element('#world-dish') + '?.getClientRects().length > 0');
  await evaluate("Object.assign(" + element('#world-dish') + ",{value:'private-dish'});true");
  await evaluate(element('#world-dish') + ".dispatchEvent(new Event('input'))");
  await click('[data-world=cook]');
  await expect(element('#world-pot') + ".textContent.includes('private-dish')");
  await close();
  await pose('cook');
  const snapshot = await api('/plugins/qx-life/room-snapshot', { view: 'home' });
  assert.equal(snapshot.kitchen, 'cooking');
  assert.doesNotMatch(JSON.stringify(snapshot), /private-/);
  console.log('Reading, rest and kitchen verified');
}

async function importCrop({ evaluate, expect, api }) {
  await evaluate("document.getElementById('qx-garden').click();document.getElementById('qx-import-crop').click()");
  await expect("document.getElementById('import-tools').open && !document.getElementById('end-edit').hidden");
  // Build a small, self-contained GLB with Home's own writer, then use the normal file picker handler.
  await evaluate(`void (async () => {
    const { packDisplay } = await import('./display-glb.mjs');
    const { IcosahedronGeometry } = await import('./vendor/three.mjs');
    const positions = new IcosahedronGeometry(1, 1).attributes.position;
    const json = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }],
      nodes: [
        { mesh: 0, scale: [.1, .5, .1], translation: [0, .5, 0] },
        { mesh: 0, scale: [.45, .12, .15], translation: [0, .5, 0] },
        { mesh: 1, scale: [.35, .35, .35], translation: [0, 1, 0] },
      ],
      buffers: [{}], bufferViews: [{ buffer: 0 }],
      accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: positions.count,
        min: [-1,-1,-1], max: [1,1,1] }],
      meshes: [0,1].map(material => ({ primitives: [{ attributes: { POSITION: 0 }, material }] })),
      materials: [[.1,.5,.02,1],[.75,.09,.65,1]].map(baseColorFactor => ({
        pbrMetallicRoughness: { baseColorFactor, metallicFactor: 0 },
      })),
    };
    const bytes = packDisplay({ json, parts: [new Uint8Array(positions.array.buffer)], jobs: new Map() }, new Map());
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'private-bloom.glb', {type:'model/gltf-binary'}));
    const input = document.getElementById('asset-files');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
    document.getElementById('asset-name').value = 'private-bloom';
    document.getElementById('import-form').requestSubmit();
  })().catch(error => document.getElementById('import-errors').textContent = error.message)`);
  await expect("!document.getElementById('import-tools').open || !!document.getElementById('import-errors').textContent");
  assert.equal(await evaluate("document.getElementById('import-errors').textContent"), '');
  await evaluate("document.getElementById('end-edit').click();document.getElementById('furniture-close').click()");
  const { assets, items } = await api('/plugins/home/furniture');
  const bloom = assets.find(a => a.name === 'private-bloom');
  assert(!items.some(i => i.assetId === bloom.id));
  return bloom.model.hash;
}

async function checkGarden({ cdp, root, api, session, assets, pose, evaluate, expect }) {
  const hash = await importCrop({ evaluate, expect, api });
  const privateCrop = /private-crop/;
  let { worldId, revision } = ripeGarden(root, hash);
  await pose('meal');
  const ready = await api('/plugins/qx-life/room-snapshot', { view: 'home' });
  assert.equal(ready.kitchen, 'ready');
  assert.doesNotMatch(JSON.stringify(ready), /private-meal/);
  for (const [action, value] of [['eat'], ['go', 'garden']]) {
    const result = await assets({ action: 'worldWrite', change: { action, value, worldId, revision } });
    revision = result.world.revision;
  }
  await pose('garden');
  const scene = await api('/plugins/qx-life/room-snapshot', { view: 'home' });
  assert.equal(scene.garden, 'ripe');
  assert.equal(scene.plant.growth, 2880);
  assert.equal(scene.plant.appearance.model, hash);
  await expect("document.getElementById('stage').dataset.cropModel === 'glb'");
  const crop = "document.getElementById('stage').dataset.crop";
  await expect(crop + " === 'ripe'");
  await evaluate("document.getElementById('qx-garden').click()");
  await evaluate("document.getElementById('qx-locate-plot').click()");
  await delay(1200);
  if (process.env.QX_PLOT_SCREEN) {
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.QX_PLOT_SCREEN, Buffer.from(shot.data, 'base64'));
  }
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
  const frame = "document.querySelector('dialog[open] iframe[title=菜圃与存档]')";
  const { element, waitEnabled, click } = panelControls(frame, evaluate, expect);
  await waitEnabled('[data-world=harvest]');
  assert.equal(await evaluate(element('#garden-remember') + '.checked'), false);
  // A refresh clears one-time consent. Select and submit together after the panel finishes loading.
  await evaluate(element('#garden-remember') + '.click();' + element('[data-world=harvest]') + '.click()');
  await expect(element('#status') + "?.textContent.includes('已记入当前私聊')");
  assert.equal(await evaluate(element('#garden-remember') + '.checked'), false);
  await expect(element('#world-inventory') + "?.textContent.includes('private-crop')");
  await expect(crop + " === 'empty'");
  await expect("document.getElementById('stage').dataset.cropModel === 'preset'");
  await expect(element('#crop-glbs') + "?.textContent.includes('private-bloom')");
  await evaluate("Object.assign(" + element('#crop-style') + ", {value:'glb:" + hash + "'});true");
  await click('[data-world=sow]');
  await expect(element('#crop-name') + "?.textContent === '番茄'");
  await evaluate("document.querySelector('dialog[open] iframe[title=菜圃与存档]').closest('dialog').close()");
  await expect(crop + " === 'sprout'");
  const sprout = await api('/plugins/qx-life/room-snapshot', { view: 'home' });
  assert.equal(sprout.plant.appearance.model, hash);
  assert.doesNotMatch(JSON.stringify(sprout), /private-bloom/);
  await expect("document.getElementById('stage').dataset.cropModel === 'glb'");
  if (process.env.QX_PLOT_SCREEN) {
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.QX_PLOT_SCREEN + '.sprout.png', Buffer.from(shot.data, 'base64'));
  }
  const library = await api('/plugins/home/furniture');
  const asset = library.assets.find(a => a.model?.hash === hash);
  await api('/plugins/home/furniture', {
    type: 'asset-remove', assetId: asset.id, revision: library.revision, editing: true,
  });
  await expect("document.getElementById('stage').dataset.cropModel === 'fallback'");
  assert.equal(await evaluate(crop), 'sprout');
  console.log('GLB import, mature crop, harvest, sprout and removal fallback verified');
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

async function openRoom(evaluate, expect) {
  await expect("typeof document.querySelector('[data-view=room]')?.onclick === 'function'");
  await evaluate("document.querySelector('[data-view=room]').click()");
  await expect("location.pathname === '/plugins/home/studio'");
}

async function waitForRoom(evaluate) {
  for (let i = 0; i < 120; i++) {
    if (await evaluate("document.documentElement.dataset.homeState === 'ready'")) break;
    await delay(500);
  }
  assert.equal(await evaluate('document.documentElement.dataset.homeState'), 'ready',
    await evaluate("document.getElementById('home-progress')?.textContent"));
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
    await openRoom(evaluate, expect);
    await expect("document.getElementById('home-progress')");
    if (await evaluate("document.documentElement.dataset.welcome === '1'")) {
      for (const action of ['continue', 'start']) {
        const button = "document.querySelector('dialog[open] [data-do=" + action + "]:enabled')";
        await expect('!!' + button);
        await evaluate(button + '.click()');
      }
    }
    await waitForRoom(evaluate);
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
    assert.equal(pending.targetChannel, 'web');
    assert.equal(pending.targetSession, session);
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
    await checkGarden({ cdp, root, api, session, assets, pose, evaluate, expect });
    await pose(confirmed.world.diaries.length ? 'window' : 'sofa');
    await checkFurniture({ evaluate, expect, pose, api });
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
    await waitForRoom(evaluate);
    await evaluate("document.getElementById('life-open').click()");
    await expect("location.hash === '#schedule-heading' && !!document.getElementById('schedule-heading')");
    await openRoom(evaluate, expect);
    console.log('Home reopened');
    await waitForRoom(evaluate);
    await evaluate("document.getElementById('qx-memory').click()");
    await expect("location.hash === '#memory' && document.getElementById('view-memory')?.hidden === false");
    await evaluate("document.querySelector('[data-view=journal]').click()");
    await expect("document.getElementById('view-journal')?.hidden === false");
  });
}
