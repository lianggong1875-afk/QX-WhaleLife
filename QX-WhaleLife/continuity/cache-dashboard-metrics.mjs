/** 缓存看板的策略参数校验、上下文限额计算、单轮诊断与多周期聚合纯函数；不读写数据库或发起网络请求，依赖 cache.mjs。 */
// Pure metrics validation, sanitization, diagnosis, and rollup helpers for the cache dashboard.
import {publicCacheModel} from './cache.mjs';

const ZONE=8*3_600_000;
export const DAY=86_400_000, MAX_ROWS=16_384;
export const dayOf=ms=>Math.floor((ms+ZONE)/DAY)*DAY-ZONE;
export const count=x=>Number.isSafeInteger(x)&&x>=0?x:null;
export const positive=x=>count(x)>0;
export const numeric=x=>Number.isFinite(x)&&x>=0?x:null;
export const bool=x=>typeof x==='boolean'?x:null;
export const supportedCurrencies=new Set(Intl.supportedValuesOf('currency'));
export const activities=['desktop','qq-dm','qq-group','world','memory','compression','art','video','engineering'];
export const periods=['turn','session','today','7d','30d'];

const modes={
  balanced:[32768,320,2,80,24,2,'demand'],
  quality:[65536,720,4,90,12,4,'demand'],
  saving:[16384,150,1,70,48,1,'demand'],
};
const ranges={contextTokens:[1024,1_048_576],quoteChars:[0,2048],recallCount:[0,16],
  compressionPercent:[50,95],consolidationHours:[1,168],backgroundPerDay:[0,24]};
const keys=[...Object.keys(ranges),'tools'];
export const invalid=()=>{throw Error('缓存配置或筛选条件无效。');};

export function profile(input){
  if(!input||Object.getPrototypeOf(input)!==Object.prototype||count(input.revision)===null||
    ![...Object.keys(modes),'custom'].includes(input.mode)||
    Object.keys(input).some(k=>!['mode','revision',...keys].includes(k))) invalid();
  const {revision,mode}=input;
  if(mode!=='custom')return {revision,mode,...Object.fromEntries(keys.map((k,i)=>[k,modes[mode][i]]))};
  for(const [key,[lo,hi]] of Object.entries(ranges)){
    if(!Number.isSafeInteger(input[key])||input[key]<lo||input[key]>hi)invalid();
  }
  if(!['resident','demand'].includes(input.tools))invalid();
  return {revision,mode,...Object.fromEntries(keys.map(k=>[k,input[k]]))};
}

/** Limits apply to *optional new material*, never permissions, system rules,
 * immutable source history, or the actual provider/model window. Compression
 * is a threshold hint for a scheduler, not permission to send a paid request. */
export function cacheLimits(policy,{requestBudget,usedTokens}={}){
  const p=profile(policy);
  const cap=requestBudget===undefined?p.contextTokens:Math.min(p.contextTokens,count(requestBudget)??0);
  const used=count(usedTokens),left=Math.max(0,cap-(used??0));
  return {...p,contextTokens:cap,remainingTokens:used===null?null:left,
    quoteChars:Math.min(p.quoteChars,Math.floor(left/2)),recallCount:left<64?0:p.recallCount,
    compressionDue:cap&&used!==null?used*100>=p.compressionPercent*cap:null};
}

