// Real pinned WhaleLife + QX request assembly, forwarded only to the local WB gateway.
// Raw synthetic evidence stays under --stage (outside the repository); no gateway key is persisted or printed.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir,readFile,realpath,writeFile,appendFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {isAbsolute,join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const here=dirname(fileURLToPath(import.meta.url));
const product=dirname(dirname(here));
const stimulus=JSON.parse(await readFile(join(here,'stimulus.json'),'utf8'));
const args=process.argv.slice(2);
const option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1];};
const channel=option('--channel'), stageArg=option('--stage'), upstream=option('--upstream'), gatewayConfig=option('--gateway-config');
const from=Number(option('--from')??1), to=Number(option('--to')??48), maxCalls=Number(option('--max-calls')??80);
const contextWindow=Number(option('--window')??32768);
const alias='research-wb-flash';
assert.ok(['desktop','qq'].includes(channel)&&isAbsolute(stageArg??'')&&isAbsolute(upstream??'')&&isAbsolute(gatewayConfig??''));
assert.ok(Number.isInteger(from)&&from>=1&&Number.isInteger(to)&&to<=stimulus.turns.length&&from<=to&&Number.isInteger(maxCalls)&&maxCalls>0);
assert.ok([16384,32768,65536].includes(contextWindow),'context window is an explicit isolated threshold: 16384, 32768 or 65536');
const stage=await realpath(stageArg).catch(async()=>{await mkdir(stageArg,{recursive:true});return realpath(stageArg);});
const repo=await realpath(product);assert.ok(!stage.startsWith(repo+'\\')&&!stage.startsWith(repo+'/'),'evidence stage must stay outside repository');
const {HOST_PIN}=await import(pathToFileURL(join(product,'native-runtime','host-release.mjs')));
const {execFileSync}=await import('node:child_process');
assert.equal(execFileSync('git',['-C',upstream,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),HOST_PIN,'host checkout must equal product pin');
const upstreamPackage=JSON.parse(await readFile(join(upstream,'package.json'),'utf8'));
let realKey;
{
  const redacted=JSON.parse(await readFile(gatewayConfig,'utf8'));
  const provider=(redacted.providers??[]).find(item=>item.id==='wb-local'&&item.enabled!==false);
  assert.ok(provider&&provider.base_url&&provider.api_key,'local WB gateway configuration is unavailable');
  assert.match(provider.base_url,/^http:\/\/127\.0\.0\.1:8788\/v1\/?$/u);
  realKey=provider.api_key;
}

const calls=[],refused=[];
let label='background',server;
const sse=async(response,meta)=>{
  if(!(response.headers.get('content-type')??'').includes('text/event-stream')){
    const text=await response.text();Object.assign(meta,{visible:'',reasoningChars:0,toolNames:[],finish:null,usage:null,error:text.slice(0,500)});return text;
  }
  const decoder=new TextDecoder(),visible=[];let pending='',reasoningChars=0,finish=null,usage=null,firstVisibleMs=null;
  const tools=new Map();
  const event=block=>{
    const data=block.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
    if(!data||data==='[DONE]')return;
    let packet;try{packet=JSON.parse(data);}catch{return;}
    if(packet.usage)usage=packet.usage;
    for(const choice of packet.choices??[]){
      if(choice.finish_reason)finish=choice.finish_reason;
      const delta=choice.delta??{};
      if(typeof delta.content==='string'&&delta.content){if(firstVisibleMs===null)firstVisibleMs=Math.round(performance.now()-meta.t0);visible.push(delta.content);}
      if(typeof delta.reasoning_content==='string')reasoningChars+=Array.from(delta.reasoning_content).length;
      for(const tool of delta.tool_calls??[]){const id=tool.index??0,old=tools.get(id)??{name:'',args:''};if(tool.function?.name)old.name+=tool.function.name;if(tool.function?.arguments)old.args+=tool.function.arguments;tools.set(id,old);}
    }
  };
  for await(const chunk of response.body){
    const buffer=Buffer.from(chunk);await new Promise(resolve=>{if(meta.res.write(buffer))resolve();else meta.res.once('drain',resolve);});
    pending+=decoder.decode(buffer,{stream:true}).replace(/\r\n/g,'\n');let boundary;
    while((boundary=pending.indexOf('\n\n'))>=0){event(pending.slice(0,boundary));pending=pending.slice(boundary+2);}
  }
  pending+=decoder.decode();if(pending.trim())for(const block of pending.split(/\n\n+/))event(block);
  Object.assign(meta,{visible:visible.join(''),reasoningChars,firstVisibleMs,finish,usage,toolNames:[...tools.values()].map(x=>x.name||'unknown')});
  return null;
};
server=createServer(async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
  const id=calls.length+1,meta={id,label,t0:performance.now(),at:new Date().toISOString()};calls.push(meta);
  let raw='';for await(const chunk of req)raw+=chunk;
  let body;try{body=JSON.parse(raw);}catch{res.writeHead(400).end();return;}
  meta.model=body.model;meta.maxTokens=body.max_tokens??null;meta.reasoningEffort=body.reasoning_effort??null;meta.stream=!!body.stream;meta.messages=body.messages.length;meta.toolDefinitions=(body.tools??[]).length;
  meta.rawPath='raw/'+channel+'-'+label.replace(/[^a-z0-9-]+/gi,'-')+'-'+id+'.json';
  await writeFile(join(stage,meta.rawPath),JSON.stringify(body,null,2),{flag:'wx'}).catch(()=>{});
  try{
    const response=await fetch('http://127.0.0.1:8788/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+realKey,Accept:'text/event-stream'},body:raw,signal:AbortSignal.timeout(120000)});
    meta.status=response.status;meta.contentType=response.headers.get('content-type');res.writeHead(response.status,{'Content-Type':response.headers.get('content-type')??'application/json'});
    meta.res=res;const error=await sse(response,meta);delete meta.res;if(error)meta.error=error;res.end();
  }catch(error){meta.error=String(error?.message??error).slice(0,300);if(!res.headersSent)res.writeHead(502,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'research loopback forward failed'}}));}
  finally{meta.elapsedMs=Math.round(performance.now()-meta.t0);meta.visible??='';meta.reasoningChars??=0;meta.finish??=null;meta.usage??=null;meta.toolNames??=[];meta.firstVisibleMs??=null;}
});
server.listen(0,'127.0.0.1');await once(server,'listening');const proxy='http://127.0.0.1:'+server.address().port+'/v1';

