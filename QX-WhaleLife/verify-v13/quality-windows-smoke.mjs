// One-off PR evidence. Uses the paired product's own real Edge driver, native host, and ledger.
// node starmap-page-smoke.mjs <product/QX-WhaleLife> <prepared-host> <absolute-msedge>
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const [project,paired,edge] = process.argv.slice(2).map((v,i)=>i===2 && v==='routes-only' ? v : resolve(v));
const load = name => import(pathToFileURL(join(project,name)));
const {withNativeEdge} = await load('verify-v13/starmap-edge.mjs');
const {openArbiter} = await load('continuity/arbiter.mjs'), {QX_OWNER} = await load('continuity/settings.mjs');
const {WebSocket} = createRequire(join(paired,'package.json'))('ws');
const stage = await mkdtemp(join(await realpath(tmpdir()),'qx-page-smoke-')), data=join(stage,'profile'), home=join(data,'host');
const canary = '隔离星图里的青色月亮 QX_MAP_ENTRY_72';
let child,exited;
const timed = (p,n) => Promise.race([p,delay(n,undefined,{ref:false}).then(()=>{throw Error('host timeout');})]);
async function start(){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC)$/iu.test(k)));
  child=spawn(process.execPath,[join(project,'native-runtime','start.mjs'),'--data',data,'--upstream',paired],{stdio:['pipe','pipe','inherit'],env:{...env,HOME:stage,USERPROFILE:stage,TMP:stage,TEMP:stage,TMPDIR:stage},windowsHide:true});
  exited=once(child,'exit'); let stdout='';
  return timed(new Promise((ok,fail)=>{
    child.stdout.setEncoding('utf8').on('data',s=>{stdout+=s; const line=stdout.split('\n').find(x=>x.startsWith('QX-NATIVE-READY ')); if(line)ok(JSON.parse(line.slice(16)));});
    exited.then(([code])=>fail(Error('Host exit '+code)),fail);
  }),30000);
}
async function stop(){
  if(!child||child.exitCode!==null)return;
  child.stdin.end('stop\n'); try{assert.equal((await timed(exited,14000))[0],0);}finally{if(child.exitCode===null)child.kill();}
}
try {
  await start(); await stop();
  const cfg=JSON.parse(await readFile(join(paired,'config.example.json'),'utf8'));
  cfg.providers=[]; cfg.models=[]; cfg.model_bindings={}; cfg.diagnostics={enabled:false};
  Object.assign(cfg.web,{host:'127.0.0.1',port:0,lan_enabled:false,open_browser_on_start:false,media_roots:[]});
  cfg.memory={...cfg.memory,root:'memory',history_scope:'session'};
  cfg.personas={qx:{name:'千星',file:'memory/personas/qx.md',permission:'ask'}};
  cfg.channels.web={persona:'qx',permission:'ask'};
  await mkdir(join(home,'config'),{recursive:true}); await mkdir(join(home,'memory','personas'),{recursive:true});
  await writeFile(join(home,'config','config.json'),JSON.stringify(cfg)); await writeFile(join(home,'memory','personas','qx.md'),'合成验收，无模型。');
  const arbiter=openArbiter(data,QX_OWNER), files=[{name:'synthetic.jsonl',text:JSON.stringify({id:'qx-map-entry',text:canary,kind:'history',status:'current'})}];
  arbiter.import(files,arbiter.preview(files).digest); arbiter.close();
  const {url}=await start();
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/u);
  const login=await fetch(url+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"password":""}'});
  assert.equal(login.status,200); const cookie=login.headers.get('set-cookie').split(';')[0], base=url+'/plugins/qx-life/';
  const pages=['life.html','assets.html','qq.html','starmap/starmap.html','starmap/memory-graph.js','starmap/background.js'];
  for(const page of pages){const r=await fetch(base+page,{headers:{Cookie:cookie}}); assert.equal(r.status,200,page); assert.match(r.headers.get('content-type'),page.endsWith('js')?/javascript/u:/html/u);}
  const source=await fetch(base+'starmap/data.json',{headers:{Cookie:cookie}}).then(r=>r.json());
  const node=source.memory.find(x=>x.text===canary); assert.ok(node,'ledger record reached actual graph');
  const raw=await fetch(base+'starmap/read.json?world=local&ref='+node.ref,{headers:{Cookie:cookie}}), body=await raw.json(); assert.equal(raw.status,200,JSON.stringify({body,ref:node.ref})); assert.equal(body.content,canary);
  console.log('real-host routes 6/6 plus nonempty projection, source readback OK');
  if(edge!=='routes-only') await withNativeEdge({edge,profile:join(stage,'edge'),url,cookie,WebSocket,webGL:false},async({cdp,evaluate,expect})=>{
    const go=page=>cdp('Page.navigate',{url:base+page});
    await go(pages[0]); await expect("typeof document.querySelector('[data-view=today]')?.onclick==='function'");
    const tabs=await evaluate("Array.from(document.querySelectorAll('[data-view]'),e=>e.dataset.view)");
    assert.deepEqual(tabs,['today','journal','thoughts','ideas','room','memory','specialties','capabilities','preferences']);
    for(const tab of tabs){
      const button=JSON.stringify('[data-view="'+tab+'"]'), panel=JSON.stringify('view-'+tab);
      await evaluate('document.querySelector('+button+').click()');
      await expect('document.querySelector('+button+').getAttribute("aria-pressed")==="true"&&!document.getElementById('+panel+').hidden');
    }
    await go(pages[1]); await expect("document.querySelector('#assets-inventory')?.textContent.includes('项在家')");
    await go(pages[2]); await expect("!!document.querySelector('#state')?.dataset.state");
    await evaluate("document.querySelector('#show-settings').click()"); await expect("document.querySelector('#show-settings').getAttribute('aria-pressed')==='true'");
    await go(pages[3]); await expect("window.StarMap && StarMap.debug().nodes.length && document.querySelector('#stateText').textContent.includes('已载入')");
    assert.ok(await evaluate("document.querySelector('canvas').width>100"));
    await evaluate("StarMap.select("+JSON.stringify(node.id)+");document.querySelector('#readNode').click()");
    await expect("document.querySelector('#nodeSource')?.textContent.includes("+JSON.stringify(canary)+")");
    await evaluate("document.querySelector('#btnRefresh').click()"); await expect("!document.querySelector('#btnRefresh').disabled&&StarMap.debug().nodes.length>0");
  });
  if(edge!=='routes-only')console.log('real Microsoft Edge, life 9/9 tabs + assets + QQ settings + star node, source and reload; no Runtime.exceptionThrown');
} finally {
  await stop();
  await rm(stage,{recursive:true,force:true,maxRetries:4,retryDelay:300});
}
