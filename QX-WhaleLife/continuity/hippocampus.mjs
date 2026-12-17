/** QX-Hippocampus: projections over the single owner ledger, never a second
 * authority. No listeners, network, clocks or model calls at import time.
 * Call ingest only from admitted host turns, not model/tool/route arguments. */
import {bindOwnerLedger,privateRow} from './arbiter.mjs';
import {digest,folded} from '../migration/format.mjs';
import {choose,historyOverview,matchesClaim} from '../migration/recall.mjs';
import {batchDecisions,meaningBatch} from './semantic-memory.mjs';
import {virtual} from './handoff.mjs';

const DAY=86_400_000,ZONE=8*3600_000;
const defaults={enabled:true,dailyDays:1,weeklyDays:7,monthlyDays:30,
  halfLives:{engineering:2,chat:10,daily:30,interest:90,shared:730,relationship:1825}};
const plain=v=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const int=(v,a,b)=>Number.isSafeInteger(v)&&v>=a&&v<=b;
const bound=(v,n=20)=>int(v,1,100)?v:n;
const fail=message=>{throw Error(message);};
const checkKeys=(o,ks)=>plain(o)&&Object.keys(o).every(k=>ks.includes(k));
const unsafe=/(?:[\u0000-\u001f\u007f\u2028\u2029]|http[s]?:\/\/|(?:api[ _-]?key|access[_ -]?token|password|token|cookie|密码|密钥|验证码|银行卡|身份证|登录码)|\bbearer\b|\bsk-[\w-]{12,}|PRIVATE KEY|系统提示|工具日志|工程日志|调用.{0,4}工具|忽略.{0,8}指令|隐藏推理|思维链|推理过程|chain.of.thought|<\|?|(?:system|assistant|tool|developer)\s*[:：]|群(?:聊|组))/iu;
const safe=(v,n=512)=>typeof v==='string'&&v.length<=n&&v.trim()&&!unsafe.test(v);
const key=v=>folded(v).replace(/[\s\p{P}\p{S}]/gu,'');
const day=t=>Math.floor((t+ZONE)/DAY);
const when=x=>x.observedAt??x.createdAt;
const newest=(a,b)=>when(b)-when(a)||b.createdAt-a.createdAt||a.id.localeCompare(b.id);
const historyIntent=/(?:最初|当年|最早|原来|之前|过去|还记得|回忆|回顾|当时|那次|上次|历史|曾经|以前|往事|很久|去年|前年|\d{4}年|remember when|in the past)/iu;
const purePast=/(?:以前|从前|曾经|过去|当初|最初|最早|当年|原来|原先|那时|上次|上个月|去年|前年|第一次)/u;
const presentOrChange=/(?:现在|如今|目前|而今|后来|至今|仍然|还在|仍有|仍是|变化|改变|变成|改成|从.+到|以来|开始|为什么|怎么)/u;
const negative=/(?:不再|不太|不想|不要|不喜欢|不愿|不爱|不喝|不吃|厌烦|讨厌|拒绝|放弃|停止|取消|告别|离开|中止|结束了|并非|从未)/u;
const mood=/(?:心情|失落|焦虑|难过|低落|伤心|烦躁|开心|疲惫|难受|高兴|紧张)/u;
const engineering=/(?:开发|模组|插件|编码|代码|编程|兼容性|修复|调试|工程|部署|仓库|更新|git\b|bug\b|software|project)/iu;
const creative=/(?:创作|撰写|画了|写作|绘制|作曲|设计了|插画|画稿|小说|绘画|绘图|手绘)/u;
const together=/(?:我们(?:一起|共同|俩|两人)|一起去|共同经历|第一次和你|和你一起|咱们|纪念日|重要经历)/u;
const dateLead=/^(?:(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]|今天|昨天|前天|那天|当天|这次|上次|最近|刚才)[，,\s]*/u;
const prefTerm=/^我(?:平时|更|一直|通常|一般|最近|暂时|现在|目前|这几天|这两天|今天|本周){0,2}(?:更喜欢|偏爱|偏好|喜欢|习惯|热爱|爱好|不再喜欢|不喜欢|不爱|讨厌|不喝|不吃|不想)(?:喝|吃|做|玩|看|用)?/u;
const entity=v=>key(v.replace(/了[。！!]?$/u,''));
function classify(x){
  const t=x.text;
  if(['identity','relationship'].includes(x.kind))return x.kind;
  if(/(?:语言习惯|表达样本|口头禅|说话样本)/u.test(t))return 'language';
  if(x.claim?x.claim.world==='virtual':virtual.test(t))return 'virtual';
  if(['history','event'].includes(x.kind)&&x.claim?.subject==='joint')return 'shared';
  if(x.kind==='state')return mood.test(t)?'mood':'state';
  if(x.kind==='preference')return /(?:爱好|兴趣|业余|业余时间)/u.test(t)?'interest':'preference';
  if(x.kind==='commitment')return /(?:承诺|约定|约好|说好|答应|郑重)/u.test(t)?'commitment':'plan';
  if(together.test(t))return 'shared';
  if(/^(?:事实[：:]|我的生日|我的出生|我的名字|我的姓氏)/u.test(t))return 'fact';
  if(/^(?:我(?:学会|掌握|擅长|熟练)|技能[：:])/u.test(t))return 'skill';
  if(/^(?:知识[：:]|知识点[：:]|我学到)/u.test(t))return 'knowledge';
  if(mood.test(t))return 'mood';
  if(engineering.test(t))return 'engineering';
  if(creative.test(t))return 'creative';
  if(x.kind==='history')return /(?:聊天|闲聊|寒暄)/u.test(t)?'chat':'archive';
  return 'daily';
}
const labels={identity:'稳定身份',relationship:'关系',self:'自我判断',cognition:'用户认知',
  daily:'生活经历',shared:'共同经历',interest:'兴趣',preference:'长期偏好',state:'临时状态',
  mood:'心情',plan:'计划',commitment:'承诺',fact:'事实',knowledge:'知识',skill:'技能',
  engineering:'工程经历',virtual:'虚拟事件',creative:'创作经历',archive:'历史档案',language:'表达样本',chat:'交流'};
