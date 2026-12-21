/** Exercise the native home panel through pointer and keyboard input and verify its actual disk result. */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function verifyPersonalFiles({ cdp, evaluate, expect, url, data, output }) {
  const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  async function click(selector) {
    const el = q(selector);
    await expect(el + ' && !' + el + '.disabled && ' + el + '.getClientRects().length');
    await evaluate(el + ".scrollIntoView({block:'center',behavior:'instant'})");
    const point = await evaluate("(() => { const e = " + el + ", r = e.getBoundingClientRect();" +
      "const x = r.left + r.width / 2, y = r.top + r.height / 2;" +
      "return e.contains(document.elementFromPoint(x, y)) && {x,y}; })()");
    assert.ok(point, selector + ' must not be covered');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    }
  }
  async function fill(selector, text) {
    await click(selector);
    await evaluate(q(selector) + '.select()');
    await cdp('Input.insertText', { text });
  }
  await cdp('Page.navigate', { url: url + '/plugins/qx-life/assets.html' });
  await click('[data-tab="files"]');
  await expect(q('#files-summary') + ".textContent.includes('没有文件')");
  await click('#files-folder');
  await fill('#files-name', '画室');
  await click('#files-execute');
  await expect(q('#files-breadcrumb') + ".textContent.includes('画室')");
  await click('#files-new');
  await fill('#files-name', '灯光.md');
  await click('#files-execute');
  await expect(q('#files-title') + ".textContent === '灯光.md'");
  await fill('#files-text', '这盏合成的灯留在窗台。');
  await click('#files-save');
  await expect(q('#files-save') + '.disabled');
  assert.equal(await readFile(join(data, 'personal-space', '画室', '灯光.md'), 'utf8'), '这盏合成的灯留在窗台。');
  await click('#files-move');
  await fill('#files-name', '画室/窗台.md');
  await click('#files-execute');
  await expect(q('#files-title') + ".textContent === '窗台.md'");
  await cdp('Page.reload');
  await expect(q('#files-list') + "?.textContent.includes('画室')");
  await fill('#files-query', '合成的灯');
  await click('#files-search button');
  await expect(q('#files-list') + ".textContent.includes('画室/窗台.md')");
  await click('#files-list button');
  await expect(q('#files-text') + ".value === '这盏合成的灯留在窗台。'");
  for (const [width, height] of [[1440,900], [1280,720], [960,720], [640,720], [320,720]]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await expect('document.documentElement.scrollWidth <= innerWidth + 1');
    await click('#files-text');
    if (output) {
      const { data: png } = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(output, 'home-files-' + width + '.png'), Buffer.from(png, 'base64'));
    }
  }
}
