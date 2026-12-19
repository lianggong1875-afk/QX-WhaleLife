import { DatabaseSync } from "node:sqlite";
import { transaction } from "../../assets/private-store.mjs";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
const ID=/^[A-Za-z0-9_-]{1,128}$/u;
const check=(ok,message)=>{if(!ok)throw Error(message);};
const id=x=>{check(typeof x==="string"&&ID.test(x),"invalid-id");return x;};
const KIND=new Set(["succeeded","failed","uncertain"]);
const PROGRESS=new Set(["ended","failed","stopped"]);
const MAX_OUTSTANDING=256;
const digest=v=>createHash("sha256").update(v).digest();
export const TASK_SENSITIVE_RE=/(?:\b(?:sessdata|bili[_-]?jct|skey|api[_ -]?(?:key|token)(?:[_-]?raw)?|cookie|authorization|password|secret|access[_-]?token|refresh[_-]?token)["']?\s*[:=]|\bbearer\s+|\bsk-[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/iu;
const restrictedPath=/https?:\/\/[^\s]*[?&](?:token|key|secret|auth|sig)=|(?:^|[\s(])[A-Za-z]:[\\/]|(?:^|\s)(?:~\/|\/home\/|\/Users\/)/iu;
const CONTROL_SINGLE = /[\p{Cc}\p{Cf}]/u;
const CONTROL_MULTILINE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\p{Cf}]/u;
const shareable=(value,max,multiline=false)=>typeof value==="string"&&value.trim()&&value.length<=max&&!(multiline?CONTROL_MULTILINE:CONTROL_SINGLE).test(value)&&!TASK_SENSITIVE_RE.test(value)&&!restrictedPath.test(value);
const textValue=(value,max,multiline=false)=>{check(shareable(value,max,multiline),"invalid-or-sensitive-summary");return value.trim().replace(/\r\n?/gu,"\n").replace(/ {2,}/gu," ");};
const validToken=t=>typeof t==="string"&&/^[A-Za-z0-9_-]{32,128}$/u.test(t);
const toRow=row=>{
  if(!row)return null;
  const ownerControl=row.state==="cancelled"||(row.state==="uncertain"&&row.result===null);
  const outcome=row.state==="queued"?"awaiting-claim":row.state==="cancelled"?"not-started":
    row.state==="succeeded"||row.state==="failed"?"runner-reported":"unknown";
  return {id:row.id,title:row.title,summary:row.brief,status:row.state,
    ...(row.result===null?{}:{resultSummary:row.result,archiveRef:row.archive_ref,provenance:"runner-reported"}),
    ...(ownerControl?{provenance:"owner-control"}:{}),
    terminal:!["queued","claimed"].includes(row.state),outcomeKnown:outcome==="runner-reported"||outcome==="not-started",outcome,
    canCancel:row.state==="queued",canMarkUncertain:row.state==="claimed",
    createdAt:row.created_at,updatedAt:row.updated_at};
};
const schema=states=>"CREATE TABLE qx07_exchange ("+
    "tenant TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,brief TEXT NOT NULL,"+
    "state TEXT NOT NULL CHECK(state IN ("+states.map(s=>"'"+s+"'").join(",")+")),"+
    "worker TEXT, claim_id TEXT, result TEXT, archive_ref TEXT, created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,"+
    "PRIMARY KEY(tenant,id), UNIQUE(tenant,claim_id)) STRICT";
const original=["queued","claimed","succeeded","failed","uncertain"];
const upgraded=[...original,"cancelled"];
const normalize=sql=>sql.replace(/\s+/gu,"").toLowerCase();
const storedSchema=db=>db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='qx07_exchange'").get()?.sql;
function migrate(db){
  db.exec("PRAGMA busy_timeout=1500; BEGIN IMMEDIATE");
  try{
    const found=storedSchema(db);
    if(!found)db.exec(schema(upgraded));
    else if(normalize(found)===normalize(schema(original))){
      // Atomic rewrite. The older host also sees cancelled rows as terminal,
      // never queued, after switching back to the older program.
      check(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE tbl_name='qx07_exchange' AND type IN ('trigger','index') AND sql IS NOT NULL").get().n===0,
        "exchange-schema-customized");
      db.exec("ALTER TABLE qx07_exchange RENAME TO qx07_exchange_legacy;"+schema(upgraded)+";"+
        "INSERT INTO qx07_exchange SELECT tenant,id,title,brief,state,worker,claim_id,result,archive_ref,created_at,updated_at FROM qx07_exchange_legacy;"+
        "DROP TABLE qx07_exchange_legacy;");
    }else check(normalize(found)===normalize(schema(upgraded)),"exchange-schema-unsupported");
    db.exec("CREATE TABLE IF NOT EXISTS qx07_direct_progress ("+
      "tenant TEXT NOT NULL, source TEXT NOT NULL, grant_id TEXT NOT NULL,"+
      "sequence INTEGER NOT NULL, status TEXT, note TEXT NOT NULL DEFAULT '', observed_at INTEGER,"+
      "withdrawn INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(tenant,source)) STRICT");
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
}
const selectTask="SELECT * FROM qx07_exchange WHERE tenant=? AND id=?";
function readRow(db,tenant,key,detail=false){
  if(detail)return toRow(db.prepare(selectTask).get(tenant,id(key)));
  const status="SELECT id,state FROM qx07_exchange WHERE tenant=?";
  const row=key===undefined?db.prepare(status+" ORDER BY rowid DESC LIMIT 1").get(tenant):
    db.prepare(status+" AND id=?").get(tenant,id(key));
  return row?{id:row.id,status:row.state}:null;
}
const privateTenant=scope=>{check(scope?.kind==="private","private-scope-required");return id(scope.id);};
export function readTaskReceipt(path,scope,key,{detail=false}={}){
  const tenant=privateTenant(scope),db=new DatabaseSync(path,{readOnly:true});
  try{
    const found=normalize(storedSchema(db)??"");
    check([original,upgraded].some(states=>found===normalize(schema(states))),"exchange-schema-unsupported");
    return readRow(db,tenant,key,detail);
  }finally{db.close();}
}
export const taskDraft=({id:key,title,summary})=>({id:id(key),title:textValue(title,160,false),summary:textValue(summary,1200,true)});
export function openTaskExchange(path,{scope,runnerToken,clock=Date.now,experiences}={}){
  const tenant=privateTenant(scope);
  check(validToken(runnerToken),"invalid-runner-token");const expected=digest(runnerToken);
  const verify=t=>{check(validToken(t)&&timingSafeEqual(expected,digest(t)),"runner-auth-required");};
  // Keep the existing ledger shape; grant rotation changes the worker identity stored for new claims.
  const boundWorker=worker=>"v1:"+createHmac("sha256",expected).update(id(worker)).digest("hex");
  const db=new DatabaseSync(path);
  try{migrate(db);}catch(e){db.close();throw e;}
  const get=db.prepare(selectTask);
  const byClaim=db.prepare("SELECT * FROM qx07_exchange WHERE tenant=? AND claim_id=?");
  const next=db.prepare("SELECT id FROM qx07_exchange WHERE tenant=? AND state='queued' ORDER BY created_at,id LIMIT 1");
  const insert=db.prepare("INSERT INTO qx07_exchange VALUES(?,?,?,?,'queued',NULL,NULL,NULL,NULL,?,?)");
  const claim=db.prepare("UPDATE qx07_exchange SET state='claimed',worker=?,claim_id=?,updated_at=max(updated_at,?) WHERE tenant=? AND id=? AND state='queued'");
  const finish=db.prepare("UPDATE qx07_exchange SET state=?,result=?,archive_ref=?,updated_at=max(updated_at,?) WHERE tenant=? AND id=? AND state='claimed'");
  const mark=db.prepare("UPDATE qx07_exchange SET state=?,updated_at=max(updated_at,?) WHERE tenant=? AND id=? AND state=?");
  const outstanding=db.prepare("SELECT count(*) AS n FROM qx07_exchange WHERE tenant=? AND state IN ('queued','claimed')");
  const getProject=db.prepare("SELECT * FROM qx07_direct_progress WHERE tenant=? AND source=?");
  const approveProject=db.prepare("INSERT INTO qx07_direct_progress(tenant,source,grant_id,sequence) VALUES(?,?,?,0) "+
    "ON CONFLICT(tenant,source) DO UPDATE SET grant_id=excluded.grant_id,sequence=0,revision=revision+1");
  const saveProgress=db.prepare("UPDATE qx07_direct_progress SET sequence=?,status=?,observed_at=?,withdrawn=0,revision=revision+1 WHERE tenant=? AND source=?");
  const saveProjectNote=db.prepare("UPDATE qx07_direct_progress SET note=?,revision=revision+1 WHERE tenant=? AND source=?");
  const hideProgress=db.prepare("UPDATE qx07_direct_progress SET note='',withdrawn=1,revision=revision+1 WHERE tenant=? AND source=?");
  const stamp=()=>{const n=clock();check(Number.isSafeInteger(n)&&n>=0,"invalid-clock");return n;};
  const scopeCheck=s=>check(s?.kind==="private"&&s.id===tenant,"scope-mismatch");
  const within=fn=>transaction(db,fn);
  function ownerDecision(s,key,to){
    scopeCheck(s);id(key);
    const cancel=to==="cancelled",from=cancel?"queued":"claimed";
    return within(()=>{
      const row=get.get(tenant,key);check(row,"task-not-found");
      if(row.state===to)return toRow(row);
      check(row.state===from,cancel?"cannot-cancel-after-claim":"cannot-mark-uncertain");
      check(mark.run(to,stamp(),tenant,key,from).changes===1,cancel?"unconfirmed-cancellation":"unconfirmed-uncertainty");
      return toRow(get.get(tenant,key));
    });
  }
  function create(input,onlyNew=false){
    const {id:key,title,summary}=taskDraft(input);
    const row=get.get(tenant,key);
    if(row){
      check(!onlyNew&&row.title===title&&row.brief===summary,"request-id-conflict");
      return key;
    }
    check(outstanding.get(tenant).n<MAX_OUTSTANDING,"queue-capacity");
    const now=stamp();insert.run(tenant,key,title,summary,now,now);
    return key;
  }
  function bind(key,worker,claimId){
    check(claim.run(worker,claimId,stamp(),tenant,key).changes===1,"unconfirmed-claim");
    return {isReplay:false,task:toRow(get.get(tenant,key))};
  }
  function receiver(token,input){
    verify(token);
    const {directory,preset,sandbox,approval}=input;
    check(typeof directory==="string"&&directory.length<=1024&&/^(?:[A-Za-z]:[\\/]|\/(?!\/))/u.test(directory)
      &&!/[\p{Cc}\p{Cf}]/u.test(directory)&&["ask","never"].includes(approval)
      &&["read-only","workspace-write","danger-full-access","custom"].includes(sandbox),"bad-receiver");
    return {worker:id(input.worker),claimId:id(input.claimId),directory,preset:id(preset),sandbox,approval};
  }
  function selectedProject(project){
    const row=getProject.get(tenant,project.source);
    check(row?.grant_id===project.key,"project-grant-changed");
    return row;
  }
  // Keep only immutable references on the live grant. Never follow a correction automatically.
  const eligible=row=>row?.active&&row.origin==="owner-note"&&row.kind==="history"&&shareable(row.text,240);
  const card=({id,version,text})=>({id,version,text});
  function live(refs=[]){
    return refs.flatMap(({id,version})=>{
      const row=experiences.current(id);
      return eligible(row)&&row.version===version?[card(row)]:[];
    });
  }
  return Object.freeze({
    submit(s,input){
      scopeCheck(s);
      return within(()=>toRow(get.get(tenant,create(input))));
    },
    receiver,
    projectOffer(token,input){
      const target=receiver(token,input);
      check(Object.keys(input).every(key=>Object.hasOwn(target,key)||key==="source"||key==="label"),"invalid-project-offer");
      return {...target,source:id(input.source),label:textValue(input.label,120)};
    },
    approveProject(s,project){
      scopeCheck(s);approveProject.run(tenant,project.source,project.key);
    },
    project(s,project,{includeExperiences=true}={}){
      scopeCheck(s);
      const row=selectedProject(project);
      return {revision:row.revision,note:row.note,activity:row.status&&!row.withdrawn?{status:row.status,at:row.observed_at}:null,
        ...(experiences&&includeExperiences?{publication:project.publication??0,experiences:live(project.refs)}:{})};
    },
    editProject(s,project,revision,note){
      scopeCheck(s);
      if(note!==null&&note!=="")note=textValue(note,240);
      within(()=>{
        const row=selectedProject(project);
        check(row.revision===revision,"project-changed");
        if(note===null)hideProgress.run(tenant,project.source);
        else saveProjectNote.run(note,tenant,project.source);
      });
    },
    projectPeer(token,project,input){
      verify(token);
      check(project&&project.key===input.grant&&project.worker===input.worker,"invalid-project-peer");
    },
    projectRead(project,action,input){
      check(Object.keys(input).length===2,"invalid-project-read");
      const row=selectedProject(project);
      if(action==="decision")return project.shared?row.note:null;
      return live(project.refs).map(record=>record.text);
    },
    findExperiences(s,project,query){
      scopeCheck(s);selectedProject(project);
      check(experiences&&typeof query==="string"&&query.trim()&&query.length<=120,"invalid-search");
      return experiences.search(query.trim(),100).filter(eligible).slice(0,8).map(card);
    },
    shareExperience(s,project,{publication,id,version,share}){
      scopeCheck(s);selectedProject(project);
      check(experiences&&publication===(project.publication??0),"project-changed");
      const previous=project.refs?.find(r=>r.id===id&&r.version===version);
      if(share===true){
        const selected=live(project.refs);
        check(!previous&&selected.length<3&&live([{id,version}]).length===1,"experience-changed");
        project.refs=selected.map(({id,version})=>({id,version})).concat({id,version});
      }else{
        check(share===false&&previous,"experience-changed");
        project.refs=project.refs.filter(r=>r!==previous);
      }
      project.publication=publication+1;
    },
    projectProgress(project,input){
      check(Object.keys(input).every(key=>["worker","grant","sequence","status"].includes(key))&&
        Number.isSafeInteger(input.sequence)&&input.sequence>0&&PROGRESS.has(input.status),"invalid-project-progress");
      return within(()=>{
        const row=selectedProject(project);
        check(input.sequence>=row.sequence,"old-project-progress");
        if(input.sequence===row.sequence)check(input.status===row.status,"progress-conflict");
        else saveProgress.run(input.sequence,input.status,stamp(),tenant,project.source);
        return {sequence:input.sequence,status:input.status};
      });
    },
    assign(s,input,receiver){
      scopeCheck(s);
      // A one-shot handoff never drains the manual queue, even during a retry.
      return within(()=>bind(create(input,true),boundWorker(receiver.worker),id(receiver.claimId)));
    },
    status(s,key){scopeCheck(s);return readRow(db,tenant,key);},
    receipt(s,key){scopeCheck(s);return readRow(db,tenant,key,true);},
    cancel:(s,key)=>ownerDecision(s,key,"cancelled"),
    markUncertain:(s,key)=>ownerDecision(s,key,"uncertain"),
    claim(token,input){
      verify(token);const worker=boundWorker(input?.worker),claimId=id(input?.claimId);
      return within(()=>{
        const duplicate=byClaim.get(tenant,claimId);
        if(duplicate){check(duplicate.worker===worker,"claim-id-conflict");return {isReplay:true,task:toRow(duplicate)};}
        const row=next.get(tenant);if(!row)return null;
        return bind(row.id,worker,claimId);
      });
    },
    complete(token,input){
      verify(token);
      const key=id(input?.id),claimId=id(input?.claimId),worker=boundWorker(input?.worker);
      const status=input.status,summary=textValue(input.summary,1200),archiveRef=input.archiveRef==null?null:id(input.archiveRef);
      check(KIND.has(status),"invalid-terminal-state");
      return within(()=>{
        const row=get.get(tenant,key);check(row?.worker===worker&&row?.claim_id===claimId,"claim-mismatch");
        if(row.state!=="claimed"){check(row.state===status&&row.result===summary&&row.archive_ref===archiveRef,"receipt-conflict");return toRow(row);}
        check(finish.run(status,summary,archiveRef,stamp(),tenant,key).changes===1,"unconfirmed-receipt");
        return toRow(get.get(tenant,key));
      });
    },
    close:()=>db.close(),
  });
}
