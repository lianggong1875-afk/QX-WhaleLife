// Read isolated synthetic results only. No provider, cache database or host configuration.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const root = resolve(process.argv[2]);
const file = path => resolve(root, path);
const read = path => JSON.parse(readFileSync(file(path), 'utf8'));
const {buildDataset} = await import(pathToFileURL(file('scripts/dataset.mjs')));
const questions = n => new Map(buildDataset(n).queries.map(q => [q.id, q]));
const count = (rows, fn) => rows.filter(fn).length;
const retrieval = read('results/paid-retrieval-results.json');
const answers = read('results/paid-answer-results.json');
for (const {scale, summaries} of retrieval.scales) {
  const qs = questions(scale);
  const data = read('.tmp/paid-rows-'+scale+'.json');
  for (const [method, summary] of Object.entries(summaries)) {
    const rows = data[method];
    assert.deepEqual(new Set(rows.map(r => r.qid)), new Set(qs.keys()));
    assert.equal(rows.length, qs.size);
    let hits = 0, total = 0, multi = 0, full = 0, traps = 0, wrong = 0, empty = 0, noise = 0;
    for (const row of rows) {
      const q = qs.get(row.qid);
      const ids = new Set(row.returnedEvidenceIds);
      const found = count(q.gold, id => ids.has(id));
      hits += found;
      total += q.gold.length;
      if (q.type === 'multihop') {multi++; if (found === q.gold.length)full++;}
      if (q.type === 'no_answer') {empty++; if (row.returnedIds.length)noise++;}
      if (q.forbidden.length) {traps++; if (q.forbidden.some(f => ids.has(f.id)))wrong++;}
    }
    assert.equal(hits/total, summary.evidenceRecall);
    assert.equal(full/multi, summary.multiHopFullRate);
    assert.equal(noise/empty, summary.noAnswerFalseRecallRate);
    assert.equal(wrong/traps, summary.wrongMemoryEnterRate);
    console.log(scale, method, {hits, total, full, multi, noise, empty, wrong, traps});
  }
}
const rows = read('.tmp/paid-answer-raw-'+answers.scale+'.json');
const qs = questions(answers.scale);
const matched = new Map();
for (const [method, summary] of Object.entries(answers.methodsSummary)) {
  assert.equal(rows[method].length, qs.size);
  assert.deepEqual(new Set(rows[method].map(r => r.qid)), new Set(qs.keys()));
  const valid = rows[method].filter(r => typeof r.judge.correct === 'boolean');
  const correct = count(valid, r => r.judge.correct);
  const answerable = valid.filter(r => qs.get(r.qid).gold.length);
  assert.equal(valid.length, summary.judgedValid);
  assert.equal(correct/valid.length, summary.answerAccuracyAll);
  assert.equal(count(answerable, r => r.judge.hallucinated)/answerable.length, summary.answerableHallucinationRate);
  console.log(method, {correct, valid: valid.length, bothMarked: count(valid, r => r.judge.correct && r.judge.hallucinated)});
  matched.set(method, new Map(valid.map(r => [r.qid, r.judge.correct])));
}
const paired = {both: 0, Aonly: 0, Eonly: 0, neither: 0};
for (const [id, a] of matched.get('A_rr')) {
  const e = matched.get('E_real_rr').get(id);
  if (e !== undefined)paired[a ? (e ? 'both' : 'Aonly') : (e ? 'Eonly' : 'neither')]++;
}
console.log(paired);
