// Actual Windows/Edge and verified WhaleLife; no real accounts or provider.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {openAssetVault} from '../assets/vault.mjs';
import {withNativeEdge} from './starmap-edge.mjs';
import {verifyChatLayout} from './chat-layout-edge.mjs';

const [projectRaw,upstreamRaw,edge,proofDir]=process.argv.slice(2);
assert.ok(isAbsolute(projectRaw)&&isAbsolute(upstreamRaw)&&isAbsolute(edge));
const project=await realpath(projectRaw),upstream=await realpath(upstreamRaw),temp=await realpath(tmpdir());
const stage=await mkdtemp(join(temp,'qx-portrait-e2e-')),data=join(stage,'data'),home=join(stage,'home');
await mkdir(home);
const config=join(data,'host','config','config.json'),hostMemory=join(data,'host','memory');
const {WebSocket}=createRequire(join(upstream,'package.json'))('ws');
const env={...Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TZ','LANG'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),
  HOME:home,USERPROFILE:home,TMP:stage,TEMP:stage,TMPDIR:stage};
const timeout=(p,ms=18000)=>Promise.race([p,delay(ms,undefined,{ref:false}).then(()=>{throw Error('test timed out');})]);
let child,done,url,cookie,session,step='launch';
async function capture(cdp,name){
  const {data:png}=await cdp('Page.captureScreenshot',{format:'png'});
  await writeFile(join(proofDir,name),Buffer.from(png,'base64'));
}
async function stop(){
  const proc=child;child=null;
  if(!proc)return;
  if(proc.exitCode===null&&proc.signalCode===null)proc.stdin.end('stop\n');
  try{assert.equal(await timeout(done,18000),0);}
  finally{if(proc.exitCode===null&&proc.signalCode===null){proc.kill();await timeout(done,2000).catch(()=>{});}}
}
async function api(path,input,auth=cookie){
  const r=await fetch(url+path,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(4000),
    headers:{'Content-Type':'application/json',...(auth?{Cookie:auth}:{})},body:JSON.stringify(input)});
  return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
async function start(persona){
  if(persona){
    const cfg=JSON.parse(await readFile(config,'utf8'));cfg.channels.web.persona=persona;
    cfg.providers=[{id:'fixture',name:'本机合成',protocol:'openai-compatible',base_url:'http://127.0.0.1:1/v1',api_key:'fixture'}];
    cfg.models=[{id:'fixture',name:'无模型调用 · 合成验收',type:'chat',provider:'fixture',model:'synthetic',enabled:true,context_window:8192}];
    cfg.model_bindings={...cfg.model_bindings,chat:'fixture'};
    cfg.personas.fixture={name:'千星',file:'memory/personas/fixture.md',model:null,permission:'ask'};
    await writeFile(config,JSON.stringify(cfg));
    await writeFile(join(hostMemory,'personas','fixture.md'),'# 同名合成人格\n仅用于身份隔离测试。\n');
  }
  child=spawn(process.execPath,[join(project,'native-runtime','start.mjs'),'--upstream',upstream,'--data',data],
    {env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stdin.on('error',()=>{});
  done=once(child,'exit').then(([code])=>code);
  child.stderr.resume();
  url=await timeout(new Promise((yes,no)=>{
    let tail='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      tail+=chunk;
      for(let i;(i=tail.indexOf('\n'))>=0;){
        const line=tail.slice(0,i).trim();tail=tail.slice(i+1);
        if(line.startsWith('QX-NATIVE-READY '))yes(JSON.parse(line.slice(16)).url);
      }
    });
    done.then(code=>no(Error('native exited before ready: '+code)),no);
  }));
  cookie=(await api('/api/login',{password:''},null)).cookie;
  assert.ok(cookie);
  session=(await fetch(url+'/api/session/current',{headers:{Cookie:cookie}}).then(r=>r.json())).id;
  assert.match(session,/^web_[a-f0-9]{32}$/u);
}
const gallery=(action,params={})=>api('/plugins/qx-life/gallery',{action,session,...params});
function fixturePng(){
  const size=(width,height)=>{
    const b=Buffer.alloc(13);b.writeUInt32BE(width,0);b.writeUInt32BE(height,4);b[8]=8;b[9]=2;return b;
  };
  const chunk=(name,data)=>{
    const body=Buffer.concat([Buffer.from(name),data]),head=Buffer.alloc(4),tail=Buffer.alloc(4);
    head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(body));return Buffer.concat([head,body,tail]);
  };
  const width=96,height=64,rows=Buffer.alloc(height*(1+3*width));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const pixel=x>20&&x<53&&y>8&&y<37?[231,252,165]:[19,37,81];
    rows.set(pixel,y*(1+3*width)+1+3*x);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',size(width,height)),
    chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
