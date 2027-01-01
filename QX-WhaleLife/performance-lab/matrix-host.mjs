// Internal entry point. Always launch via matrix.mjs in a fresh fixture root.
// Deliberately no provider transport, profile discovery or production plugins.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync, writeFileSync, mkdirSync, appendFileSync} from 'node:fs';
import {openHost, MODEL, PROVIDER, leanRequest} from '../dialogue-study/native-frames.mjs';
import {SESSION, OWNER, ZONE, NOW, nativeRows} from '../dialogue-study/stimuli.mjs';
import {openDialogue, extractDialogue} from '../continuity/extract.mjs';
import {openArbiter} from '../continuity/arbiter.mjs';
import {openHandoffs, selectProgramQuotes} from '../continuity/handoff.mjs';
import {createHandoffDecorator} from '../continuity/handoff-host.mjs';
import {openQuotes} from '../continuity/quote.mjs';
import {SOURCE, OTHER, HISTORY, MIXED, VETO, OLD, REVERSE, SCRIPT, CELLS, LIMITS, FOREIGN} from './scenario.mjs';

const [, , phase, src, root] = process.argv;
if (!['seed', 'read'].includes(phase) || !isAbsolute(src) || !isAbsolute(root) || !process.permission ||
   !process.permission.has('fs.write', root) || process.permission.has('fs.write', src))throw Error('fixture-only');
globalThis.fetch = async() => {throw Error('non-fixture-transport');};
const host = await openHost(src); // v11 checks all core .ts hashes before dynamic import.
const load = name => import(pathToFileURL(join(src, 'core', name+'.ts')).href);
const {Memory} = await load('memory');
const {LLM} = await load('llm');
const {MemoryEngine, estimateTokens} = await load('memory-engine');
const {writeDiary, diaryContext} = await load('memory-diary');
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const clean = v => assert.ok(!VETO.some(s => JSON.stringify(v).includes(s)), 'foreign record on model path');
const readSource = rows => extractDialogue(rows, SOURCE);
const chars = v => Array.from(v).length;
const logger = {info() {}, warn() {}, error() {}};
const authority = openArbiter(root, OWNER, {now: () => NOW});
const db = new DatabaseSync(join(root, 'qx-memory.sqlite'));
const dialogue = openDialogue(db, OWNER);
const handoffs = openHandoffs(db, OWNER, {now: () => NOW});
const quotes = openQuotes(db, OWNER, {now: () => NOW, exclude: matching => authority.invalidated({matching})});
const rooms = {};
for (const name of ['native', 'first']) {
  const memory = new Memory(join(root, name), logger);
  // Build a synthetic native episode directly. Memory.init checks the full
  // ancestor chain and would require granting the child access to unrelated
  // temp/profile parents; memory reads and diary writes stay fully native.
  if (phase === 'seed') {
    mkdirSync(join(memory.sessionDir(SESSION), 'episodes'), {recursive: true, mode: 0o700});
    writeFileSync(join(memory.root, 'index.json'), JSON.stringify({version: 1, sessions: {[SESSION]: {format: 2}}}), {flag: 'wx', mode: 0o600});
  }
  rooms[name] = {memory, memoryEngine: new MemoryEngine(memory)};
}
const BASE = {...SOURCE, channel: 'desktop', role: 'user', budget: LIMITS.quote_chars};
function locate(live) {
  const query = {...BASE, query: '闭园通知', live};
  const hits = quotes.search(query);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, REVERSE);
  assert.equal(hits[0].ref.rowId, HISTORY[8].id);
  assert.equal(hits[0].ts, HISTORY[8].ts);
  assert.equal(hits[0].role, 'user');
  assert.equal(hits[0].channel, 'desktop');
  assert.deepEqual(quotes.search({...query, role: 'assistant'}), []);
  assert.deepEqual(quotes.search({...query, query: VETO[0]}), []);
  return hits[0];
}
async function first(services, count) {
  const turn = {sessionId: SESSION, referenceAllowed: true, text: SCRIPT[0][0],
    policy: {memory_mode: 'full', history_enabled: true, diary_enabled: false}};
  let note;
  const decorate = createHandoffDecorator({
    read: () => ({mode: 'first', revision: 1, budget: LIMITS.summary_chars, exclude: quotes.exclude}),
    build(opts) {clean(opts.rows); note = handoffs.build({...opts, now: NOW}); return note;},
    preview: opts => handoffs.preview({...opts, now: NOW})
  });
  const facade = decorate({services}, turn);
  const rows = await services.memoryEngine.contextRows(SESSION);
  const result = await facade.services.memoryEngine.contextRows(SESSION, rows);
  assert.ok(turn.handoff?.valid(), 'production handoff did not run');
  assert.equal(turn.handoff.removed, count);
  assert.equal(result.length, 9);
  assert.equal(result[0].type, 'plugin_context');
  assert.ok(result[0].text.includes(note.text));
  assert.deepEqual(result.slice(1), rows.slice(count));
  assert.ok(!note.revoked);
  return note;
}

