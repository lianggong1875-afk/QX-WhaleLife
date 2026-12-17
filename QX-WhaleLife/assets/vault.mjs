// Asset authority: batches, names and content hashes are private to an owner.
// None of the below functions exposes a filesystem path to a picker or renderer.
import {randomBytes,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,openSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {MiB,maxFile,maxBatch,maxCount,sha,okHash,risky,acceptFile,reject,IntakeError} from './asset-format.mjs';
import {localDirectory,importDirectory} from './sqlite-snapshot.mjs';
import {transaction} from './private-store.mjs';

const APP=0x51584131, stale=48*3600000;
export const rescanHint='源文件缺失、内容已改变或不再可导入。请恢复原目录和文件后重试，或取消该批次，重新预览。';
const schema= `
  CREATE TABLE IF NOT EXISTS ax_batch(
    owner TEXT, batchId TEXT, sourceId TEXT NOT NULL, createdAt INTEGER NOT NULL, touched INTEGER NOT NULL,
    state TEXT NOT NULL, digest TEXT, seq INTEGER, count INTEGER DEFAULT 0, bytes INTEGER DEFAULT 0,
    skipped INTEGER DEFAULT 0, selection TEXT, report TEXT, PRIMARY KEY(owner,batchId), UNIQUE(owner,seq)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_skip(
    owner TEXT, batchId TEXT, reason TEXT, num INTEGER NOT NULL,
    PRIMARY KEY(owner,batchId,reason), FOREIGN KEY(owner,batchId) REFERENCES ax_batch ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_rejected(
    owner TEXT, batchId TEXT, ref TEXT,
    PRIMARY KEY(owner,batchId,ref), FOREIGN KEY(owner,batchId) REFERENCES ax_batch ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_object(
    owner TEXT, hash TEXT, size INTEGER NOT NULL, PRIMARY KEY(owner,hash)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_part(
    owner TEXT, hash TEXT, part INTEGER, body BLOB NOT NULL, PRIMARY KEY(owner,hash,part),
    FOREIGN KEY(owner,hash) REFERENCES ax_object ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ax_entry(
    owner TEXT, batchId TEXT, id TEXT, name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL,
    hash TEXT NOT NULL, size INTEGER NOT NULL, warning TEXT NOT NULL, prior TEXT, PRIMARY KEY(owner,batchId,id),
    FOREIGN KEY(owner,hash) REFERENCES ax_object, FOREIGN KEY(owner,batchId) REFERENCES ax_batch ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ax_versions ON ax_entry(owner,id,batchId);
  CREATE INDEX IF NOT EXISTS ax_references ON ax_entry(owner,hash);
  CREATE VIEW IF NOT EXISTS ax_active AS
    SELECT e.*,b.sourceId,b.seq FROM ax_entry e JOIN ax_batch b USING(owner,batchId)
    WHERE b.state='committed' AND NOT EXISTS(
      SELECT 1 FROM ax_entry t JOIN ax_batch u USING(owner,batchId)
      WHERE t.owner=e.owner AND t.id=e.id AND u.state='committed' AND u.seq>b.seq
    );
`;
const publicEntry='batchId,sourceId,id,name,kind,mime,hash,size,warning';
const checkKey=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/u.test(x);
function trustedFile(path){
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(stat&&(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1))reject('unsafe-store');
  return stat;
}
function openStore(root){
  const path=join(root,'qx-assets.sqlite');
  const stat=trustedFile(path);
  for(const suffix of ['-wal','-shm','-journal'])if(trustedFile(path+suffix)&&!stat)reject('orphan-sidecar');
  if(!stat){
    try{closeSync(openSync(path,'wx',0o600));}
    catch(e){if(e.code!=='EEXIST'||!trustedFile(path))throw e;}
  }
  const db=new DatabaseSync(path,{allowExtension:false});
  try{
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
    if(!stat?.size)db.exec('PRAGMA auto_vacuum=INCREMENTAL');
    transaction(db,()=>{
      const app=db.prepare('PRAGMA application_id').get().application_id;
      if(!app && !db.prepare('SELECT count(*) AS n FROM sqlite_schema').get().n){
        db.exec('PRAGMA application_id='+APP+'; PRAGMA user_version=1');
      }else if(app!==APP || db.prepare('PRAGMA user_version').get().user_version!==1)reject('wrong-store');
      db.exec(schema);
    });
    db.exec('PRAGMA secure_delete=ON;');
    return db;
  }catch(e){db.close();throw e;}
}
export function openAssetVault(dataRoot,owner='native-desktop-owner',{now=Date.now}={}){
  if(!checkKey(owner)||risky(owner)||typeof now!=='function')reject('invalid-owner');
  const root=localDirectory(dataRoot,true);
  const db=openStore(root);
  const statements=new Map();
  function sql(q){
    if(!statements.has(q))statements.set(q,db.prepare(q));
    return statements.get(q);
  }
  const tx=transaction.bind(null,db);
  function batch(id,...states){
    if(!okHash(id))reject('unknown-batch');
    const b=sql('SELECT * FROM ax_batch WHERE owner=? AND batchId=?').get(owner,id);
    if(!b)reject('unknown-batch');
    if(states.length&&!states.includes(b.state))reject('wrong-batch-state');
    if(['open','preview'].includes(b.state)&&b.touched<now()-stale)reject('staging-expired');
    return b;
  }
  function batches(){
    return sql('SELECT batchId,sourceId,createdAt,state,count,bytes,skipped,digest FROM ax_batch WHERE owner=? ORDER BY createdAt DESC,rowid DESC').all(owner);
  }
  function list(kinds=[]){
    const filter=kinds.length?' AND kind IN ('+kinds.map(()=>'?').join(',')+')':'';
    return sql('SELECT '+publicEntry+' FROM ax_active WHERE owner=?'+filter+' ORDER BY name,sourceId').all(owner,...kinds);
  }
  function lookup(id){
    if(!okHash(id))return null;
    return sql('SELECT '+publicEntry+' FROM ax_active WHERE owner=? AND id=?').get(owner,id)??null;
  }
  // Objects are paged to avoid reading a complete album (or even a whole file)
  // during verification. A corrupt existing object is never silently replaced.
  function verify(item,collect=false){
    if(!Number.isSafeInteger(item.size)||item.size<1||item.size>maxFile)reject('corrupt-object');
    const h=createHash('sha256'),out=collect?Buffer.alloc(item.size):null;
    let part=0,offset=0;
    for(const row of sql('SELECT part,body FROM ax_part WHERE owner=? AND hash=? ORDER BY part').iterate(owner,item.hash)){
      if(row.part!==part++||row.body.byteLength>MiB||offset+row.body.length>item.size)reject('corrupt-object');
      h.update(row.body);if(out)out.set(row.body,offset);offset+=row.body.length;
    }
    if(offset!==item.size||h.digest('hex')!==item.hash)reject('corrupt-object');
    return out;
  }
  function read(id,maxBytes=maxFile){
    return tx(()=>{
      const item=lookup(id);
      if(!item)reject('inactive-asset');
      if(!Number.isSafeInteger(maxBytes)||maxBytes<1||item.size>maxBytes)reject('read-size');
      return verify(item,true);
    },false);
  }
  function dropOrphans(){
    return sql('DELETE FROM ax_object WHERE owner=? AND NOT EXISTS (SELECT 1 FROM ax_entry e WHERE e.owner=ax_object.owner AND e.hash=ax_object.hash)').run(owner).changes;
  }
  function clearSkips(batchId){
    sql('DELETE FROM ax_skip WHERE owner=? AND batchId=?').run(owner,batchId);
    sql('DELETE FROM ax_rejected WHERE owner=? AND batchId=?').run(owner,batchId);
  }
  function discard(batchId){
    sql('DELETE FROM ax_entry WHERE owner=? AND batchId=?').run(owner,batchId);
    clearSkips(batchId);
  }
  function expire(){
    return tx(()=>{
      const expired=sql("UPDATE ax_batch SET state='expired' WHERE owner=? AND state IN ('open','preview') AND touched<? RETURNING batchId").all(owner,now()-stale);
      for(const {batchId} of expired)discard(batchId);
      if(expired.length)dropOrphans();
      return expired.length;
    });
  }
  function begin(sourceId='upload'){
    if(typeof sourceId!=='string'||!/^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,95}$/u.test(sourceId)||sourceId.trim()!==sourceId||risky(sourceId))reject('invalid-source');
    expire();
    return tx(()=>{
      if(sql("SELECT count(*) AS n FROM ax_batch WHERE owner=? AND state IN ('open','preview')").get(owner).n>=16)reject('staging-full');
      const batchId=randomBytes(32).toString('hex'),at=now();
      sql("INSERT INTO ax_batch(owner,batchId,sourceId,createdAt,touched,state) VALUES(?,?,?,?,?,'open')").run(owner,batchId,sourceId,at,at);
      return {batchId};
    });
  }
  function resume(batchId,sourceId){
    return tx(()=>{
      const b=batch(batchId,'open');
      if(sourceId!==undefined&&sourceId!==b.sourceId)reject('source-changed');
      // 一轮重扫复用已写入的对象，跳过统计只属于本轮。
      clearSkips(batchId);
      sql('UPDATE ax_batch SET skipped=0,touched=? WHERE owner=? AND batchId=?').run(now(),owner,batchId);
      return {batchId};
    });
  }
  function recordSkip(batchId,reason,name){
    return tx(()=>{
      const b=batch(batchId,'open');
      if(typeof name==='string'&&name.length<=4096){
        const ref=sha(JSON.stringify([batchId,name,reason]));
        const done=sql('INSERT INTO ax_rejected VALUES(?,?,?) ON CONFLICT DO NOTHING').run(owner,batchId,ref);
        if(!done.changes)return {ok:false,reason,resumed:true};
      }
      if(b.count+b.skipped>=maxCount)reject('batch-limit');
      sql('INSERT INTO ax_skip VALUES(?,?,?,1) ON CONFLICT(owner,batchId,reason) DO UPDATE SET num=num+1').run(owner,batchId,reason);
      sql('UPDATE ax_batch SET skipped=skipped+1,touched=? WHERE owner=? AND batchId=?').run(now(),owner,batchId);
      return {ok:false,reason};
    });
  }
  function stage(batchId,{name,mime,kind,warning,bytes}){
    const b=batch(batchId,'open'),sourceId=b.sourceId;
    // Domain-separate exact names so a new spelling cannot take over an old normalized ID.
    const legacy=sha(JSON.stringify([owner,sourceId,name.normalize('NFC').toLowerCase()]));
    const legacyName=(lookup(legacy)??sql('SELECT name FROM ax_entry WHERE owner=? AND id=? ORDER BY rowid DESC LIMIT 1').get(owner,legacy))?.name;
    const id=legacyName===name?legacy:sha(JSON.stringify(['asset-name-v2',owner,sourceId,name]));
    const hash=sha(bytes),size=bytes.length;
    if(!size||size>maxFile)reject('invalid-size');
    const item={batchId,sourceId,id,name,kind,mime,hash,size,warning};
    const previous=sql('SELECT name,hash,warning FROM ax_entry WHERE owner=? AND batchId=? AND id=?').get(owner,batchId,id);
    if(previous){
      if(previous.name!==name||previous.hash!==hash||previous.warning!==warning)reject('source-conflict');
      return {ok:true,item,resumed:true};
    }
    if(b.count+b.skipped>=maxCount||b.bytes+size>maxBatch)reject('batch-limit');
    const pending=sql("SELECT sum(bytes) AS bytes FROM ax_batch WHERE owner=? AND state IN ('open','preview')").get(owner);
    if(pending.bytes+size>2*maxBatch)reject('staging-full');
    const inserted=sql('INSERT INTO ax_object VALUES(?,?,?) ON CONFLICT(owner,hash) DO NOTHING').run(owner,hash,size);
    if(inserted.changes){
      const add=sql('INSERT INTO ax_part VALUES(?,?,?,?)');
      for(let i=0;i<size;i+=MiB)add.run(owner,hash,i/MiB,bytes.subarray(i,i+MiB));
    }
    const prior=lookup(id)?.batchId??null;
    sql('INSERT INTO ax_entry VALUES(?,?,?,?,?,?,?,?,?,?)').run(owner,batchId,id,name,kind,mime,hash,size,warning,prior);
    sql('UPDATE ax_batch SET count=count+1,bytes=bytes+?,touched=? WHERE owner=? AND batchId=?').run(size,now(),owner,batchId);
    return {ok:true,item};
  }
  function append(batchId,input){
    let accepted;
    try{accepted=acceptFile(input);}
    catch(e){if(e instanceof IntakeError)return recordSkip(batchId,e.code,input?.name);throw e;}
    return tx(()=>stage(batchId,accepted));
  }
  function summary(b){
    const {batchId}=b;
    const items=sql('SELECT e.batchId,b.sourceId,e.id,e.name,e.kind,e.mime,e.hash,e.size,e.warning,e.prior FROM ax_entry e JOIN ax_batch b USING(owner,batchId) WHERE owner=? AND batchId=? ORDER BY name,id').all(owner,batchId);
    const skipped=sql('SELECT reason,num AS count FROM ax_skip WHERE owner=? AND batchId=? ORDER BY reason').all(owner,batchId);
    const digest=sha(JSON.stringify([owner,batchId,b.sourceId,items,skipped]));
    let bytes=0,filtered=0;const byKind={};
    for(const item of items){
      const k=byKind[item.kind]??={count:0,bytes:0};
      k.count++;k.bytes+=item.size;bytes+=item.size;if(item.warning)filtered++;
    }
    if(b.bytes!==bytes||b.count!==items.length||skipped.reduce((x,s)=>x+s.count,0)!==b.skipped)reject('corrupt-preview');
    return {batchId,sourceId:b.sourceId,digest,items,skipped,summary:{count:b.count,bytes,byKind,filtered,skipped:b.skipped}};
  }
  function seal(batchId,{scanned,readOnly=false}={}){
    return tx(()=>{
      const b=batch(batchId,'open','preview');
      if(readOnly&&b.state!=='preview')reject('not-sealed');
      const s=summary(b);
      if(scanned!==undefined){
        if(!Array.isArray(scanned)||scanned.length>maxCount)reject('invalid-selection');
        const seen=new Set(scanned);
        if(seen.size!==s.items.length||s.items.some(item=>!seen.has(item.id)))reject('source-changed');
      }
      if(b.state==='preview'&&b.digest!==s.digest)reject('corrupt-preview');
      if(b.state==='open')sql("UPDATE ax_batch SET state='preview',digest=?,touched=? WHERE owner=? AND batchId=?").run(s.digest,now(),owner,batchId);
      for(const item of s.items)delete item.prior;
      return s;
    },!readOnly);
  }
  function confirm(batchId,digest,ids){
    if(!okHash(digest))reject('bad-digest');
    if(ids!==undefined&&(!Array.isArray(ids)||!ids.length||ids.length>maxCount||!ids.every(okHash)||new Set(ids).size!==ids.length))reject('invalid-selection');
    // Null means "all items in the sealed snapshot". Compare that intent with
    // the canonical selection stored below, not with the literal request form.
    const selection=ids===undefined?null:sha(JSON.stringify([...ids].sort()));
    return tx(()=>{
      const b=batch(batchId,'preview','committed');
      if(b.digest!==digest)reject('bad-digest');
      if(b.state==='committed'){
        const report=JSON.parse(b.report);
        let same=selection===null?report.excluded===0:b.selection===selection;
        // Older implicit-all receipts stored hash(null), and discarded unchanged entries.
        // Accept a differently written replay only when the original full ID set is provable.
        if(!same&&selection!==null&&b.selection===sha('null')&&report.excluded===0&&report.unchanged===0){
          const stored=sql('SELECT id FROM ax_entry WHERE owner=? AND batchId=? ORDER BY id').all(owner,batchId);
          same=stored.length===report.count&&sha(JSON.stringify(stored.map(row=>row.id)))===selection;
        }
        if(!same)reject('selection-changed');
        return report;
      }
      const s=summary(b);
      if(s.digest!==digest)reject('corrupt-preview');
      const wanted=new Set(ids??s.items.map(i=>i.id));
      if(!wanted.size||s.items.filter(i=>wanted.has(i.id)).length!==wanted.size)reject('invalid-selection');
      const seen=new Set();
      let imported=0,bytes=0;const byKind={};
      for(const item of s.items){
        if(wanted.has(item.id)){
          bytes+=item.size;
          const k=byKind[item.kind]??={count:0,bytes:0};k.count++;k.bytes+=item.size;
          if(!seen.has(item.hash)){verify(item);seen.add(item.hash);}
          const current=lookup(item.id);
          if(current?.hash!==item.hash||current?.name!==item.name||current?.warning!==item.warning){
            if((current?.batchId??null)!==item.prior)reject('stale-preview');
            imported++;continue;
          }
        }
        sql('DELETE FROM ax_entry WHERE owner=? AND batchId=? AND id=?').run(owner,batchId,item.id);
      }
      const at=now(),count=wanted.size;
      const storedSelection=sha(JSON.stringify([...wanted].sort()));
      const report={batchId,sourceId:b.sourceId,digest,count,bytes,imported,unchanged:count-imported,
        objects:seen.size,byKind,skipped:b.skipped,excluded:s.items.length-count,verified:true,checkedAt:at,
        filtered:s.items.filter(i=>wanted.has(i.id)&&i.warning).length,reasons:s.skipped};
      const seq=sql('SELECT coalesce(max(seq),0)+1 AS n FROM ax_batch WHERE owner=?').get(owner).n;
      sql("UPDATE ax_batch SET state='committed',count=?,bytes=?,seq=?,selection=?,report=?,touched=? WHERE owner=? AND batchId=?")
        .run(count,bytes,seq,storedSelection,JSON.stringify(report),at,owner,batchId);
      clearSkips(batchId);
      dropOrphans();
      return report;
    });
  }
  function undo(batchId,state,{openOnly=false}={}){
    return tx(()=>{
      if(!okHash(batchId))reject('unknown-batch');
      const b=sql('SELECT * FROM ax_batch WHERE owner=? AND batchId=?').get(owner,batchId);
      if(!b)reject('unknown-batch');
      if(openOnly&&b.state!=='open')return;
      if(b.state===state)return {batchId,state,released:0,restored:0};
      if(state==='retracted'?b.state!=='committed':!['open','preview'].includes(b.state))reject('wrong-batch-state');
      const changed=state==='retracted'?sql('SELECT id FROM ax_active WHERE owner=? AND batchId=?').all(owner,batchId):[];
      sql('UPDATE ax_batch SET state=?,touched=? WHERE owner=? AND batchId=?').run(state,now(),owner,batchId);
      discard(batchId);
      let restored=0;
      for(const {id} of changed){
        const previous=lookup(id);
        if(previous){verify(previous);restored++;}
      }
      return {batchId,state,released:dropOrphans(),restored};
    });
  }
  function previewFiles(files,sourceId){
    if(!Array.isArray(files)||files.length>maxCount)reject('invalid-files');
    const {batchId}=begin(sourceId);
    try{for(const file of files)append(batchId,file);return seal(batchId);}
    catch(e){undo(batchId,'cancelled',{openOnly:true});throw e;}
  }
  function previewDirectory(dir,{sourceId,resume:checkpoint,onBegin}={}){
    const source=localDirectory(dir);
    const label=sourceId??'dir-'+sha(process.platform==='win32'?source.toLowerCase():source);
    const {batchId}=checkpoint==null?begin(label):resume(checkpoint,label);
    try{
      onBegin?.(batchId);
      // Only count names from fully committed file/album transactions.
      const scanned=[];
      importDirectory(source,root,{
        skip:(reason,name)=>recordSkip(batchId,reason,name),
        stageSource:entries=>{
          const pending=[];
          tx(()=>{for(const entry of entries)pending.push(stage(batchId,entry).item.id);});
          scanned.push(...pending);
        }
      });
      return seal(batchId,{scanned});
    }catch(e){
      if(checkpoint==null)undo(batchId,'cancelled',{openOnly:true});
      throw e;
    }
  }
  function audit(){
    return tx(()=>{
      const entries=list(),seen=new Set();
      let bytes=0;
      for(const row of entries)if(!seen.has(row.hash)){verify(row);seen.add(row.hash);bytes+=row.size;}
      return {count:entries.length,objects:seen.size,bytes,verified:true};
    },false);
  }
  try{expire();}catch(e){db.close();throw e;}
  return {db,owner,begin,resume,append,seal,previewFiles,previewDirectory,confirm,list,lookup,read,batches,audit,
    cancel:id=>undo(id,'cancelled'),retract:id=>undo(id,'retracted'),
    report:id=>{const b=batch(id,'committed','retracted');return {...JSON.parse(b.report),state:b.state};},
    cleanup(){expire();db.exec('PRAGMA incremental_vacuum');},
    close(){if(db.isOpen)db.close();}};
}