const PNG=fixturePng();
const edgeFor=(name,exercise)=>withNativeEdge({edge,url,profile:join(stage,name),cookie,WebSocket},exercise);
try{
  if(proofDir){assert.ok(isAbsolute(proofDir));await mkdir(proofDir);}
  await start();const originalSession=session;await stop();
  const {Memory}=await import(pathToFileURL(join(upstream,'core','memory.ts')).href);
  const native=new Memory(hostMemory,{info(){},warn(){},error(){}});
  for(const [identity,text] of [['qx','合成千星历史'],['fixture','合成同名他人历史'],[null,'合成无人格ID历史']]){
    await native.appendEvent({id:randomUUID(),session:originalSession,type:'message',role:'assistant',
      persona_name:'千星',...(identity?{persona_id:identity}:{}),channel:'web',account:'local',text,ts:new Date().toISOString()});
  }
  for(let i=0;i<22;i++)await native.appendEvent({id:randomUUID(),session:originalSession,type:'message',role:i%2?'user':'assistant',
    persona_name:'千星',persona_id:'qx',channel:'web',account:'local',ts:new Date(Date.now()+i).toISOString(),
    text:'本机聊天布局合成消息 '+(i+1)+'\n'+(i%2?'翻看旧消息时，输入框仍应留在窗口里。':'只有消息区域滚动，页面本身不上下滚动。').repeat(5)});
  const vault=openAssetVault(data,'native-desktop-owner');
  let photo,receipt;
  try{
    const p=vault.previewFiles([{name:'相册/合成头像.png',bytes:PNG}],'portrait-fixture');
    photo=p.items[0];receipt=vault.confirm(p.batchId,p.digest);
  }finally{vault.close();}
  await start('qx');assert.equal(session,originalSession);
  assert.equal((await api('/plugins/qx-life/gallery',{action:'portrait',session},null)).status,401);
  const before=await gallery('portrait');assert.deepEqual(before.body.portrait,null);
  assert.equal((await gallery('portraitSave',{session:'web_'+'e'.repeat(32),revision:0,
    selection:{id:photo.hash,ref:photo.id,zoom:215,x:39,y:0}})).status,409);
  step='gallery-native-header-messages-settings-clear';
  await edgeFor('qx-edge',async({cdp,evaluate,expect})=>{
    const origin="/plugins/qx-life/assets.html#gallery";
    const img="document.querySelector('.chat-header img[data-qx-avatar]')";
    const topbar="document.querySelector('header .topbar-right > .avatar')";
    async function select(){
      await cdp('Page.navigate',{url:url+origin});
      await expect("Array.from(document.querySelectorAll('.qg-title')).some(el=>el.textContent==='合成头像')");
      await evaluate("Array.from(document.querySelectorAll('.qg-title')).find(el=>el.textContent==='合成头像').click()");
      await expect("document.querySelector('.qg-portrait-editor summary') && document.querySelector('.qg-large img')?.naturalWidth === 96");
      await evaluate("document.querySelector('.qg-portrait-editor summary').click()");
      await expect("!document.querySelector('.qg-portrait-editor button[type=submit]')?.disabled");
      await evaluate("(()=>{const inputs=document.querySelectorAll('.qg-portrait-editor input[type=range]');inputs[0].value=215;inputs[1].value=39;inputs[2].value=0;inputs[0].dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.qg-portrait-editor button[type=submit]').click()})()");
      await expect("document.querySelector('.qg-portrait-editor [role=status]')?.textContent.includes('已设为千星头像')");
    }
    await select();
    const saved=(await gallery('portrait')).body;
    assert.deepEqual([saved.portrait.id,saved.portrait.ref,saved.portrait.zoom,saved.portrait.x,saved.portrait.y],[photo.hash,photo.id,215,39,0]);
    await cdp('Page.navigate',{url:url+'/#chat'});
    await expect(img+"?.naturalWidth===96 && "+img+".style.transform.includes('scale(2.15)') && "+img+".style.objectPosition==='39% 0%'");
    assert.deepEqual(await evaluate("(()=>{const image="+img+";const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight;const g=c.getContext('2d');g.drawImage(image,0,0);return [g.getImageData(0,0,1,1),g.getImageData(40,25,1,1)].map(p=>Array.from(p.data))})()"),[[19,37,81,255],[231,252,165,255]]);
    await expect(topbar+".querySelector('img[data-qx-avatar]')?.naturalWidth===96");
    if(proofDir)await capture(cdp,'native-chat-portrait.png');

    await expect("Array.from(document.querySelectorAll('.message')).some(el=>el.textContent.includes('合成千星历史')&&el.querySelector('img[data-qx-avatar]'))");
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.message')).filter(el=>/合成同名他人历史|合成无人格ID历史/.test(el.textContent)).length"),2);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.message')).some(el=>/合成同名他人历史|合成无人格ID历史/.test(el.textContent)&&el.querySelector('img[data-qx-avatar]'))"),false);
    step='chat-layout';
    await verifyChatLayout({cdp,evaluate,expect},{session,png:PNG,proofDir});
    step='gallery-native-settings-clear';
    await evaluate("document.querySelector('a[data-page=personas]').click()");
    await expect("document.querySelector('.persona-list [data-persona=qx] img[data-qx-avatar]') && document.querySelector('[data-qx-portrait-controls] button')");
    assert.equal(await evaluate("!!document.querySelector('.persona-list [data-persona=fixture] img[data-qx-avatar]')"),false);
    await expect(topbar+".querySelector('img[data-qx-avatar]')?.naturalWidth===96");
    if(proofDir)await capture(cdp,'native-persona-portrait.png');
    await evaluate("document.querySelector('[data-qx-portrait-controls] a').click()");
    await expect("document.querySelector('iframe[src*=portrait-gallery]')?.contentDocument?.querySelector('.qg-title')?.textContent==='合成头像'");
    await expect(topbar+".textContent==='鲸' && !"+topbar+".querySelector('img')");
    await evaluate("document.querySelector('a[data-page=personas]').click()");
    await expect("document.querySelector('[data-qx-portrait-controls] button') && !document.querySelector('[data-qx-portrait-controls] button').hidden");

    await evaluate("document.querySelector('[data-qx-portrait-controls] button').click()");
    await expect("!document.querySelector('.persona-list img[data-qx-avatar]') && document.querySelector('[data-qx-portrait-controls] button')?.hidden");
    assert.equal((await gallery('portrait')).body.portrait,null);
    const still=await fetch(url+'/plugins/qx-life/gallery',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},
      body:JSON.stringify({action:'media',session,id:photo.hash,ref:photo.id})});
    assert.deepEqual(Buffer.from(await still.arrayBuffer()),PNG);
    await select();
  });
  step='another-persona-remains-unmodified';
  await stop();await start('fixture');assert.equal(session,originalSession);
  assert.equal((await gallery('portrait')).status,403);
  await edgeFor('other-edge',async({cdp,evaluate,expect})=>{
    await cdp('Page.navigate',{url:url+'/#chat'});await expect("document.querySelector('.chat-header .avatar')");
    assert.equal(await evaluate("!!document.querySelector('img[data-qx-avatar]')"),false);
    assert.equal(await evaluate("document.querySelector('.chat-header .avatar').textContent.trim()"),'千');
    assert.equal(await evaluate("document.querySelector('header .topbar-right > .avatar').textContent"),'鲸');
  });
  step='reopen-and-withdraw';
  await stop();await start('qx');
  await edgeFor('withdraw-edge',async({cdp,evaluate,expect})=>{
    await cdp('Page.navigate',{url:url+'/#chat'});
    await expect("document.querySelector('.chat-header img[data-qx-avatar]')?.naturalWidth===96");
    assert.equal((await api('/plugins/qx-life/assets-state',{action:'retract',session,batchId:receipt.batchId,confirmed:true})).status,200);
    await evaluate("(()=>{const c=new BroadcastChannel('qx-private-portrait');c.postMessage('changed');c.close();return true})()");
    await expect("!document.querySelector('img[data-qx-avatar]') && document.querySelector('.chat-header .avatar')?.textContent.trim()==='千'");
    assert.equal((await gallery('portrait')).body.portrait,null);
    assert.equal((await gallery('portraitSave',{revision:0,selection:null})).status,409);
    await cdp('Page.navigate',{url:url+'/#personas'});
    await expect("document.querySelector('.persona-list [data-persona=qx] .avatar') && !document.querySelector('img[data-qx-avatar]')");
  });
  process.stdout.write(JSON.stringify({ok:true,syntheticOnly:true,realNative:true,edge:true,avatarSelection:true,
    crop:true,pixelProof:true,chatLayout:true,settingsGalleryLink:true,topbar:true,authenticatedMedia:true,messagePersonaId:true,clear:true,otherPersonaUntouched:true,reopen:true,sourceWithdrawn:true})+'\n');
}catch(error){
  process.stderr.write(JSON.stringify({step,message:error.message,stack:error.stack.split('\n').slice(0,5)})+'\n');process.exitCode=1;
}finally{
  try{await stop();}finally{
    assert.equal(dirname(stage),temp);assert.ok(basename(stage).startsWith('qx-portrait-e2e-'));
    await rm(stage,{recursive:true,force:true,maxRetries:16,retryDelay:150});
  }
}