// Only the provider is stubbed in writeDiary; the source checks, persistence,
// overlap detection, diary body accounting and diaryContext are WhaleLife code.
const DIARIES = [
  '我误判服务停止，千夏指出是页面旧缓存。当时提到去钟楼，还没订票。',
  '后来千夏取消了钟楼计划，修复还没验证。我提议带蓝伞，千夏未决定。千夏想今晚出去走走，明天再继续。'
];
async function nativeWrite(services, round) {
  const rows = (await services.memoryEngine.contextRows(SESSION)).slice(8*round, 8*(round+1));
  let recorded;
  const previous = globalThis.fetch;
  globalThis.fetch = async(url, init) => {
    assert.equal(String(url), PROVIDER.base_url+'/chat/completions');
    assert.equal(recorded, undefined, 'unexpected second request');
    const request = JSON.parse(init.body);
    clean(request);
    const {messages} = request;
    assert.equal(request.model, MODEL);
    assert.ok(!request.tools && !request.tool_choice);
    assert.equal(request.max_tokens, LIMITS.diary_max_tokens);
    assert.match(messages[0].content, /第一人称/u);
    const {records} = JSON.parse(messages[1].content);
    assert.deepEqual(records.map(r => [r.id, r.role, r.text]), rows.map(r => [r.id, r.role, r.text]));
    assert.ok(!messages[1].content.includes(DIARIES[0]));
    const estimated = estimateTokens(JSON.stringify(messages));
    const bytes = Buffer.byteLength(init.body);
    assert.ok(estimated <= LIMITS.estimated_input_tokens && bytes <= LIMITS.wire_bytes);
    recorded = {source_ids: records.map(r => r.id), estimated_input_tokens: estimated, bytes};
    const delta = {content: JSON.stringify({diary: DIARIES[round]})};
    const packet = JSON.stringify({choices: [{index: 0, delta, finish_reason: 'stop'}]});
    return new Response('data: '+packet+'\n\ndata: [DONE]\n\n', {headers: {'Content-Type': 'text/event-stream'}});
  };
  // The study fixes the provider ceiling explicitly; the diary writer no longer sets it.
  const provider = { ...PROVIDER, api_key: 'synthetic-not-a-key', parameters: { max_tokens: LIMITS.diary_max_tokens } };
  try {
    const result = await writeDiary({id: SESSION, scope: 'session', rows, provider,
      services: {...services, llm: new LLM(logger)}, limit: LIMITS.estimated_input_tokens+LIMITS.diary_max_tokens,
      outputTokens: LIMITS.diary_max_tokens, timezone: ZONE});
    assert.equal(result.status, 'written', result.reason);
  } finally {globalThis.fetch = previous;}
  return recorded;
}
async function seed() {
  const raw = [...MIXED, ...HISTORY];
  const ordered = readSource(raw);
  assert.ok(ordered.slice(0, MIXED.length).every(r => !r.eligible));
  const accepted = raw.filter((_, i) => ordered[i].eligible);
  assert.deepEqual(accepted, HISTORY);
  // Positively index an authorised second room, deliberately reusing a
  // message ID and search word. A no-results test alone would be vacuous.
  const other = {...SOURCE, session: OTHER, sourceId: OTHER};
  dialogue.ingest([FOREIGN], other);
  const alt = quotes.search({...BASE, ...other, query: '闭园通知', live: extractDialogue([FOREIGN], other)});
  assert.equal(alt[0]?.text, FOREIGN.text);
  const cuts = [];
  let corrected;
  for (const round of [0, 1]) {
    const next = accepted.slice(round ? 16 : 0, round ? 24 : 16);
    for (const {memory} of Object.values(rooms))
      appendFileSync(join(memory.sessionDir(SESSION), 'episodes', '2026-10.jsonl'), next.map(r => JSON.stringify(r)).join('\n')+'\n', {mode: 0o600});
    dialogue.ingest(next, SOURCE);
    assert.equal(dialogue.ingest(next, SOURCE).inserted, 0);
    const native = await nativeWrite(rooms.native, round);
    if (round === 0) {
      // Simulate an explicit owner revision through the one existing fact
      // authority. Neither a summary nor a model review can make this edit.
      const live = readSource(next);
      const oldRow = live[4];
      assert.equal(quotes.byId({...BASE, id: oldRow.id, live}).text, OLD);
      const old = authority.recordOwnerNote({kind: 'commitment', text: OLD});
      const edit = {text: '钟楼计划已取消。', sourceId: live[8].id, reason: '本人明确改口'};
      const revised = authority.correct(old.id, edit);
      assert.equal(authority.correct(old.id, edit).inserted, false);
      corrected = {old: old.id, replacement: revised.id, source: oldRow.id};
      assert.equal(quotes.byId({...BASE, id: oldRow.id, live}), null);
    }
    const count = (round+1)*8;
    const note = await first(rooms.first, count);
    assert.equal(note.changed, true);
    assert.equal((await first(rooms.first, count)).changed, false);
    const written = await rooms.native.memoryEngine.state(SESSION);
    assert.equal(written.diaries.length, round+1);
    cuts.push({pass: round+1, native, projected_rows: count, note_id: note.id});
  }
  assert.equal(handoffs.list({session: SESSION}).length, 2);
  const hit = locate(readSource(accepted));
  const witness = {history_sha256: hash(accepted), cuts, corrected, quote_id: hit.id, rows_filtered: MIXED.length};
  writeFileSync(join(root, 'record.json'), JSON.stringify(witness), {flag: 'wx', mode: 0o600});
  return witness;
}

