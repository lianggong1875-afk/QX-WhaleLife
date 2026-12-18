/** Hippocampus recall, archive, explain, view, and derived-judgement operations. */
import {digest} from '../migration/format.mjs';
import {choose,historyOverview,matchesClaim} from '../migration/recall.mjs';
import {virtual} from './handoff.mjs';
import {
  ZONE,int,bound,fail,checkKeys,safe,key,when,newest,
  historyIntent,purePast,presentOrChange,negative,labels,
  classify,heat,independent,addRoots,externalSources,conflictsOf,projectFact,
} from './hippocampus-model.mjs';

export function createHipQueries(h){
  const {owner,tx,read,memory,now,stmt,get,all,currentConfig,heats,signal,latest,versions,append,originalIds}=h;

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

  function snapshotFacts(){
    const rows=memory.records({history:true,includeCandidates:true});
    const {warnings}=conflictsOf(rows.filter(r=>r.status==='current'&&!r.claim));
    return new Map(rows.map(r=>[r.id,{...r,facet:classify(r),disputed:warnings.has(r.id)}]));
  }

  function recall(query,{rankedIds=[],limit=5,session,period,subject,world,certainty,explicitTopic=false}={}){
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
      const picks=choose(filtered,query,{rankedIds,limit,now:at,explicitTopic:Boolean(explicitTopic||period||subject||world),ageWeightFor:(row,parts)=>{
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
      const raw=visible.get(id),record=raw?projectFact(raw,heats(),currentConfig(),at,matchesClaim):derivedRows.find(x=>x.id===id);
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
      const n=bound(limit),rows=[...visible.values()].sort(newest).map(r=>projectFact(r,signals,config,at,matchesClaim));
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

  return {recall,archive,reflect,revise,explain,view};
}
