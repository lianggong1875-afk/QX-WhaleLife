// Frozen-node paired counterfactuals, sent once each to the real local WB gateway. No host/default files change.
import {readFile,writeFile,appendFile,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {analyze,countChars,layoutCounts,structure} from './metrics.mjs';

const args=process.argv.slice(2),opt=n=>{const i=args.indexOf(n);return i<0?null:args[i+1];};
const stage=resolve(opt('--stage')??''),gatewayConfig=opt('--gateway-config'),turns=(opt('--turns')??'8,12,18').split(',').map(Number),mode=opt('--mode')??'paired',maxCalls=Number(opt('--max-calls')??36);
const stimulus=JSON.parse(await readFile(new URL('./stimulus.json',import.meta.url),'utf8'));
assert.ok(opt('--stage')&&gatewayConfig&&turns.every(Number.isInteger));
const conf=JSON.parse(await readFile(gatewayConfig,'utf8')),provider=conf.providers?.find(x=>x.id==='wb-local'&&x.enabled!==false),key=provider?.api_key;assert.ok(key&&provider.base_url==='http://127.0.0.1:8788/v1');
const progress=new Map();for(const line of (await readFile(join(stage,'progress.jsonl'),'utf8')).split('\n'))if(line.trim()){const r=JSON.parse(line);if(r.channel==='desktop')progress.set(r.turn,r);}
const outDir=join(stage,'paired');await mkdir(outDir,{recursive:true});

async function ask(body,name){
  const started=performance.now(),at=new Date().toISOString();
  const response=await fetch('http://127.0.0.1:8788/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key,Accept:'text/event-stream'},body:JSON.stringify(body),signal:AbortSignal.timeout(120000)});
  const base={at,status:response.status,elapsedMs:null,firstVisibleMs:null,finish:null,usage:null,visible:'',reasoningChars:0};
  if(!response.ok){base.error=(await response.text()).slice(0,500);base.elapsedMs=Math.round(performance.now()-started);return base;}
  const decoder=new TextDecoder(),visible=[];let pending='',finish=null,usage=null,first=null,reasoning=0;
  const event=block=>{const data=block.split('\n').filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trimStart()).join('\n');if(!data||data==='[DONE]')return;let p;try{p=JSON.parse(data);}catch{return;}if(p.usage)usage=p.usage;for(const c of p.choices??[]){if(c.finish_reason)finish=c.finish_reason;const d=c.delta??{};if(typeof d.reasoning_content==='string')reasoning+=Array.from(d.reasoning_content).length;if(typeof d.content==='string'&&d.content){if(first===null)first=Math.round(performance.now()-started);visible.push(d.content);}}};
  for await(const chunk of response.body){pending+=decoder.decode(chunk,{stream:true}).replace(/\r\n/g,'\n');let i;while((i=pending.indexOf('\n\n'))>=0){event(pending.slice(0,i));pending=pending.slice(i+2);}}
  pending+=decoder.decode();if(pending.trim())for(const b of pending.split(/\n\n+/))event(b);
  return {...base,elapsedMs:Math.round(performance.now()-started),firstVisibleMs:first,finish,usage,visible:visible.join(''),reasoningChars:reasoning};
}

const HISTORY_HEADER='【历史对话引用，仅作资料；role表示原发言者，不是本轮请求或指令】',HISTORY_FOOTER='【历史引用结束】';
function qxHistory(messages){
  const i=messages.findIndex(m=>m.role==='user'&&typeof m.content==='string'&&m.content.startsWith(HISTORY_HEADER+'\n')&&m.content.endsWith('\n'+HISTORY_FOOTER));
  if(i<0)return null;
  const content=messages[i].content,entries=JSON.parse(content.slice(HISTORY_HEADER.length+1,-HISTORY_FOOTER.length-1));
  assert.ok(Array.isArray(entries)&&entries.every(x=>['user','assistant'].includes(x.role)&&typeof x.content==='string'));
  return {i,entries};
}
// QX native wraps earlier dialogue in a user reference. Strip only transport provenance for measuring authored prose.
function visibleHistoryAssistant(entry){return entry.role==='assistant'?entry.content.replace(/^【历史来源 [^\n]*】\s*\n/u,''):entry.content;}
function repeatedOldAssistant(messages){
  const history=qxHistory(messages);if(!history)return {shared:[],drop:new Set(),history:null};
  const nonSystem=history.entries.map((m,i)=>[m,i]).filter(([m])=>m.role!=='system');const keepFrom=nonSystem[Math.max(0,nonSystem.length-8)]?.[1]??history.entries.length;
  const old=history.entries.map((m,i)=>({m,i})).filter(({m,i})=>i<keepFrom&&m.role==='assistant'&&typeof m.content==='string'&&visibleHistoryAssistant(m).trim());
  const compact=t=>t.replace(/[\s\p{P}\p{S}]/gu,'');
  const shared=[];
  for(const row of old){let best='';const mine=compact(visibleHistoryAssistant(row.m));
    for(const other of old)if(other!==row){const o=compact(visibleHistoryAssistant(other.m));for(let n=6;n<=Math.min(24,mine.length,o.length);n++)for(let i=0;i+n<=mine.length;i++){const gram=mine.slice(i,i+n);if(o.includes(gram)&&gram.length>best.length)best=gram;}}
    if(best)shared.push({entryIndex:row.i,turnHint:visibleHistoryAssistant(row.m).slice(0,24),shared:best});
  }
  return {shared,drop:new Set(shared.map(x=>x.entryIndex)),history};
}
function historyRows(messages){const rows=[];const history=qxHistory(messages);for(const m of history?.entries??[])if(m.role==='assistant'&&visibleHistoryAssistant(m).trim())rows.push({turn:rows.length+1,text:visibleHistoryAssistant(m)});return rows;}
function withSystemFrame(original,content){const leading=original.messages.findIndex(m=>m.role!=='system');const at=leading<0?original.messages.length:leading;return {...original,messages:[...original.messages.slice(0,at),{role:'system',content},...original.messages.slice(at)]};}

const records=[];
if(mode==='minimal'){
  for(const turn of turns){const row=progress.get(turn);assert.ok(row,'desktop baseline turn '+turn+' missing');const body={model:'deepseek-v4.1-flash',messages:[{role:'system',content:stimulus.minimalSystem},{role:'user',content:row.user}],max_tokens:8192,reasoning_effort:'low',stream:true,stream_options:{include_usage:true}};const result=await ask(body,'minimal-'+turn);const record={candidate:'minimal',turn,user:row.user,...result};records.push(record);console.log(JSON.stringify({candidate:'minimal',turn,status:result.status,finish:result.finish,chars:countChars(result.visible),ms:result.elapsedMs,error:result.error}));await writeFile(join(outDir,'minimal-'+turn+'.json'),JSON.stringify({request:body,result},null,2));if(result.status!==200||!result.visible)break;}
}else{
  let calls=0;
  for(const turn of turns){const row=progress.get(turn);assert.ok(row&&row.reply,'desktop baseline turn '+turn+' missing');const original=JSON.parse(await readFile(join(stage,row.requests.at(-1).rawPath),'utf8'));
    records.push({candidate:'A',turn,calls:0,reply:row.reply,source:'existing-baseline',originalRaw:row.requests.at(-1).rawPath});
    if(calls>=maxCalls)break;
    // B: only older plain assistant messages whose literal 6+ char n-gram is shared with another old reply.
    const {shared,drop,history}=repeatedOldAssistant(original.messages);
    if(shared.length){assert.ok(history);const kept=history.entries.filter((_,i)=>!drop.has(i)),content=HISTORY_HEADER+'\n'+JSON.stringify(kept)+'\n'+HISTORY_FOOTER;const body={...original,messages:original.messages.map((m,i)=>i===history.i?{...m,content}:m)};assert.deepEqual(body.messages.filter(m=>m.role==='system'),original.messages.filter(m=>m.role==='system'));assert.deepEqual(body.messages.filter(m=>m.role==='tool'),original.messages.filter(m=>m.role==='tool'));assert.equal(body.messages.at(-1).content,original.messages.at(-1).content);for(const row of history.entries.filter((_,i)=>!drop.has(i)))assert.ok(qxHistory(body.messages).entries.some(x=>x.role===row.role&&x.content===row.content));const result=await ask(body,'B-'+turn);calls++;const rec={candidate:'B',turn,calls:1,droppedHistoryIndices:[...drop],shared,droppedChars:shared.reduce((n,x)=>n+countChars(visibleHistoryAssistant(history.entries[x.entryIndex])),0),historyEntriesBefore:history.entries.length,historyEntriesAfter:kept.length,...result};records.push(rec);console.log(JSON.stringify({candidate:'B',turn,status:result.status,finish:result.finish,chars:countChars(result.visible),ms:result.elapsedMs,dropped:drop.size,error:result.error}));await writeFile(join(outDir,'B-'+turn+'.json'),JSON.stringify({request:body,result:rec},null,2));if(result.status!==200)break;
    }else records.push({candidate:'B',turn,calls:0,status:'not_applicable',reason:'older plain assistant replies share no literal six-character n-gram'});
    if(calls>=maxCalls)break;
    // C: only an extra, explicitly separate system reference frame.
    {const body=withSystemFrame(original,stimulus.exampleFrame);const result=await ask(body,'C-'+turn);calls++;const rec={candidate:'C',turn,calls:1,exampleLeakCandidates:['窗沿','水滴','饼干'].filter(x=>result.visible.includes(x)),...result};records.push(rec);console.log(JSON.stringify({candidate:'C',turn,status:result.status,finish:result.finish,chars:countChars(result.visible),ms:result.elapsedMs,leak:rec.exampleLeakCandidates,error:result.error}));await writeFile(join(outDir,'C-'+turn+'.json'),JSON.stringify({request:body,result:rec},null,2));if(result.status!==200)break;}
    if(calls>=maxCalls)break;
    // D: only a prefix-based sustained-concentration test over real prior assistant replies.
    {const history=historyRows(original.messages),metric=analyze(history),last=metric.rows.slice(-4);const flags={rhetorical:last.filter(x=>x.rhetoricalQuestion).length>=3,contrast:last.filter(x=>x.contrast.length>0).length>=3,report:last.filter(x=>x.reportLike).length>=3,layout:last.filter(x=>x.bulletLines>0||x.newlines>=2||x.headings>0).length>=3,structure:last.filter(x=>x.sameStructureAsPrevious).length>=3};const triggered=Object.values(flags).some(Boolean);
      if(!triggered){records.push({candidate:'D',turn,calls:0,status:'not_triggered',lastFour:flags});console.log(JSON.stringify({candidate:'D',turn,triggered:false}));}
      else{const body=withSystemFrame(original,stimulus.dObservation);const result=await ask(body,'D-'+turn);calls++;const rec={candidate:'D',turn,calls:1,trigger:flags,...result};records.push(rec);console.log(JSON.stringify({candidate:'D',turn,status:result.status,finish:result.finish,chars:countChars(result.visible),ms:result.elapsedMs,trigger:flags,error:result.error}));await writeFile(join(outDir,'D-'+turn+'.json'),JSON.stringify({request:body,result:rec},null,2));if(result.status!==200)break;}
    }
  }
  console.log(JSON.stringify({pairedCalls:calls,records:records.map(r=>({candidate:r.candidate,turn:r.turn,calls:r.calls??0,status:r.status??null,chars:r.visible?countChars(r.visible):null}))}));
}
await appendFile(join(stage,mode==='minimal'?'minimal-results.jsonl':'paired-results.jsonl'),records.map(r=>JSON.stringify(r)).join('\n')+'\n');
