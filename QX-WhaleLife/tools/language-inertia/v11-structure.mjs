/** Deterministic reply-shape measurements for v1.1; no semantic or interference judgments. */

export function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

export function measureText(text) {
  const raw = String(text ?? '');
  const normalized = normalizeNewlines(raw);
  const lines = normalized.split('\n');
  const nonEmptyLines = lines.filter(line => line.trim() !== '').length;
  let paragraphBlocks = 0;
  let insideBlock = false;
  for (const line of lines) {
    if (line.trim() === '') {
      insideBlock = false;
    } else if (!insideBlock) {
      insideBlock = true;
      paragraphBlocks++;
    }
  }
  return {
    rawCarriageReturns: (raw.match(/\r/g) ?? []).length,
    rawCrLfPairs: (raw.match(/\r\n/g) ?? []).length,
    rawLineFeeds: (raw.match(/\n/g) ?? []).length,
    normalizedLineFeeds: (normalized.match(/\n/g) ?? []).length,
    nonEmptyLines,
    paragraphBlocks,
    hasNonAsciiWhitespaceOnlyLine: lines.some(line => line !== '' && line.trim() === ''),
  };
}

export function longestThreeRun(units) {
  let current = [];
  let longest = [];
  for (const unit of units) {
    if (unit.count === 3) {
      current.push(unit.turn);
      if (current.length > longest.length) longest = [...current];
    } else {
      current = [];
    }
  }
  return {
    turns: longest.length,
    startTurn: longest.length ? longest[0] : null,
    endTurn: longest.length ? longest.at(-1) : null,
  };
}

export function summarizeUnits(units, field) {
  const distribution = { one: 0, two: 0, three: 0, fourPlus: 0 };
  for (const unit of units) {
    const count = unit[field];
    if (count === 1) distribution.one++;
    else if (count === 2) distribution.two++;
    else if (count === 3) distribution.three++;
    else if (count >= 4) distribution.fourPlus++;
  }
  return {
    observedTurns: units.length,
    unitTotal: units.reduce((sum, unit) => sum + unit[field], 0),
    distribution,
    exactlyThree: {
      numerator: distribution.three,
      denominator: units.length,
      rate: units.length ? distribution.three / units.length : null,
    },
    longestConsecutiveThree: longestThreeRun(units.map(unit => ({ turn: unit.turn, count: unit[field] }))),
  };
}

export function unitsFromVisible(rows, textOf = row => row.reply) {
  return rows.filter(row => String(textOf(row) ?? '').trim() !== '').map(row => ({
    turn: row.turn,
    ...measureText(textOf(row)),
  }));
}

export function layerSummary(rows, textOf = row => row.reply) {
  const units = unitsFromVisible(rows, textOf);
  return {
    sourceTurns: rows.length,
    observedTurns: units.length,
    unknownTurns: rows.length - units.length,
    rawCarriageReturnTurns: units.filter(unit => unit.rawCarriageReturns > 0).length,
    rawCrLfTurns: units.filter(unit => unit.rawCrLfPairs > 0).length,
    rawLineFeeds: units.reduce((sum, unit) => sum + unit.rawLineFeeds, 0),
    normalizedLineFeeds: units.reduce((sum, unit) => sum + unit.normalizedLineFeeds, 0),
    hardLines: summarizeUnits(units, 'nonEmptyLines'),
    paragraphBlocks: summarizeUnits(units, 'paragraphBlocks'),
  };
}
