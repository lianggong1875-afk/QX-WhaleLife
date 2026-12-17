/**
 * Offline, read-only adapters. An export is data, never an authorization.
 * Only a trusted host may choose scope/sourceId or attest a private life export.
 * "eligible" means attributable dialogue, NOT evidence, consent to send or quality.
 */
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

const worldHomePrefix='world-home-';
export const isWorldHomeSource=id=>typeof id==='string'&&/^world-home-[a-f0-9]{64}$/u.test(id);
const sources=new Set(['whalelife','dsh','world','diary','move']);
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const validKey=v=>typeof v==='string'&&/^[\p{L}\p{N}_][\p{L}\p{N}_.:@-]{0,191}$/u.test(v);
const key=v=>validKey(v)?v:null;
const web=/^web_[a-f0-9]{32}$/u;
const webMessage=/^web_[A-Za-z0-9_-]{4,40}$/u;
function requireKey(k){
  if(!validKey(k))throw Error('缺少可信来源或本地分区标识');
  return k;
}
function stamp(v){
  // No locale guesses or defaulting to the import time. Keep valid recorded offsets.
  if(typeof v==='number')return Number.isSafeInteger(v)&&v>=1e11&&v<=8640000000000000?v:null;
  if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/u.test(v)||
      !Number.isFinite(Date.parse(v)))return null;
  const d=v.slice(0,10);
  return new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d?v:null;
}
const alias=new Map(Object.entries({
  'system':'system','developer':'system','system/message':'system','developer/message':'system','request/header':'system',
  'tool/call':'tool-call','tool_call':'tool-call','tool_use':'tool-call','function_call':'tool-call',
  'tool/result':'tool-result','tool_result':'tool-result','function_result':'tool-result',
  'background':'background','event':'background','background_event':'background','assistant/attempt':'background',
  'wake':'background','platform':'system','auto_diary':'diary','model_echo':'summary',
  'plugin_context':'plugin','plugin_injection':'plugin','plugin':'plugin','injection':'plugin',
  'summary':'summary','compaction':'summary','compression':'summary','handoff':'summary','compressed':'summary',
  'task':'automation','automation':'automation','cron':'automation','scheduled':'automation','subagent':'automation',
  'engineering':'engineering','project':'engineering','engineering_report':'engineering','report':'engineering',
  'virtual':'virtual','virtual_activity':'virtual','world_activity':'virtual','activity':'virtual',
  'channel_receipt':'receipt','cross_app_receipt':'receipt','delivery_receipt':'receipt','receipt':'receipt',
  'diary':'diary','journal':'diary','webpage':'public','public':'public',
}));
// A provenance label comes only from transport fields. The body may itself
// mention a different channel or contain a transcript: never route on prose.
function provenance(row){
  const contexts=[row,row?.header,row?.identity,row?.origin,row?.routing,row?.context,
    row?.source,row?.source?.identity,row?.metadata,row?.meta,row?.metadata?.identity,row?.meta?.identity,
    row?.origin?.identity,row?.metadata?.origin,row?.meta?.origin,row?.routing?.identity];
  let delegated=false,group=false,qq=false,privateChat=false,foreign=false;
  for(const x of contexts){
    if(!record(x))continue;
    delegated||=Boolean(x.delegated||x.isDelegated||x.delegate||x.subagent||x.delegationDepth||x.parentAgentId||
      [x.origin,x.kind,x.type,x.branch,x.source,x.origin?.kind].some(k=>['subagent','delegated','delegation','delegate'].includes(k)));
    group||=Boolean(x.group_id!=null||x.groupId!=null||x.group!=null||x.isGroup||x.is_group||
      [x.chatType,x.conversationType,x.message_type,x.scope].includes('group'));
    const channel=x.channel??x.platform;
    qq||=typeof channel==='string'&&/^(?:qq|onebot)(?:$|[-_:])/iu.test(channel);
    privateChat||=[x.chatType,x.conversationType,x.message_type,x.scope].includes('private');
    foreign||=Boolean(x.channel!=null&&x.channel!=='web');
  }
  if(delegated)return 'delegated';
  if(qq&&group)return 'qq-group';
  if(qq&&privateChat)return 'qq-private';
  if(group||qq||foreign)return 'unknown';
  return null;
}
const nonLife=/^(?:task|isolated|automation|scheduled|cron|project|engineering|subagent|background|tool|public|guest|plugin|group|channel|report|virtual)$/iu;
function barrier(r,liveContact=false){
  if(!record(r))return 'pending';
  const channel=provenance(r);
  if(channel==='delegated')return 'automation';
  if(r.type==='tool')return Object.hasOwn(r,'result')?'tool-result':'tool-call';
  if(alias.has(r.type))return alias.get(r.type);
  if(r.role==='tool'||r.tool_call_id||r.toolCallId)return 'tool-result';
  if(r.tool_calls?.length||r.toolCalls?.length||r.function_call)return 'tool-call';
  if(r.role==='background'||r.role==='system'||r.role==='developer')return alias.get(r.role);
  if(r.wechatDelivery||r.delivery_id||r.deliveryId)return 'receipt';
  if(r.surfaceOp?.op==='replace'||r.is_summary===true||r.summary===true)return 'summary';
  for(const label of [r.kind,r.eventType,r.event_type,r.origin?.kind,r.origin,r.source?.kind,r.source,r.purpose,r.domain,r.branch]){
    if(alias.has(label))return alias.get(label);
    if(typeof label==='string'&&nonLife.test(label))return alias.get(label)??'foreign';
  }
  if(r.delegated||r.transient||r.context_scope||r.contextScope||r.automated||r.is_automation||r.subagent||r.delegationDepth||r.reviewOnlyTurn||r.inherited)return 'automation';
  if(r.plugin||r.pluginId||r.plugin_id||r.origin?.plugin&&r.origin.plugin!=='core'&&!liveContact)return 'plugin';
  if(r.shared_space||r.context_excluded||r.withdrawnAt!=null||r.revokedAt!=null||r.excluded===true||r.deleted||r.withdrawn||r.revoked||r.interrupted||r.failed||r.status!=null&&!['complete','completed','sent','delivered','saved','active'].includes(r.status))return 'pending';
  if(channel)return 'foreign';
  for(const x of [r,r.identity,r.source?.identity,r.metadata,r.meta,r.origin,r.context,r.routing,r.header,r.metadata?.identity,r.meta?.identity]){
    if(!record(x))continue;
    if(x.deleted||x.revoked||x.excluded||x.withdrawn||x.revokedAt!=null||x.withdrawnAt!=null||
        x.shared_space||x.context_excluded||x.group_id!=null||x.groupId!=null||x.group!=null||x.isGroup||x.is_group||x.sender||x.speakerId||
        x.channel&&x.channel!=='web'||x.conversationType&&x.conversationType!=='private'||
        x.chatType&&x.chatType!=='private'||x.message_type&&x.message_type!=='private'||
        x.scope&&!['private','life','personal'].includes(x.scope))return 'foreign';
  }
  if([r.meta,r.metadata].some(x=>record(x)&&(x.plugin||x.automated||x.context_scope||x.tool_call_id||
    [x.kind,x.source,x.type,x.purpose,x.branch].some(v=>alias.has(v)||typeof v==='string'&&nonLife.test(v)))))return 'pending';
  return null;
}
function inspectText(text){
  if(typeof text!=='string'||!text.trim()||!text.isWellFormed()||/[\x00-\x08\x0B\x0C\x0E-\x1F\x7f]/u.test(text))return 'pending';
  if(/(?:(?:api[_ -]?key|access[_ -]?token|session[_ -]?token|密码|验证码|password|cookie)\s*(?:[:：=]|是|为)\s*\S|\bBearer\s+\S|sk-(?:proj-|live-)?[A-Za-z0-9_-]{12,}|BEGIN [A-Z ]*PRIVATE KEY|\[\[img:)/iu.test(text))return 'private';
  // Conservative exclusions only. Never infer speaker, approval or truth from prose.
  if(/(?:^|\n)\s*(?:\x60{3}|diff --git |Traceback \(|工程报告|测试报告|构建日志|单元测试[:：]|git (?:push|commit|checkout) |npm (?:test|run) )/iu.test(text))return 'engineering';
  if(/(?:^|\n)\s*(?:【(?:插件|系统|历史|本轮用户补充|工具|虚拟活动|压缩摘要)|<\/?(?:tool_call|system|function|developer)\b)/iu.test(text))return 'plugin';
  return null;
}
const asRole=v=>v==='user'||v==='assistant'?v:null;
function textBlocks(v){
  if(!Array.isArray(v))return null;
  const visible=v.filter(b=>b?.type==='text');
  // Do not concatenate unrelated media, tool results or invented separators.
  return visible.length===1&&v.every(b=>['text','reasoning','thinking'].includes(b?.type))?visible[0].text:null;
}
function scopeContext(opts){
  const {scope,source,sourceId,session,ownerConfirmed,purpose}=opts;
  requireKey(scope);requireKey(sourceId);
  if(!sources.has(source))throw Error('未知导出格式');
  if(session!==undefined)requireKey(session);
  if(source!=='whalelife'&&ownerConfirmed!==true)throw Error('需要本人明确授权的导出资料');
  return {scope,source,sourceId,session,life:purpose==='life',technical:purpose==='engineering',
    actors:new Map(),delegated:new Set()};
}
function classify(input,n,part,ctx,parent=null){
  const {source,scope,sourceId}=ctx;
  const r=record(input)?input:{};
  let kind=parent?barrier(parent):null;
  // A host can mark an otherwise authentic message as an engineering
  // exchange. Only these top-level labels are supported: generic reports,
  // background work and context_scope tasks never take this path.
  const fields=['branch','purpose','domain'];
  const technical=['whalelife','dsh','world'].includes(source)&&fields.some(k=>r[k]==='engineering');
  if(technical){
    const rest={...r};
    for(const k of fields)if(rest[k]==='engineering')delete rest[k];
    kind??=barrier(rest);
  }else kind??=barrier(input);
  let session=key(r.session??r.sessionId??r.sourceSessionId??parent?.session??ctx.session)??sourceId;
  let rowId=key(r.recordId??r.id??parent?.id);
  let ts=stamp(r.ts??r.timestamp??r.occurredAt??r.observed_at??parent?.ts);
  let role=asRole(r.role),text=r.text??r.content;
  let turn=key(r.turnId??parent?.turnId);
  let channel=provenance(parent)??provenance(r);
  // Preserve hard expirations even when an authorized file is imported once.
  const msg=source==='dsh'?(r.type==='user/message'?r.data:r.data?.message):null;
  const expires=r.expiresAt??r.expires_at??msg?.expiresAt??msg?.expires_at??parent?.expiresAt;
  const expiresAt=expires==null?null:stamp(expires);
  if(expires!=null&&expiresAt===null)kind??='pending';
  const declared=[r.session,r.sessionId,r.sourceSessionId,parent?.session,msg?.session,msg?.sessionId];
  if(ctx.session&&session!==ctx.session||declared.some(v=>v!=null&&v!==session))kind='foreign';
  if(source==='whalelife'){
    if(r.type!=='message'||!web.test(r.session??'')||!rowId||rowId!==r.id||r.channel!=='web'||r.account!=='local'||
       r.persona_id!=='qx'||r.peer!=null&&r.peer!==r.session||r.origin?.channel!=='web'||
       r.origin?.plugin!=='core'||r.origin?.platform!=='控制台'||r.senderProfile||r.origin?.action&&
       r.origin.action!==(role==='user'?'接收消息':'生成回复'))kind??='pending';
    if(r.source!=null||r.kind!=null||r.tool_protocol_original!=null||r.external_message_id&&
       !(typeof r.external_message_id==='string'&&webMessage.test(r.external_message_id)))kind??='pending';
    text=r.text;
  }else if(source==='dsh'){
    const isUser=r.type==='user/message',isAssistant=r.type==='assistant/message';
    const m=isUser?r.data:r.data?.message;
    rowId=key(m?.id??r.id);ts=stamp(r.time);
    role=isUser?'user':isAssistant?'assistant':null;
    channel??=provenance(r.data)??provenance(m);
    if(provenance(r.header)==='delegated'||r.type==='request/header'&&channel==='delegated')
      ctx.delegated.add(session);
    if(ctx.delegated.has(session))channel='delegated';
    if(channel)kind??=channel==='delegated'?'automation':'foreign';
    if(!ctx.life&&!ctx.technical)kind??='engineering';
    if(r.source!=null||!isUser&&!isAssistant||r.surfaceOp!=='append'||!rowId||!Number.isSafeInteger(r.seq)||r.seq<0||
       r.data?.interrupted||m?.role&&role!==m.role)kind??='pending';
    if(isUser||isAssistant){
      if(isAssistant)kind??=barrier(r.data);
      kind??=barrier(m);
      if(isUser&&m?.source?.kind!=='user')kind??='plugin';
      if(isAssistant&&!ctx.actors.get(session))kind??='pending';
      if(Array.isArray(m?.content)&&m.content.some(x=>['tool_call','tool_use','tool-call','toolCall'].includes(x?.type)))kind='tool-call';
      text=textBlocks(m?.content);
    }
  }else if(source==='world'){
    if(!ctx.life&&!ctx.technical)kind??='engineering';
    if(r.source!=null||r.schemaVersion!==1||!key(r.recordId)||!key(r.sourceMessageId)||!key(r.sourceSessionId)||!key(r.worldId)||
       r.status!=='complete'||!turn||!Number.isSafeInteger(r.sourceSeq)||r.sourceSeq<0)kind??='pending';
    // World assistant rows often omit channel metadata. Require a permitted user in that exact turn.
    if(role==='assistant'&&ctx.actors.get(session)!==r.worldId+':'+turn)kind??='pending';
    ts=stamp(r.sentAt??r.occurredAt);
    text=r.content;
  }else if(source==='diary'){
    kind??='diary';
  }else{
    // Explicit owner export only. It is expression material, never a factual source.
    if(parent&&(parent.type!=null&&!['sample','dialogue','message'].includes(parent.type)||
       parent.kind!=null&&!['message','dialogue','sample','exchange','positive','negative'].includes(parent.kind)))kind??='pending';
    if(r.source!=null||parent?.source!=null||r.type!=null&&!['message','dialogue','sample'].includes(r.type)||r.kind!=null&&
       !['message','dialogue','sample','exchange','positive','negative'].includes(r.kind))kind??='pending';
    role=asRole(r.role)??({'千夏':'user','千星':'assistant'})[r.speaker]??null;
    if(!asRole(role))role=null;
    if(parent)turn??='entry:'+n;
    text=r.text??r.content??r.原话;
  }
  if(r.role!=null&&(!asRole(r.role)||role!==r.role))kind??='pending';
  kind??=inspectText(text);
  kind??=role??'pending';
  if(role==='user'&&(source==='dsh'||source==='world'))
    ctx.actors.set(session,kind==='user'?(source==='world'?r.worldId+':'+turn:true):false);
  const spoken=kind==='user'||kind==='assistant';
  // Engineering exports are explicitly opt-in, never eligible as examples
  // or ordinary handoff material. Reject reports/tool payloads above first.
  const quoteOnly=spoken&&(technical||ctx.technical&&['dsh','world'].includes(source));
  if(quoteOnly)kind='engineering-dialogue';
  const eligible=spoken&&!quoteOnly;
  channel??=spoken?({whalelife:'desktop',dsh:'dsh-private',world:'world-private',move:'sample'})[source]:'unknown';
  const ref={source,sourceId,rowId,line:n,part,channel};
  if(source==='world'&&spoken)ref.sourceMessageId=r.sourceMessageId;
  if(source==='whalelife'&&spoken&&role==='user'&&typeof r.external_message_id==='string'&&webMessage.test(r.external_message_id))
    ref.messageId=r.external_message_id;
  const id='line-'+hash([scope,source,sourceId,session,rowId??n,part]);
  return {id,ref,scope,source,sourceId,session,turn,kind,role:spoken?role:null,text:spoken?text:'',ts,eligible,
    ...(quoteOnly?{quoteOnly:true}:{}),...(expiresAt!=null?{expiresAt}:{})};
}
function unpack(row,source){
  if(source!=='move'||!record(row))return null;
  if(Array.isArray(row.messages)&&row.messages.length)return row.messages;
  const u=row.user??row.千夏,a=row.assistant??row.千星;
  if(typeof u==='string'&&typeof a==='string')return [{role:'user',text:u},{role:'assistant',text:a}];
  return null;
}
// The archive retains protocol records. The next private request, unlike the
// tool's in-flight reply, only needs the conversation. Identify DSH pairs
// before filtering the receipt that establishes their provenance.
export function lifeContextRows(rows,session,{verified,candidates}={}){
  if(!web.test(session))return rows;
  let turn,request,legacyReceipt,delegated=false,excluded;
  for(const row of rows){
    if(row?.session===session&&row.persona_id==='qx'&&row.type==='plugin_context'){
      excluded??=new Set();
      excluded.add(row);
      continue;
    }
    if(row?.session!==session||row.peer!==session||row.channel!=='web'||row.account!=='local'||
       row.persona_id!=='qx'||row.context_scope)continue;
    const handoff=row.type==='tool'&&row.name==='qx_dsh_handoff'&&row.origin?.plugin==='qx-life';
    const chat=row.type==='message'&&row.origin?.plugin==='core'&&row.origin.channel==='web';
    // A delivered greeting belongs in the visible conversation. It isn't a
    // human statement, a style sample or evidence for a new diary.
    const contact=row.qx_life_contact===true&&row.role==='assistant'&&
      row.origin?.plugin==='qx-life'&&row.origin.channel==='web';
    if(row.type==='message'&&barrier(row,contact)){
      excluded??=new Set();
      excluded.add(row);
      continue;
    }
    if(!handoff&&!chat)continue;
    const linked=row.qx_turn;
    if(linked!==turn){
      turn=linked;
      request=legacyReceipt=undefined;
      delegated=false;
    }
    if(handoff){
      excluded??=new Set();
      excluded.add(row);
      if(request)excluded.add(request);
      delegated=true;
      if(!linked)legacyReceipt=row;
    }else if(row.role==='user'){
      if(linked?row.id!==linked:String(row.external_message_id??'').startsWith('nudge_')||verified?.has(row))continue;
      if(candidates&&legacyReceipt&&row.external_message_id&&stamp(legacyReceipt.ts)){
        if(!candidates.has(legacyReceipt))candidates.set(legacyReceipt,[]);
        candidates.get(legacyReceipt).push(row);
      }
      request=row;
      delegated=false;
    }else if(row.role==='assistant'){
      if(delegated)excluded.add(row);
      request=legacyReceipt=undefined;
      delegated=false;
    }
  }
  return excluded?rows.filter(row=>!excluded.has(row)):rows;
}
const executionFiles=/^\d{17}_[a-f0-9]{32}\.jsonl$/u;
const executionMeta=/^\{"seq":\d+,"ts":"[^"]+","kind":"(?:start|context|tool_start|input_appended)","data":/u;
const appendKey=(id,ts)=>JSON.stringify([id,ts]);
const absentEvidence=error=>{
  if(!['ENOENT','EPERM','EACCES'].includes(error.code))throw error;
  return [];
};
async function executionAppends(path){
  const records=new Set();
  const lines=createInterface({input:createReadStream(path,{encoding:'utf8'}),crlfDelay:Infinity});
  let local=false,persona=false,handoff=false;
  for await(const line of lines){
    if(!executionMeta.test(line))continue;
    let row;
    try{row=JSON.parse(line);}catch{continue;}
    const {kind,data}=row;
    if(kind==='start')local=data?.kind==='conversation'&&data.origin?.plugin==='core'&&data.origin.channel==='web';
    if(kind==='context')persona=data?.persona==='qx'&&!data.context_scope;
    if(kind==='tool_start'&&data?.tool==='qx_dsh_handoff'&&data.origin?.plugin==='qx-life')handoff=true;
    if(kind==='input_appended'&&typeof data?.message_id==='string'&&typeof data.received_at==='string')
      records.add(appendKey(data.message_id,data.received_at));
  }
  return local&&persona&&handoff?[...records]:[];
}
// Older web turns did not persist a shared ID. Consult only the original host
// run active at the receipt time and cache its typed append IDs, not its prose.
export function createLifeContextRows(host){
  if(!host)return lifeContextRows;
  const root=join(host,'logs','executions'),sessions=new Map(),runs=new Map();
  const indexes=session=>{
    if(!sessions.has(session))sessions.set(session,(async()=>{
      const folder=join(root,session);
      if(!(await lstat(root)).isDirectory()||!(await lstat(folder)).isDirectory())return [];
      return (await readdir(folder,{withFileTypes:true})).filter(file=>file.isFile()&&executionFiles.test(file.name))
        .map(file=>file.name).sort();
    })().catch(absentEvidence));
    return sessions.get(session);
  };
  return async(rows,session)=>{
    const candidates=new Map(),direct=lifeContextRows(rows,session,{candidates});
    if(!candidates.size)return direct;
    const files=await indexes(session),verified=new Set();
    for(const [receipt,inputs] of candidates){
      const at=new Date(receipt.ts).toISOString().replace(/\D/gu,'');
      const name=files.findLast(file=>file.slice(0,17)<=at);
      if(!name)continue;
      const path=join(root,session,name);
      if(!runs.has(path))runs.set(path,executionAppends(path).catch(absentEvidence).then(ids=>new Set(ids)));
      const ids=await runs.get(path);
      for(const input of inputs)if(ids.has(appendKey(input.external_message_id,input.ts)))verified.add(input);
    }
    return verified.size?lifeContextRows(rows,session,{verified}):direct;
  };
}
export function extractDialogue(rows,options={}){
  if(!Array.isArray(rows))throw Error('对话必须为记录数组');
  const ctx=scopeContext(options);
  return rows.flatMap((r,i)=>{
    const group=unpack(r,ctx.source),line=r?.[originalLine]??i+1;
    return group?group.map((m,j)=>classify(m,line,j+1,ctx,r)):classify(r,line,0,ctx);
  });
}


/** Complete paragraphs only, preserving delimiters and UTF-16 offsets into the source.
 * A single oversized paragraph remains whole, flagged so callers can skip it.
 */
export function paragraphChunks(row,budget=800){
  if(!row?.eligible||!row.text)return [];
  if(!Number.isSafeInteger(budget)||budget<1)throw Error('无效段长');
  const out=[];
  let from=0,until=0,count=0;
  function emit(){
    if(until>from)out.push({text:row.text.slice(from,until),oversize:count>budget,
      ref:{...row.ref,start:from,end:until},id:row.id,ts:row.ts,role:row.role});
    from=until;count=0;
  }
  function append(end){
    const len=[...row.text.slice(until,end)].length;
    if(len+count>budget)emit();
    until=end;count+=len;
  }
  for(const hit of row.text.matchAll(/(?:\r?\n[ \t]*){2,}/gu))append(hit.index+hit[0].length);
  append(row.text.length);emit();
  return out;
}

function transaction(db,job){
  db.exec('SAVEPOINT qx_dialogue_tx');
  try{const res=job();db.exec('RELEASE qx_dialogue_tx');return res;}
  catch(err){db.exec('ROLLBACK TO qx_dialogue_tx; RELEASE qx_dialogue_tx');throw err;}
}

// Revocation metadata belongs to the same dialogue index as the existing
// private samples. Key by source/session/message, not line or export filename.
const projection=`CREATE TABLE IF NOT EXISTS qx_dialogue_batches(
  owner TEXT NOT NULL, sourceId TEXT NOT NULL, source TEXT NOT NULL, withdrawn INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(owner,sourceId)
) STRICT;
CREATE TABLE IF NOT EXISTS qx_dialogue_rows(
  seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, id TEXT NOT NULL,
  sourceId TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, eligible INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, happened INTEGER, fingerprint TEXT NOT NULL, entry TEXT NOT NULL,
  UNIQUE(owner,id), FOREIGN KEY(owner,sourceId) REFERENCES qx_dialogue_batches(owner,sourceId)
) STRICT;
CREATE TABLE IF NOT EXISTS qx_dialogue_hidden(
  owner TEXT NOT NULL, source TEXT NOT NULL, session TEXT NOT NULL, rowId TEXT NOT NULL, part INTEGER NOT NULL,
  PRIMARY KEY(owner,source,session,rowId,part)
) STRICT;
CREATE INDEX IF NOT EXISTS qx_speech_recent ON qx_dialogue_rows(owner,session,ordinal) WHERE eligible=1;
CREATE UNIQUE INDEX IF NOT EXISTS qx_speech_archive ON qx_dialogue_rows(owner,sourceId,session,ordinal);`;
// Shared by indexed exact lookups, selection, rebuild, and recent-history
// reads. No text or facts are written into the tombstone table.
export const dialogueVisibleSQL=` FROM qx_dialogue_rows r JOIN qx_dialogue_batches b
  ON b.owner=r.owner AND b.sourceId=r.sourceId WHERE r.owner=? AND b.withdrawn=0
  AND NOT EXISTS (SELECT 1 FROM qx_dialogue_hidden h WHERE h.owner=r.owner AND h.source=b.source
    AND h.session=r.session AND h.rowId=json_extract(r.entry,'$.ref.rowId') AND h.part=json_extract(r.entry,'$.ref.part')) `;
const visible=dialogueVisibleSQL+` AND r.kind<>'engineering-dialogue' AND (
  json_extract(r.entry,'$.expiresAt') IS NULL OR
  CASE json_type(r.entry,'$.expiresAt') WHEN 'integer' THEN json_extract(r.entry,'$.expiresAt')
    ELSE 1000*unixepoch(json_extract(r.entry,'$.expiresAt'),'subsec') END > 1000*unixepoch('subsec')) `;
const hideRows=`INSERT OR IGNORE INTO qx_dialogue_hidden
  SELECT r.owner,b.source,r.session,json_extract(r.entry,'$.ref.rowId'),json_extract(r.entry,'$.ref.part')
  FROM qx_dialogue_rows r JOIN qx_dialogue_batches b ON b.owner=r.owner AND b.sourceId=r.sourceId
  WHERE json_type(r.entry,'$.ref.rowId')='text' `;
function rowLimit(n=32){
  if(!Number.isSafeInteger(n)||n<1||n>1000)throw Error('无效的查询上限');
  return n;
}
export function openDialogue(db,scope){
  requireKey(scope);
  const fresh=!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='qx_dialogue_hidden'").get();
  transaction(db,()=>{
    db.exec(projection);
    if(fresh)db.exec(hideRows+' AND b.withdrawn=1');
  });
  const tombstone=db.prepare('SELECT 1 FROM qx_dialogue_hidden WHERE owner=? AND source=? AND session=? AND rowId=? AND part=?');
  const hideBatch=db.prepare(hideRows+' AND r.owner=? AND r.sourceId=?');
  const hideId=db.prepare(hideRows+" AND r.owner=? AND r.id=? AND b.withdrawn=0 AND (r.eligible=1 OR r.kind='engineering-dialogue')");
  const refresh=db.prepare('UPDATE qx_dialogue_rows SET entry=? WHERE owner=? AND id=?');
  const get=db.prepare('SELECT r.entry '+visible+' AND r.id=?');
  const add=db.prepare('INSERT OR IGNORE INTO qx_dialogue_batches(owner,sourceId,source) VALUES (?,?,?)');
  const batch=db.prepare('SELECT * FROM qx_dialogue_batches WHERE owner=? AND sourceId=?');
  const prev=db.prepare("SELECT fingerprint,ordinal,json_extract(entry,'$.ref.channel') AS channel,json_extract(entry,'$.ref.sourceMessageId') AS sourceMessageId FROM qx_dialogue_rows WHERE owner=? AND id=?");
  const tail=db.prepare('SELECT MAX(ordinal) AS end FROM qx_dialogue_rows WHERE owner=? AND sourceId=? AND session=?');
  const put=db.prepare('INSERT INTO qx_dialogue_rows(owner,id,sourceId,session,kind,eligible,ordinal,happened,fingerprint,entry) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const withdraw=db.prepare('UPDATE qx_dialogue_batches SET withdrawn=1 WHERE owner=? AND sourceId=? AND withdrawn=0');
  function denied(row){
    if(!row||row.scope!==scope||!key(row.sourceId)||!key(row.session)||!sources.has(row.source))return true;
    const origin=batch.get(scope,row.sourceId);
    if(origin?.withdrawn||origin&&origin.source!==row.source)return true;
    return Boolean(row.ref?.rowId&&tombstone.get(scope,row.source,row.session,row.ref.rowId,row.ref.part??0));
  }
  function ingest(rows,options={}){
    if(options.scope!==undefined&&options.scope!==scope)throw Error('不允许切换本地分区');
    const items=extractDialogue(rows,{...options,scope});
    const {source,sourceId}=options;
    return transaction(db,()=>{
      add.run(scope,sourceId,source);
      const b=batch.get(scope,sourceId);
      if(!b||b.source!==source||b.withdrawn)throw Error('来源已经撤销或被不同来源占用');
      const result={total:items.length,inserted:0,eligible:0,pending:0,quoteOnly:0,ids:[]};
      const known=new Map(),segments=new Map();
      for(const r of items){
        // Changes of moving-window offsets never change message authority.
        const digest=hash([r.kind,r.role,r.ts,r.turn,r.text,r.ref.messageId,...(r.expiresAt!=null?[r.expiresAt]:[])]);
        const old=known.get(r.id)??prev.get(scope,r.id);
        const original=old?.r?.ref??old;
        if(old&&(old.fingerprint!==digest||original.channel!=null&&original.sourceMessageId!=null&&
           original.sourceMessageId!==r.ref.sourceMessageId))throw Error('同一条原话出现冲突，请核对原档案后重建');
        if(known.has(r.id))continue;
        // A 0.11 row lacked the channel. Upgrade only after re-reading the
        // same message from the trusted input and checking its fingerprint.
        if(old&&old.channel==null)refresh.run(JSON.stringify(r),scope,r.id);
        const entry={r,fingerprint:digest,ordinal:old?.ordinal};
        known.set(r.id,entry);
        if(!segments.has(r.session))segments.set(r.session,[]);
        segments.get(r.session).push(entry);
        if(r.eligible&&!denied(r)){result.eligible++;result.ids.push(r.id);}
        if(r.quoteOnly&&!denied(r))result.quoteOnly++;
        if(r.kind==='pending')result.pending++;
      }
      // A broad owner refresh can contain older lines before an already
      // indexed live tail. Anchor order to stable IDs, not insertion time.
      // Missing chronology remains missing: ordinal is NOT a timestamp.
      for(const [session,segment] of segments){
        let position;
        const stride=65536;
        for(let i=0;i<segment.length;){
          let j=i;
          while(j<segment.length&&segment[j].ordinal==null)j++;
          const next=segment[j]?.ordinal;
          if(next!=null&&position!=null&&next<=position)throw Error('交流顺序与原索引冲突');
          const step=position!=null&&next!=null?Math.floor((next-position)/(j-i+1)):stride;
          if(step<1)throw Error('交流顺序需要重新核对');
          position??=next!=null?next-(j-i+1)*step:tail.get(scope,sourceId,session).end??0;
          for(let k=i;k<j;k++){
            const {r,fingerprint}=segment[k];
            position+=step;
            if(!Number.isSafeInteger(position))throw Error('交流顺序超限');
            const happened=typeof r.ts==='string'?Date.parse(r.ts):r.ts;
            put.run(scope,r.id,r.sourceId,r.session,r.kind,Number(r.eligible),position,happened,fingerprint,JSON.stringify(r));
            result.inserted++;
          }
          position=next;i=j+1;
        }
      }
      return result;
    });
  }
  function list({limit,kind,session,source,sourceId,eligible,query,imported,forSamples=false}={}){
    let where='',args=[scope];
    for(const [field,value] of [['r.kind',kind],['r.session',session],['b.source',source],['r.sourceId',sourceId]]){
      if(value!==undefined){where+=' AND '+field+'=?';args.push(requireKey(value));}
    }
    if(eligible===true)where+=' AND r.eligible=1';
    if(imported===true)where+=" AND b.source<>'whalelife'";
    if(forSamples){
      where+=" AND NOT (b.source='world' AND substr(r.sourceId,1,?)=?)";
      args.push(worldHomePrefix.length,worldHomePrefix);
    }
    if(query!==undefined){
      if(typeof query!=='string'||!query.trim()||query.length>180)throw Error('请输入简短的查询');
      where+=" AND instr(json_extract(r.entry,'$.text'),?)>0"; args.push(query);
    }
    const order=imported===true?'r.seq DESC':session!==undefined||sourceId!==undefined?'r.ordinal DESC,r.seq DESC':'COALESCE(r.happened,0) DESC,r.seq DESC';
    return db.prepare('SELECT r.entry'+visible+where+' ORDER BY '+order+' LIMIT ?')
      .all(...args,rowLimit(limit)).map(x=>JSON.parse(x.entry));
  }
  return {ingest,list,
    importedSources(){
      return db.prepare(`SELECT b.sourceId,b.source,COUNT(r.id) AS total,COALESCE(SUM(r.eligible),0) AS eligible
        FROM qx_dialogue_batches b LEFT JOIN qx_dialogue_rows r ON b.owner=r.owner AND b.sourceId=r.sourceId
        WHERE b.owner=? AND b.withdrawn=0 AND b.source<>'whalelife'
        GROUP BY b.sourceId,b.source ORDER BY b.rowid DESC`).all(scope).map(v=>({...v}));
    },
    recent:(options={})=>list({...options,source:options.source??'whalelife',eligible:true}).reverse(),
    byId(id){const x=get.get(scope,requireKey(id));return x?JSON.parse(x.entry):null;},
    search:(query,options={})=>list({...options,query,eligible:true}),
    denied,
    revoke(id){
      if(typeof id!=='string'||!/^line-[a-f0-9]{64}$/u.test(id))throw Error('需要一条可追溯原话的标识');
      return {id,changed:hideId.run(scope,id).changes===1};
    },
    retract(sourceId){
      requireKey(sourceId);
      return transaction(db,()=>{
        hideBatch.run(scope,sourceId);
        return {sourceId,withdrawn:withdraw.run(scope,sourceId).changes===1};
      });
    },
    rebuild(){
      // Rebuild both local indices from the retained attribution projections; never
      // update the original transcript or restore a withdrawn projection.
      return transaction(db,()=>{
        db.exec('REINDEX qx_speech_recent; REINDEX qx_speech_archive');
        return db.prepare('SELECT COUNT(*) AS eligible'+visible+' AND r.eligible=1').get(scope);
      });
    }};
}


/** Parse one owner-selected file only. No traversal, storage access, prompt rendering
 * or import side effects. Reject malformed input as a whole, never echo raw text.
 */
export function parseDialogueFile(name,text,source){
  if(typeof name!=='string'||typeof text!=='string'||!sources.has(source))
    throw Error('请选择明确的资料类型和 UTF-8 文件');
  const input=text.replace(/^\uFEFF/u,'');
  if(/\.(?:ndjson|jsonl)$/iu.test(name)){
    const rows=[];
    let n=0;
    for(const line of input.split(/\r?\n/u)){
      n++;
      if(!line.trim())continue;
      let row;
      try{row=JSON.parse(line);}catch{throw Error('第 '+n+' 行不是有效 JSON');}
      if(!record(row))throw Error('第 '+n+' 行需要是记录对象');
      Object.defineProperty(row,originalLine,{value:n});rows.push(row);
    }
    return rows;
  }
  if(/\.json$/iu.test(name)){
    let file;
    try{file=JSON.parse(input);}catch{throw Error('文件不是有效 JSON');}
    if(Array.isArray(file))return file;
    if(!record(file))throw Error('需要记录或记录数组');
    const fields={dsh:'events',world:'records',move:'samples',whalelife:'rows',diary:'entries'};
    const list=file[fields[source]];
    if(!Array.isArray(list))return [file];
    const denied=barrier(file)||barrier(file.header??{});
    if(denied){
      const channel=provenance(file);
      // Keep only the transport category; never promote rejected body data.
      return list.map(()=>channel==='delegated'?{type:'background',delegated:true}:
        channel==='qq-group'||channel==='qq-private'?{type:'background',channel:'qq',
          conversationType:channel==='qq-group'?'group':'private'}:{type:'background'});
    }
    if(source!=='dsh')return list;
    // A delegated/forked event must not be promoted by export wrappers.
    return list.map(e=>{
      const headerSession=file.header?.id;
      if(headerSession!=null&&[e?.session,e?.sessionId,e?.sourceSessionId].some(v=>v!=null&&v!==headerSession))
        throw Error('档案会话与消息来源冲突');
      return {...e,session:headerSession??e?.session,
        inherited:e?.inherited||e?.seq<(file.inheritedEventCount??0)};
    });
  }
  if(/\.(?:md|txt)$/iu.test(name)){
    if(source==='diary')return [{type:'diary',body:input}];
    if(source==='move'){
      // Deliberately narrow plain-text label convention. Unknown prose does
      // not inherit the previous speaker; multiline examples should use JSON.
      const rows=[];
      let n=0;
      for(const line of input.split(/\r?\n/u)){
        n++;
        if(!line.trim())continue;
        const m=/^(?:[-*] )?(千夏|千星|用户|user|assistant)[：:](.*)$/u.exec(line);
        const entry=m?{role:['千星','assistant'].includes(m[1])?'assistant':'user',text:m[2]}:{};
        Object.defineProperty(entry,originalLine,{value:n});rows.push(entry);
      }
      return rows;
    }
  }
  throw Error('请使用 JSON、JSONL 或已支持的标注文本格式');
}
const originalLine=Symbol('originalLine');

