import { createHash } from 'node:crypto';

function capture(render) {
  const events = [], canvases = [];
  function makeCanvas() {
    const id = canvases.length;
    const ctx = {
      scale: (...args) => events.push([id, 'scale', ...args]),
      createRadialGradient: (...args) => {
        events.push([id, 'gradient', ...args]);
        return { id: events.length - 1, addColorStop: (...stop) => events.push([id, 'stop', ...stop]) };
      },
      set fillStyle(value) { events.push([id, 'style', value?.id ?? value]); },
      set globalCompositeOperation(v) { events.push([id, 'composite', v]); },
      fillRect: (...args) => events.push([id, 'fill', ...args]),
      drawImage: (image, ...args) => events.push([id, 'draw', canvases.indexOf(image), ...args])
    };
    const canvas = { getContext: () => ctx };
    canvases.push(canvas);
    return canvas;
  }
  render({ createElement: makeCanvas });
  const sizes = canvases.map(c => [c.width, c.height]);
  return createHash('sha256').update(JSON.stringify([sizes, events])).digest('hex');
}
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBackground } from './background.js';

function mulberry32(a) { return function () {
  a |= 0;
  a = a + 0x6D2B79F5 | 0;
  var t = Math.imul(a ^ a >>> 15, 1 | a);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}; }

test('background canvas trace preserves the original rendering', () => {
  const cases = [
    [1024, 768, 2, { x: 23, y: 18 }, '7c3af16a5968b1e257637c85e7fafea2a4620348926d0fcc7f4a9c644fce53ed'],
    [320, 480, 1, { x: 7, y: 10 }, 'b100b447a9f68c9eca1ab2ad74ff719d07e2700b6934622f8953480a20074933']
  ];
  for (const [w, h, dpr, margin, expected] of cases) {
    const digest = capture(document => {
      const result = buildBackground(w, h, dpr, margin, document, mulberry32);
      assert.ok(result.bg && result.nebA && result.nebB);
    });
    assert.equal(digest, expected);
  }
});