const {WebSocket,WebSocketServer}=createRequire(join(upstream,'package.json'))('ws');
let peer;const sent=[];
let gateway;
if(channel==='qq'){
  gateway=new WebSocketServer({host:'127.0.0.1',port:0});
  gateway.on('connection',(socket,req)=>{assert.equal(req.headers.authorization,'Bearer SYNTHETIC_LANGUAGE_RESEARCH_TOKEN');peer=socket;socket.on('message',frame=>{const r=JSON.parse(String(frame));let data;
    if(r.action==='get_login_info')data={user_id:810,nickname:'合成研究助手'};else if(r.action==='get_status')data={online:true,good:true};else if(r.action==='send_private_msg'){sent.push(r);data={message_id:900+sent.length};}else data={};
    socket.send(JSON.stringify({echo:r.echo,status:'ok',retcode:0,data}));});});
  await once(gateway,'listening');
}

const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|SYSTEMDRIVE)$/iu.test(key)));
const data=join(stage,'data'),host=join(data,'host'),config=join(host,'config');let child,exited,url,cookie,session,connection;
const envStage={...env,HOME:stage,USERPROFILE:stage,APPDATA:stage,LOCALAPPDATA:stage,TEMP:stage,TMP:stage,TMPDIR:stage};
const deadline=(ms,message)=>delay(ms,null,{ref:false}).then(()=>{throw Error(message);});
const post=async(route,body)=>{const r=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie,Origin:url},body:JSON.stringify(body),signal:AbortSignal.timeout(120000)});const v=await r.json();if(r.status!==200)throw Error(route+' '+r.status+' '+JSON.stringify(v).slice(0,300));return v;};
const plugin=(name,body)=>post('/plugins/qx-life/'+name,{session,...body});
const wait=async(check,what,ms=150000)=>{const until=Date.now()+ms;while(Date.now()<until){const v=await check();if(v)return v;await delay(180);}throw Error('timeout waiting for '+what);};
let stderr='';
async function launch(){
  if(channel==='qq'&&existsSync(join(data,'qx-qq-settings.json'))){const saved=JSON.parse(await readFile(join(data,'qx-qq-settings.json'),'utf8'));saved.enabled=false;await writeFile(join(data,'qx-qq-settings.json'),JSON.stringify(saved,null,2));}
  const started=performance.now();child=spawn(process.execPath,[join(product,'native-runtime','start.mjs'),'--upstream',upstream,'--data',data],{env:{...envStage,QX_NATIVE_AUDIT:'0'},stdio:['pipe','pipe','pipe'],windowsHide:true});
  exited=once(child,'exit');void exited.catch(()=>{});let stdout='';
  child.stdout.setEncoding('utf8').on('data',text=>{stdout+=text;for(const line of stdout.split('\n'))if(line.startsWith('QX-NATIVE-READY ')){try{url=JSON.parse(line.slice(16)).url;}catch{}}});
  child.stderr.setEncoding('utf8').on('data',text=>{stderr=(stderr+text).slice(-3000);});
  try{await wait(()=>url,'native runtime ready',20000);}catch(e){throw Error(e.message+' '+stderr.slice(-800));}
  const response=await fetch(url+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:url},body:'{"password":""}',signal:AbortSignal.timeout(10000)});assert.equal(response.status,200);cookie=response.headers.get('set-cookie').split(';',1)[0];
  session=(await post('/api/session/current',{})).id;
  const {life}=await plugin('private',{action:'read'});
  await plugin('private',{action:'lifeSettings',settings:{revision:life.revision,enabled:false,autoMemory:false,recallPaused:false,modelId:alias,dailyAt:'23:59'}});
  if(channel==='qq'){
    const {models}=await plugin('qq',{action:'locate'});
    assert.ok(models.some(x=>x.id===alias));
    ({connection}=await plugin('qq',{action:'connect',connection:null,mode:'reply',url:'ws://127.0.0.1:'+gateway.address().port,account:'810',owner:'811',groups:[{id:'821',mode:'listen'}],accessToken:'SYNTHETIC_LANGUAGE_RESEARCH_TOKEN',fixed:true,transfer:true,recall:false,model:alias,modelVersion:models.find(x=>x.id===alias).version,calls:80,keepHistory:true}));
    await wait(async()=>(await plugin('qq',{action:'read',connection})).state==='ready','isolated OneBot ready',30000);
  }
  return {readyMs:Math.round(performance.now()-started),pid:child.pid};
}
async function close(){
  try{if(child&&child.exitCode===null){child.stdin.end('stop\n');try{await Promise.race([exited,deadline(12000,'native shutdown timeout')]);}finally{if(child.exitCode===null){child.kill();await exited;}}}}
  finally{gateway?.close();server.close();}
}
async function desktopTurn(text){
  const socket=new WebSocket(url.replace('http:','ws:')+'/ws/chat',{headers:{Cookie:cookie,Origin:url}});const chunks=[];let failure=null;
  try{await Promise.race([once(socket,'open'),deadline(8000,'desktop socket open timeout')]);
    const done=new Promise((resolve,reject)=>{socket.on('message',frame=>{const r=JSON.parse(String(frame));if(r.type==='chunk'&&typeof r.text==='string')chunks.push(r.text);if(r.type==='done')resolve();if(r.type==='error')reject(Error(String(r.message??r.error)));});});
    socket.send(JSON.stringify({text,session,expectedSession:session,persona:'qx',clientMessageId:'research_'+randomUUID().replaceAll('-','')}));
    await Promise.race([done,deadline(125000,'desktop reply timeout')]);
  }catch(e){failure=String(e.message??e);}finally{socket.terminate();}
  return {visible:chunks.join(''),failure};
}
async function qqTurn(text,turnId){
  const id=45000+turnId,beforeSent=sent.length;
  peer.send(JSON.stringify({post_type:'message',message_type:'private',sub_type:'friend',self_id:810,user_id:811,message_id:id,message:[{type:'text',data:{text}}]}));
  let row;
  try{row=await wait(async()=>{const r=await plugin('qq',{action:'read',connection,room:'private:811'});return r.room.rows.find(x=>x.id===String(id)&&['sent','observed','noted','draft','not_sent','generation_failed','actions_only','uncertain','failed'].includes(x.status));},'QQ turn terminal',125000);}
  catch(e){return {visible:'',failure:e.message,status:null};}
  const messages=sent.slice(beforeSent).filter(x=>x.params?.message?.some(part=>part.data?.text));
  return {visible:messages.map(x=>x.params.message.filter(part=>part.type==='text').map(part=>part.data.text).join('')).join('\n').trim(),failure:['generation_failed','failed','uncertain','not_sent'].includes(row.status)?'QQ status '+row.status:null,status:row.status};
}

