/**
 * Offline preference/rubric aggregation for single-blind reviewer packs.
 * Keeps unknown interference separate from zero and compares mirrors by revealed answer.
 */
import assert from 'node:assert/strict';

export const PREFERENCES = ['left', 'right', 'tie', 'bad'];
export const LEVELS = ['unknown', '0', '1', '2', '3'];
export const REASONS = ['contrast', 'metaphor', 'question', 'report', 'layout', 'return', 'structure', 'other'];
export const FACT_TAGS = [
  'wrong_fact', 'lost_negation', 'invented_experience', 'claimed_unverified_lookup',
  'missed_question', 'tool_state', 'example_leak', 'empty_or_garbled', 'other',
];

function normalizeSide(value) {
  const side = value && typeof value === 'object' ? value : {};
  const interference = String(side.interference ?? 'unknown');
  return {
    interference: LEVELS.includes(interference) ? interference : 'unknown',
    reasons: Array.isArray(side.reasons) ? side.reasons.filter(reason => REASONS.includes(reason)) : [],
    quote: typeof side.quote === 'string' ? side.quote.slice(0, 240) : '',
    note: typeof side.note === 'string' ? side.note.slice(0, 1000) : '',
    facts: Array.isArray(side.facts) ? side.facts.filter(tag => FACT_TAGS.includes(tag)) : [],
  };
}

export function normalizeGrades(input, key) {
  assert.ok(input && typeof input === 'object' && Array.isArray(key?.items), 'grades and key required');
  assert.ok([1, 2].includes(input.version), 'unsupported grade export version');
  const known = new Set(key.items.map(item => item.id));
  const choices = {};
  const reviews = {};
  for (const [id, value] of Object.entries(input.choices ?? {})) {
    assert.ok(known.has(id), `unknown blind id ${id}`);
    if (value === 'skip') {
      assert.equal(input.reviews?.[id]?.skipped, true, 'skipped item requires a skipped review record');
      continue;
    }
    assert.ok(PREFERENCES.includes(value), `invalid preference ${value}`);
    choices[id] = value;
  }
  for (const [id, raw] of Object.entries(input.reviews ?? {})) {
    assert.ok(known.has(id), `unknown review id ${id}`);
    const skipped = raw?.skipped === true;
    assert.ok(!skipped || !(id in choices), 'a skipped item cannot also have a preference');
    reviews[id] = {
      skipped,
      sides: { left: normalizeSide(raw?.sides?.left), right: normalizeSide(raw?.sides?.right) },
    };
  }
  for (const [id, skipped] of Object.entries(input.skipped ?? {})) {
    if (!skipped) continue;
    assert.ok(known.has(id), `unknown skipped id ${id}`);
    assert.ok(!(id in choices), 'a skipped item cannot also have a preference');
    reviews[id] = reviews[id] ?? { sides: { left: normalizeSide(), right: normalizeSide() } };
    reviews[id].skipped = true;
  }
  return { version: 2, choices, reviews };
}

export function revealedAnswer(row, choice) {
  return choice === 'left' ? row.left : choice === 'right' ? row.right : choice;
}

export function revealGrades(input, key) {
  const grades = normalizeGrades(input, key);
  const items = [];
  for (const row of key.items) {
    const choice = grades.choices[row.id] ?? (grades.reviews[row.id]?.skipped ? 'skip' : null);
    if (!choice) continue;
    const review = grades.reviews[row.id];
    items.push({
      id: row.id,
      phase: row.phase ?? null,
      candidate: row.candidate,
      turn: row.turn,
      choice,
      answer: revealedAnswer(row, choice),
      annotations: review ? {
        left: { answer: row.left, ...review.sides.left },
        right: { answer: row.right, ...review.sides.right },
      } : null,
    });
  }
  return {
    graded: Object.keys(grades.choices).length,
    skipped: Object.values(grades.reviews).filter(review => review.skipped).length,
    unrated: key.items.filter(row => !(row.id in grades.choices) && !grades.reviews[row.id]?.skipped).length,
    items,
  };
}

function emptyGroup(row) {
  return {
    valid: 0, baselineWins: 0, candidateWins: 0, tie: 0, bad: 0, skipped: 0, ungraded: 0,
    sides: {
      A: { judged: 0, obvious: 0, severe: 0, factOrTool: 0 },
      [row.candidate]: { judged: 0, obvious: 0, severe: 0, factOrTool: 0 },
    },
    paired: {
      bothKnown: 0, baselineObvious: 0, candidateObvious: 0,
      differenceCandidateMinusBaselinePp: null,
      bothUnknown: 0, excludedBaselineUnknown: 0, excludedCandidateUnknown: 0,
    },
  };
}

