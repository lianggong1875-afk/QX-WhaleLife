import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {openTaskExchange, readTaskReceipt} from './task-exchange.mjs';
import {startRunnerHttp} from './runner-http.mjs';

const token = 'f'.repeat(32), scope = {kind: 'private', id: 'owner-a'}, other = {kind: 'private', id: 'owner-b'};
const fixture = id => ({id, title: 'Fixture', summary: 'Bounded intent only'});
const claimant = {worker: 'fixture-worker', claimId: 'claim-1'};
function onDisk(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'qx-dsh-')); t.after(() => rmSync(tmp, {recursive: true, force: true}));
  return join(tmp, 'task.sqlite');
}
test('DSH status carries only a task ID and enum; a specific owner receipt survives a restart', t => {
 const file = onDisk(t), work = openTaskExchange(file, {scope, runnerToken: token});
 const id = 'synthetic', summary = 'QX-SYNTHETIC-BUILD-LOG WARNING: compiler line 17';
 const expected = {id, status: 'succeeded'};
 try {
  work.submit(scope, fixture(id));
  assert.deepEqual(work.status(scope), {id, status: 'queued'});
  work.claim(token, claimant);
  assert.deepEqual(work.status(scope, id), {id, status: 'claimed'});
  work.complete(token, {...claimant, id, status: 'succeeded', summary, archiveRef: 'synthetic-archive'});
  assert.deepEqual(work.status(scope, id), expected);
  assert.deepEqual(work.status(scope), expected);
  assert.equal(work.receipt(scope, id).resultSummary, summary);
  assert.throws(() => work.receipt(other, id), /scope-mismatch/);
  assert.throws(() => work.receipt(scope), /invalid-id/);
 } finally {work.close();}
 assert.deepEqual(readTaskReceipt(file, scope), expected);
 assert.deepEqual(readTaskReceipt(file, scope, id), expected);
 const receipt = readTaskReceipt(file, scope, id, {detail: true});
 assert.equal(receipt.resultSummary, summary);
 assert.equal(receipt.provenance, 'runner-reported');
 assert.equal(readTaskReceipt(file, other, id, {detail: true}), null);
 assert.throws(() => readTaskReceipt(file, scope, undefined, {detail: true}), /invalid-id/);
});
function legacy(file) {
 const db = new DatabaseSync(file);
 db.exec(`CREATE TABLE IF NOT EXISTS qx07_exchange (
    tenant TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,brief TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','claimed','succeeded','failed','uncertain')),
    worker TEXT, claim_id TEXT, result TEXT, archive_ref TEXT, created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
    PRIMARY KEY(tenant,id), UNIQUE(tenant,claim_id)
  ) STRICT;`);
 db.prepare('INSERT INTO qx07_exchange VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(scope.id, 'old-contract', 'Old', 'old brief', 'succeeded', 'old-worker', 'old-claim', 'old result', 'old-archive', 1000, 1010);
 return db;
}
test('upgrade exact 0.8 schema, preserve terminal evidence and prevent cancelled replay after old-code rollback', t => {
 const file = onDisk(t);
 let untouched = legacy(file);
 const before = untouched.prepare("SELECT sql FROM sqlite_master WHERE name='qx07_exchange'").get().sql;
 untouched.close();
 assert.equal(readTaskReceipt(file, scope).id, 'old-contract');
 assert.equal(readTaskReceipt(file, other), null);
 untouched = new DatabaseSync(file, {readOnly: true});
 try {assert.equal(untouched.prepare("SELECT sql FROM sqlite_master WHERE name='qx07_exchange'").get().sql, before);}
 finally {untouched.close();}
 let store = openTaskExchange(file, {scope, runnerToken: token});
 try {
  const receipt = store.receipt(scope, 'old-contract');
  assert.equal(receipt.archiveRef, 'old-archive'); assert.equal(receipt.provenance, 'runner-reported'); assert.equal(receipt.terminal, true);
  assert.equal(store.submit(scope, fixture('cancel-me')).canCancel, true);
  assert.throws(() => store.cancel(other, 'cancel-me'), /scope-mismatch/);
  const cancelled = store.cancel(scope, 'cancel-me');
  assert.deepEqual(store.cancel(scope, 'cancel-me'), cancelled);
  assert.equal(cancelled.terminal, true); assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.outcome, 'not-started');
  assert.deepEqual(store.submit(scope, fixture('cancel-me')), cancelled);
  assert.throws(() => store.submit(scope, {...fixture('cancel-me'), title: 'changed'}), /request-id-conflict/);
 } finally {store.close();}
 // Legacy selection query cannot redeliver a cancelled row even after downgrading the program.
 const db = new DatabaseSync(file);
 try {assert.equal(db.prepare("SELECT id FROM qx07_exchange WHERE tenant=? AND state='queued' ORDER BY created_at,id LIMIT 1").get(scope.id), undefined);}
 finally {db.close();}
 store = openTaskExchange(file, {scope, runnerToken: token});
 try {assert.equal(store.status(scope, 'cancel-me').status, 'cancelled'); assert.equal(store.claim(token, claimant), null);}
 finally {store.close();}
});
test('crash/reopen retains claimed unknown; owner uncertainty is terminal and never silently retried', t => {
 const file = onDisk(t);
 let work = openTaskExchange(file, {scope, runnerToken: token});
 work.submit(scope, fixture('case1')); work.claim(token, claimant);
 work.close();
 work = openTaskExchange(file, {scope, runnerToken: token});
 try {
  const claimed = work.receipt(scope, 'case1');
  assert.equal(claimed.outcome, 'unknown'); assert.equal(claimed.terminal, false);
  assert.equal(claimed.canCancel, false); assert.equal(claimed.canMarkUncertain, true);
  assert.throws(() => work.cancel(scope, 'case1'), /cannot-cancel-after-claim/);
  assert.throws(() => work.markUncertain(other, 'case1'), /scope-mismatch/);
  const uncertain = work.markUncertain(scope, 'case1');
  assert.deepEqual(work.markUncertain(scope, 'case1'), uncertain);
  assert.equal(uncertain.status, 'uncertain'); assert.equal(uncertain.terminal, true);
  assert.equal(uncertain.outcomeKnown, false); assert.equal(uncertain.provenance, 'owner-control');
  assert.equal(work.claim(token, claimant).isReplay, true);
  assert.equal(work.claim(token, {...claimant, claimId: 'next-claim'}), null);
  assert.throws(() => work.complete(token, {id: 'case1', ...claimant, status: 'succeeded', summary: 'late receipt'}), /receipt-conflict/);
 } finally {work.close();}
});
test('a directed claim is bound to the exact grant and tenant, not just the worker name', t => {
 const file = onDisk(t), draft = fixture('directed'), receipt = {...claimant, id: draft.id, status: 'succeeded', summary: 'fixture result'};
 const first = openTaskExchange(file, {scope, runnerToken: token});
 try {assert.equal(first.assign(scope, draft, claimant).task.status, 'claimed');} finally {first.close();}
 const rebound = 'b'.repeat(40), work = openTaskExchange(file, {scope, runnerToken: rebound});
 try {
  assert.throws(() => work.complete(token, receipt), /runner-auth-required/);
  assert.throws(() => work.complete(rebound, receipt), /claim-mismatch/);
  assert.throws(() => work.claim(rebound, claimant), /claim-id-conflict/);
  assert.equal(work.status(scope, draft.id).status, 'claimed');
 } finally {work.close();}
 const foreign = openTaskExchange(file, {scope: other, runnerToken: token});
 try {
  assert.throws(() => foreign.complete(token, receipt), /claim-mismatch/);
  assert.equal(foreign.claim(token, claimant), null);
 } finally {foreign.close();}
 const same = openTaskExchange(file, {scope, runnerToken: token});
 try {
  assert.throws(() => same.complete(token, {...receipt, worker: 'not-owner-worker'}), /claim-mismatch/);
  const done = same.complete(token, receipt);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(same.complete(token, receipt), done);
 } finally {same.close();}
});
test('clock correction cannot put claim and receipt before their task', t => {
 let now = 3000;
 const work = openTaskExchange(':memory:', {scope, runnerToken: token, clock: () => now});
 t.after(() => work.close());
 const task = work.submit(scope, fixture('timeline'));
 now = 2000;
 const claim = work.claim(token, claimant).task;
 now = 1000;
 const done = work.complete(token, {...claimant, id: task.id, status: 'succeeded', summary: 'done'});
 assert.ok(claim.updatedAt >= task.createdAt);
 assert.ok(done.updatedAt >= claim.updatedAt);
});
test('independent process cancellation and claim race yields exactly one owner', async t => {
 const dir = mkdtempSync(join(tmpdir(), 'qx-dsh-race-')), file = join(dir, 'task.sqlite');
 let store;
 const workers = [];
 t.after(async() => {
  for (const {p} of workers)if (p.exitCode === null)p.kill();
  await Promise.allSettled(workers.map(w => w.result));
  try {store?.close();} finally {rmSync(dir, {recursive: true, force: true});}
 });
 store = openTaskExchange(file, {scope, runnerToken: token});
 store.submit(scope, fixture('race'));
 const unit = new URL('./task-exchange.mjs', import.meta.url).href;
 const script = `
   import {openTaskExchange} from ${JSON.stringify(unit)};
   import {readFileSync} from 'node:fs';
   const [file,mode]=process.argv.slice(1),s=${JSON.stringify(scope)},token=${JSON.stringify(token)};
   const store=openTaskExchange(file,{scope:s,runnerToken:token});
   process.stdout.write('ready\\n');readFileSync(0);
   try{
     const result=mode==='cancel'?store.cancel(s,'race'):store.claim(token,{worker:'worker-race',claimId:'claim-race'});
     console.log(JSON.stringify({state:result?.task?.status??result?.status??null}));
   }catch(e){console.log(JSON.stringify({error:e.message}));}finally{store.close();}
 `;
 async function launch(mode) {
  const p = spawn(process.execPath, ['--input-type=module', '-e', script, file, mode], {stdio: ['pipe', 'pipe', 'pipe']}); let out = ''; let failure = '';
  const result = once(p, 'close').then(([code]) => {assert.equal(code, 0, failure); return JSON.parse(out.trim().split('\n').at(-1));});
  p.stderr.setEncoding('utf8').on('data', s => {failure += s;});
  const ready = new Promise(ok => p.stdout.setEncoding('utf8').on('data', s => {out += s; if (out.includes('ready\n'))ok();}));
  const job = {p, ready, result}; workers.push(job); return job;
 }
 const [a, b] = await Promise.all([launch('cancel'), launch('claim')]);
 await Promise.race([Promise.all([a.ready, b.ready]), a.result.then(() => {throw Error('cancel early exit');}), b.result.then(() => {throw Error('claim early exit');})]);
 a.p.stdin.end(); b.p.stdin.end();
 const [cancel, claim] = await Promise.all([a.result, b.result]);
 const record = store.status(scope, 'race');
 if (record.status === 'cancelled') {
  assert.deepEqual(cancel, {state: 'cancelled'}); assert.deepEqual(claim, {state: null});
 } else {
  assert.equal(record.status, 'claimed'); assert.deepEqual(cancel, {error: 'cannot-cancel-after-claim'}); assert.deepEqual(claim, {state: 'claimed'});
 }
});
test('external runner token does not create owner actions or add REST routes', async t => {
 const store = openTaskExchange(':memory:', {scope, runnerToken: token});
 let gateway;
 t.after(async() => {try {await gateway?.close();} finally {store.close();}});
 gateway = await startRunnerHttp(store);
 store.submit(scope, fixture('a'));
 for (const action of ['cancel', 'markUncertain', 'status']) {
  const response = await fetch(gateway.url+'/qx/v1/'+action, {method: 'POST', headers: {Authorization: 'Bearer '+token, 'Content-Type': 'application/json'}, body: '{"id":"a"}'});
  assert.equal(response.status, 404);
 }
 assert.equal(store.status(scope, 'a').status, 'queued');
});