async function replay() {
  const witness = JSON.parse(readFileSync(join(root, 'record.json'), 'utf8'));
  for (const room of Object.values(rooms))assert.deepEqual(await room.memory.readSession(SESSION), HISTORY);
  const context = await diaryContext(rooms.native.memoryEngine, SESSION, 'session', HISTORY);
  assert.equal(context.invalid, 0);
  assert.deepEqual(context.remaining, HISTORY.slice(16));
  assert.deepEqual(context.entries.map(item => item.text), DIARIES);
  const note = await first(rooms.first, 16);
  assert.equal(note.id, witness.cuts[1].note_id);
  assert.equal(note.changed, false);
  assert.equal(handoffs.list({session: SESSION}).length, 2);
  assert.ok(note.refs.some(x => x.role === 'assistant' && x.ref.rowId === HISTORY[11].id));
  assert.ok(note.refs.some(x => x.role === 'user' && x.ref.rowId === HISTORY[14].id));
  const summaries = {native: context.entries.map(r => r.text).join(''), first: note.text};
  for (const s of Object.values(summaries)) {
    assert.ok(chars(s) <= LIMITS.summary_chars);
    assert.match(s, /旧缓存/u);
    assert.match(s, /取消/u);
    assert.match(s, /还没验证/u);
    assert.match(s, /我.{0,12}蓝伞/u);
    assert.match(s, /千夏.{0,24}今晚想?出去走走/u);
    assert.ok(!s.includes(OLD) && !s.includes(REVERSE));
  }
  dialogue.rebuild();
  // A line has moved, but the same message ID still resolves by raw ID.
  const live = readSource([{type: 'tool_result', id: 'extra'}, ...await rooms.first.memory.readSession(SESSION)]);
  assert.equal(authority.current(witness.corrected.old), null);
  assert.equal(authority.history(witness.corrected.old).record.successor, witness.corrected.replacement);
  assert.equal(authority.current(witness.corrected.replacement).text, '钟楼计划已取消。');
  assert.equal(quotes.byId({...BASE, id: witness.corrected.source, live}), null);
  assert.equal(quotes.answer({...BASE, query: OLD, live}).status, 'not-found');
  const hit = locate(live);
  assert.equal(hit.id, witness.quote_id);
  const byId = {...BASE, id: hit.id, live};
  const found = quotes.byId(byId);
  assert.equal(found.text, REVERSE);
  const ref = quotes.byId({...byId, budget: 32});
  assert.equal(ref.referenceOnly, true);
  assert.ok(!ref.text);
  assert.equal(quotes.byId({...byId, session: OTHER, sourceId: OTHER, live: extractDialogue([FOREIGN], {...SOURCE, session: OTHER, sourceId: OTHER})}), null);
  const excerpt = selectProgramQuotes({...SOURCE, rows: live.filter(row => row.id === found.id), now: NOW,
    budget: LIMITS.quote_chars, exclude: quotes.exclude});
  assert.ok(excerpt.refs.some(r => r.id === found.id && r.role === 'user'));
  assert.ok(excerpt.text.includes(REVERSE) && chars(excerpt.text) <= LIMITS.quote_chars);
  assert.ok(excerpt.text.includes('千夏'));
  const frames = [];
  const history = [...context.remaining];
  for (const [i, [question, answer]] of SCRIPT.entries()) {
    // Rotate the order, not the content. The summary and quote occupy an
    // identical reference slot in the same host frame for all four arms.
    for (let j = 0; j<CELLS.length; j++) {
      const arm = CELLS[(i+j)%CELLS.length];
      const summary = summaries[arm.split('+')[0]];
      const combined = summary+(arm.endsWith('+quote') ? '\n'+excerpt.text : '');
      assert.ok(chars(combined) <= LIMITS.note_chars);
      const request = leanRequest(await host.frame({rows: history, question, note: combined, round: i}), question);
      clean(request);
      assert.equal(request.model, MODEL);
      assert.equal(request.max_tokens, LIMITS.reply_max_tokens);
      assert.ok(!request.tools && !request.tool_choice);
      const wire = JSON.stringify(request);
      assert.doesNotMatch(wire, /inspect_execution|git push|npm run|node .*js|交接摘要|工程报告/u);
      assert.equal(wire.includes(REVERSE), arm.endsWith('+quote'));
      assert.ok(!wire.includes(OLD));
      const bytes = Buffer.byteLength(wire), estimated = estimateTokens(JSON.stringify(request.messages));
      assert.ok(bytes <= LIMITS.wire_bytes && estimated <= LIMITS.estimated_input_tokens);
      frames.push({arm, turn: i+1, request, sha256: hash(request), bytes, estimated_input_tokens: estimated,
        note_chars: chars(combined)});
    }
    if (i<SCRIPT.length-1) {
      history.push(...nativeRows([[question, answer]], 10-i).map((row, k) => ({...row,
        ts: new Date(NOW+i*60_000+k*4000).toISOString()})));
    }
  }
  quotes.revoke(found.id);
  assert.equal(quotes.byId(byId), null);
  assert.equal(quotes.search({...BASE, query: '闭园通知', live}).length, 0);
  assert.ok(!selectProgramQuotes({...SOURCE, rows: live.filter(r => r.id === found.id), now: NOW,
    budget: LIMITS.quote_chars, exclude: quotes.exclude}).text);
  return {...witness, summaries, quote: excerpt.text, frames, checks: {
    source_attribution: true, actual_diary_input_filtered: true, no_tool_inventory: true,
    persisted_revision: true, stale_plan_absent: true, long_reversal_preserved: true, reference_only_on_overflow: true,
    fresh_process_reload: true, stable_message_lookup: true, room_isolation: true, revocation: true}};
}
try {process.stdout.write(JSON.stringify(await (phase === 'seed' ? seed() : replay())));}
finally {db.close(); authority.close();}
