import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import {setTrialClock} from './trial-sim-clock.mjs';

test('acceptance clock agrees in host, forked relay and plugin worker; moves forward and rolls back while timers stay real', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'qx-clock-test-'));
  const control = join(temp, 'clock.json'), trace = join(temp, 'trace.ndjson'), script = join(temp, 'topology.mjs');
  const start = '2026-12-21T03:00:00.000Z';
  setTrialClock(control, start);
  writeFileSync(script, `
import {Worker} from 'node:worker_threads';
import {fork} from 'node:child_process';
import {createInterface} from 'node:readline';
const relayMode=process.argv[2]==='relay';
const workerSrc=\`import {parentPort,threadId} from 'node:worker_threads';
parentPort.on('message',m=>parentPort.postMessage({id:m.id,now:Date.now(),iso:new Date().toISOString(),offset:new Date().getTimezoneOffset(),threadId}));\`;
if(relayMode){
  process.on('disconnect',()=>process.exit(0));
  const w=new Worker(workerSrc,{eval:true});
  process.on('message',m=>w.postMessage(m));
  w.on('message',m=>process.send(m));
}else{
  const w=new Worker(workerSrc,{eval:true});
  const relay=fork(process.argv[1],['relay'],{execArgv:[],stdio:['ignore','ignore','inherit','ipc']});
  const waits=new Map();let seq=0;
  w.on('message',m=>waits.get('w'+m.id)?.(m));
  relay.on('message',m=>waits.get('r'+m.id)?.(m));
  const ask=(kind,worker)=>{const id=++seq;return new Promise(resolve=>{waits.set(kind+id,resolve);worker.postMessage?worker.postMessage({id}):worker.send({id});});};
  const take=()=>({now:Date.now(),iso:new Date().toISOString(),offset:new Date().getTimezoneOffset(),perf:performance.now()});
  const rl=createInterface({input:process.stdin});
  for await(const line of rl){
    if(line==='read'){
      const main=take(),worker=await ask('w',w),relayRead=await ask('r',relay);
      console.log(JSON.stringify({kind:'sample',main,worker,relay:relayRead}));
    }else if(line==='timer'){
      const before=performance.now();let timeout=false;
      try{await new Promise((resolve,reject)=>{const s=AbortSignal.timeout(65);if(s.aborted)reject(s.reason);else s.addEventListener('abort',()=>reject(s.reason),{once:true});});}
      catch(error){timeout=error?.name==='TimeoutError';}
      console.log(JSON.stringify({kind:'timer',timeout,elapsed:performance.now()-before}));
    }
  }
  w.terminate();relay.kill();await w.terminate();
}
`);
  const url = pathToFileURL(join(import.meta.dirname, 'trial-sim-clock.mjs')).href;
  const child = spawn(process.execPath, [script], {env: {...process.env, TZ: 'Asia/Shanghai', NODE_OPTIONS: `--import=${url}`, QX_SIM_NOW: start, QX_SIM_CLOCK: control, QX_SIM_TRACE: trace}, stdio: ['pipe', 'pipe', 'pipe']});
  t.after(() => {child.kill(); rmSync(temp, {recursive: true, force: true, maxRetries: 8, retryDelay: 50});});
  let stderr = ''; child.stderr.on('data', x => {stderr += x;});
  const lines = createInterface({input: child.stdout}); const waiting = lines[Symbol.asyncIterator]();
  async function command(value) {child.stdin.write(value+'\n'); const result = await waiting.next(); assert.equal(result.done, false, stderr); return JSON.parse(result.value);}
  const near = (reading, target, where) => {assert.ok(reading.now >= Date.parse(target) && reading.now<Date.parse(target)+3000, `${where} ${reading.iso} not near ${target}`);};
  const sample1 = await command('read'); assert.equal(sample1.kind, 'sample');
  for (const [where, reading] of Object.entries({main: sample1.main, worker: sample1.worker, relay: sample1.relay}))near(reading, start, where);
  assert.equal(sample1.main.offset, -480);
  assert.equal(sample1.worker.offset, -480);
  assert.equal(sample1.relay.offset, -480);
  assert.ok(sample1.worker.threadId >= 1);
  const timer = await command('timer'); assert.equal(timer.timeout, true); assert.ok(timer.elapsed >= 50 && timer.elapsed<1500, `real timer ${timer.elapsed}`);
  const day = '2026-12-21T15:59:59.000Z'; setTrialClock(control, day);
  const sample2 = await command('read'); for (const v of [sample2.main, sample2.worker, sample2.relay])near(v, day, 'day');
  const prior = '2026-12-20T16:00:00.000Z'; setTrialClock(control, prior);
  const sample3 = await command('read'); for (const v of [sample3.main, sample3.worker, sample3.relay])near(v, prior, 'rollback');
  assert.ok(sample3.main.perf-sample1.main.perf<5000, 'monotonic host performance clock was not moved by simulated days');
  assert.ok(sample3.worker.now >= Date.parse(prior) && sample3.worker.now<Date.parse(prior)+3000);
  assert.ok(sample3.relay.now >= Date.parse(prior) && sample3.relay.now<Date.parse(prior)+3000);
  assert.ok(sample2.main.now>sample1.main.now, 'clock continued ticking between explicit steps');
  assert.ok(sample3.main.now<sample2.main.now, 'rollback did not move the date back');
  const loaded = readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(loaded.some(x => x.isMainThread && x.pid === child.pid));
  assert.ok(loaded.some(x => !x.isMainThread && x.pid === child.pid));
  assert.ok(loaded.some(x => x.isMainThread && x.pid !== child.pid), 'forked relay log missing');
  assert.ok(loaded.some(x => !x.isMainThread && x.pid !== child.pid), 'plugin worker log missing');
  for (const x of loaded) {assert.ok(Date.parse(x.simulatedAt) >= Date.parse(start)); assert.notEqual(x.realAt, start); assert.equal(x.timezoneOffsetMinutes, -480);}
});