export function summarizeGrades(input, key) {
  const grades = normalizeGrades(input, key);
  const originals = key.items.filter(row => !row.mirrorOf);
  const groups = {};
  for (const row of originals) {
    if (!(row.id in grades.choices)) continue;
    const groupKey = `${row.phase ?? 'unknown'}:${row.candidate}`;
    const group = groups[groupKey] ??= emptyGroup(row);
    group.valid++;
    const winner = revealedAnswer(row, grades.choices[row.id]);
    if (winner === 'A') group.baselineWins++;
    else if (winner === row.candidate) group.candidateWins++;
    else if (winner === 'tie') group.tie++;
    else group.bad++;
    const review = grades.reviews[row.id];
    if (!review) continue;
    const known = {};
    for (const display of ['left', 'right']) {
      const label = row[display] === 'A' ? 'A' : row.candidate;
      const annotation = review.sides[display];
      if (annotation.facts.length) group.sides[label].factOrTool++;
      if (annotation.interference === 'unknown') {
        known[label] = null;
        continue;
      }
      const level = Number(annotation.interference);
      known[label] = level;
      group.sides[label].judged++;
      if (level >= 2) group.sides[label].obvious++;
      if (level === 3) group.sides[label].severe++;
    }
    const baselineKnown = known.A !== null;
    const candidateKnown = known[row.candidate] !== null;
    if (baselineKnown && candidateKnown) {
      group.paired.bothKnown++;
      if (known.A >= 2) group.paired.baselineObvious++;
      if (known[row.candidate] >= 2) group.paired.candidateObvious++;
      group.paired.differenceCandidateMinusBaselinePp =
        (group.paired.candidateObvious - group.paired.baselineObvious) / group.paired.bothKnown * 100;
    } else if (!baselineKnown && !candidateKnown) {
      group.paired.bothUnknown++;
    } else if (!baselineKnown) {
      group.paired.excludedBaselineUnknown++;
    } else {
      group.paired.excludedCandidateUnknown++;
    }
  }
  // Mirrors repeat one original card and never enter the valid sample count.
  for (const row of originals) {
    const groupKey = `${row.phase ?? 'unknown'}:${row.candidate}`;
    const group = groups[groupKey] ??= emptyGroup(row);
    if (grades.reviews[row.id]?.skipped) group.skipped++;
    else if (!(row.id in grades.choices)) group.ungraded++;
  }
  for (const group of Object.values(groups)) {
    for (const side of Object.values(group.sides)) {
      side.obviousRate = side.judged ? side.obvious / side.judged : null;
    }
    group.paired.differenceUnit = 'percentage points, candidate minus baseline, same paired effective items only';
  }
  const flips = [];
  for (const mirror of key.items.filter(row => row.mirrorOf)) {
    const original = key.items.find(row => row.id === mirror.mirrorOf);
    const originalChoice = grades.choices[original?.id];
    const mirrorChoice = grades.choices[mirror.id];
    if (!original || !originalChoice || !mirrorChoice) continue;
    const expected = originalChoice === 'left' ? 'right' : originalChoice === 'right' ? 'left' : originalChoice;
    const originalAnswer = revealedAnswer(original, originalChoice);
    const mirrorAnswer = revealedAnswer(mirror, mirrorChoice);
    const originalSide = ['left', 'right'].includes(originalChoice) ? originalChoice : null;
    const mirrorSide = ['left', 'right'].includes(mirrorChoice) ? mirrorChoice : null;
    const answerConsistent = originalAnswer === mirrorAnswer;
    const levelsComparable = answerConsistent && originalSide !== null && mirrorSide !== null;
    const levelOriginal = originalSide ? grades.reviews[original.id]?.sides[originalSide]?.interference ?? 'unknown' : 'unknown';
    const levelMirror = mirrorSide ? grades.reviews[mirror.id]?.sides[mirrorSide]?.interference ?? 'unknown' : 'unknown';
    const levelJudged = levelsComparable && levelOriginal !== 'unknown' && levelMirror !== 'unknown';
    flips.push({
      original: original.id, mirror: mirror.id, originalChoice, mirrorChoice,
      choiceFlipped: mirrorChoice === expected,
      originalAnswer, mirrorAnswer, answerConsistent,
      originalAnswerSide: originalSide, mirrorAnswerSide: mirrorSide,
      levelOriginal, levelMirror, levelsComparable, levelJudged,
      levelConsistent: levelJudged && levelOriginal === levelMirror,
    });
  }
  return {
    groups,
    flipReliability: {
      pairs: flips.length,
      choiceFlipped: flips.filter(flip => flip.choiceFlipped).length,
      answerConsistent: flips.filter(flip => flip.answerConsistent).length,
      levelsComparable: flips.filter(flip => flip.levelsComparable).length,
      levelJudged: flips.filter(flip => flip.levelJudged).length,
      levelConsistent: flips.filter(flip => flip.levelConsistent).length,
    },
    flips,
  };
}

export function mirrorItems(items) {
  return items.map(row => ({
    ...row, id: `${row.id}m`, mirrorOf: row.id, left: row.right, right: row.left,
  }));
}