// A second allowlist at the storage boundary. Neither a vendor with extra
// usage fields nor a debug build attaching the whole request may persist it.
export function cleanMetrics(m){
  const prompt=count(m.prompt_tokens),completion=count(m.completion_tokens),reasoning=count(m.reasoning_tokens);
  const hit=count(m.prompt_cache_hit_tokens),miss=count(m.prompt_cache_miss_tokens);
  const valid=prompt!==null&&hit!==null&&miss!==null&&hit===prompt-miss&&
    ['reported','derived-hit','derived-miss'].includes(m.cache_basis);
  const part=v=>numeric(v?.min)!==null&&numeric(v?.max)!==null&&v.min<=v.max?{min:v.min,max:v.max}:null;
  const c=m.reported_cost,r=m.reference_cost;
  const input=numeric(c?.input),output=numeric(c?.output),total=numeric(c?.total);
  const consistent=input===null||output===null||total===null||Math.abs(input+output-total)<=1e-10*Math.max(1,total);
  const reported=c?.basis==='provider-reported'&&supportedCurrencies.has(c.currency)&&consistent&&
    [input,output,total].some(x=>x!==null)?{basis:'provider-reported',currency:c.currency,input,output,total}:null;
  const reference=r?.basis==='published-estimate'&&r.currency==='CNY'&&r.price_date==='2026-12-15'&&
    ['peak_or_holiday','off_peak'].includes(r.period)?
    {basis:r.basis,currency:'CNY',price_date:r.price_date,period:r.period,
      input:part(r.input),output:part(r.output),total:part(r.total),saved:valid?part(r.saved):null}:null;
  return {prompt_tokens:prompt,completion_tokens:completion,prompt_cache_hit_tokens:valid?hit:null,
    prompt_cache_miss_tokens:valid?miss:null,reasoning_tokens:completion!==null&&reasoning>completion?null:reasoning,
    cache_hit_ratio:prompt&&valid?hit/prompt:null,cache_basis:valid?m.cache_basis:
      m.cache_basis==='inconsistent'||hit!==null||miss!==null?'inconsistent':'unavailable',
    ttft_ms:numeric(m.ttft_ms),first_visible_ms:numeric(m.first_visible_ms),total_ms:numeric(m.total_ms),
    generated_tokens_per_second:numeric(m.generated_tokens_per_second),effective_tokens_per_second:numeric(m.effective_tokens_per_second),
    reported_cost:reported,reference_cost:reference};
}

const contextBuckets=["system","pluginReference","history","longTermMemory","summary","input",
  "toolMessages","toolDefinitions","hostTime","unattributed"];
export function cleanContext(raw){
  if(raw?.version!==1||!raw.tokens||typeof raw.tokens!=="object")return null;
  const scores=Object.fromEntries(contextBuckets.map(k=>[k,count(raw.tokens[k])]));
  if(Object.values(scores).some(v=>v===null||v>32_000_000))return null;
  const values={images:count(raw.images),messageCount:count(raw.messageCount),toolCount:count(raw.toolCount)};
  if(Object.values(values).some(v=>v===null||v>1_000_000))return null;
  return {version:1,tokens:scores,...values};
}

export function cleanWire(w){
  const n=count(w?.attempts);
  // Multiple POSTs inside one binding cannot safely be treated as many billed
  // completions. Only the final usage object is known, not its retry identity.
  const wire=n===1?w:null;
  const kind=['same','append','truncate','replace'].includes(wire?.change_kind)?wire.change_kind:null;
  return {wire_attempts:n,message_count:count(wire?.messageCount),tool_count:count(wire?.toolCount),
    serializedBytes:count(wire?.serializedBytes),qx_tail_affected:bool(wire?.qx_tail_affected),
    prefix_bytes:count(wire?.prefix_bytes),common_prefix_bytes:count(wire?.common_prefix_bytes),
    local_token_estimate:wire?.images===0?count(wire.local_token_estimate):null,
    first_changed_message:kind&&kind!=='same'&&positive(wire.first_changed_message)?wire.first_changed_message:null,
    change_kind:kind,tools_changed:bool(wire?.tools_changed)};
}

export function readMetrics(raw){
  // Revalidate on read too: a restored older database or a hand-edited row
  // cannot introduce arbitrary fields in the API.
  return {...cleanMetrics(raw),...cleanWire({attempts:raw.wire_attempts,
    messageCount:raw.message_count,toolCount:raw.tool_count,prefix_bytes:raw.prefix_bytes,
    serializedBytes:raw.serializedBytes,qx_tail_affected:raw.qx_tail_affected,
    common_prefix_bytes:raw.common_prefix_bytes,images:0,local_token_estimate:raw.local_token_estimate,
    first_changed_message:raw.first_changed_message,change_kind:raw.change_kind,tools_changed:raw.tools_changed}),
    ok:raw.ok===true,optimized:bool(raw.optimized),compression:bool(raw.compression),
    request_budget:count(raw.request_budget),model_changed:bool(raw.model_changed),
    plugins_changed:bool(raw.plugins_changed),optimization_changed:bool(raw.optimization_changed),
    ratio_drop:bool(raw.ratio_drop)};
}

