// Disposable semantic index. Authoritative memory and scope decisions stay in
// the private ledger. No transcript, source path, or provider response is stored.
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {closeSync, lstatSync, mkdirSync, openSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {vectorCosine} from '../memory-v07/providers.mjs';
import {matchesClaim} from '../migration/recall.mjs';
import {
  CLOUD_DEFAULTS, CLOUD_APP_ID, digest, integer, day, unsafeText,
  embeddingPayload, embeddings, vectorBytes, catalogue, compareIndex,
  auditCloudIndex, semanticExcerpt, recallValue, appendRecallItems,
} from './cloud-format.mjs';

export {CLOUD_DEFAULTS, auditCloudIndex, semanticExcerpt, recallValue, appendRecallItems};
const appId = CLOUD_APP_ID;
const errors = Object.freeze({
  limit:'今天的语义请求额度已用完，暂用本地检索。',
  unavailable:'服务无响应或返回格式不符，暂用本地检索。',
  uncertain:'部分向量请求结果不明，手动重试可能重复计费。',
  denied:'语义服务已暂停，本地记忆仍然有效。',
  credentials:'无法在当前系统账户下读取密钥，请重新配置。',
  rerank:'重排未及时完成，只保留高相似度结果。',
  rejected:'服务拒绝了请求，请检查地址、密钥、模型和额度。',
});
const errorCode = error => Object.hasOwn(errors,error?.message) ? error.message : 'unavailable';

function validated(input, previous, hasOldSecret) {
  const cfg = {};
  for (const key of Object.keys(CLOUD_DEFAULTS)) cfg[key] = input[key] ?? previous[key];
  cfg.fullChunks=cfg.fullChunks===true;
  if (![cfg.enabled,cfg.rerank,cfg.autoSync].every(v => typeof v === 'boolean') ||
      !integer(cfg.syncMinutes,1,10080) || !integer(cfg.dimensions,1,8192) ||
      !integer(cfg.dailyLimit,0,100000) ||
      ![cfg.embeddingModel,cfg.rerankModel].every(x =>
        typeof x === 'string' && /^[A-Za-z0-9_][A-Za-z0-9/:._-]{0,159}$/u.test(x)))
    throw Error('请检查模型名称、向量维度、同步间隔和每日预算。');
  let url;
  try {
    if (typeof cfg.baseUrl !== 'string' || cfg.baseUrl.length > 1024 || /[\s\\?#]/u.test(cfg.baseUrl)) throw Error();
    url = new URL(cfg.baseUrl);
    if (url.username || url.password || !/^[A-Za-z0-9/._~-]*$/u.test(url.pathname) ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port)))
      throw Error();
  } catch {throw Error('请填写 HTTPS 服务地址或本机环回地址，不要在网址中填写凭据。');}
  cfg.baseUrl = url.href.replace(/\/+$/u,'');
  if (input.apiKey != null && typeof input.apiKey !== 'string') throw Error('密钥格式无效。');
  const supplied = input.apiKey?.trim() || '';
  const keep = !supplied && hasOldSecret && previous.baseUrl === cfg.baseUrl;
  if ((supplied && !/^[!-~]{1,2048}$/u.test(supplied)) ||
      (cfg.enabled && url.protocol === 'https:' && !keep && !supplied) ||
      (hasOldSecret && previous.baseUrl !== cfg.baseUrl && !supplied))
    throw Error('新服务需要单独填写密钥，旧密钥不会转发。');
  if (/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{8,}/u.test([cfg.baseUrl,cfg.embeddingModel,cfg.rerankModel].join(' ')))
    throw Error('请只在密钥栏填写凭据。');
  return {cfg,supplied,keep};
}

// DPAPI CurrentUser. Secret bytes are piped, never placed in arguments, env,
// exception text, or a temporary file. Other OSes rely on file mode 0600.
function credential(bytes, encode) {
  if (!bytes?.length || process.platform !== 'win32') return Buffer.from(bytes || []);
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    "$a=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
    "$b=[Security.Cryptography.ProtectedData]::" + (encode ? 'Protect' : 'Unprotect') +
    "($a,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);" +
    "[Console]::Out.Write([Convert]::ToBase64String($b))";
  const exe = join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const child = spawnSync(exe,['-NoProfile','-NonInteractive','-Command',script],{
    input:Buffer.from(bytes).toString('base64'),windowsHide:true,timeout:10000,maxBuffer:32768,
  });
  if (child.status !== 0 || !child.stdout?.length) throw Error('credentials');
  const result = Buffer.from(child.stdout.toString('ascii').trim(),'base64');
  if (!result.length) throw Error('credentials');
  return result;
}

function database(dir) {
  if (!isAbsolute(dir)) throw Error('private-directory-required');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file = join(dir,'qx-semantic.sqlite');
  if (!lstatSync(dir).isDirectory()) throw Error('private-directory-required');
  try {closeSync(openSync(file,'wx',0o600));} catch (e) {if (e.code !== 'EEXIST') throw e;}
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || (process.platform !== 'win32' && (info.mode & 0o077)))
    throw Error('unsafe-semantic-file');
  for (const suffix of ['-journal','-wal','-shm']) {
    const extra=lstatSync(file+suffix,{throwIfNoEntry:false});
    if (extra && (!extra.isFile() || extra.nlink!==1)) throw Error('unsafe-semantic-journal');
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=2500; PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
    const id = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (id === appId ? version !== 1 : id || version || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
      throw Error('unknown-semantic-file');
    db.exec(`PRAGMA application_id=${appId}; PRAGMA user_version=1;
      CREATE TABLE IF NOT EXISTS settings (
        scope TEXT PRIMARY KEY, generation TEXT NOT NULL, cfg TEXT NOT NULL, secret BLOB NOT NULL,
        synced INTEGER, lastError TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS attempts (
        scope TEXT NOT NULL, day INTEGER NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(scope,day)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS vectors (
        scope TEXT NOT NULL, fingerprint TEXT NOT NULL, data BLOB,
        pendingSince INTEGER, ticket TEXT,
        PRIMARY KEY(scope,fingerprint)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS vector_sources (
        scope TEXT NOT NULL, source TEXT NOT NULL, part INTEGER NOT NULL,
        version INTEGER NOT NULL, locator TEXT NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(scope,source,part)
      ) STRICT, WITHOUT ROWID;
      COMMIT`);
  } catch (error) {db.close();throw error;}
  return db;
}

async function jsonResponse(res) {
  const max = 3*1024*1024;
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > max ||
      !res.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await res.body?.cancel();
    throw Error(res.status >= 400 && res.status < 500 ? 'rejected' : 'unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw Error('unavailable');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const sameSource=(a,b)=>a?.id===b.id&&a.version===b.version&&a.part===b.part;

/**
 * All inputs except configure() and search text come from the private host.
 * readRecords is a synchronous AUTHORITATIVE snapshot, NOT an upload array.
 * The host's one scheduler calls sync() when status().due or on new memories.
 */
export function openCloudMemory({dir,scope,readRecords,allow=()=>true,now=Date.now,fetchImpl=globalThis.fetch,timeoutMs=8000}) {
  if (typeof scope !== 'string' || !scope.trim() || typeof readRecords !== 'function' ||
      typeof allow !== 'function' || !integer(timeoutMs,50,30000)) throw Error('invalid-semantic-binding');
  const sid = digest(scope), db = database(dir);
  let controller = new AbortController(), closed = false, keyCache, job;
  const lookups = new Map();
  const configRow = db.prepare('SELECT * FROM settings WHERE scope=?');
  const running = db.prepare('SELECT generation FROM settings WHERE scope=?');
  const used = db.prepare('SELECT count FROM attempts WHERE scope=? AND day=?');
  const bindSource=db.prepare('INSERT OR REPLACE INTO vector_sources VALUES(?,?,?,?,?,?)');
  const bind=({source,part,version,locator,fingerprint})=>bindSource.run(sid,source,part,version,locator,fingerprint);
  const unlink=db.prepare('DELETE FROM vector_sources WHERE scope=? AND source=? AND part=?');
  const retryable=db.prepare('SELECT fingerprint FROM vectors WHERE scope=? AND data IS NULL AND (pendingSince IS NULL OR pendingSince<?)');
  const hasVectors=db.prepare('SELECT fingerprint FROM vectors WHERE scope=? AND data IS NOT NULL');
  const prune = db.prepare('DELETE FROM vectors WHERE scope=? AND fingerprint=?');
  const claim = db.prepare('INSERT OR IGNORE INTO vectors(scope,fingerprint,pendingSince,ticket) VALUES(?,?,?,?)');
  const store = db.prepare('UPDATE vectors SET data=?,pendingSince=NULL,ticket=NULL WHERE scope=? AND fingerprint=? AND ticket=?');
  const fail = db.prepare('UPDATE vectors SET pendingSince=0 WHERE scope=? AND ticket=?');
  const spend = db.prepare('INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(scope,day) DO UPDATE SET count=count+1');
  const update = db.prepare('UPDATE settings SET lastError=?,synced=COALESCE(?,synced) WHERE scope=? AND generation=?');
  const vectors = db.prepare('SELECT fingerprint,data FROM vectors WHERE scope=? AND data IS NOT NULL');
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {const result = fn();db.exec('COMMIT');return result;}
    catch (e) {db.exec('ROLLBACK');throw e;}
  }
  function config() {
    const row = configRow.get(sid);
    return row ? {...row,cfg:JSON.parse(row.cfg)} : {cfg:CLOUD_DEFAULTS};
  }
  function enabled(auto=false) {
    if(closed)return false;
    const {cfg}=config();
    return cfg.enabled&&(!auto||cfg.autoSync)&&allow(scope)===true;
  }
  function current(c) {
    return !closed && c.cfg.enabled && running.get(sid)?.generation === c.generation && allow(scope) === true;
  }
  function rotate() {
    keyCache = null;
    const old = controller;
    controller = new AbortController();
    lookups.clear();job=null;
    old.abort();
  }
  function write(cfg,secret,previous,clear,knownKey) {
    const generation=randomUUID();
    tx(()=>{
      if (running.get(sid)?.generation !== previous.generation) throw Error('配置已更改，请刷新。');
      db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?,?,NULL,NULL)')
        .run(sid,generation,JSON.stringify(cfg),secret);
      if(clear){
        db.prepare('DELETE FROM vectors WHERE scope=?').run(sid);
        db.prepare('DELETE FROM vector_sources WHERE scope=?').run(sid);
      }
    });
    rotate();
    if (cfg.enabled && knownKey) keyCache={generation,key:knownKey};
    return status();
  }
  function configure(input) {
    const previous=config(), {cfg,supplied,keep}=validated(input,previous.cfg,previous.secret?.length);
    const knownKey=supplied || (keep && keyCache?.generation===previous.generation ? keyCache?.key : null);
    if(knownKey?.length>=8 && JSON.stringify(cfg).includes(JSON.stringify(knownKey).slice(1,-1)))
      throw Error('请只在密钥栏填写凭据。');
    const secret=keep ? previous.secret : credential(Buffer.from(supplied),true);
    return write(cfg,secret,previous,['baseUrl','embeddingModel','dimensions'].some(key=>cfg[key]!==previous.cfg[key]),knownKey);
  }
  function revoke() {
    const previous=config();
    return write({...previous.cfg,enabled:false},Buffer.alloc(0),previous,true);
  }
  const records=(c,criteria)=>catalogue(scope,c.cfg,
    criteria?readRecords().filter(row=>row&&matchesClaim(row,criteria)):readRecords(),now()).blocks;
  function status({verify=true}={}) {
    const c=config(),time=now(),snapshot=catalogue(scope,c.cfg,readRecords(),time);
    const diff=compareIndex(db,snapshot,c.cfg,time,{verify});
    const usedToday=used.get(sid,day(time))?.count??0;
    const changed=diff.summary.coverage.missing||diff.prune.size||diff.link.length||diff.unlink.length;
    const next=c.cfg.enabled && c.cfg.autoSync ?
      (!c.synced || (changed && !c.lastError) ? 0 : c.synced+c.cfg.syncMinutes*60000) : null;
    return {...c.cfg,revision:c.generation??0,hasKey:!!c.secret?.length,usedToday,...diff.summary,lastErrorCode:c.lastError??null,
      lastSyncAt:c.synced??null,nextSyncAt:next,due:next!==null && next<=time && usedToday<c.cfg.dailyLimit && current(c),
      lastError:errors[c.lastError]??(diff.summary.uncertain ? errors.uncertain : null)};
  }
  function auth(c) {
    if(!c.secret?.length) return {};
    if(keyCache?.generation!==c.generation) keyCache={generation:c.generation,key:credential(c.secret,false).toString('utf8')};
    if(!/^[!-~]{1,2048}$/u.test(keyCache.key)) throw Error('credentials');
    return {Authorization:'Bearer '+keyCache.key};
  }
  async function request(c,endpoint,payload,signal,prepare=()=>true) {
    signal.throwIfAborted();
    const headers={'Content-Type':'application/json',Accept:'application/json',...auth(c)};
    const body=JSON.stringify(payload);
    if(keyCache?.generation===c.generation && keyCache.key.length>=8 && body.includes(JSON.stringify(keyCache.key).slice(1,-1)))
      throw Error('denied');
    const reserved=tx(()=>{
      if(!current(c)) throw Error('denied');
      const d=day(now());
      if((used.get(sid,d)?.count??0)>=c.cfg.dailyLimit) throw Error('limit');
      if(!prepare()) return false;
      spend.run(sid,d);
      db.prepare('DELETE FROM attempts WHERE scope=? AND day<?').run(sid,d-30);
      return true;
    });
    if(!reserved) return null;
    const res = await fetchImpl(c.cfg.baseUrl+'/'+endpoint,{method:'POST',headers,
      body,signal:AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]),
      redirect:'error',credentials:'omit',cache:'no-store'});
    const result=await jsonResponse(res);
    signal.throwIfAborted();
    if(!current(c)) throw Error('denied');
    return result;
  }
  function rememberError(c,err,syncTime=null) {
    if(!closed) update.run(err,syncTime,sid,c.generation);
  }
  async function index(c,signal,manual) {
    if(!current(c)) return {indexed:0,remaining:0,disabled:true};
    let added=0, problem=null;
    try {
      // One claim per content digest, persisted BEFORE provider I/O. An
      // interrupted batch is not silently paid for twice on the next wake.
      const snapshot=catalogue(scope,c.cfg,readRecords(),now());
      const queue=tx(()=>{
        if(!current(c)) throw Error('denied');
        const diff=compareIndex(db,snapshot,c.cfg,now());
        for(const {source,part} of diff.unlink)unlink.run(sid,source,part);
        for(const key of diff.prune)prune.run(sid,key);
        for(const ref of diff.link)bind(ref);
        if(manual && diff.summary.uncertain){
          for(const {fingerprint} of retryable.all(sid,now()-35000)){
            prune.run(sid,fingerprint);
            diff.known.delete(fingerprint);
          }
        }
        return [...snapshot.blocks.values()].filter(row=>!diff.known.has(row.fingerprint));
      });
      while(queue.length) {
        signal.throwIfAborted();
        if(!current(c)) throw Error('denied');
        const fresh=records(c), batch=[];
        let chars=0;
        while(queue.length && batch.length<8 && chars+queue[0].text.length<=16000) {
          const row=queue.shift();
          const currentBlock=fresh.get(row.fingerprint);
          if(currentBlock) {batch.push(currentBlock);chars+=currentBlock.text.length;}
        }
        if(!batch.length) continue;
        const ticket=randomUUID();
        try {
          const response=await request(c,'embeddings',embeddingPayload(c.cfg,batch.map(r=>r.text)),signal,()=>{
            for(const row of batch){
              if(!claim.run(sid,row.fingerprint,now(),ticket).changes) throw Error('denied');
              row.refs.forEach(bind);
            }
            return true;
          });
          const values=embeddings(response,batch.length,c.cfg.dimensions);
          const live=records(c);
          tx(()=>{
            if(!current(c)) throw Error('denied');
            for(const [i,row] of batch.entries()) {
              if(!live.has(row.fingerprint)){
                const removed=db.prepare('DELETE FROM vectors WHERE scope=? AND fingerprint=? AND ticket=?').run(sid,row.fingerprint,ticket);
                if(removed.changes) db.prepare('DELETE FROM vector_sources WHERE scope=? AND fingerprint=?').run(sid,row.fingerprint);
              }
              else if(store.run(vectorBytes(values[i]),sid,row.fingerprint,ticket).changes) added++;
            }
          });
        } catch(e) {
          if(!closed) fail.run(sid,ticket);
          throw e;
        }
      }
    } catch(e) {problem=errorCode(e);}
    if(!current(c)) return {indexed:0,remaining:0,disabled:true};
    rememberError(c,problem,now());
    const result=status();
    return {indexed:result.indexed,added,remaining:result.remaining,uncertain:result.uncertain,lastError:result.lastError};
  }
  function sync({signal,manual=false}={}) {
    if(job) return job;
    const combined=AbortSignal.any([controller.signal,...(signal?[signal]:[])]);
    const promise=index(config(),combined,manual===true).finally(()=>{if(job===promise) job=null;});
    job=promise;
    return promise;
  }
  async function lookup(c,text,signal,limit,deadlineAt,criteria,report={}) {
    if(!current(c)||(used.get(sid,day(now()))?.count??0)>=c.cfg.dailyLimit){report.semantic='skipped';return [];}
    try {
      const before=records(c,criteria);
      if(!before.size || !hasVectors.all(sid).some(v=>before.has(v.fingerprint))){report.semantic='skipped';return [];}
      report.semantic='attempted';
      const response=await request(c,'embeddings',embeddingPayload(c.cfg,[text]),signal);
      const [query]=embeddings(response,1,c.cfg.dimensions);
      report.semantic='used';
      const live=records(c,criteria), hits=[];
      for(const {fingerprint,data} of vectors.iterate(sid)) {
        const row=live.get(fingerprint);
        if(!row || !sameSource(before.get(fingerprint),row)) continue;
        const score=vectorCosine(data,query);
        if(score>=0.40) hits.push({...row,score});
      }
      hits.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
      const seenIds=new Set();
      let ordered=hits.filter(x=>!seenIds.has(x.id)&&seenIds.add(x.id)).slice(0,8),warning=null;
      if(c.cfg.rerank && ordered.length) {
        const documents=ordered.map(row=>[...row.text].slice(0,2000).join(''));
        // deadlineAt is the host's soft limit; the outer abort always wins.
        // Do not spend a second request when too little useful time remains.
        const available=Math.floor(Math.min(timeoutMs, deadlineAt-Date.now()));
        let result;
        if(available>=55) {
          const stop=AbortSignal.any([signal,AbortSignal.timeout(available)]);
          let onAbort;
          try {
            const abort=new Promise((_,reject)=>{
              onAbort=()=>reject(Error('unavailable'));
              if(stop.aborted)onAbort();else stop.addEventListener('abort',onAbort,{once:true});
            });
            result=await Promise.race([request(c,'rerank',{model:c.cfg.rerankModel,query:text,documents,
              return_documents:false,top_n:documents.length},stop),abort]);
          } catch(e) {
            // A revoked grant, caller cancellation or unavailable credential is
            // not a basis for a fallback. No model call is ever retried here.
            if(signal.aborted || !current(c) || ['denied','credentials'].includes(e?.message))throw e;
            warning=e?.message==='limit'?'limit':'rerank';
            report.rerank=stop.aborted && stop.reason?.name==='TimeoutError' ? 'timeout' : 'failed';
          } finally {stop.removeEventListener('abort',onAbort);}
        } else {warning='rerank';report.rerank='skipped';}
        if(warning) ordered=ordered.filter(x=>x.score>=0.65);
        else {
          if(!Array.isArray(result?.results) || !result.results.length || result.results.length>documents.length)
            throw Error('unavailable');
          const seen=new Set();
          ordered=result.results.map(({index,relevance_score:score})=>{
            if(!integer(index,0,documents.length-1) || seen.has(index) || !Number.isFinite(score))
              throw Error('unavailable');
            seen.add(index);return {...ordered[index],score};
          }).filter(x=>x.score>=0.25).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
          report.rerank='used';
        }
      }
      signal.throwIfAborted();
      if(!current(c)) return [];
      const latest=records(c,criteria);
      rememberError(c,warning);
      return ordered.filter(x=>sameSource(latest.get(x.fingerprint),x)).slice(0,limit)
        .map(({id,score,part})=>part?{id,score,part}:{id,score});
    } catch(e) {
      const code=errorCode(e);
      report.semantic=code==='limit'||code==='denied'?'skipped':'failed';
      rememberError(c,code);return [];
    }
  }
  function search(text,{signal,limit=4,deadlineAt=Infinity,criteria={},report={}}={}) {
    if(signal?.aborted || !(deadlineAt===Infinity || (Number.isFinite(deadlineAt)&&deadlineAt>Date.now())) ||
       typeof text!=='string' || !text.trim() || text.length>8000 || unsafeText.test(text) || !integer(limit,1,8))
      {report.semantic='skipped';return Promise.resolve([]);}
    const c=config(), hash=digest(c.generation,text,limit,criteria.subject,criteria.world,criteria.certainty);
    if(lookups.has(hash))return lookups.get(hash).promise.then(rows=>{
      Object.assign(report,lookups.get(hash)?.report??{});return signal?.aborted||!current(c)?[]:rows;
    });
    const combined=AbortSignal.any([controller.signal,...(signal?[signal]:[])]);
    const outcome={};let entry;
    const promise=lookup(c,text,combined,limit,deadlineAt,criteria,outcome).finally(()=>{if(lookups.get(hash)===entry) lookups.delete(hash);});
    entry={promise,report:outcome};lookups.set(hash,entry);
    return promise.then(rows=>{Object.assign(report,outcome);return rows;});
  }
  function close() {if(!closed){closed=true;rotate();db.close();}}
  // Never put the first Windows DPAPI process on the host's 500ms recall path.
  if(process.platform==='win32') {
    const loaded=config();
    if(loaded.cfg.enabled && loaded.secret?.length) {
      try {auth(loaded);} catch {rememberError(loaded,'credentials');}
    }
  }
  return Object.freeze({enabled,status,configure,revoke,sync,search,close,revision:()=>running.get(sid)?.generation??0});
}
