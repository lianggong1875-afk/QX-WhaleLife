/** Unit tests for raw newline normalization and reply-shape counts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { measureText, longestThreeRun, summarizeUnits, layerSummary } from './v11-structure.mjs';

test('newline normalization retains CR provenance and counts non-empty hard lines', () => {
  assert.deepEqual(measureText('甲\r\n\r\n乙\r丙\n'), {
    rawCarriageReturns: 3,
    rawCrLfPairs: 2,
    rawLineFeeds: 3,
    normalizedLineFeeds: 4,
    nonEmptyLines: 3,
    paragraphBlocks: 2,
    hasNonAsciiWhitespaceOnlyLine: false,
  });
});

test('single newlines do not form paragraph blocks and whitespace-only lines are blank', () => {
  const sample = measureText('\n第一行\n第二行\n \t\u3000\n第三行\n\n');
  assert.equal(sample.nonEmptyLines, 3);
  assert.equal(sample.paragraphBlocks, 2);
  assert.equal(sample.hasNonAsciiWhitespaceOnlyLine, true);
  assert.equal(sample.rawLineFeeds, 6, 'raw count is not a substitute for either shape metric');
});

test('distribution uses visible turns as denominator and longest run uses real turn ids', () => {
  const units = [1, 2, 3, 3, 4, 3, 3, 3].map((count, index) => ({ turn: index + 10, count }));
  assert.deepEqual(summarizeUnits(units, 'count'), {
    observedTurns: 8,
    unitTotal: 22,
    distribution: { one: 1, two: 1, three: 5, fourPlus: 1 },
    exactlyThree: { numerator: 5, denominator: 8, rate: 5 / 8 },
    longestConsecutiveThree: { turns: 3, startTurn: 15, endTurn: 17 },
  });
  assert.deepEqual(longestThreeRun(units), { turns: 3, startTurn: 15, endTurn: 17 });
  assert.deepEqual(longestThreeRun([{ turn: 1, count: 2 }]), { turns: 0, startTurn: null, endTurn: null });
});

test('empty or missing text is unknown for that layer, not a zero-unit observed reply', () => {
  const summary = layerSummary([{ turn: 1, reply: '' }, { turn: 2, reply: '甲\n乙\n丙' }]);
  assert.equal(summary.sourceTurns, 2);
  assert.equal(summary.observedTurns, 1);
  assert.equal(summary.unknownTurns, 1);
  assert.equal(summary.hardLines.exactlyThree.numerator, 1);
  assert.equal(summary.hardLines.unitTotal, 3);
});
