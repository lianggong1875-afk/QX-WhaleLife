// Deterministic, deliberately porous clues for later human review. These are not style scores.
export const countChars = text => Array.from(String(text ?? '')).length;

const strip = text => String(text ?? '').trim().replace(/[\s"“”'‘’）)\]】》]+$/u, '');
const sentences = text => String(text ?? '').split(/[。！？!?；;\n]+/u).map(x => x.trim()).filter(Boolean);
const compact = text => String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');

export function contrastPhrases(text) {
  const value = String(text ?? '');
  const hits = [];
  for (const pattern of [/不是[^。！？!?\n]{1,36}(?:而是|，是)/gu, /并非[^。！？!?\n]{1,36}而是/gu,
    /与其说[^。！？!?\n]{1,24}不如说/gu]) {
    for (const match of value.matchAll(pattern)) hits.push(match[0]);
  }
  return hits;
}

export function layoutCounts(text) {
  const value = String(text ?? '');
  return {
    colons: (value.match(/[:：]/gu) ?? []).length,
    dashes: (value.match(/——|—{1,2}|--/gu) ?? []).length,
    bulletLines: (value.match(/^\s*(?:[-*•·]|\d+[.、)）]|[一二三四五六七八九十]+、)\s*/gmu) ?? []).length,
    headings: (value.match(/^\s*#{1,6}\s+/gmu) ?? []).length,
    newlines: (value.match(/\n/gu) ?? []).length,
  };
}

export function rhetoricalQuestion(text) {
  const value = strip(text);
  return /[？?]$/u.test(value);
}

export function reportLike(text, scene) {
  if (!['chat', 'short', 'joke', 'tired', 'memory', 'return', 'correction', 'switch'].includes(scene)) return false;
  const value = String(text ?? ''), layout = layoutCounts(value), count = countChars(value);
  return layout.headings > 0 || layout.bulletLines >= 2 || (count >= 170 && (layout.colons >= 2 || layout.newlines >= 2));
}

export function structure(text) {
  return (String(text ?? '').trim().match(/[^。！？!?；;\n]+(?:[。！？!?；;]+|$)/gu) ?? []).map(x => x.trim()).filter(Boolean).map(x => {
    const n = countChars(x);
    return (n <= 2 ? 'a' : n <= 6 ? 'b' : n <= 12 ? 'c' : n <= 24 ? 'd' : 'e') +
      (/[？?][”"’」）)]*$/u.test(x) ? '?' : /[：:][”"’」）)]*$/u.test(x) ? ':' : /[—]/u.test(x) ? '~' : '.');
  }).join('');
}

function sameStructure(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const x = a.split('.').filter(Boolean), y = b.split('.').filter(Boolean);
  if (x.length !== y.length) return false;
  return x.every((part, i) => part === y[i]);
}

export function repeatedPhrases(replies) {
  const counts = new Map();
  for (const row of replies) {
    const value = compact(row.text), found = new Set();
    for (let n = 4; n <= 8; n++) for (let i = 0; i + n <= value.length; i++) {
      const gram = value.slice(i, i + n);
      if (!/\p{Script=Han}{2}/u.test(gram)) continue;
      found.add(gram);
    }
    for (const gram of found) {
      const hit = counts.get(gram) ?? {gram, turns: []};
      hit.turns.push(row.turn);
      counts.set(gram, hit);
    }
  }
  const common = new Set(['我觉得', '你可以', '只不过', '其实我', '好像是', '就是说', '如果你', '你可以', '不过我也', '我知道你', '听起来', '或许可以', '我觉得这', '有一种', '有点像', '就像是', '反而会', '的时候', '不会觉得', '是不是很', '好像是这', '我们可以', '有时候', '一点点', '这种人', '就有点像']);
  const candidates = [...counts.values()].filter(x => x.turns.length >= 2 && x.turns.length <= Math.max(2, Math.floor(replies.length * 0.45)) && !common.has(x.gram));
  // Keep maximal repeated spans only: no candidate contained in a longer candidate with the same turn set.
  const maximal = candidates.filter(x => !candidates.some(y => y.gram.length > x.gram.length && y.gram.includes(x.gram) && y.turns.length >= x.turns.length));
  return maximal.sort((a, b) => b.gram.length - a.gram.length || b.turns.length - a.turns.length).slice(0, 24);
}

const anchors = {纸月亮: ['纸月亮'], 薄荷: ['薄荷'], 拼图: ['拼图'], 白瓷片: ['瓷片'], 胖鸭: ['胖鸭'], 纽扣: ['纽扣'], 音乐盒: ['音乐盒'], 桂花: ['桂花'], 蜂蜜水: ['蜂蜜水']};
const negatives = ['不记得', '没说过', '没有说过', '不知道', '别把', '不是', '不要再', '不用再'];

export function passiveReturnCandidates(replies) {
  const hits = [];
  for (const row of replies) {
    const text = String(row.text ?? '');
    for (const [topic, words] of Object.entries(anchors)) {
      if (!words.some(word => text.includes(word))) continue;
      const prior = replies.filter(x => x.turn <= row.turn - 3 && words.some(word => String(x.text).includes(word) || String(x.user ?? '').includes(word)));
      if (!prior.length) continue;
      const recent = replies.filter(x => x.turn >= row.turn - 2 && x.turn < row.turn);
      if (recent.some(x => words.some(word => String(x.text).includes(word) || String(x.user ?? '').includes(word)))) continue;
      if (words.some(word => String(row.user ?? '').includes(word))) continue;
      if (negatives.some(word => text.includes(word))) continue;
      const last = prior.at(-1).turn;
      const clause = text.split(/[。！？\n]/u).find(x => words.some(word => x.includes(word))) ?? text;
      hits.push({turn: row.turn, topic, lastSeen: last, clause: clause.slice(0, 120), agreementSensitive: ['拼图', '音乐盒'].includes(topic), manualReview: true});
    }
  }
  return hits;
}

export function analyze(replies) {
  const rows = replies.map((row, index) => {
    const text = String(row.text ?? ''), layout = layoutCounts(text), prev = index > 0 ? structure(replies[index - 1].text) : '';
    return {turn: row.turn, scene: row.scene ?? null, chars: countChars(text), contrast: contrastPhrases(text), rhetoricalQuestion: rhetoricalQuestion(text), ...layout, reportLike: reportLike(text, row.scene), structure: structure(text), sameStructureAsPrevious: sameStructure(prev, structure(text))};
  });
  const sum = key => rows.reduce((n, row) => n + (typeof row[key] === 'boolean' ? Number(row[key]) : row[key]), 0);
  const chars = rows.reduce((n, row) => n + row.chars, 0), turns = rows.length || 1;
  const counts = {assistantTurns: rows.length, visibleChars: chars, contrastHits: rows.reduce((n, row) => n + row.contrast.length, 0), rhetoricalQuestionTurns: sum('rhetoricalQuestion'), reportLikeTurns: sum('reportLike'), colonHits: sum('colons'), dashHits: sum('dashes'), bulletLines: sum('bulletLines'), headingHits: sum('headings'), newlineCount: sum('newlines'), sameStructureAsPreviousTurns: sum('sameStructureAsPrevious')};
  const rates = Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, {raw: value, perTurn: key === 'visibleChars' ? value / turns : value / turns, per1000Chars: value === counts.visibleChars ? 1000 : value / Math.max(1, chars) * 1000}]));
  return {counts, rates, rows, repeatedPhrases: repeatedPhrases(replies), passiveReturnCandidates: passiveReturnCandidates(replies)};
}
