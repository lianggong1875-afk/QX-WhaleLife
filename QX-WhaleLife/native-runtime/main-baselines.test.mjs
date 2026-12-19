import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { encodeMainBaselines, decodeMainBaselines } from './program-integrity.mjs';

test('baseline deltas preserve additions, changes, removals and legacy maps', () => {
    const history = [
        { a: 'one', b: { raw: 'raw', lf: 'lf' } },
        { a: 'two', c: 'three' },
        { a: 'two', c: { raw: 'raw2', lf: 'lf2' } },
    ];
    const encoded = encodeMainBaselines(history);
    assert.equal(encoded.format, 'qx-main-baselines-delta-v1');
    assert.deepEqual(decodeMainBaselines(encoded), history);
    assert.deepEqual(decodeMainBaselines(history), history);
    assert.throws(() => decodeMainBaselines({ format: 'unknown' }));
});

test('released history is preserved within the baseline budget', async () => {
    const file = new URL('./qx-life-v01310-main-baselines.json', import.meta.url);
    const history = decodeMainBaselines(JSON.parse(await readFile(file, 'utf8')));
    const canonical = history.slice(0, 16).map((snapshot) =>
        Object.fromEntries(Object.keys(snapshot).sort().map((key) => [key, snapshot[key]])));
    const hash = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
    assert.equal(hash, '6a2b698f2c5b7c0b7d84da6a776f2c4283e26e437e6c5c0d5a9630431d72be39');
    assert.ok((await stat(file)).size <= 192 * 1024);
});
