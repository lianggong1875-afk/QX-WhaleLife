import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSync,closeSync,lstatSync} from 'node:fs';
import {id,capId,toPath,descriptor,validateInput,validateManifest,compareVersion,execute,fail} from './sdk.mjs';
const NOT=['paused','disabled','uninstalled'];
const safeScope=s=>toPath(s)&&s!=='current';
const pack=m=>JSON.stringify(m);
const digest=m=>createHash('sha256').update(pack(m)).digest('hex');
const read=m=>JSON.parse(m);
export function openRegistry(file,{now=Date.now}={}){
  if(file!==':memory:'){
    try{closeSync(openSync(file,'wx',0o600));}catch(e){if(e?.code!=='EEXIST')throw e;}
    const s=lstatSync(file);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)fail('invalid-store');
  }
  const db=new DatabaseSync(file);
  let closed=false;
  let sql;
  try{
    db.exec(`PRAGMA busy_timeout=2000;
      CREATE TABLE IF NOT EXISTS module(id TEXT PRIMARY KEY,state TEXT NOT NULL,version TEXT NOT NULL,rev INTEGER NOT NULL,manifest TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS manifest_archive(id TEXT NOT NULL,rev INTEGER NOT NULL,version TEXT NOT NULL,manifest TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(id,rev)) STRICT;
      CREATE TABLE IF NOT EXISTS permission(scope TEXT NOT NULL,module TEXT NOT NULL,capability TEXT NOT NULL,rev INTEGER NOT NULL,PRIMARY KEY(scope,module,capability)) STRICT;
      CREATE TABLE IF NOT EXISTS receipt(id TEXT PRIMARY KEY,scope TEXT NOT NULL,k TEXT NOT NULL,sig TEXT NOT NULL,module TEXT NOT NULL,capability TEXT NOT NULL,version TEXT NOT NULL,created INTEGER NOT NULL,status TEXT NOT NULL,result TEXT,cost INTEGER NOT NULL,UNIQUE(scope,k)) STRICT;
      CREATE TABLE IF NOT EXISTS event(seq INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,type TEXT NOT NULL,source TEXT NOT NULL,scope TEXT NOT NULL,at INTEGER NOT NULL) STRICT;`);
    sql={
      modules:db.prepare('SELECT * FROM module ORDER BY id'),
      module:db.prepare('SELECT * FROM module WHERE id=?'),
      insert:db.prepare('INSERT INTO module VALUES(?,?,?,?,?)'),
      change:db.prepare('UPDATE module SET state=?,rev=?,version=?,manifest=? WHERE id=?'),
      allowed:db.prepare('SELECT rev FROM permission WHERE scope=? AND module=? AND capability=?'),
      archive:db.prepare('INSERT INTO manifest_archive VALUES(?,?,?,?,?)'),
      versions:db.prepare('SELECT count(*) n FROM manifest_archive WHERE id=?'),
      allow:db.prepare('INSERT OR REPLACE INTO permission VALUES(?,?,?,?)'),
      deny:db.prepare('DELETE FROM permission WHERE scope=? AND module=? AND capability=?'),
      denyAll:db.prepare('DELETE FROM permission WHERE module=?'),
      grants:db.prepare('SELECT module,capability,rev FROM permission WHERE scope=? ORDER BY module,capability'),
      allReceipts:db.prepare('SELECT count(*) n FROM receipt'),
      receipt:db.prepare('SELECT * FROM receipt WHERE scope=? AND k=?'),
      receipts:db.prepare('SELECT * FROM receipt WHERE scope=? ORDER BY created DESC,id LIMIT 40'),
      reserve:db.prepare('INSERT INTO receipt VALUES(?,?,?,?,?,?,?,?,?,?,?)'),
      finish:db.prepare('UPDATE receipt SET status=?,result=? WHERE id=?'),
      events:db.prepare('SELECT id,type,source,scope,at FROM event WHERE scope=? ORDER BY seq DESC LIMIT 40'),
      prune:db.prepare('DELETE FROM event WHERE seq <= (SELECT coalesce(max(seq),0)-10000 FROM event)'),
      report:db.prepare("INSERT INTO event(id,type,source,scope,at) VALUES(?,?,?,?,?)"),
    };
  }catch(error){db.close();throw error;}
  function stamp(){
    const at=now();
    if(!Number.isSafeInteger(at)||at<0)fail('invalid-clock',500);
    return at;
  }
  function tx(fn,write=true){
    if(closed)fail('closed',503);
    db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(e){db.exec('ROLLBACK');throw e;}
  }
  function event(scope,type,source){sql.report.run(randomUUID(),type,source,scope,stamp());sql.prune.run();}
  function ready(m,seen=new Set()){
    if(seen.has(m.id))fail('dependency-cycle',409);
    seen.add(m.id);
    for(const expected of m.dependencies){
      const found=sql.module.get(expected.id);
      if(!found||found.state!=='enabled'||found.version!==expected.version)fail('dependency-unavailable',409);
      ready(read(found.manifest),seen);
    }
    seen.delete(m.id);
  }
  function checkDependents(module){
    for(const row of sql.modules.all())if(row.state==='enabled'&&row.id!==module&&read(row.manifest).dependencies.some(d=>d.id===module))
      fail('active-dependent',409);
  }
  function checked(scope,op){
    if(!safeScope(scope))fail('private-scope-required',403);
    if(!op||typeof op!=='object')fail('invalid-operation');
    if(!['read','invoke'].includes(op.action)&&op.confirm!==true)fail('confirmation-required',403);
  }
  function moduleRow(op){
    if(!id(op.module))fail('invalid-module');
    const row=sql.module.get(op.module);
    if(!row||row.state==='uninstalled')fail('unknown-module',404);
    if(!Number.isSafeInteger(op.rev)||op.rev!==row.rev)fail('stale-revision',409);
    return row;
  }
  function register(scope,op,upgrade){
    const m=validateManifest(op.manifest),row=sql.module.get(m.id);
    if(!upgrade&&row&&row.state!=='uninstalled')fail('already-installed',409);
    if(!row&&sql.modules.all().length>=256)fail('registry-full',409);
    if(upgrade&&!row)fail('unknown-module',404);
    if(row){
      if(op.rev!==row.rev)fail('stale-revision',409);
      if(upgrade&&(row.state==='uninstalled'||row.state==='enabled'))fail('disable-before-upgrade',409);
      const old=read(row.manifest);
      if(!upgrade&&m.version===row.version&&digest(m)!==digest(old))fail('same-version-content-changed',409);
      if((upgrade&&compareVersion(m.version,row.version)<=0)||compareVersion(m.version,row.version)<0)fail('version-not-newer',409);
      if(m.dataVersion!==old.dataVersion&&(m.dataVersion!==old.dataVersion+1||m.migration!=='retain-v1'))
        fail('unsupported-config-migration',409);
      checkDependents(m.id);
      if(sql.versions.get(m.id).n>=64)fail('upgrade-history-full',409);
      sql.archive.run(row.id,row.rev,row.version,row.manifest,stamp());
      sql.change.run('disabled',row.rev+1,m.version,pack(m),m.id);
      sql.denyAll.run(m.id);
    }else sql.insert.run(m.id,'disabled',m.version,1,pack(m));
    event(scope,upgrade?'plugin.upgraded':'plugin.installed',m.id);
  }
  function change(scope,op){
    const row=moduleRow(op);
    const next={enable:'enabled',pause:'paused',disable:'disabled',uninstall:'uninstalled'}[op.action];
    if(next===row.state)return;
    if(op.action==='pause'&&row.state!=='enabled')fail('cannot-pause',409);
    if(next==='enabled')ready(read(row.manifest));
    if(NOT.includes(next)){
      checkDependents(row.id);
      sql.denyAll.run(row.id); // resuming explicitly re-grants each capability
    }
    sql.change.run(next,row.rev+1,row.version,row.manifest,row.id);
    event(scope,'plugin.'+next,row.id);
  }
  function grant(scope,op){
    const row=moduleRow(op);
    const m=read(row.manifest);
    if(!capId(op.capability)||!m.capabilities.some(c=>c.id===op.capability))fail('unknown-capability',404);
    if(op.action==='grant'){
      if(row.state!=='enabled')fail('module-inactive',409);
      ready(m);
      sql.allow.run(scope,row.id,op.capability,row.rev);
    }else sql.deny.run(scope,row.id,op.capability);
    event(scope,op.action==='grant'?'permission.granted':'permission.revoked',row.id);
  }
  const viewReceipt=r=>({id:r.id,module:r.module,capability:r.capability,version:r.version,created:r.created,status:r.status,cost:r.cost,
    result:r.result===null?null:read(r.result)});
  function invoke(scope,op,signal){
    if(!capId(op.capability)||!toPath(op.key)||(op.provider!==undefined&&!id(op.provider)))fail('invalid-invocation');
    signal?.throwIfAborted();
    const at=stamp();
    const row=sql.receipt.get(scope,op.key);
    // Include provider choice in the signature, but never store caller arguments.
    const candidates=sql.modules.all().filter(r=>(op.provider===undefined||op.provider===r.id)&&read(r.manifest).capabilities.some(c=>c.id===op.capability));
    const eligible=candidates.filter(r=>r.state==='enabled'&&sql.allowed.get(scope,r.id,op.capability)?.rev===r.rev);
    if(row){
      // Disabling/revoking prevents result replay by this action. Scoped archive
      // listing continues to preserve the owner's previous artifact receipts.
      if(!eligible.some(r=>r.id===row.module&&r.version===row.version))fail('permission-required',403);
      const old=eligible.find(r=>r.id===row.module), m=read(old.manifest);
      if(row.sig!==digest([op.capability,op.provider??null,validateInput(m.capabilities.find(c=>c.id===op.capability),op.input)]))fail('idempotency-conflict',409);
      return viewReceipt(row);
    }
    if(!eligible.length)fail('permission-required',403);
    if(eligible.length!==1)fail('provider-selection-required',409);
    const chosen=eligible[0], m=read(chosen.manifest), c=m.capabilities.find(x=>x.id===op.capability);
    ready(m);
    const payload=validateInput(c,op.input),sig=digest([op.capability,op.provider??null,payload]);
    if(sql.allReceipts.get().n>=20000)fail('receipt-limit',409);
    const rid=randomUUID();
    sql.reserve.run(rid,scope,op.key,sig,chosen.id,c.id,m.version,at,'pending',null,0);
    let state,result;
    try{
      signal?.throwIfAborted();
      result=execute(c,payload,m);
      signal?.throwIfAborted();
      state='completed';
    }catch{state=signal?.aborted?'cancelled':'failed';result=null;}
    sql.finish.run(state,result===null?null:pack(result),rid);
    event(scope,state==='completed'?'activity.completed':state==='cancelled'?'activity.cancelled':'activity.failed',chosen.id);
    return viewReceipt(sql.receipt.get(scope,op.key));
  }
  function snapshot(scope){
    const grants=sql.grants.all(scope);
    return {
      modules:sql.modules.all().map(r=>{
        const m=read(r.manifest);let health='disabled';
        if(r.state==='enabled'){try{ready(m);health='ready';}catch{health='blocked';}}
        return {id:r.id,name:m.name,description:m.description,version:r.version,dataVersion:m.dataVersion,rev:r.rev,state:r.state,health,
          dependencies:m.dependencies,capabilities:r.state==='uninstalled'?[]:m.capabilities.map(descriptor),
          ui:r.state==='enabled'?'/plugins/qx-life/life.html#registry-detail':null};
      }),grants,receipts:sql.receipts.all(scope).map(viewReceipt),events:sql.events.all(scope),
    };
  }
  return {action(scope,op,signal){checked(scope,op);return tx(()=>{
    signal?.throwIfAborted();
    let result;
    switch(op.action){
      case 'read':break;
      case 'install':register(scope,op,false);break;
      case 'upgrade':register(scope,op,true);break;
      case 'enable':case 'pause':case 'disable':case 'uninstall':change(scope,op);break;
      case 'grant':case 'revoke':grant(scope,op);break;
      case 'invoke':result=invoke(scope,op,signal);break;
      default:fail('invalid-operation');
    }
    return {...snapshot(scope),...(result?{result}:{})};
  },op.action!=='read');},close(){if(!closed){closed=true;db.close();}}};
}
