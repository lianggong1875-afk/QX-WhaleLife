import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createJobs} from './jobs.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('immediate execution, bounded concurrency, dedupe and handoff', async () => {
  const pending = new Map();
  const j = createJobs(':memory:', ({id})=>new Promise(r=>pending.set(id,r)));
  try {
    j.submit({id:'a',text:'one'});
    assert.ok(pending.has('a'));
    assert.equal(j.submit({id:'a',text:'one'}).status,'running');
    assert.throws(()=>j.submit({id:'a',text:'other'}), /conflict/i);
    j.submit({id:'b',text:'two'});
    assert.equal(j.get('b').status,'queued');
    assert.throws(()=>j.handoff({id:'a',room:'room 1'}), /succeeded/i);
    pending.get('a')('done');
    assert.equal((await j.wait('a')).result,'done');
    assert.equal(j.handoff({id:'a',room:'room 1'}).room,'room 1');
    assert.throws(()=>j.handoff({id:'a',room:'room 2'}), /reassigned/i);
    assert.equal(j.returns('room 1')[0].result,'done');
    assert.deepEqual(j.returns('room 2'),[]);
    assert.ok(pending.has('b'));
    pending.get('b')('next');
    assert.equal((await j.wait('b')).status,'succeeded');
  } finally {await j.close()}
});

test('cancellation wins against even an uncooperative executor', async () => {
  let resolve, signal;
  const j = createJobs(':memory:', opts=>{signal=opts.signal; return new Promise(r=>resolve=r)});
  j.submit({id:'a',text:'one'});
  j.submit({id:'b',text:'two'});
  j.cancel('b');
  j.cancel('a');
  assert.equal(signal.aborted,true);
  resolve('late');
  assert.equal((await j.wait('a')).status,'cancelled');
  assert.equal(j.get('a').result,null);
  assert.equal(j.get('b').status,'cancelled');
  await j.close();
});

test('restart marks interrupted work uncertain without replaying it', async () => {
  const dir=mkdtempSync(join(tmpdir(),'wl-jobs-'));
  try {
    const path=join(dir,'jobs.sqlite');
    await createJobs(path,()=>{}).close();
    const db=new DatabaseSync(path);
    db.prepare("INSERT INTO jobs (id,text,status,created_at,updated_at) VALUES ('a','one','running',0,0)").run();
    db.close();
    const j=createJobs(path,()=>assert.fail('unexpected replay'));
    assert.equal(j.get('a').status,'uncertain');
    assert.equal(j.submit({id:'a',text:'one'}).status,'uncertain');
    await j.close();
  } finally {rmSync(dir,{recursive:true,force:true})}
});

test('unconfirmed IPC outcome remains uncertain, without a retry',async ()=>{
  let attempts=0;
  const j=createJobs(':memory:',async ()=>{attempts++;throw Object.assign(Error('timeout'),{uncertain:true});});
  try{
    j.submit({id:'one',text:'synthetic'});
    assert.equal((await j.wait('one')).status,'uncertain');
    assert.equal(j.submit({id:'one',text:'synthetic'}).status,'uncertain');
    assert.equal(attempts,1);
  }finally{j.close();}
});
