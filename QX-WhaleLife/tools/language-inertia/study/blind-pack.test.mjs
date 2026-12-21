// Offline checks for anonymous packaging; no real text, network, or grading is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAnonymousPack, writeAnonymousPack } from './blind-pack.mjs';
import { allSessions } from './plan.mjs';

function digest(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

test('anonymous pack excludes failures and keeps source mapping separate', () => {
  const parent = mkdtempSync(join(tmpdir(), 'qx-study-blind-'));
  const root = join(parent, 'raw');
  const output = join(parent, 'pack');
  mkdirSync(root);
  writeFileSync(join(root, 'state.json'), JSON.stringify({ chosenH: null }));
  for (const session of allSessions()) {
    if (session.id.startsWith('H-')) continue;
    const folder = join(root, 'sessions', session.id);
    mkdirSync(folder, { recursive: true });
    const rows = Array.from({ length: session.turns }, (_, index) => {
      const reply = `合成回复-${session.id}-${index + 1}`;
      const failed = session.id === 'A-dev-a' && index === 0;
      const row = {
        turn: index + 1,
        user: `合成用户话-${index + 1}`,
        reply,
        replySha256: digest(reply),
        failure: failed ? 'host timeout notice' : null,
        normalVisible: !failed,
      };
      // 早期真实记录可能没有新增的可见标志；正文、失败字段与摘要仍可核验。
      if (session.id === 'A-dev-b' && index === 0) delete row.normalVisible;
      return row;
    });
    writeFileSync(join(folder, 'turns.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  }
  try {
    const pack = buildAnonymousPack(root, () => 0);
    assert.equal(pack.cards.length, 2399);
    assert.equal(pack.mapping.length, 2399);
    assert.equal(new Set(pack.cards.map((card) => card.id)).size, 2399);
    assert.ok(pack.cards.every((card) => JSON.stringify(Object.keys(card)) === JSON.stringify(['id', 'user', 'response'])));
    assert.ok(pack.cards.every((card) => /^[a-f0-9]{16}$/u.test(card.id)));
    assert.ok(pack.mapping.every((row) => row.responseSha256 === digest(pack.cards.find((card) => card.id === row.id).response)));
    assert.ok(!pack.mapping.some((row) => row.sessionId === 'A-dev-a' && row.turn === 1));
    assert.deepEqual(pack.cards.map((card) => card.id), pack.mapping.map((row) => row.id));
    assert.doesNotMatch(JSON.stringify(pack.cards), /sessionId|scriptId|"arm"|"turn"/u);
    writeAnonymousPack(output, pack, root);
    assert.equal(JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8')).cards, 2399);
    assert.throws(() => writeAnonymousPack(output, pack, root));
    assert.throws(() => writeAnonymousPack(join(process.cwd(), 'outside-rule-should-reject'), pack, root), /outside the public repository/u);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
