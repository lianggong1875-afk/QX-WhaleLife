import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withNativeEdge } from '../../acceptance/starmap-edge.mjs';

export async function browser({ url, cookie, api, session }, upstream, profile, edge) {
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
    console.log('World poses verified');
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