test('256 terminal receipts stay accessible and do not prevent new manual or directed work', t => {
 const work = openTaskExchange(':memory:', {scope, runnerToken: token, clock: () => 42});
 t.after(() => work.close());
 const history = [];
 for (let i = 0; i<256; i++) {
  const draft = fixture('held-'+i), receiver = {worker: 'worker', claimId: 'old-'+i};
  if (i%5 === 0) {
   work.submit(scope, draft); history.push({draft, receipt: work.cancel(scope, draft.id)});
   continue;
  }
  if (i%2 === 0)assert.equal(work.assign(scope, draft, receiver).task.id, draft.id);
  else {
   work.submit(scope, draft);
   assert.equal(work.claim(token, receiver).task.id, draft.id);
  }
  if (i%5 === 4) {history.push({draft, receipt: work.markUncertain(scope, draft.id)}); continue;}
  const completion = {...receiver, id: draft.id, status: ['uncertain', 'succeeded', 'failed'][i%3], summary: 'Bounded receipt'};
  history.push({draft, receipt: work.complete(token, completion), completion});
 }
 const next = fixture('task-257'), direct = fixture('task-258');
 assert.equal(work.submit(scope, next).status, 'queued');
 assert.equal(work.assign(scope, direct, {worker: 'worker', claimId: 'new-direct'}).task.status, 'claimed');
 for (const {draft, receipt, completion} of history) {
  assert.equal(receipt.terminal, true);
  assert.deepEqual(work.receipt(scope, draft.id), receipt);
  assert.deepEqual(work.submit(scope, draft), receipt);
  if (completion)assert.deepEqual(work.complete(token, completion), receipt);
 }
 assert.equal(work.status(scope, next.id).status, 'queued');
});