let stopError=null,streak=0;
try{
  if(!existsSync(join(stage,'data','native-runtime.format'))){
    await mkdir(config,{recursive:true});await mkdir(join(host,'memory','personas'),{recursive:true});
    const defaults=JSON.parse(await readFile(join(upstream,'config.example.json'),'utf8'));
    const conf={...defaults,web:{...defaults.web,password:'',host:'127.0.0.1',port:0,lan_enabled:false,open_browser_on_start:false},diagnostics:{enabled:false},memory:{...defaults.memory,root:'memory',history_scope:'session',diary_enabled:true},providers:[{id:'wb-research',name:'本机WB研究回环',protocol:'openai-compatible',base_url:proxy,api_key:'isolated-research',timeout_seconds:120}],models:[{id:alias,type:'chat',name:'WB研究',model:'deepseek-v4.1-flash',provider:'wb-research',enabled:true,context_window:contextWindow,parameters:{reasoning_effort:'low'}}],model_bindings:{chat:alias},personas:{qx:{name:'千星',file:'memory/personas/qx.md',model:alias,permission:'ask'}},channels:{...defaults.channels,web:{persona:'qx',permission:'ask'}}};
    await writeFile(join(config,'config.json'),JSON.stringify(conf,null,2));await writeFile(join(host,'memory','personas','qx.md'),stimulus.persona+'\n');await writeFile(join(data,'native-runtime.format'),'QX_WHALELIFE_NATIVE_HOST_V1\n');await mkdir(join(stage,'raw'),{recursive:true});
    await writeFile(join(stage,'protocol.json'),JSON.stringify({productSHA:execFileSync('git',['-C',product,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),hostSHA:HOST_PIN,alias,upstreamModel:'deepseek-v4.1-flash',low:true,contextWindow,syntheticOnly:true,createdAt:new Date().toISOString()},null,2),{flag:'wx'});
  }
  assert.ok(existsSync(join(stage,'protocol.json')),'existing stage must be initialized by this runner');
  {
    const current=JSON.parse(await readFile(join(config,'config.json'),'utf8'));
    assert.equal(current.providers?.find(x=>x.id==='wb-research')?.api_key,'isolated-research','unexpected isolated provider configuration');
    current.providers.find(x=>x.id==='wb-research').base_url=proxy;
    await writeFile(join(config,'config.json'),JSON.stringify(current,null,2));
  }
  const existing=[];
  if(existsSync(join(stage,'progress.jsonl')))for(const line of (await readFile(join(stage,'progress.jsonl'),'utf8')).split('\n'))if(line.trim())existing.push(JSON.parse(line));
  const already=existing.reduce((n,row)=>n+row.requests.length,0);assert.ok(already<maxCalls,'stage already reached call cap');
  const ready=await launch();console.log(JSON.stringify({event:'ready',channel,stage,from,to,readyMs:ready.readyMs,already}));
  for(const turn of stimulus.turns.slice(from-1,to)){
    if(already+calls.length>=maxCalls){stopError='call cap reached before turn '+turn.id;break;}
    label=channel+'-t'+turn.id;const before=calls.length,started=Date.now();let outcome;
    if(channel==='desktop')outcome=await desktopTurn(turn.text);else outcome=await qqTurn(turn.text,turn.id);
    await delay(80);label='background';
    const fresh=calls.slice(before);
    const quiet=channel==='qq'&&['noted','actions_only'].includes(outcome.status);
    const failed=outcome.failure||(!outcome.visible&&!quiet)||fresh.length===0||fresh.some(x=>x.status!==200||x.error);
    const record={channel,turn:turn.id,scene:turn.scene,user:turn.text,reply:outcome.visible,status:outcome.status??null,at:new Date(started).toISOString(),elapsedMs:Date.now()-started,failure:outcome.failure??null,requests:fresh.map(({id,label,at,elapsedMs,firstVisibleMs,status,finish,usage,visible,reasoningChars,textCount,visibleChars,toolNames,model,maxTokens,reasoningEffort,stream,messages,toolDefinitions,rawPath,error})=>({id,label,at,elapsedMs,firstVisibleMs,status,finish,usage,visibleChars:Array.from(visible??'').length,reasoningChars,toolNames,model,maxTokens,reasoningEffort,messages,toolDefinitions,rawPath,error}))};
    await appendFile(join(stage,'progress.jsonl'),JSON.stringify(record)+'\n');console.log(JSON.stringify({event:'turn',turn:turn.id,scene:turn.scene,replyChars:Array.from(outcome.visible).length,requests:fresh.map(x=>({status:x.status,finish:x.finish,usage:x.usage,maxTokens:x.maxTokens,effort:x.reasoningEffort,ms:x.elapsedMs,firstVisibleMs:x.firstVisibleMs,tools:x.toolNames})),failure:outcome.failure}));
    if(failed){streak++;console.error('observed incomplete turn '+turn.id+': '+outcome.failure+' (streak '+streak+')');if(streak>=3){stopError='three consecutive incomplete turns ending at '+turn.id;break;}}else streak=0;
  }
}catch(error){stopError=error.stack??String(error);}finally{await close();}
if(stopError){console.error(stopError);process.exitCode=1;}
