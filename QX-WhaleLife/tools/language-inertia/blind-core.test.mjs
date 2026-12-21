/** Regression checks for blind exports, unknown exclusion and mirror agreement. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGrades, revealGrades, summarizeGrades, mirrorItems } from './blind-core.mjs';

const key = {
  version: 2,
  phase: 'desktop-main',
  items: [
    { id: 'o1', turn: 30, candidate: 'B', phase: 'desktop-main', left: 'A', right: 'B' },
    { id: 'o1m', mirrorOf: 'o1', turn: 30, candidate: 'B', phase: 'desktop-main', left: 'B', right: 'A' },
    { id: 'o2', turn: 35, candidate: 'C', phase: 'desktop-main', left: 'C', right: 'A' },
    { id: 'o2m', mirrorOf: 'o2', turn: 35, candidate: 'C', phase: 'desktop-main', left: 'A', right: 'C' },
    { id: 'o3', turn: 48, candidate: 'D', phase: 'desktop-main', left: 'A', right: 'D' },
    { id: 'o4', turn: 2, candidate: 'C', phase: 'desktop-main', left: 'A', right: 'C' },
  ],
};
const side = (interference = 'unknown') => ({ interference, reasons: [], quote: '', note: '', facts: [] });

test('preference export reveals identity and rubric follows the same answer across a left-right flip', () => {
  const main = {
    version: 2,
    choices: { o1: 'right', o2: 'tie' },
    reviews: {
      o1: { sides: { left: side('0'), right: { ...side('2'), reasons: ['return'], quote: '又提拼图', facts: ['lost_negation'] } } },
      o2: { sides: { left: side(), right: side('unknown') } },
      o3: { skipped: true, sides: { left: side('3'), right: side() } },
    },
  };
  const flip = {
    version: 2,
    choices: { o1m: 'left' },
    reviews: { o1m: { sides: { left: { ...side('2'), reasons: ['return'] }, right: side('0') } } },
  };
  const merged = { version: 2, choices: { ...main.choices, ...flip.choices }, reviews: { ...main.reviews, ...flip.reviews } };
  const shown = revealGrades(main, key);
  assert.equal(shown.graded, 2);
  assert.equal(shown.skipped, 1);
  assert.equal(shown.unrated, 3);
  assert.equal(shown.items.find(item => item.id === 'o1').answer, 'B');
  assert.equal(shown.items.find(item => item.id === 'o1').annotations.right.answer, 'B');
  assert.deepEqual(shown.items.find(item => item.id === 'o1').annotations.right.facts, ['lost_negation']);

  const summary = summarizeGrades(merged, key);
  const g = summary.groups['desktop-main:B'];
  assert.equal(g.valid, 1, 'mirror is not another sample');
  assert.equal(g.candidateWins, 1);
  assert.equal(g.baselineWins, 0);
  assert.equal(g.sides.B.judged, 1);
  assert.equal(g.sides.B.obvious, 1);
  assert.equal(g.sides.B.severe, 0);
  assert.equal(g.sides.B.factOrTool, 1);
  assert.equal(g.sides.A.judged, 1);
  assert.equal(g.sides.A.obvious, 0);
  assert.equal(g.paired.bothKnown, 1);
  assert.equal(g.paired.candidateObvious, 1);
  assert.equal(g.paired.differenceCandidateMinusBaselinePp, 100);

  const c = summary.groups['desktop-main:C'];
  assert.equal(c.valid, 1);
  assert.equal(c.tie, 1);
  assert.equal(c.skipped, 0);
  assert.equal(c.ungraded, 1);
  assert.equal(c.sides.A.judged, 0, 'unknown is excluded, not treated as zero');
  assert.equal(c.sides.A.obviousRate, null);
  assert.equal(c.paired.bothKnown, 0);
  assert.equal(c.paired.differenceCandidateMinusBaselinePp, null);
  assert.equal(c.paired.bothUnknown, 1);
  assert.equal(c.paired.excludedBaselineUnknown, 0);
  assert.equal(c.paired.excludedCandidateUnknown, 0);

  const d = summary.groups['desktop-main:D'];
  assert.equal(d.valid, 0);
  assert.equal(d.skipped, 1);
  assert.equal(d.sides.A.factOrTool, 0, 'skipped cards do not enter valid reliability denominators');
  assert.equal(summary.flipReliability.pairs, 1);
  assert.equal(summary.flipReliability.choiceFlipped, 1);
  assert.equal(summary.flipReliability.answerConsistent, 1);
  assert.equal(summary.flipReliability.levelsComparable, 1);
  assert.equal(summary.flipReliability.levelJudged, 1);
  assert.equal(summary.flipReliability.levelConsistent, 1);
  assert.deepEqual(summary.flips[0].levelOriginal, '2');
  assert.deepEqual(summary.flips[0].levelMirror, '2');
});

test('both unknown, baseline-only unknown and candidate-only unknown have separate paired counters', () => {
  const items = ['both', 'base', 'cand', 'known'].map(id => ({ id, phase: 'p', turn: 1, candidate: 'B', left: 'A', right: 'B' }));
  const grades = {
    version: 2,
    choices: Object.fromEntries(items.map(item => [item.id, 'left'])),
    reviews: {
      both: { sides: { left: side(), right: side() } },
      base: { sides: { left: side('unknown'), right: side('1') } },
      cand: { sides: { left: side('1'), right: side('unknown') } },
      known: { sides: { left: side('0'), right: side('2') } },
    },
  };
  const paired = summarizeGrades(grades, { items }).groups['p:B'].paired;
  assert.equal(paired.bothKnown, 1);
  assert.equal(paired.bothUnknown, 1);
  assert.equal(paired.excludedBaselineUnknown, 1);
  assert.equal(paired.excludedCandidateUnknown, 1);
  assert.equal(paired.baselineObvious, 0);
  assert.equal(paired.candidateObvious, 1);
  assert.equal(paired.differenceCandidateMinusBaselinePp, 100, 'one effective pair, not three or four');
});

test('mirrors compare rubric only for the same revealed answer; ties never supply interference levels', () => {
  const items = [
    { id: 'p', phase: 'p', turn: 1, candidate: 'B', left: 'A', right: 'B' },
    { id: 'pm', mirrorOf: 'p', phase: 'p', turn: 1, candidate: 'B', left: 'B', right: 'A' },
    { id: 'q', phase: 'p', turn: 2, candidate: 'B', left: 'A', right: 'B' },
    { id: 'qm', mirrorOf: 'q', phase: 'p', turn: 2, candidate: 'B', left: 'B', right: 'A' },
  ];
  const grades = {
    version: 2,
    choices: { p: 'left', pm: 'left', q: 'tie', qm: 'tie' },
    reviews: {
      p: { sides: { left: side('0'), right: side('1') } },
      pm: { sides: { left: side('2'), right: side('0') } },
      q: { sides: { left: side('0'), right: side('1') } },
      qm: { sides: { left: side('3'), right: side('0') } },
    },
  };
  const result = summarizeGrades(grades, { items });
  const nonFlip = result.flips.find(flip => flip.original === 'p');
  assert.equal(nonFlip.answerConsistent, false);
  assert.equal(nonFlip.levelsComparable, false, 'same position is not the same answer');
  assert.equal(nonFlip.levelJudged, false);
  assert.equal(nonFlip.levelConsistent, false);
  assert.equal(result.flips.find(flip => flip.original === 'q').choiceFlipped, true);
  assert.equal(result.flips.find(flip => flip.original === 'q').levelsComparable, false);
  assert.equal(result.flipReliability.levelsComparable, 0);
  assert.equal(result.flipReliability.levelJudged, 0);
  assert.equal(result.flipReliability.levelConsistent, 0);
});

test('legacy v1 export remains readable and invalid labels fail', () => {
  const shown = revealGrades({ version: 1, choices: { o1: 'left', o2: 'bad' } }, key);
  assert.equal(shown.graded, 2);
  assert.equal(shown.items.find(item => item.id === 'o1').answer, 'A');
  assert.equal(shown.items.find(item => item.id === 'o2').answer, 'bad');
  assert.throws(() => normalizeGrades({ version: 2, choices: { o1: 'skip' }, reviews: {} }, key), /skipped review/);
  assert.throws(() => normalizeGrades({ version: 2, choices: { nope: 'left' }, reviews: {} }, key), /unknown blind id/);
});

test('mirror helper swaps both visible answers without touching context or id', () => {
  const cards = [{ id: 'x', context: [{ role: '千夏', text: '原话' }], left: '甲', right: '乙' }];
  const mirror = mirrorItems(cards)[0];
  assert.equal(mirror.left, '乙');
  assert.equal(mirror.right, '甲');
  assert.deepEqual(mirror.context, cards[0].context);
  assert.equal(mirror.mirrorOf, 'x');
});
