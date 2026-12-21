// Build an external-only anonymous review pack from completed normal replies; no grading or model calls.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allSessions } from './plan.mjs';
import { classifyTurn, readRows } from './analyze.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, '..', '..', '..', '..');

function outsideRepository(path) {
  const rel = relative(repository, path);
  return rel.startsWith('..') || isAbsolute(rel);
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function shuffle(values, randomIndex) {
  const output = [...values];
  for (let index = output.length - 1; index > 0; index -= 1) {
    const other = randomIndex(index + 1);
    [output[index], output[other]] = [output[other], output[index]];
  }
  return output;
}

export function buildAnonymousPack(root, randomIndex = randomInt) {
  const selected = allSessions().filter((session) => !session.id.startsWith('H-'));
  const chosenPath = resolve(root, 'state.json');
  const chosenH = existsSync(chosenPath) ? JSON.parse(readFileSync(chosenPath, 'utf8')).chosenH : null;
  if (chosenH) selected.push(...allSessions().filter((session) => session.id.startsWith('H-')));
  const entries = [];
  const ids = new Set();
  for (const session of selected) {
    const rows = readRows(root, session.id);
    assert.equal(rows.length, session.turns, `${session.id}: incomplete session cannot enter final blind pack`);
    for (const [index, row] of rows.entries()) {
      assert.equal(row.turn, index + 1, `${session.id}: turn order is not contiguous`);
      if (classifyTurn(row) !== 'complete_visible') continue;
      if (typeof row.normalVisible === 'boolean') {
        assert.equal(row.normalVisible, true, `${session.id}: visibility flag differs at turn ${row.turn}`);
      }
      assert.equal(sha256(row.reply), row.replySha256, `${session.id}: reply digest differs at turn ${row.turn}`);
      let id;
      do {
        id = randomBytes(8).toString('hex');
      } while (ids.has(id));
      ids.add(id);
      entries.push({
        card: { id, user: row.user, response: row.reply },
        mapping: {
          id,
          sessionId: session.id,
          arm: session.id.split('-')[0],
          scriptId: session.id.replace(/^[A-H]-/u, ''),
          turn: row.turn,
          userSha256: sha256(row.user),
          responseSha256: row.replySha256,
        },
      });
    }
  }
  assert.ok(entries.length > 0, 'no normal visible responses available');
  const shuffled = shuffle(entries, randomIndex);
  const cards = shuffled.map((entry) => entry.card);
  const mapping = shuffled.map((entry) => entry.mapping);
  const manifest = {
    schema: 'qx-language-inertia-3000-blind-private-v1',
    createdAt: new Date().toISOString(),
    chosenH: chosenH ?? null,
    includedSessions: selected.length,
    cards: cards.length,
    excludedFailedOrNonVisible: true,
    includesSemanticGrades: false,
    publicReleaseAllowed: false,
    note: '仅完整终态会话的正常可见回复。卡片不含臂、场景、轮次、时间或评分。映射单独保存，不得与卡片一起交给盲评人；实现者不冒充独立评审。',
  };
  return { cards, mapping, manifest };
}

export function writeAnonymousPack(outputDirectory, pack, sourceRoot) {
  const output = resolve(outputDirectory);
  assert.ok(isAbsolute(sourceRoot), 'source evidence root must be absolute');
  assert.ok(outsideRepository(output), 'anonymous raw cards and mapping must stay outside the public repository');
  assert.ok(!output.startsWith(`${resolve(sourceRoot)}\\`) && !output.startsWith(`${resolve(sourceRoot)}/`), 'put the derived pack beside, not inside, raw evidence');
  mkdirSync(output, { recursive: true });
  writeFileSync(resolve(output, 'cards.json'), `${JSON.stringify(pack.cards, null, 2)}\n`, { flag: 'wx' });
  writeFileSync(resolve(output, 'mapping.json'), `${JSON.stringify(pack.mapping, null, 2)}\n`, { flag: 'wx' });
  writeFileSync(resolve(output, 'manifest.json'), `${JSON.stringify(pack.manifest, null, 2)}\n`, { flag: 'wx' });
  return { cards: resolve(output, 'cards.json'), mapping: resolve(output, 'mapping.json'), manifest: resolve(output, 'manifest.json') };
}

const invoked = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invoked) {
  const args = process.argv.slice(2);
  const value = (name) => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
  const root = value('--root');
  const output = value('--out');
  assert.ok(isAbsolute(root ?? '') && isAbsolute(output ?? ''), 'usage: blind-pack.mjs --root ABS --out ABS_NEW_EXTERNAL_DIR');
  const pack = buildAnonymousPack(root);
  const paths = writeAnonymousPack(output, pack, root);
  process.stdout.write(`${JSON.stringify({ cards: pack.manifest.cards, manifest: paths.manifest })}\n`);
}
