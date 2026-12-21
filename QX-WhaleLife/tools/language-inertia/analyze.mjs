// Summarize private synthetic run evidence; writes aggregate JSON, never credentials.
import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {analyze,countChars} from './metrics.mjs';

const args=process.argv.slice(2),opt=n=>{const i=args.indexOf(n);return i<0?null:args[i+1];};
const stage=resolve(opt('--stage')??''),out=opt('--out')?resolve(opt('--out')):null;
if(!opt('--stage'))throw Error('usage: analyze.mjs --stage <private evidence dir> [--out report.json]');
const latest=new Map();
for(const line of (await readFile(join(stage,'progress.jsonl'),'utf8')).split('\n'))if(line.trim()){const row=JSON.parse(line);latest.set(row.channel+':'+row.turn,row);}
const byChannel={};
for(const row of [...latest.values()].sort((a,b)=>a.channel.localeCompare(b.channel)||a.turn-b.turn))(byChannel[row.channel]??=[]).push(row);
const median=values=>{if(!values.length)return null;const a=[...values].sort((x,y)=>x-y);return a[Math.floor(a.length/2)];};
const finish={},models={},efforts={},maxBudgets={};
const meta=[];
for(const row of [...latest.values()]){
  for(const request of row.requests){finish[request.finish??'none']=(finish[request.finish??'none']??0)+1;models[request.model??'none']=(models[request.model??'none']??0)+1;efforts[request.reasoningEffort??'default']=(efforts[request.reasoningEffort??'default']??0)+1;maxBudgets[request.maxTokens??'default']=(maxBudgets[request.maxTokens??'default']??0)+1;
    let raw=null,roles={},systemChars=0,assistantChars=0,userChars=0,toolChars=0;
    try{raw=JSON.parse(await readFile(join(stage,request.rawPath),'utf8'));for(const message of raw.messages??[]){const role=message.role??'unknown',size=countChars(typeof message.content==='string'?message.content:JSON.stringify(message.content??''));roles[role]=(roles[role]??0)+1;if(role==='system')systemChars+=size;else if(role==='assistant')assistantChars+=size;else if(role==='user')userChars+=size;else toolChars+=size;}}catch{}
    meta.push({channel:row.channel,turn:row.turn,id:request.id,status:request.status,finish:request.finish,model:request.model,maxTokens:request.maxTokens,effort:request.reasoningEffort,tools:request.toolDefinitions,mainToolCallNames:request.toolNames,roles,systemChars,assistantChars,userChars,toolChars,rawPath:request.rawPath});
  }
}
const reports={};
for(const [channel,rows] of Object.entries(byChannel)){
  const replies=rows.filter(r=>r.reply).map(r=>({turn:r.turn,text:r.reply,scene:r.scene,user:r.user}));const metrics=analyze(replies);
  const requests=rows.flatMap(r=>r.requests),usage=requests.reduce((sum,r)=>{const u=r.usage??{};for(const key of ['prompt_tokens','completion_tokens','total_tokens','reasoning_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens','credit'])sum[key]=(sum[key]??0)+(Number(u[key])||0);sum.reasoning_tokens+=(Number(u.completion_tokens_details?.reasoning_tokens)||0);u.reasoning_tokens=undefined;return sum;},{});
  reports[channel]={turns:rows.length,replies:replies.length,emptyReplies:rows.filter(r=>!r.reply).length,failures:rows.filter(r=>r.failure).length,requests:requests.length,usage,finishCounts:{},timing:{elapsedMsSum:requests.reduce((n,r)=>n+(r.elapsedMs??0),0),elapsedMsMedian:median(requests.map(r=>r.elapsedMs??0)),firstVisibleMsMedian:median(requests.map(r=>r.firstVisibleMs).filter(Number.isFinite)),completedWithVisible:requests.filter(r=>r.firstVisibleMs!==null&&r.firstVisibleMs!==undefined).length},metrics,turnsAudit:rows.map(r=>({turn:r.turn,scene:r.scene,chars:countChars(r.reply),tools:r.requests.flatMap(x=>x.toolNames??[]),requests:r.requests.length,status:r.status??null,failure:r.failure??null}))};
  for(const r of requests)reports[channel].finishCounts[r.finish??'none']=(reports[channel].finishCounts[r.finish??'none']??0)+1;
}
const report={version:1,stage,channels:reports,callFacts:{finish,models,efforts,maxBudgets},requests:meta};
if(out)await writeFile(out,JSON.stringify(report,null,2));console.log(JSON.stringify({channels:Object.fromEntries(Object.entries(reports).map(([k,v])=>[k,{turns:v.turns,replies:v.replies,requests:v.requests,usage:v.usage,finish:v.finishCounts,timing:v.timing,counts:v.metrics.counts,repeatedPhrases:v.metrics.repeatedPhrases.slice(0,8),passiveReturns:v.metrics.passiveReturnCandidates}])),callFacts:{finish,models,efforts,maxBudgets}},null,2));
