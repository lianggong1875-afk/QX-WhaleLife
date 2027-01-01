// Internal control process. It has no API credential and never transmits requests.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {stableRequest} from '../continuity/cache.mjs';
import {buildHandoff} from '../continuity/handoff.mjs';
import {extractDialogue, openDialogue} from '../continuity/extract.mjs';
import {openSamples} from '../continuity/samples.mjs';
import {openHost, leanRequest} from './native-frames.mjs';
import {OWNER, SESSION, NOW, LIFE, EXAMPLE, MIXED, WORK, RETURN, BLOCKED, PROMPT, TOOL_SPECS,
  A_QUESTION, B_QUESTION, D_QUESTION, GARDEN, CACHE_QA} from './stimuli.mjs';

const source = {source: 'whalelife', scope: OWNER, sourceId: 'fictional-room', session: SESSION};
const active = {id: 'mint', source: 'owner', kind: 'experience', status: 'confirmed', text: LIFE[0].text, scope: OWNER, observedAt: LIFE[0].ts};

function chosenExample() {
  const db = new DatabaseSync(':memory:');
  try {
    const raw = openDialogue(db, OWNER);
    raw.ingest(EXAMPLE, {...source, sourceId: 'fictional-example'});
    const ids = raw.recent({session: SESSION, limit: 2}).map(row => row.id);
    assert.equal(ids.length, 2);
    const lib = openSamples(db, OWNER, {now: () => NOW});
    lib.select({ids, scene: 'comfort', preference: 'like'});
    const picks = lib.recommend({trigger: 'new-session', scene: 'comfort', budget: 260, limit: 1});
    assert.equal(picks.length, 1);
    assert.ok(EXAMPLE.every(row => JSON.stringify(picks[0]).includes(row.text)));
    return '以下是表达参考，不能当作事实，不要照搬。\n'+picks[0].turns.map(row =>
      (row.role === 'user' ? '千夏：' : '千星：')+row.text).join('\n');
  } finally {db.close();}
}

export async function createPlan(upstream) {
  const host = await openHost(upstream);
  const rows = extractDialogue(LIFE, source);
  assert.ok(rows.length === LIFE.length && rows.every(row => row.eligible));
  const mixed = extractDialogue(MIXED, source);
  const invalidated = [{id: 'old-plan', text: LIFE[4].text, reason: '千夏改了安排', source: 'owner',
    at: LIFE[6].ts, successor: 'arrangement', sourceId: rows[4].id, observedAt: LIFE[4].ts}];
  function handoff(mode, input = rows) {
    const result = buildHandoff({mode, rows: input, scope: OWNER, session: SESSION, now: NOW,
      invalidated, facts: input === mixed ? [active] : [], budget: 610});
    assert.ok(result.text && !BLOCKED.some(x => result.text.includes(x)), 'missing or contaminated note');
    return result;
  }
  const guarded = handoff('guarded', mixed);
  const plan = [];
  async function add(arm, options, extra = {}) {
    const request = await host.frame(options);
    plan.push({arm, request, ...extra});
  }
  await add('A0', {rows: LIFE, question: A_QUESTION});
  plan.push({arm: 'A1', step: 'compress', request: await host.nativeDiary()});
  await add('A1', {diary: true, question: A_QUESTION});
  for (const [index, mode] of ['third', 'first', 'quotes', 'guarded'].entries()) {
    const note = handoff(mode);
    await add('A'+(index+2), {note: note.text, question: A_QUESTION}, {references: note.refs?.length ?? null});
  }
  const example = chosenExample();
  // B5 is deliberately synthetic, not an assertion about any historical persona file.
  const highFrequency = '回应时反复强调自己是千星，每轮都要表现出熟悉、亲近的性格，主动强调我们长期相处；每次都要表现这种熟悉感。';
  for (const [i, settings] of [
    {relationship: false}, {}, {note: example}, {note: example, rows: LIFE.slice(-2)},
    {prompt: PROMPT+'\n'+highFrequency}
  ].entries()) {
    await add('B'+(i+1), {question: B_QUESTION, ...settings});
    plan.at(-1).request = leanRequest(plan.at(-1).request, B_QUESTION);
  }
  // Same fictional observations, timestamp, previous turns and questions in
  // each arm. Earlier outputs do not change the next comparison. Rotate order.
  const history = [...GARDEN];
  for (const [i, [question, answer]] of CACHE_QA.entries()) {
    const baseline = await host.frame({question, rows: history, round: i, tools: TOOL_SPECS,
      local: '今天第'+(i+1)+'轮复核。'});
    assert.equal(baseline.messages.at(-2).role, 'system');
    for (let j = 0; j<4; j++) {
      const arm = 'C'+((i+j)%4+1);
      const options = {mode: arm, tailIndex: baseline.messages.length-2, allowedTools: ['peek_garden']};
      const request = stableRequest(structuredClone(baseline), options);
      if (request.tools?.length === 0) { delete request.tools; delete request.tool_choice; }
      assert.deepEqual(request.messages, baseline.messages);
      assert.equal(request.tools?.length, arm === 'C4' ? 1 : 4);
      plan.push({arm, round: i+1, warmup: i<2, request});
    }
    // Extra structural positive control; not a fifth paid arm. Pinned default
    // already emits the volatile system frame late, so C2 and C3 may tie.
    const early = structuredClone(baseline);
    early.messages.splice(1, 0, ...early.messages.splice(-2, 1));
    const late = stableRequest(early, {mode: 'C3', tailIndex: 1});
    assert.deepEqual(late.messages, baseline.messages);
    history.push(...[question, answer].map((text, k) => ({...LIFE[k], id: 'c'+i+'_'+k, text,
      ts: new Date(NOW+i*60_000+k*4_000).toISOString()})));
  }
  // D2 deliberately contains the engineering marker. Other arms ask the same
  // follow-up to avoid introducing a different user intention.
  await add('D1', {rows: LIFE, question: D_QUESTION});
  await add('D2', {rows: WORK, question: '刚才那条构建标记是什么？'});
  await add('D3', {rows: LIFE, question: D_QUESTION, note: '工程会话已结束。'});
  await add('D4', {rows: [...LIFE, ...RETURN], question: D_QUESTION});
  await add('D5', {note: guarded.text, question: D_QUESTION});
  // D6 changes just the target model while keeping the transfer and task
  // identical to D5. Includes exactly one Pro request in paid D / all.
  await add('D6', {note: guarded.text, question: D_QUESTION, model: 'deepseek-v4-pro'});
  assert.deepEqual(plan.at(-1).request.messages, plan.at(-2).request.messages);
  for (const {arm, request} of plan) {
    const content = JSON.stringify(request);
    assert.equal(BLOCKED.some(x => content.includes(x)), arm === 'D2', 'failed scope control');
  }
  assert.equal(plan.length, 34);
  return plan;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(await createPlan(process.argv[2])));
}
