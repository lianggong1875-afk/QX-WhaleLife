// No endpoint override or automatic retries. No profile paths or successful
// tool execution exist in the study. A caller can test wire handling with a
// local stub in memory without giving the lab any real billing credentials.
import {PROVIDER} from './native-frames.mjs';
import {cacheMetrics} from '../continuity/cache.mjs';
const ENDPOINT = PROVIDER.base_url+'/chat/completions';
const MAX_BYTES = 16_384;
export const COUNT={A:7,B:5,C:16,D:6,all:34};
export const TARIFF='2026-12-15';
const priceLimit=Object.freeze({'deepseek-flash':[2,8],'deepseek-v4-pro':[9,27]});
const need=(condition,reason)=>{ if(!condition) throw Error(reason); };

export function guard(request,stage='reply') {
  const diary=stage==='compress';
  const approved=['messages','model','thinking','temperature','stream','stream_options','max_tokens',
    ...(diary?['response_format']:['tools','tool_choice'])];
  need(request && Object.keys(request).every(k=>approved.includes(k)) &&
    Object.hasOwn(priceLimit,request.model) && request.max_tokens===(diary?512:192) &&
    request.temperature===0.6 && request.stream===true && request.stream_options?.include_usage===true &&
    request.thinking?.type==='disabled' && (!diary||request.response_format?.type==='json_object'), 'unsafe-options');
  need(Array.isArray(request.messages)&&request.messages.length>0&&request.messages.length<60&&
    request.messages.at(-1).role==='user'&&request.messages.every(m=>
      ['system','user','assistant'].includes(m.role)&&typeof m.content==='string'&&
      Object.keys(m).every(k=>['role','content'].includes(k))), 'nontext-request');
  need(!request.tools || (Array.isArray(request.tools)&&request.tools.length<=4&&request.tool_choice==='none'&&
    request.tools.every(t=>t.type==='function'&&['peek_garden','read_shelf','list_swatches','list_stamps'].includes(t.function?.name))),
    'unsupported-tool');
  const payload=JSON.stringify(request);
  need(Buffer.byteLength(payload)<=MAX_BYTES,'body-cap');
  return payload;
}

// Fixed bytes/attempt counts are enforceable. This deliberately conservative
// reservation is only a tariff check, never a promise about a provider invoice.
export function reservation(request) {
  const [input,output]=priceLimit[request.model];
  return (MAX_BYTES+4096)*input+request.max_tokens*output; // micro-CNY
}
export function validateStudy(rows,suite) {
  need(Object.hasOwn(COUNT,suite)&&rows.length===COUNT[suite],'wrong-number-of-attempts');
  const ids=new Set();
  for(const {arm,request,round,step} of rows) {
    const id=arm+':'+(round??step??'reply');
    need(/^(?:A[0-5]|B[1-5]|C[1-4]|D[1-6])$/.test(arm) && (suite==='all'||arm.startsWith(suite)) &&
      !ids.has(id) && (arm[0]!=='C'||[1,2,3,4].includes(round)) &&
      (!step||step==='compress'&&arm==='A1') &&
      (arm==='D6'?request.model==='deepseek-v4-pro':request.model==='deepseek-flash'), 'wrong-arm');
    ids.add(id);
    guard(request,step);
  }
  return rows.reduce((n,r)=>n+reservation(r.request),0);
}
export function paidPermission(offered,required,signature,key) {
  need(signature==='I_ACCEPT_DEEPSEEK_CHARGES' && typeof offered==='string' &&
    /^(?:[01](?:\.\d{1,6})?|2(?:\.0{1,6})?)$/u.test(offered)&&
    Math.round(Number(offered)*1_000_000)>=required, 'explicit-budget-required');
  need(typeof key==='string'&&/^[\x21-\x7e]{12,256}$/u.test(key),'credential-required');
}

export async function readStream(response,clock=()=>performance.now()) {
  need(response.ok&&response.body&&/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type')??''),'provider-response');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let text='',pending='',n=0,firstMs,finish,usage,done=false;
  const take=line=>{
    if (!line.startsWith('data:')) return;
    const s=line.slice(5).trim();
    if (!s) return;
    need(!done,'data-after-done');
    if(s==='[DONE]'){done=true;return;}
    const value=JSON.parse(s);
    need(value&&!value.error&&Array.isArray(value.choices)&&value.choices.length<=1,'stream-error');
    if(value.usage!=null)usage=value.usage;
    const choice=value.choices[0];
    if(!choice)return;
    need(!finish&&(!Object.hasOwn(choice,'index')||choice.index===0),'unexpected-choice');
    const delta=choice.delta;
    need(!delta?.tool_calls?.length&&!delta?.reasoning_content&&!delta?.function_call,'unexpected-tool-or-thinking');
    if(delta?.content!=null) {
      need(typeof delta.content==='string','invalid-text');
      if(delta.content)firstMs??=clock();
      text+=delta.content;
    }
    if(choice.finish_reason)finish=choice.finish_reason;
  };
  for await(const bytes of response.body) {
    n+=bytes.byteLength;
    need(n<=262144,'response-too-large');
    pending+=decoder.decode(bytes,{stream:true});
    const lines=pending.split('\n');pending=lines.pop();
    for(const line of lines)take(line.trim());
  }
  pending+=decoder.decode();if(pending.trim())take(pending.trim());
  need(done&&text.trim()&&text.length<=8192&&finish==='stop','incomplete-answer');
  return {usage,text,firstMs};
}

export async function paidTurn(request,step,key,transport=globalThis.fetch) {
  const body=guard(request,step);
  const startMs=performance.now(),at=Date.now();
  const response=await transport(ENDPOINT,{method:'POST',body,redirect:'error',credentials:'omit',
    signal:AbortSignal.timeout(45_000),headers:{'Content-Type':'application/json',Accept:'text/event-stream',Authorization:'Bearer '+key}});
  const {text,usage,firstMs}=await readStream(response);
  need(!text.includes(key),'secret-reflection');
  const metrics=cacheMetrics(usage,{provider:{...PROVIDER,model:request.model},at,
    startMs,firstMs,firstVisibleMs:firstMs,endMs:performance.now()});
  need(metrics.prompt_tokens>0 && metrics.prompt_tokens<=MAX_BYTES+4096 &&
    metrics.completion_tokens>0 && metrics.completion_tokens<=request.max_tokens &&
    metrics.cache_basis!=='inconsistent', 'unknown-or-inconsistent-usage');
  if(metrics.reported_cost) {
    const cost=metrics.reported_cost;
    need(cost.currency==='CNY' && (cost.total??((cost.input??0)+(cost.output??0)))<=reservation(request)/1e6,'unverified-charge');
  }
  return {text,metrics,at:new Date(at).toISOString()};
}
