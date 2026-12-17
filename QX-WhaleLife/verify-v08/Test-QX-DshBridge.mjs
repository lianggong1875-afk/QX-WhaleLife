// Isolated operator acceptance against stock WhaleLife, native QX, and the real runner CLI.
// This program never starts DSH, executes a task, connects to production, or emits private data.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,realpath,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';

const TEST='qx-operator-bridge-fixture';
const checked=[];
const timer=performance.now();
const room='/plugins/qx-life/connections';
const marker='QX-NATIVE-READY ';
const id=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,96}$/u.test(s);
const loopback=s=>typeof s==='string'&&/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(s)&&Number(new URL(s).port)>0;
const allowedEnv=['PATH','SystemRoot','SYSTEMROOT','WINDIR','PATHEXT','COMSPEC','TZ','LANG'];
const systemEnv=Object.fromEntries(allowedEnv.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
let stage,host,clean=false,caseName='arguments',failure;
const need=(assertion,description)=>{if(!assertion)throw Error(description);};

function parseArgs(raw){
  if(raw.length!==4)throw Error('usage');
  const opts=new Map();
  for(let i=0;i<4;i+=2){
    const [name,value]=raw.slice(i,i+2);
    if(!['--project','--whalelife'].includes(name)||opts.has(name)||!isAbsolute(value))throw Error('usage');
    opts.set(name,value);
  }
  return opts;
}
function launch(script,args,env){
  const child=spawn(process.execPath,[script,...args],{
    env:env??systemEnv,windowsHide:true,stdio:['pipe','pipe','ignore'],
  });
  child.stdin.on('error',()=>{});
  const exit=new Promise((ok,no)=>{
    child.once('close',code=>ok(code));
    child.once('error',no);
  });
  void exit.catch(()=>{});
  return {child,exit};
}
async function within(promise,millis){
  return Promise.race([promise,delay(millis,undefined,{ref:false}).then(()=>{throw Error('timeout');})]);
}
function alive(child){return child&&child.exitCode===null&&child.signalCode===null;}
function hostEndpoint(instance){
  const ready=new Promise((ok,no)=>{
    let line='';
    instance.child.stdout.setEncoding('utf8').on('data',data=>{
      line+=data;
      if(line.length>131072){no(Error('oversized-ready'));return;}
      for(let newline;(newline=line.indexOf('\n'))!==-1;){
        const next=line.slice(0,newline);line=line.slice(newline+1);
        if(next.startsWith(marker)){
          try{
            const info=JSON.parse(next.slice(marker.length));
            need(info.pid===instance.child.pid&&loopback(info.url)&&typeof info.instance==='string','bad-ready');
            ok(info);
          }catch(e){no(e);}
        }
      }
    });
    instance.exit.then(()=>no(Error('exited-before-ready')),no);
  });
  return within(ready,15000);
}
async function boundedJson(res){
  const chunks=[];let n=0;
  for await(const chunk of res.body){
    if((n+=chunk.byteLength)>32768)throw Error('body-limit');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function post(url,path,payload,cookie,headers={}){
  need(loopback(url),'unsafe-endpoint');
  const r=await fetch(url+path,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
    headers:{'Content-Type':'application/json',...(cookie?{'Cookie':cookie}:{}),...headers},
    body:JSON.stringify(payload),signal:AbortSignal.timeout(3500)});
  return {status:r.status,value:await boundedJson(r),cookie:r.headers.get('set-cookie')?.split(';',1)[0]};
}
function verified(state){checked.push(state);}
async function fixture(){
  const opts=parseArgs(process.argv.slice(2));
  const project=await realpath(opts.get('--project'));
  const upstream=await realpath(opts.get('--whalelife'));
  stage=await mkdtemp(join(await realpath(tmpdir()),'qx-bridge-check-'));
  const data=join(stage,'data'),home=join(stage,'home');
  await mkdir(home);
  const env={...systemEnv,HOME:home,USERPROFILE:home,TMP:stage,TEMP:stage,TMPDIR:stage};
  const runnerCli=join(project,'services','tasks','runner-cli.mjs');
  caseName='native-fixture-start';
  host=launch(join(project,'native-runtime','start.mjs'),['--upstream',upstream,'--data',data],env);
  const endpoint=await hostEndpoint(host);
  let native=endpoint.url;
  const nativeLogin=await post(native,'/api/login',{password:''});
  need(nativeLogin.status===200&&nativeLogin.cookie,'login-refused');
  let cookie=nativeLogin.cookie;
  assert.equal((await post(native,room,{action:'locate'})).status,401);
  const local=(action,payload={})=>post(native,room,{action,...payload},cookie);
  const current=(p={})=>post(native,'/api/session/current',p,cookie);
  const scope=(await local('locate')).value.session;
  need(id(scope),'invalid-fixture-scope');
  assert.equal((await local('read',{session:scope})).value.result.runner,'off');
  assert.equal((await local('startRunner',{session:scope})).status,409);
  verified('fresh-native-owner-confirmation-and-no-ambient-auth');

  caseName='native-start-runner';
  const ready=await local('startRunner',{session:scope,confirmRunner:true});
  assert.equal(ready.status,200);
  const {url,token}=ready.value.result;
  need(loopback(url)&&typeof token==='string'&&/^[A-Za-z0-9_-]{32,128}$/u.test(token),'invalid-runner-credentials');
  const p=(action,payload={})=>local(action,{session:scope,...payload});
  const input={id:'fixture-1',title:'Synthetic fixture only',summary:'Confirm a bounded local exchange; do not execute anything.'};
  assert.equal((await p('submit',input)).value.result.status,'queued');
  assert.equal((await p('submit',input)).value.result.status,'queued');
  assert.notEqual((await p('submit',{...input,summary:'Conflicting fixture reuse'})).status,200);
  const args={worker:'fixture-operator',claimId:'fixture-attempt'};
  assert.equal((await post(url,'/qx/v1/claim',args)).status,401);
  assert.equal((await post(url,'/qx/v1/claim',args,undefined,{Authorization:'Bearer '+token,Origin:'https://untrusted.invalid'})).status,403);
  verified('native-queue-idempotency-and-loopback-origin-fence');

  async function cli(action,input,credential=token,at=url){
    const child=launch(runnerCli,[action],{...env,QX_RUNNER_URL:at,QX_RUNNER_TOKEN:credential});
    child.child.stdin.end(JSON.stringify(input));
    let output='';
    child.child.stdout.setEncoding('utf8').on('data',part=>{
      output+=part;
      if(output.length>32768&&alive(child.child))child.child.kill();
    });
    try{
      const code=await within(child.exit,7000);
      need(output.length<=32768&&!output.includes(token)&&!output.includes(credential),'unexpected-output');
      return {code,result:JSON.parse(output)};
    }finally{if(alive(child.child)){child.child.kill();await within(child.exit,3000).catch(()=>{});}}
  }
  caseName='operator-cli-claim';
  assert.equal((await cli('claim',args,randomBytes(32).toString('hex'))).result.status,401);
  const first=await cli('claim',args);
  assert.equal(first.code,0);
  assert.equal(first.result.value.isReplay,false);
  assert.equal(first.result.value.task.id,input.id);
  assert.equal((await cli('claim',args)).result.value.isReplay,true);
  assert.equal((await cli('claim',{...args,claimId:'other-attempt'})).result.value,null);
  assert.equal((await cli('claim',{...args,command:'not permitted'})).code,2);
  verified('real-cli-exact-claim-replay-and-no-task-execution');

  caseName='native-two-sessions-and-receipt';
  const second=(await current({create:true})).value.id;
  need(id(second)&&second!==scope,'second-session-invalid');
  assert.equal((await p('status',{id:input.id})).status,409);
  assert.equal((await local('status',{session:second,id:input.id})).status,409);
  assert.equal((await local('stopRunner',{session:second})).status,409);
  verified('native-other-session-cannot-observe-or-control-bound-bridge');
  assert.equal((await current({id:scope})).value.id,scope);
  const done={...args,id:input.id,status:'uncertain',summary:'Could not verify fixture completion'};
  const ack=await cli('complete',done);
  assert.equal(ack.code,0);
  assert.deepEqual(ack.result.value,{id:input.id,status:'uncertain',provenance:'runner-reported'});
  assert.deepEqual((await cli('complete',done)).result.value,ack.result.value);
  assert.equal((await cli('complete',{...done,status:'succeeded'})).code,1);
  assert.equal((await p('status',{id:input.id})).value.result.status,'uncertain');
  assert.equal((await cli('claim',{...args,claimId:'after-terminal'})).result.value,null);
  verified('uncertain-stays-terminal-and-conflicting-completion-refused');

  caseName='stop-and-rotate-token';
  const outstanding={...input,id:'fixture-outstanding'};
  const oldClaim={...args,claimId:'outstanding-claim'};
  const oldReceipt={...oldClaim,id:outstanding.id,status:'succeeded',summary:'Late completion'};
  assert.equal((await p('submit',outstanding)).value.result.status,'queued');
  assert.equal((await cli('claim',oldClaim)).result.value.task.id,outstanding.id);
  assert.equal((await p('stopRunner')).status,200);
  assert.equal((await p('read')).value.result.runner,'off');
  assert.equal((await cli('claim',args)).code,2);
  const restarted=await p('startRunner',{confirmRunner:true});
  assert.equal(restarted.status,200);
  need(loopback(restarted.value.result.url)&&restarted.value.result.token!==token,'rotation-failed');
  assert.equal((await cli('claim',args,token,restarted.value.result.url)).result.status,401);
  assert.equal((await p('status',{id:input.id})).value.result.status,'uncertain');
  verified('stop-closes-owned-listener-and-new-start-rotates-token-with-receipt-preserved');
  caseName='rotated-runner-cannot-read-or-settle-an-earlier-claim';
  const newCli=(action,body)=>cli(action,body,restarted.value.result.token,restarted.value.result.url);
  assert.equal((await cli('complete',oldReceipt,token,restarted.value.result.url)).result.status,401);
  assert.equal((await newCli('complete',oldReceipt)).result.status,409);
  assert.equal((await newCli('claim',oldClaim)).result.status,409);
  assert.equal((await p('status',{id:outstanding.id})).value.result.status,'claimed');
  assert.equal((await p('markUncertain',{id:outstanding.id,confirmOwner:true})).value.result.status,'uncertain');
  const fresh={...input,id:'fixture-new-generation'};
  const freshClaim={...args,claimId:'new-generation'};
  const completion={...freshClaim,id:fresh.id,status:'succeeded',summary:'Confirmed new generation'};
  assert.equal((await p('submit',fresh)).value.result.status,'queued');
  assert.equal((await newCli('claim',freshClaim)).result.value.task.id,fresh.id);
  assert.equal((await newCli('claim',freshClaim)).result.value.isReplay,true);
  const newReceipt=await newCli('complete',completion);
  assert.equal(newReceipt.code,0);
  assert.deepEqual((await newCli('complete',completion)).result,newReceipt.result);
  assert.deepEqual((await p('status',{id:fresh.id})).value.result,{id:fresh.id,status:'succeeded'});
  assert.equal((await p('receipt',{id:fresh.id})).value.result.resultSummary,completion.summary);
  verified('rotated-runner-cannot-read-or-settle-an-earlier-claim');

  caseName='abrupt-host-restart-preserves-discoverable-private-receipt';
  const unanswered={...input,id:'fixture-after-crash',title:'Unfinished isolated task'};
  const lostClaim={...args,claimId:'unanswered'};
  assert.equal((await p('submit',unanswered)).value.result.status,'queued');
  assert.equal((await newCli('claim',lostClaim)).result.value.task.id,unanswered.id);
  // The CLI has already exited, leaving only the acknowledged claim in SQLite.
  host.child.kill();
  await within(host.exit,6000);
  host=launch(join(project,'native-runtime','start.mjs'),['--upstream',upstream,'--data',data],env);
  native=(await hostEndpoint(host)).url;
  const loginAgain=await post(native,'/api/login',{password:''});
  assert.equal(loginAgain.status,200);cookie=loginAgain.cookie;
  assert.equal((await current({id:scope})).value.id,scope);
  assert.equal((await p('read')).value.result.runner,'off');
  const view=(await p('dispatchView')).value.result;
  assert.equal(view.receiver,undefined);
  assert.deepEqual(view.latest,{id:unanswered.id,status:'claimed'});
  assert.equal((await p('receipt')).status,400);
  assert.equal((await p('receipt',{id:unanswered.id})).value.result.outcomeKnown,false);
  assert.equal((await p('status')).value.result.id,unanswered.id);
  assert.deepEqual((await p('status',{id:fresh.id})).value.result,{id:fresh.id,status:'succeeded'});
  assert.equal((await p('receipt',{id:fresh.id})).value.result.resultSummary,completion.summary);
  assert.equal((await current({id:second})).value.id,second);
  assert.equal((await local('dispatchView',{session:second})).value.result.latest,null);
  assert.equal((await local('status',{session:second,id:unanswered.id})).value.result,null);
  assert.equal((await local('receipt',{session:second,id:fresh.id})).value.result,null);
  assert.equal((await current({id:scope})).value.id,scope);
  const next=(await p('startRunner',{confirmRunner:true})).value.result;
  assert.equal((await cli('claim',{...args,claimId:'new-after-crash'},next.token,next.url)).result.value,null);
  assert.equal((await cli('complete',{...completion,...lostClaim,id:unanswered.id},next.token,next.url)).result.status,409);
  assert.equal((await p('markUncertain',{id:unanswered.id,confirmOwner:true})).value.result.status,'uncertain');
  assert.equal((await p('stopRunner')).status,200);
  assert.equal((await p('dispatchView')).value.result.latest.status,'uncertain');
  verified('abrupt-host-restart-preserves-discoverable-private-receipt-without-retry');
  return data;
}

try{
  if(Number(process.versions.node.split('.')[0])<24)throw Error('node-version');
  const data=await fixture();
  caseName='shutdown-lock-release';
  host.child.stdin.end('stop\n');
  assert.equal(await within(host.exit,12000),0);
  for(const name of ['native-runtime.lock','native-runtime.json']){
    await assert.rejects(access(join(data,name)),{code:'ENOENT'});
  }
  verified('owned-native-host-and-lock-release');
}catch{failure=caseName;}
finally{
  if(host&&alive(host.child)){
    host.child.stdin.end('stop\n');
    try{await within(host.exit,6000);}
    catch{if(alive(host.child))host.child.kill();await within(host.exit,3000).catch(()=>{});}
  }
  if(stage&&(!host||!alive(host.child))){
    try{await rm(stage,{recursive:true,force:true,maxRetries:3,retryDelay:150});clean=true;}catch{}
  }
  const ok=!failure&&clean;
  process.stdout.write(JSON.stringify({schema:1,kind:TEST,ok,platform:process.platform,node:process.versions.node,
    mode:'native-host-loopback-fixture-not-live-DSH',checked,cleanup:clean,elapsedMs:Math.round(performance.now()-timer),
    ...(failure?{failedCheck:failure}:{})},null,2)+'\n');
  process.exitCode=ok?0:failure==='arguments'?2:1;
}
