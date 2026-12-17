import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,cp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {buildPackage} from './package.mjs';

const upstream=process.env.WHALELIFE_ROOT;
const base=process.env.QX_BASE;
const here=fileURLToPath(new URL('.',import.meta.url));
const fixture=JSON.parse(await readFile(new URL('./example.json',import.meta.url)));
test('real pinned WhaleLife extension: install bundle, grant, scoped invoke, revoke, archive on uninstall', {
  timeout:50_000,skip:!upstream||!base?'Set WHALELIFE_ROOT and QX_BASE to pinned/build source checkouts.':false,
},async t=>{
  const tmp=await mkdtemp(join(tmpdir(),'qx-registry-native-'));
  const source=join(tmp,'fixture-plugin');
  await cp(join(base,'native-life'),source,{recursive:true});
  // Tests a synthetic clean plugin source; never updates a real profile.
  for(const dir of ['memory-v05','memory-v06','memory-v07','memory-v08','tools-v06','planner-v07','services-v07','services-v08','room-v07']){
    await cp(join(base,dir),join(source,dir),{recursive:true});
  }
  await cp(join(here,'..','native-life','registry-v10.ts'),join(source,'registry-v10.ts'));
  await cp(here,join(source,'registry-v10'),{recursive:true});
  const indexPath=join(source,'index.ts');
  const original=await readFile(indexPath,'utf8');
  const integrated=original.includes('mountRegistry(ctx)');
  if(!original.includes('mountRegistry(ctx)')){
    const code='import {mountRegistry} from "./registry-v10.ts";\n'+original.replace('export function apply(ctx:any) {','export function apply(ctx:any) {\n  mountRegistry(ctx);');
    assert.notEqual(code.split('\n').length,original.split('\n').length+1);
    await writeFile(indexPath,code);
  }
  const child=spawn(process.execPath,[resolve(base,'native-runtime','start.mjs'),'--upstream',resolve(upstream),'--data',join(tmp,'data'),...(!integrated?['--life-plugin',source]:[])],{stdio:['pipe','pipe','pipe']});
  const learned=once(child,'exit');
  const relay=createInterface({input:child.stdout});
  child.stderr.resume();child.stdin.on('error',()=>{});
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null)child.stdin.end('stop\n');
    if(!(await Promise.race([learned.then(()=>true),delay(3500,false,{ref:false})]))){child.kill();await learned;}
    relay.close();await rm(tmp,{recursive:true,force:true});
  });
  const {url}=await Promise.race([
    new Promise(ok=>relay.on('line',line=>{if(line.startsWith('QX-NATIVE-READY '))ok(JSON.parse(line.slice(16)));})),
    learned.then(()=>{throw Error('pinned host did not start');}),
    delay(15000,null,{ref:false}).then(()=>{throw Error('pinned host startup timeout');}),
  ]);
  let cookie='';
  const req=async(path,body,c=cookie)=>{
    const response=await fetch(url+path,{method:'POST',headers:{Cookie:c,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(7500)});
    return {status:response.status,value:await response.json(),cookie:response.headers.get('set-cookie')};
  };
  const route='/plugins/qx-life/registry';
  assert.equal((await req(route,{action:'locate'},'')).status,401);
  const login=await req('/api/login',{password:''},'');assert.equal(login.status,200);
  cookie=login.cookie.split(';')[0];
  const {value:prior}=await req('/api/session/current',{});
  const action=(action,extra={},session=prior.id)=>req(route,{action,session,confirm:true,...extra});
  assert.equal((await action('locate')).value.session,prior.id);
  const install=await action('install',{bundle:buildPackage(fixture)});assert.equal(install.status,200);
  const {id,rev}=install.value.modules[0];assert.equal(install.value.modules[0].state,'disabled');
  const enabled=await action('enable',{module:id,rev});assert.equal(enabled.status,200);
  const granted={module:id,rev:enabled.value.modules[0].rev,capability:'example.find'};
  const grant=await action('grant',granted);assert.equal(grant.status,200);
  const spec={provider:id,capability:'example.find',key:'example_once',input:{query:'纸篷'}};
  const result=await action('invoke',spec);
  assert.match(result.value.result.result.matches[0],/纸篷/u);
  assert.equal((await action('invoke',spec)).value.result.id,result.value.result.id);
  const {value:other}=await req('/api/session/current',{create:true});assert.notEqual(other.id,prior.id);
  assert.equal((await action('read')).status,409);
  assert.deepEqual((await action('read',{},other.id)).value.receipts,[]);
  assert.equal((await action('invoke',spec,other.id)).status,403);
  await req('/api/session/current',{id:prior.id});
  assert.equal((await action('revoke',granted)).status,200);
  assert.equal((await action('invoke',spec)).status,403);
  const uninstall=await action('uninstall',{module:id,rev:granted.rev});assert.equal(uninstall.status,200);
  assert.equal(uninstall.value.modules[0].state,'uninstalled');
  assert.equal(uninstall.value.receipts[0].id,result.value.result.id);
  if(integrated){
    const home='/plugins/qx-life/home-v10/state';
    assert.equal((await req(home,{action:'locate'},'')).status,401);
    assert.equal((await req(home,{action:'locate'})).value.session,prior.id);
    assert.equal((await req(home,{action:'read',session:other.id})).status,409);
    assert.equal((await req(home,{action:'read',session:prior.id})).status,200);
  }
});