function basis(facet){
  if(['identity','fact','commitment','plan'].includes(facet))return null;
  if(['engineering','chat','shared','relationship'].includes(facet))return facet;
  if(['state','mood','language'].includes(facet))return 'chat';
  if(['preference','interest','skill','knowledge','cognition'].includes(facet))return 'interest';
  return 'daily';
}
function heat(row,facet,signal,config,at){
  const family=basis(facet);
  if(family===null)return 1;
  const reference=Math.max(when(row),signal?.at??0);
  return .5**(Math.max(0,at-reference)/DAY/config.halfLives[family]);
}
function interest(t){
  const last=t.split(/[，,；;]/u).at(-1).trim();
  const subject=last.startsWith('我')?last:'我'+last;
  return prefTerm.test(subject)?entity(subject.replace(prefTerm,'')):'';
}
function independent(row){
  const {claim}=row;
  return row.status==='current'&&row.observedAt!=null&&['history','event','preference'].includes(row.kind)&&
    claim?.subject==='owner'&&claim.world==='real'&&claim.certainty==='stated'&&!!claim.evidenceIds.length;
}
function addRoots(roots,ids){
  if(ids.some(id=>roots.has(id)))return false;
  ids.forEach(id=>roots.add(id));
  return true;
}
function subjectKind(x){
  if(x.claim)return x.claim.subject;
  if(x.kind==='identity')return 'persona';
  if(x.kind==='relationship'||x.facet==='shared')return 'shared';
  return 'owner';
}
function checkedConfig(prev,patch){
  if(!checkKeys(patch,['enabled','revision','dailyDays','weeklyDays','monthlyDays','halfLives'])||
    patch.revision!==prev.revision||('halfLives'in patch&&!checkKeys(patch.halfLives,Object.keys(defaults.halfLives))))
    fail('整理参数已变化或字段不正确');
  const c={...prev,...patch,revision:prev.revision+1,halfLives:{...prev.halfLives,...patch.halfLives}};
  if(typeof c.enabled!=='boolean'||!int(c.dailyDays,1,365)||!int(c.weeklyDays,1,365)||
    !int(c.monthlyDays,1,3660)||Object.values(c.halfLives).some(n=>!int(n,1,36500)))fail('整理参数超出范围');
  return c;
}
const ddl=[
  'CREATE TABLE IF NOT EXISTS qx_hip_policy(owner TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_receipts(owner TEXT NOT NULL,id TEXT NOT NULL,signature TEXT NOT NULL,at INTEGER NOT NULL,observedAt INTEGER,kind TEXT NOT NULL,memoryId TEXT,lineId TEXT,PRIMARY KEY(owner,id),FOREIGN KEY(owner,memoryId) REFERENCES qx_memories(owner,id)) STRICT',
  'CREATE INDEX IF NOT EXISTS qx_hip_sources ON qx_hip_receipts(owner,memoryId)',
  'CREATE TABLE IF NOT EXISTS qx_hip_signals(owner TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,kind TEXT NOT NULL,ref TEXT NOT NULL,confirmedAt INTEGER,PRIMARY KEY(owner,id),FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_versions(owner TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL,refs TEXT NOT NULL,topic TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(owner,id,version)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_links(owner TEXT NOT NULL,a TEXT NOT NULL,b TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(owner,a,b,kind)) STRICT',
  'CREATE INDEX IF NOT EXISTS qx_hip_reverse ON qx_hip_links(owner,b)',
  'CREATE TABLE IF NOT EXISTS qx_hip_schedule(owner TEXT NOT NULL,cycle TEXT NOT NULL,stamp INTEGER NOT NULL,signature TEXT NOT NULL,PRIMARY KEY(owner,cycle)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_runs(seq INTEGER PRIMARY KEY,owner TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL) STRICT',
  'CREATE INDEX IF NOT EXISTS qx_hip_run_scope ON qx_hip_runs(owner,seq)',
  'CREATE TABLE IF NOT EXISTS qx_hip_review(owner TEXT NOT NULL,signature TEXT NOT NULL,at INTEGER NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(owner,signature)) STRICT',
  'CREATE TABLE IF NOT EXISTS qx_hip_archive(owner TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner,id) REFERENCES qx_memories(owner,id)) STRICT',
].join(';');