test('manual and directed writers share one last slot under independent-process contention', async t => {
 const temp = realpathSync(tmpdir()), dir = mkdtempSync(join(temp, 'qx-dsh-capacity-')), file = join(dir, 'task.sqlite');
 const work = openTaskExchange(file, {scope, runnerToken: token});
 const writers = [];
 t.after(async() => {
  for (const {child} of writers)if (child.exitCode === null && child.signalCode === null)child.kill();
  await Promise.allSettled(writers.map(w => w.done));
  work.close();
  assert.equal(dirname(realpathSync(dir)), temp);
  rmSync(dir, {recursive: true, force: true});
 });
 work.submit(scope, fixture('terminal'));
 const terminal = work.cancel(scope, 'terminal');
 for (let i = 0; i<255; i++) {
  const draft = fixture('outstanding-'+i);
  if (i<128)work.assign(scope, draft, {worker: 'worker', claimId: 'prior-'+i});
  else work.submit(scope, draft);
 }
 const implementation = new URL('./task-exchange.mjs', import.meta.url).href;
 const script = `
   import {openTaskExchange} from ${JSON.stringify(implementation)};
   import {readFileSync} from 'node:fs';
   const [file,mode]=process.argv.slice(1),scope=${JSON.stringify(scope)},token=${JSON.stringify(token)};
   const w=openTaskExchange(file,{scope,runnerToken:token}),task={id:mode,title:'Fixture',summary:'Bounded intent only'};
   process.stdout.write('ready\\n');readFileSync(0);
   try{
     if(mode==='manual')w.submit(scope,task);
     else w.assign(scope,task,{worker:'worker',claimId:'final-directed'});
     process.stdout.write('accepted\\n');
   }catch(e){process.stdout.write(e.message+'\\n');}finally{w.close();}
 `;
 for (const mode of ['manual', 'directed']) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, file, mode], {windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  let output = '', error = '';
  const ready = new Promise(ok => child.stdout.setEncoding('utf8').on('data', part => {output += part; if (output.includes('ready\n'))ok();}));
  child.stderr.setEncoding('utf8').on('data', part => {error += part;});
  const done = once(child, 'close').then(([code]) => {assert.equal(code, 0, error); return output.trim().split('\n').at(-1);});
  writers.push({child, ready, done});
 }
 await Promise.race([Promise.all(writers.map(w => w.ready)), ...writers.map(w => w.done.then(() => {throw Error('writer exited before contention');}))]);
 for (const {child} of writers)child.stdin.end();
 assert.deepEqual((await Promise.all(writers.map(w => w.done))).sort(), ['accepted', 'queue-capacity']);
 assert.throws(() => work.submit(scope, fixture('over-capacity')), /queue-capacity/);
 assert.throws(() => work.assign(scope, fixture('over-capacity'), {worker: 'worker', claimId: 'no-slot'}), /queue-capacity/);
 assert.deepEqual(work.submit(scope, fixture('terminal')), terminal);
 assert.equal(work.submit(scope, fixture('outstanding-254')).status, 'queued');
 const otherStore = openTaskExchange(file, {scope: other, runnerToken: token});
 try {assert.equal(otherStore.submit(other, fixture('other-scope')).status, 'queued');} finally {otherStore.close();}
 work.cancel(scope, 'outstanding-254');
 assert.equal(work.submit(scope, fixture('available-again')).status, 'queued');
 const db = new DatabaseSync(file, {readOnly: true});
 try {
  assert.equal(db.prepare("SELECT count(*) AS n FROM qx07_exchange WHERE tenant=? AND state IN ('queued','claimed')").get(scope.id).n, 256);
  assert.equal(db.prepare('SELECT count(*) AS n FROM qx07_exchange WHERE tenant=?').get(scope.id).n, 258);
 } finally {db.close();}
});