export function diagnosis(row){
  const d=[];
  if(!row.ok)d.push('调用未完成，不能据此推断免费。');
  if(row.wire_attempts>1)d.push('同一调用内存在多次提交，只记录最终返回的用量。');
  if(row.cache_basis==='inconsistent')d.push('接口用量字段冲突，未计入命中率。');
  if(row.ratio_drop)d.push('较同会话上一次下降至少 20 个百分点。');
  if(row.model_changed)d.push('模型或供应商配置切换。');
  if(row.optimization_changed)d.push('优化开关发生变化。');
  if(row.compression)d.push('宿主记录到交接压缩变化。');
  if(row.plugins_changed)d.push('启用插件集合发生变化，无法仅凭时间关联归因到插件。');
  if(row.tools_changed)d.push('工具定义或顺序改变。');
  if(row.qx_tail_affected)d.push('首处差异涉及已核对的 qx-life 动态参考区，未证明它导致命中变化。');
  if(row.first_changed_message){
    const cause={append:'追加',replace:'内容或结构改变',truncate:'截断'}[row.change_kind];
    d.push('第 '+row.first_changed_message+' 条消息起'+cause+'。');
  }
  if(row.ratio_drop&&!row.model_changed&&!row.optimization_changed&&!row.plugins_changed&&!row.compression&&
      row.tools_changed===false&&['same','append'].includes(row.change_kind)){
    d.push('本地前缀未见改写；可能与服务端构建、调度或清退有关，无法证实。');
  }
  return d;
}

const sum=xs=>xs.length?numeric(xs.reduce((a,b)=>a+b,0)):null;
const known=(rows,k)=>rows.map(x=>x[k]).filter(x=>numeric(x)!==null);
export const all=(rows,k)=>rows.length&&rows.every(x=>numeric(x[k])!==null)?sum(known(rows,k)):null;
export const group=(rows,key)=>{
  const groups=new Map();
  for(const row of rows){
    const k=key(row);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(row);
  }
  return [...groups];
};

export function rollup(rows){
  const s={requests:rows.length,failures:rows.filter(x=>!x.ok).length,coverage:{},
    model:rows[0]?.model??null,context_tokens:rows[0]?.prompt_tokens??null,turn_ms:rows[0]?.turn_ms??null};
  for(const k of ['prompt_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens','completion_tokens','reasoning_tokens',
    'local_token_estimate','ttft_ms','generated_tokens_per_second','total_ms','first_visible_ms',
    'serializedBytes','common_prefix_bytes']){
    const values=known(rows,k);
    const total=sum(values);
    s.coverage[k]=values.length;
    s[k]=total!==null&&(k.endsWith('_ms')||k.endsWith('_per_second'))?total/values.length:total;
  }
  const covered=rows.filter(x=>x.prompt_cache_hit_tokens!==null);
  s.cache_requests=covered.length;
  s.cache_input_tokens=all(covered,'prompt_tokens');
  s.cache_hit_ratio=s.cache_input_tokens?s.prompt_cache_hit_tokens/s.cache_input_tokens:null;
  s.cache_derived=covered.filter(x=>x.cache_basis!=='reported').length;
  const charged=rows.map(x=>x.reported_cost).filter(Boolean);
  s.reported_cost=group(charged,x=>x.currency).map(([currency,items])=>({currency,requests:items.length,
    input:all(items,'input'),output:all(items,'output'),total:all(items,'total')}));
  const estimates=rows.map(x=>x.reference_cost).filter(Boolean);
  s.reference_cost=null;
  if(estimates.length){
    const ref={currency:'CNY',basis:'published-estimate',requests:estimates.length};
    for(const k of ['input','output','total','saved']){
      const amounts=estimates.map(x=>x[k]);
      ref[k]=amounts.every(Boolean)?{min:all(amounts,'min'),max:all(amounts,'max')}:null;
    }
    s.reference_cost=ref;
  }
  s.cache_savings=s.reference_cost?.saved?{...s.reference_cost.saved,currency:'CNY',basis:'published-estimate'}:null;
  return s;
}

export const preset=()=>profile({revision:0,mode:'balanced'});
export const modelLabel=name=>publicCacheModel({model:name,base_url:'https://api.deepseek.com'});
export const requestModel=(alias,raw)=>modelLabel(raw?.publicModel)??(alias==null?null:'模型 '+alias);
export function parseRow(json){
  try{
    const r=JSON.parse(json);
    return typeof r?.ok==='boolean'?r:null;
  }catch{return null;}
}
