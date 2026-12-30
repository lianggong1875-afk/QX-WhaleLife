import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withNativeEdge } from '../../acceptance/starmap-edge.mjs';

export async function browser({ url, cookie }, upstream, profile, edge) {
  const WebSocket = createRequire(join(upstream, 'package.json'))('ws');
  await withNativeEdge({ url, cookie, profile, edge, WebSocket }, async ({ cdp, evaluate, expect }) => {
    await cdp('Network.setBlockedURLs', { urls: ['https://*', 'wss://*'] });
    await cdp('Page.navigate', { url: url + '/plugins/home/studio' });
    await expect("document.getElementById('home-progress')");
    if (await evaluate("document.documentElement.dataset.welcome === '1'")) {
      for (const action of ['continue', 'start']) {
        const button = "document.querySelector('dialog[open] [data-do=" + action + "]:enabled')";
        await expect('!!' + button);
        await evaluate(button + '.click()');
      }
    }
    for (let i = 0; i < 120; i++) {
      if (await evaluate("document.documentElement.dataset.homeState === 'ready'")) break;
      await delay(500);
    }
    assert.equal(await evaluate('document.documentElement.dataset.homeState'), 'ready',
      await evaluate("document.getElementById('home-progress')?.textContent"));
    assert(await evaluate("Array.from(document.querySelectorAll('canvas')).some(c => c.width && c.height)"));
    await evaluate("document.getElementById('life-open').click()");
    await expect("location.hash === '#schedule-heading' && !!document.getElementById('schedule-heading')");
  });
}