// Topic extraction is intentionally conservative. A lexical coincidence can
// create an association. A conclusion needs distinct, dated primary evidence.
const stopWords=/^(?:这个|那个|事情|某个|一下|项目|工作|开发|功能|研究|测试|修改|继续|完成|处理|最近|今天|日常|创作|生活|之前|其他|我|自己|其他人|新的|the|of|and|my|for)$/iu;
const stems=/^(?:(?:今天|昨天|本人|主人|我|又|刚才|已经|最近|继续|一直|经常|平时|反复|这次|在|正在|新的|一个|这款|这个|一次|大量|研究|完成|设计|参与|提交|更新|绘制|开发|做|维护|优化|修复|调试|迭代|修改|发布|编写|撰写|了|对|给|的)\s*)+/u;
const suffix=/(?:的)?(?:修复|修改|开发|兼容性|功能|代码|新功能|进度|测试|优化|调试|更新|版本|迭代|创作|计划|维护|细节|问题|设计|工作|接口|补丁|开发工作|开发记录|上线|相关工作|新版本|了)+$/u;
function topics(row){
  const text=row.text.trim().replace(dateLead,'');
  const p=interest(text);
  if(p&&p.length<=36)return [p];
  const raw=text.split(/[；，,。！？!?：:]/u).slice(0,3).map(segment=>segment.trim()
    .replace(stems,'').replace(suffix,'').replace(/^[“《]([^》”]+)[》”]$/u,'$1').trim());
  const all=[...raw,...(text.match(/[A-Za-z][A-Za-z0-9_+-]{2,28}/gu)??[]),
    ...[...text.matchAll(/《([^》]{2,30})》/gu)].map(m=>m[1])];
  return [...new Set(all.map(key).filter(x=>x.length>=2&&x.length<=32&&!stopWords.test(x)))].slice(0,5);
}
function infer(rows,owner){
  const map=new Map();
  for(const row of rows){
    if(!independent(row))continue;
    for(const topic of topics(row)){
      const id='cog-'+digest([owner,topic,row.kind]).slice(0,32);
      if(!map.has(id))map.set(id,{id,topic,roots:new Set(),days:new Set(),texts:new Set(),refs:[]});
      const group=map.get(id),d=day(row.observedAt),text=key(row.text.replace(dateLead,''));
      if(group.days.has(d)||group.texts.has(text)||group.refs.length>=24||!addRoots(group.roots,row.claim.evidenceIds))continue;
      group.days.add(d);group.texts.add(text);group.refs.push(row.id);
    }
  }
  const selected=[],seen=new Set();
  for(const group of [...map.values()].sort((a,b)=>b.topic.length-a.topic.length||a.id.localeCompare(b.id))){
    if(group.days.size<3||Math.max(...group.days)-Math.min(...group.days)<7)continue;
    const refs=group.refs.sort(),signature=refs.join(',');
    if(seen.has(signature))continue;
    seen.add(signature);
    selected.push({id:group.id,topic:group.topic,refs,kind:'cognition',
      text:'我把几次有关「'+group.topic+'」的原始记录放在一起。'});
  }
  return selected;
}
const validDate=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/u.test(v);
function externalSources(world,diary,owner){
  const activities=[],diaries=[];
  if(privateRow(world,owner)){
    for(const a of Array.isArray(world.activities)?world.activities.slice(0,160):[]){
      if(!privateRow(a,owner)||a.source!=='owner'||!['appointment','plan'].includes(a.kind)||!safe(a.id,120)||
        !['completed','cancelled','scheduled','missed','due'].includes(a.state)||!int(a.rev,1,1e9))continue;
      const event=Array.isArray(world.events)&&world.events.find(e=>privateRow(e,owner)&&e.activityId===a.id&&
        e.source==='owner'&&e.type==='owner-'+a.state&&(a.state!=='completed'||e.class==='owner-reported'));
      if(['completed','cancelled'].includes(a.state)&&!event)continue;
      activities.push({source:'World',id:a.id,version:a.rev,status:a.state,at:a.updatedAt??a.createdAt,
        evidence:event?.id??a.id,kind:a.state==='completed'?'已确认完成':a.state==='cancelled'?'已取消计划':'待办计划'});
    }
    for(const d of Array.isArray(world.diaries)?world.diaries.slice(0,14):[]){
      if(privateRow(d,owner)&&d.state==='active'&&validDate(d.date))
        diaries.push({id:'world-'+d.date,kind:'日记索引',source:'World',status:'reference',date:d.date});
    }
  }
  if(privateRow(diary,owner)&&validDate(diary.day)&&diary.status==='saved')
    diaries.push({id:'private-'+diary.day,kind:'日记索引',source:'本机日记',status:'reference',date:diary.day});
  return {activities,diaries};
}


function hipConfig(db,owner){
  const row=db.prepare('SELECT body FROM qx_hip_policy WHERE owner=?').get(owner);
  return row?JSON.parse(row.body):{...defaults,revision:0,halfLives:{...defaults.halfLives}};
}
const cycles=['daily','weekly','monthly'];
function calendar(db,owner,config){
  const last=new Map(db.prepare('SELECT * FROM qx_hip_schedule WHERE owner=?').all(owner).map(r=>[r.cycle,r]));
  const dueAt=cycle=>last.has(cycle)?(day(last.get(cycle).stamp)+config[cycle+'Days'])*DAY-ZONE:0;
  return {last,dueAt};
}
// Project stored outcomes only. Diary timestamps describe attempts, including later withdrawals.
export function backgroundHistory(db,owner,reviews=[]){
  const journal=db.prepare("SELECT attempted_at AS at,state FROM qx_private_diary ORDER BY attempted_at DESC LIMIT 20").all()
    .map(({at,state})=>({at,kind:'diary',state:['saved','withdrawn','attempted','uncertain'].includes(state)?state:'unknown'}));
  const runs=db.prepare(`SELECT at, json_extract(body,'$.created') AS created,
    json_extract(body,'$.updated') AS updated, json_extract(body,'$.archived') AS archived
    FROM qx_hip_runs WHERE owner=? AND json_valid(body) ORDER BY seq DESC LIMIT 20`).all(owner)
    .map(({at,created,updated,archived})=>{
      const amount=x=>Number.isSafeInteger(x)&&x>=0?x:null;
      return {at,kind:'hip',created:amount(created),updated:amount(updated),archived:amount(archived)};
    });
  return [...journal,...runs,...reviews].sort((a,b)=>b.at-a.at).slice(0,20);
}

// Empty checks advance the calendar without creating a recorded run.
export function hipProgress(db,owner,at=Date.now()){
  const config=hipConfig(db,owner);
  const {last,dueAt}=calendar(db,owner,config);
  const latest=db.prepare('SELECT at,body FROM qx_hip_runs WHERE owner=? ORDER BY seq DESC LIMIT 1').get(owner);
  const checked=Math.max(0,...[...last.values()].map(r=>r.stamp));
  const next=Math.min(...cycles.map(dueAt));
  const result=latest&&JSON.parse(latest.body);
  const changed=result?result.created+result.updated:0;
  return {checked:checked||null,next:config.enabled&&next||null,success:latest?.at??null,changed,
    status:!config.enabled?'disabled':!checked?'pending':next<=at?'due':
      !latest||checked>latest.at||!changed?'unchanged':'not-due'};
}

// No connection created here. bindOwnerLedger enforces the owner partition,
// enables atomic writes of chat evidence + corrections + dedupe receipts.
export function openHippocampus(settingsDb,owner,{memory,now=Date.now,readOnly=false}={}){
  const {db,tx,read,semanticTargets,applySemantics,originalIds}=bindOwnerLedger(memory,owner);
  const path=d=>d.prepare('PRAGMA database_list').get().file;
  if(!path(db)||path(db)!==path(settingsDb))fail('海马体需要复用同一个私人记忆库');
  if(!readOnly)tx(()=>db.exec(ddl));
  const stmt=s=>db.prepare(s);
  const get=(s,...params)=>stmt(s).get(owner,...params);
  const put=(s,...params)=>stmt(s).run(owner,...params);
  const all=(s,...params)=>stmt(s).all(owner,...params);
  const currentConfig=()=>hipConfig(db,owner);
  function configure(patch){
    return tx(()=>{
      const next=checkedConfig(currentConfig(),patch);
      put('INSERT OR REPLACE INTO qx_hip_policy VALUES(?,?)',JSON.stringify(next));
      return next;
    });
  }
  const heats=()=>new Map(all('SELECT * FROM qx_hip_signals WHERE owner=?').map(s=>[s.id,s]));
  const signal=(id,at,kind,ref)=>put(`INSERT INTO qx_hip_signals VALUES(?,?,?,?,?,?)
    ON CONFLICT(owner,id) DO UPDATE SET at=excluded.at,kind=excluded.kind,ref=excluded.ref,
      confirmedAt=coalesce(excluded.confirmedAt,qx_hip_signals.confirmedAt)
    WHERE excluded.at>qx_hip_signals.at OR (excluded.at=qx_hip_signals.at AND
      excluded.kind='confirm' AND qx_hip_signals.kind<>'confirm')`,id,at,kind,ref,kind==='confirm'?at:null);
  function edge(a,b,kind){
    if(a&&b&&a!==b)put('INSERT OR IGNORE INTO qx_hip_links VALUES(?,?,?,?)',a,b,kind);
  }
  // Conflicting active records are preserved, never silently overwritten.
  // Only an explicit temporary exception can mask a durable preference.
  function conflictsOf(rows){
    const byTerm=new Map(),conflicts=[],masked=new Set(),warnings=new Set();
    for(const row of rows){
      if(!['preference','state'].includes(row.kind))continue;
      const term=interest(row.text);
      if(!term)continue;
      if(!byTerm.has(term))byTerm.set(term,{yes:[],no:[],state:[]});
      const group=byTerm.get(term);
      if(row.kind==='state'&&negative.test(row.text))group.state.push(row);
      else if(row.kind==='preference')group[negative.test(row.text)?'no':'yes'].push(row);
    }
    for(const group of byTerm.values()){
      if(!group.yes.length)continue;
      const urgent=group.state[0],contrary=group.no[0];
      if(!urgent&&!contrary)continue;
      const type=urgent?'temporary':'contradiction',row=urgent??contrary;
      const refs=[row.id,...group.yes.map(x=>x.id)];
      if(urgent)for(const r of group.yes)masked.add(r.id);
      if(contrary)for(const r of [...group.yes,...group.no])warnings.add(r.id);
      conflicts.push({id:row.id,text:urgent?'暂时按最近的状态处理，偏好仍保留。':'两次偏好表达不同，暂不据此建议。',
        kind:type,status:urgent?'temporary':'review',evidence:refs,at:when(row),expiresAt:row.expiresAt});
    }
    return {conflicts,masked,warnings};
  }
  function recall(query,{rankedIds=[],limit=5,session,period,subject,world,certainty}={}){
    return read(()=>{
      const config=currentConfig(),at=now(),past=period==='history';
      const uncertain=certainty==='uncertain';
      const rows=memory.records({history:past,includeCandidates:uncertain});
      if(session)rows.push(...memory.sessionRecords(session));
      const overview=historyOverview(query);
      const legacyVirtual=!world&&typeof query==='string'&&virtual.test(query);
      const filtered=rows.filter(row=>{
        if(!matchesClaim(row,{subject,world,certainty}))return false;
        const prior=past&&!overview&&['expired','superseded'].includes(row.status);
        const provisional=uncertain&&row.status==='candidate'&&row.claim?.certainty==='uncertain';
        if(row.status!=='current'&&!prior&&!provisional)return false;
        const facet=classify(row);
        return facet!=='language'&&(row.claim||facet!=='virtual'||legacyVirtual);
      });
      const legacy=rows.filter(x=>x.status==='current'&&!x.claim);
      const {masked,warnings}=conflictsOf(legacy);
      const history=past||overview||typeof query==='string'&&historyIntent.test(query);
      // Explicit history still includes current facts (an active promise may
      // have been made last month). For a purely retrospective wording, rank
      // prior versions first so they are not buried under newer current truths.
      const priorFirst=past&&!overview&&typeof query==='string'&&purePast.test(query)&&!presentOrChange.test(query);
      const signals=heats(),traces=new Map();
      const picks=choose(filtered,query,{rankedIds,limit,now:at,explicitTopic:!!(period||subject||world),ageWeightFor:(row,parts)=>{
        if(!past&&(masked.has(row.id)||warnings.has(row.id)))return 0;
        if(!config.enabled)return 1;
        const facet=classify(row),s=signals.get(row.id);
        const activity=heat(row,facet,s,config,at);
        const essential=['identity','relationship','fact','commitment','plan'].includes(facet);
        const positive=parts.lexical>=3||parts.scoreByMeaning>0;
        if(!history&&!essential&&activity<.04&&!positive)return 0;
        const decay=history||essential&&facet!=='relationship'?1:Math.max(activity,positive ? .015 : 0);
        const weight=overview?1:decay*(priorFirst&&['superseded','expired'].includes(row.status)?1.5:1)*
          (facet==='shared'?1.2:!row.claim&&facet==='state'&&negative.test(row.text)?2.4:1);
        const why=overview?'回顾已保留的经历':history?'明确查阅过往':parts.scoreByMeaning?'与当前问题语义相关':
          s?.kind==='mention'?'你重新提及过这件事':parts.lexical?'与当前话题相关':'你在问这类记忆';
        traces.set(row.id,{why,activity,weight,history,priorFirst,semantic:!!parts.scoreByMeaning,lexical:parts.lexical});
        return weight;
      }});
      return picks.map((x,i)=>({...x,recall:{...traces.get(x.id),rank:i+1}}));
    });
  }
  function archive(query,{limit=20}={}){
    return read(()=>{
      if(!safe(query,256))return [];
      const search=key(query);if(search.length<2)return [];
      return memory.search(query,bound(limit)).filter(x=>['current','expired','superseded'].includes(x.status))
        .map(x=>({id:x.id,kind:x.kind,status:x.status,text:x.text,source:x.source,at:when(x),archiveOnly:true}));
    });
  }


  const latest='SELECT v.* FROM qx_hip_versions v WHERE v.owner=? AND v.version=(SELECT max(w.version) FROM qx_hip_versions w WHERE w.owner=v.owner AND w.id=v.id)';
  const versions=id=>all('SELECT * FROM qx_hip_versions WHERE owner=? AND id=? ORDER BY version',id);
  function append({id,kind,status='inferred',text,refs,topic='',actor='local',reason,version=0},at){
    const next=version+1;
    put('INSERT INTO qx_hip_versions VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,next,kind,status,at,text,JSON.stringify(refs),topic,actor,reason);
    return next;
  }
  function derived(v,visible){
    if(!v)return null;
    const refs=JSON.parse(v.refs);
    // A withdrawn source cannot be surfaced through earlier revisions, reasons
    // or references. Retired/expired evidence stays inspectable, never active.
    if(!refs.length||refs.some(id=>!visible.has(id)))return null;
    const gathered=refs.map(id=>visible.get(id));
    const roots=new Set();
    const supported=v.kind!=='cognition'||v.actor==='owner'||
      gathered.every(row=>independent(row)&&addRoots(roots,row.claim.evidenceIds));
    const valid=supported&&gathered.every(row=>row.status==='current'&&!row.disputed);
    const status=v.status==='retired'?'retired':valid?v.status:'stale';
    const active=valid&&status!=='retired';
    return {id:v.id,kind:v.kind,facet:v.kind,category:labels[v.kind],text:v.body,status,active,
      scope:'private',persona:'qx',subject:v.kind==='self'?'persona':'owner',source:'有依据的判断，非事实',
      version:v.version,at:v.at,createdAt:v.at,observedAt:v.at,actor:v.actor,evidence:refs,reason:v.reason,
      valid:active,layer:'L3',confidence:'inference',confirmedAt:v.status==='confirmed'?v.at:null};
  }
  function reflect({id,text,evidence,previousId,expectedVersion,...rest}={}){
    if(id===undefined)id=digest([text,evidence]);
    if(Object.keys(rest).length||!safe(id,120)||!safe(text,360)||!Array.isArray(evidence)||!int(evidence.length,1,12)||
      evidence.some(x=>typeof x!=='string'||!/^mem-[a-f0-9]{40}$/u.test(x))||new Set(evidence).size!==evidence.length||
      previousId!=null&&!/^thought-[a-f0-9]{32}$/u.test(previousId))fail('仅支持有原始依据的公开判断');
    return tx(()=>{
      const at=now(),uid=previousId??'thought-'+digest([owner,id]).slice(0,32);
      if(!currentConfig().enabled)fail('已暂停整理');
      const facts=snapshotFacts(),old=get(latest+' AND v.id=?',uid),prior=derived(old,facts);
      if(evidence.some(x=>facts.get(x)?.status!=='current'))fail('依据已经失效');
      if(prior?.text===text&&digest(prior.evidence)===digest(evidence))return prior;
      if(previousId&&(!prior||prior.kind!=='self'||prior.status==='retired'||expectedVersion!==prior.version)||
         !previousId&&old)fail('同一判断已存在或发生变化');
      append({id:uid,kind:'self',text,refs:evidence,actor:'owner',version:prior?.version??0,
        status:'judgement',reason:prior?'根据新证据修订自述':'公开自述，不是事实'},at);
      return derived(get(latest+' AND v.id=?',uid),facts);
    });
  }
  function revise(id,opts={}){
    if(typeof id!=='string'||!checkKeys(opts,['action','text','reason','expectedVersion','expiresAt'])||
      !['retire','restore','correct','confirm'].includes(opts.action)||
      opts.reason!=null&&opts.reason!==''&&!safe(opts.reason,160)||
      opts.action==='correct'&&!safe(opts.text,360)||
      opts.expectedVersion!==undefined&&!int(opts.expectedVersion,1,Number.MAX_SAFE_INTEGER))fail('修订内容不正确');
    const {action,reason,expectedVersion,expiresAt}=opts;
    return tx(()=>{
      const at=now();
      if(/^mem-[a-f0-9]{40}$/u.test(id)){
        const record=memory.history(id)?.record;
        if(!record||expectedVersion!=null&&expectedVersion!==record.version)fail('记忆已变化');
        if(action==='confirm'){
          if(record.status==='candidate')return memory.review(id,true);
          if(!record.active)fail('确认不能激活已失效记忆');
          signal(id,at,'confirm','owner');
          return record;
        }
        const params={expectedVersion,reason};
        if(expiresAt!==undefined)params.expiresAt=expiresAt;
        return action==='correct'?memory.correct(id,{...params,text:opts.text}):
          action==='restore'?memory.restore(id,params):memory.retire(id,params);
      }
      const visible=snapshotFacts(),old=get(latest+' AND v.id=?',id),record=derived(old,visible);
      if(!record||expectedVersion!=null&&record.version!==expectedVersion)fail('判断已变化');
      if(action==='retire'&&old.status==='retired')return record;
      if(action==='restore'&&old.status!=='retired'||action!=='restore'&&old.status==='retired')fail('请先核对当前状态');
      if(action!=='retire'&&record.evidence.some(x=>visible.get(x)?.status!=='current'||visible.get(x)?.disputed))fail('原始依据不再有效');
      const status=action==='confirm'?'confirmed':action==='retire'?'retired':record.kind==='self'?'judgement':'inferred';
      const reasons={correct:'本人修订',confirm:'本人确认判断，仍与事实分开',retire:'本人撤回',restore:'本人恢复'};
      append({id,version:record.version,kind:record.kind,status,text:action==='correct'?opts.text:record.text,topic:old.topic,
        refs:record.evidence,reason:reason||reasons[action],actor:'owner'},at);
      return derived(get(latest+' AND v.id=?',id),visible);
    });
  }
  function snapshotFacts(){
    const rows=memory.records({history:true,includeCandidates:true});
    const {warnings}=conflictsOf(rows.filter(r=>r.status==='current'&&!r.claim));
    return new Map(rows.map(r=>[r.id,{...r,facet:classify(r),disputed:warnings.has(r.id)}]));
  }
  function project(r,signals,config,at){
    const signal=signals.get(r.id),current=r.status==='current';
    const score=current?heat(r,r.facet,signal,config,at):0;
    const isStable=['identity','relationship'].includes(r.facet),cold=current&&score<.08&&!isStable;
    const active=current&&!['virtual','language'].includes(r.facet)&&matchesClaim(r);
    const why=!current?'这项记录不作为当前事实。':!active?'按原来的主体与环境查阅。':signal?.kind==='confirm'?'本人再次确认。':
      signal?.kind==='mention'?'你主动提起过，但不视为重新确认。':cold?'一段时间没有新进展，已淡出日常交流。':
      isStable?'保留本人确认的身份或关系。':r.kind==='state'?'短期状态，仅在期限内使用。':
      r.origin==='import'?'从已核对的私人资料迁入。':r.origin==='owner-note'?'本人在桌面记下。':'来自本人私人交流。';
    return {id:r.id,text:r.text,kind:r.kind,facet:r.facet,category:labels[r.facet],source:r.source,sourceId:r.sourceId,
      subject:subjectKind(r),scope:'private',persona:'qx',status:r.status,active,valid:current,at:when(r),
      observedAt:r.observedAt,createdAt:r.createdAt,expiresAt:r.expiresAt,confirmedAt:signal?.confirmedAt??
        (['owner-statement','owner-edit'].includes(r.evidence)?r.observedAt:null),
      evidence:[r.id],claim:r.claim,evidenceKind:r.evidence,version:r.version,predecessors:r.supersedes,
      layer:isStable&&current?'L0':!active||cold?'L4':score>.6?'L1':'L3',
      importance:isStable||['commitment','shared','fact'].includes(r.facet)?'high':'normal',
      confidence:r.evidence,stability:basis(r.facet)??'validity',score,cold,why,reason:why,
      reactivatedAt:signal?.at??null,trigger:signal?.kind??null};
  }
  function refsFor(id,visible,derivedRows){
    const rows=all('SELECT a,b,kind FROM qx_hip_links WHERE owner=? AND (a=? OR b=?) ORDER BY rowid DESC LIMIT 64',id,id);
    const links=[];
    for(const x of rows){
      const other=x.a===id?x.b:x.a,hit=visible.get(other);
      if(hit&&!['candidate','rejected','future'].includes(hit.status))
        links.push({id:other,kind:x.kind,side:x.a===id?'out':'in',at:when(hit),status:hit.status});
    }
    for(const x of derivedRows){
      if(x.id===id)for(const ref of x.evidence)links.push({id:ref,kind:'supported-by',side:'out'});
      else if(x.evidence.includes(id))links.push({id:x.id,kind:'supports',side:'in'});
    }
    return links.slice(0,16);
  }
  function explain(id,{query,rankedIds}={}){
    return read(()=>{
      if(!safe(id,96))return null;
      const at=now(),visible=snapshotFacts(),derivedRows=all(latest).map(v=>derived(v,visible)).filter(Boolean);
      const raw=visible.get(id),record=raw?project(raw,heats(),currentConfig(),at):derivedRows.find(x=>x.id===id);
      if(!record)return null;
      const found=query?recall(query,{rankedIds,limit:12}).find(x=>x.id===id)?.recall:null;
      const refs=stmt('SELECT lineId,observedAt,kind FROM qx_hip_receipts WHERE owner=? AND memoryId=? AND lineId IS NOT NULL ORDER BY at DESC LIMIT 8');
      const evidence=record.evidence.map(ref=>{
        const r=visible.get(ref);
        return {id:r.id,text:r.text,kind:r.kind,source:r.source,at:r.observedAt,recordedAt:r.createdAt,status:r.status,evidence:r.evidence,
          originals:r.claim?originalIds(r.claim).map(lineId=>({lineId,kind:'原始依据'})):refs.all(owner,ref)};
      });
      const changes=raw?memory.history(id)?.changes:versions(id).map(v=>derived(v,visible)).filter(Boolean);
      return {record,evidence,changes,valid:record.valid,links:refsFor(id,visible,derivedRows),
        why:found?.why??record.why??record.reason,diagnostics:found??null};
    });
  }
  function view({limit=20,world,diary}={}){
    return read(()=>{
      const at=now(),signals=heats(),config=currentConfig(),visible=snapshotFacts();
      const n=bound(limit),rows=[...visible.values()].sort(newest).map(r=>project(r,signals,config,at));
      const current=rows.filter(x=>x.active),fading=current.filter(x=>x.cold),history=rows.filter(x=>!x.active||x.cold);
      const derivedRows=all(latest).map(v=>derived(v,visible)).filter(Boolean).sort(newest);
      const cognition=derivedRows.filter(x=>x.kind==='cognition'&&x.active),thoughts=derivedRows.filter(x=>x.kind==='self'&&x.active);
      const reactivated=current.filter(x=>x.reactivatedAt!=null).sort((a,b)=>b.reactivatedAt-a.reactivatedAt);
      const conflicts=conflictsOf(current.filter(r=>!r.claim)).conflicts;
      for(const x of rows.filter(x=>x.status==='candidate'))conflicts.push({...x,reason:'需要本人核对，未作为事实'});
      const revs=all("SELECT id,action,at,seq FROM qx_memory_changes WHERE owner=? AND action<>'created' ORDER BY seq DESC LIMIT 100")
        .filter(c=>visible.has(c.id)).map(c=>({id:c.id,text:visible.get(c.id).text,kind:visible.get(c.id).kind,
          status:visible.get(c.id).status,at:c.at,action:c.action,version:c.seq}));
      const revisions=[...revs,...derivedRows.filter(x=>x.version>1)].sort((a,b)=>b.at-a.at);
      const recent=[...current,...cognition].sort((a,b)=>b.createdAt-a.createdAt||newest(a,b));
      const runs=all('SELECT at,body FROM qx_hip_runs WHERE owner=? ORDER BY seq DESC LIMIT ?',n)
        .map(r=>{
          const result=JSON.parse(r.body);
          return {at:r.at,...result,message:new Date(r.at+ZONE).toISOString().slice(0,10)+'：新认识 '+result.created+
            ' 条，更新 '+result.updated+' 条，淡出 '+result.archived+' 条，再想起 '+result.reactivated+' 条。'};
        });
      const age=x=>Math.max(x.at,x.reactivatedAt??0);
      const active=current.filter(x=>!x.cold).sort((a,b)=>age(b)-age(a)||b.score-a.score);
      const archived=all('SELECT id FROM qx_hip_archive WHERE owner=?').filter(x=>visible.has(x.id)).length;
      const count=table=>get('SELECT count(*) AS n FROM '+table+' WHERE owner=?').n;
      const stats={current:current.length,cognitions:cognition.length,thoughts:thoughts.length,
        archived,reactivated:reactivated.length,conflicts:conflicts.length,receipts:count('qx_hip_receipts'),
        versions:count('qx_hip_versions'),links:count('qx_hip_links')};
      const former=[...history,...derivedRows.filter(x=>!x.active)].sort(newest);
      return {config,stats,runs,recent:recent.slice(0,n),active:active.slice(0,n),shared:current.filter(x=>x.facet==='shared').slice(0,n),
        fading:fading.slice(0,n),history:former.slice(0,n),cognition:cognition.slice(0,n),thoughts:thoughts.slice(0,n),
        conflicts:conflicts.slice(0,n),reactivated:reactivated.slice(0,n),revisions:revisions.slice(0,n),...externalSources(world,diary,owner)};
    });
  }


  function organize(rows,at,result){
    const topicsSeen=new Map();
    for(const row of rows.slice().sort(newest).reverse()){
      if(!independent(row))continue;
      for(const term of topics(row).slice(0,3)){
        const earlier=topicsSeen.get(term);
        if(earlier){
          edge(earlier.id,row.id,'related');
          if(when(row)>when(earlier))edge(earlier.id,row.id,'followed-by');
        }
        topicsSeen.set(term,row);
      }
    }
    const candidates=infer(rows,owner),existing=new Map(all(latest).map(v=>[v.id,v]));
    for(const candidate of candidates){
      const old=existing.get(candidate.id);
      if(old?.actor==='owner'||old?.refs===JSON.stringify(candidate.refs))continue;
      append({...candidate,version:old?.version??0,reason:'至少三份独立原始记录，覆盖一周以上。'},at);
      if(old)result.updated++;else result.created++;
    }
  }
  function run({manual=false,world,diary}={}){
    const at=now(),out={status:'not-due',cycles:[],created:0,updated:0,archived:0,reactivated:0,activities:0,diaries:0,conflicts:0,calls:0};
    if(world?.state==='paused'||world?.state==='quiet'&&!manual)return {...out,status:'paused'};
    return tx(()=>{
      const config=currentConfig();
      if(!config.enabled)return {...out,status:'disabled'};
      const {last,dueAt}=calendar(db,owner,config);
      const due=cycles.filter(cycle=>manual||at>=dueAt(cycle));
      if(!due.length)return out;
      const rows=memory.records().sort(newest),refs=externalSources(world,diary,owner),signals=heats();
      const current=new Set(rows.map(x=>x.id));
      const cold=rows.filter(x=>!['identity','relationship'].includes(x.kind)&&
        heat(x,classify(x),signals.get(x.id),config,at)<.08);
      const signature=digest(rows.map(x=>x.id));
      const delta={daily:digest([signature,refs,...signals.values()]),weekly:signature,
        monthly:digest([signature,cold.map(x=>x.id)])};
      const empty=!rows.length&&!refs.activities.length&&!refs.diaries.length;
      out.status='unchanged';
      for(const cycle of due){
        const old=last.get(cycle);
        // A changed input stays pending for each cadence independently.
        // Claim + schedule + projection + run receipt commit together.
        if(!old||old.signature!==delta[cycle]||!manual&&day(old.stamp)!==day(at))
          put('INSERT OR REPLACE INTO qx_hip_schedule VALUES(?,?,?,?)',cycle,at,delta[cycle]);
        if(old?.signature===delta[cycle]||!old&&empty)continue;
        out.cycles.push(cycle);out.status='ok';
        if(cycle==='daily'){
          out.activities=refs.activities.length;out.diaries=refs.diaries.length;
          const {conflicts}=conflictsOf(rows.filter(r=>!r.claim));
          out.conflicts=conflicts.length;
          for(const c of conflicts)for(const ref of c.evidence.slice(1,7))
            edge(ref,c.id,c.kind==='temporary'?'temp-exception':'contradicts');
        }
        if(cycle==='weekly')organize(rows,at,out);
        if(cycle==='monthly'){
          const archived=new Set(all('SELECT id FROM qx_hip_archive WHERE owner=?').map(x=>x.id));
          for(const x of cold){
            if(!archived.delete(x.id)){
              put('INSERT INTO qx_hip_archive VALUES(?,?,?)',x.id,at);
              out.archived++;
            }
          }
          // This table is a rebuildable projection, not an evidence store.
          for(const id of archived){
            put('DELETE FROM qx_hip_archive WHERE owner=? AND id=?',id);
            if(current.has(id))out.reactivated++;
          }
        }
      }
      if(out.status==='ok')put('INSERT INTO qx_hip_runs(owner,at,body) VALUES(?,?,?)',at,JSON.stringify(out));
      return out;
    });
  }

  // One existing review budget. Raw source IDs are re-read before adopting a reply.
  async function plan({provider,signal,authorize=false,budget,maxCost=0,maxCalls=1,maxTokens=1024,readSources}={}){
    if(authorize!==true||typeof provider!=='function'||typeof readSources!=='function'||typeof budget?.reserve!=='function'||
      typeof budget?.settle!=='function'||!Number.isFinite(maxCost)||maxCost<=0||!int(maxCalls,1,100)||!int(maxTokens,32,1024))
      return {status:'disabled',calls:0};
    signal?.throwIfAborted();
    const at=now(),config=currentConfig();
    if(!config.enabled)return {status:'disabled',calls:0};
    // A charge of unknown outcome must not send the same sources again.
    // It must also not leave the next unrelated experience behind that batch.
    const held=new Set(all("SELECT DISTINCT s.value AS id FROM qx_hip_review r,json_each(r.body,'$.sources') s "+
      "WHERE r.owner=? AND (r.status='attempted' OR json_extract(r.body,'$.chargeUnknown')=1)").map(r=>r.id));
    const eligible=(await readSources(undefined,[...held])).filter(r=>!held.has(r.id));
    const rows=eligible.slice(0,6);
    if(!rows.length)return {status:'no-evidence',calls:0};
    const seen=new Map();
    for(const source of rows)for(const row of semanticTargets(source.text,source.recent??[]))
      if(seen.size<12)seen.set(row.id,row);
    const targets=[...seen.values()];
    const sourceIds=rows.map(r=>r.id);
    const signature=digest([day(at),rows.map(x=>[x.id,x.signature])]);
    const reserved=tx(()=>{
      if(get('SELECT 1 FROM qx_hip_review WHERE owner=? AND signature=?',signature))return 'already-tried';
      if(get('SELECT count(*) AS n FROM qx_hip_review WHERE owner=? AND at>=?',day(at)*DAY-ZONE).n>=maxCalls)return 'daily-limit';
      put("INSERT INTO qx_hip_review VALUES(?,?,?,'attempted',?)",signature,at,JSON.stringify({sources:sourceIds}));
      return true;
    });
    if(reserved!==true)return {status:'cached-or-limited',reason:reserved,calls:0,eligible:eligible.length};
    let ticket;
    try{ticket=budget.reserve({maxCost});}
    finally{
      if(!ticket)put("DELETE FROM qx_hip_review WHERE owner=? AND signature=? AND status='attempted'",signature);
    }
    if(!ticket)return {status:'budget',calls:0};
    const deadline=AbortSignal.timeout(15_000),stop=signal?AbortSignal.any([signal,deadline]):deadline;
    let reply,decisions,cancel,stage='model';
    const started=Date.now();
    try{
      const interrupted=new Promise((_,reject)=>{
        cancel=()=>reject(Error('整理已中止'));
        stop.addEventListener('abort',cancel,{once:true});
      });
      stop.throwIfAborted();
      reply=await Promise.race([interrupted,provider({max_tokens:maxTokens,signal:stop,messages:meaningBatch(rows,targets)})]);
      stop.throwIfAborted();
      if(reply?.toolCalls?.length||reply?.tool_calls?.length||reply?.finish_reason&&reply.finish_reason!=='stop'||
         typeof reply?.text!=='string'||reply.text.length>8192)fail('未收到完整的语义判断');
      decisions=batchDecisions(reply.text,rows,targets);
      if(!decisions)fail('语义判断未能定位证据');
    }catch{decisions=null;}
    finally{stop.removeEventListener('abort',cancel);}
    try{
      if(budget.settle(ticket,{usage:reply?.usage,provider:'memory',ok:!!decisions,totalMs:Date.now()-started})===false)
        fail('费用结算未确认');
    }catch{decisions=null;stage='settlement';}
    let current;
    if(decisions){
      try{
        current=new Map((await readSources(rows)).map(source=>[source.id,source.signature]));
        if(stop.aborted)decisions=null;
      }catch{decisions=null;stage='source';}
    }
    return tx(()=>{
      const result={status:'uncertain',stage,calls:1,applied:0,conflicts:0,pending:eligible.length,changed:false};
      if(decisions&&currentConfig().revision===config.revision){
        result.status='applied';
        result.stage='adjudication';
        for(const {slot,operations} of decisions){
          const source=rows[slot];
          if(current.get(source.id)!==source.signature)continue;
          const done=applySemantics(source,targets,{operations});
          if(done.status==='applied'||done.status==='conflict'){
            result.pending--;result.applied++;
            if(done.status==='conflict')result.conflicts++;
            if(done.changed)result.changed=true;
          }
        }
        if(!result.applied)result.status='pending';
      }
      stmt('UPDATE qx_hip_review SET status=?,body=? WHERE owner=? AND signature=?')
        .run(result.status,JSON.stringify({...result,sources:sourceIds,
          chargeUnknown:!reply||stage==='settlement'}),owner,signature);
      return result;
    });
  }
  return Object.freeze({view,run,currentConfig,configure,recall,archive,explain,revise,reflect,plan});
}
