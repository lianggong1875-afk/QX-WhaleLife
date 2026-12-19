/** 记忆仲裁器只读视图、分层投影、失效排除与版本历史查询，不包含写入或裁决逻辑。 */
import {choose} from '../migration/recall.mjs';
import {digest,folded} from '../migration/format.mjs';
import {
  DAY,stable,bad,textOK,integer,within,stamp,unlocated,stateOf,describe,
  retiredSubstrings,privateReference,ownerTurnId,editRef,
} from './arbiter-schema.mjs';

function projectExternalLayers(owner,t,{world,diary},hot,cold,L4){
  if(privateReference(world,owner)){
    for(const a of Array.isArray(world.activities)?world.activities:[]){
      if(a.source!=='owner'||a.kind!=='appointment'||!['scheduled','due'].includes(a.state)||
        !textOK(a.id,100)||!textOK(a.title,180)||stamp(a.dueAt)==null||!privateReference(a,owner))continue;
      if(a.dueAt>t+7*DAY)continue;
      hot.push({id:'world-'+a.id,kind:'commitment',text:a.title,dueAt:a.dueAt,state:a.state,version:a.rev,
        observedAt:stamp(a.createdAt),source:'World',sourceId:a.id,evidence:'plan',heat:5-(a.dueAt-t)/DAY/7});
    }
    for(const d of Array.isArray(world.diaries)?world.diaries:[]){
      if(d?.state==='active'&&textOK(d.date,10))cold.push({id:'world-diary-'+d.date,kind:'diary',
        source:'World',sourceId:d.date,observedAt:stamp(d.at),evidence:'review-only'});
    }
    for(const e of Array.isArray(world.events)?world.events:[]){
      if(textOK(e?.id,200))L4.push({id:'world-event-'+e.id,kind:'receipt',at:stamp(e.at),sourceId:e.id});
    }
  }
  if(diary?.status==='saved'&&textOK(diary.day,10)&&privateReference(diary,owner))
    cold.push({id:'diary-'+diary.day,kind:'diary',sourceId:diary.day,source:'本机日记',evidence:'review-only'});
}

function createExclusionGuard(ctx){
  const {owner,now,stmts}=ctx;
  // This guard has no seven-day cliff. It never returns the wording (or
  // even the memory ID) of a withdrawn, superseded or unconfirmed source.
  return function exclusions(rows){
    if(!Array.isArray(rows))bad('无效原话集合');
    if(!rows.length)return [];
    const key=text=>folded(text).replace(/[\s\p{P}]/gu,'');
    const ids=new Set(),matches=new Set(),t=now();
    const deniedLinks=new Set(stmts.blockedLinks.all(owner,t,t).map(row=>row.receipt));
    const sourceIds=new Set(),short=new Set(),long=new Set();
    for(const row of stmts.blockedSemantic?.all(owner,t,t)??[])sourceIds.add(row.id);
    for(const m of stmts.blocked.iterate(owner,t,t)){
      if(m.externalId)sourceIds.add(m.externalId);
      const needle=key(m.text);
      if(needle)(needle.length<4?short:long).add(needle);
    }
    const contains=retiredSubstrings(long);
    const hasText=short.size>0||long.size>0;
    for(const r of rows){
      if(!textOK(r?.id,256))continue;
      if(!privateReference(r,owner)||typeof r.text!=='string'||r.text.length>64000||r.eligible===false){
        ids.add(r.id);continue;
      }
      const message=r.ref?.messageId??r.ref?.rowId;
      const external=(deniedLinks.size||sourceIds.size)&&r.session&&message?ownerTurnId(r.session,message):null;
      if(deniedLinks.size&&external){
        const receipt='receipt-'+digest([owner,'owner-chat',external]);
        // A correction link is the fallback for messages with no owner receipt.
        if(deniedLinks.has(receipt)||deniedLinks.has('edit-'+digest([owner,external]))&&!stmts.linked.get(owner,receipt)){
          ids.add(r.id);continue;
        }
      }
      const body=hasText?key(r.text):null;
      if(sourceIds.has(external)||short.has(body)||body&&contains(body))matches.add(r.id);
      else matches.delete(r.id);
    }
    for(const id of matches)ids.add(id);
    return [...ids].map(id=>({id}));
  };
}

function viewReason(missing, old, conflict, status, fallback) {
  if (missing) return '旧记录缺少可定位依据';
  if (old) return '旧规则录入，待核对原话';
  if (conflict) return '较新的相关原话含义未确定';
  if (status === 'expired') return '有效期已结束';
  return fallback;
}

function createCoreAccessors(ctx){
  const {owner,now,stmts}=ctx;
  const typed=id=>stmts.claimAt?.get(owner,id);
  const disputeMap=()=>new Map((stmts.contested?.all(owner)??[]).map(r=>[r.memoryId,r.at]));
  const doubtful=(row,at,claim)=>at!=null&&at>=(row.observedAt??row.createdAt)&&
    !claim?.evidenceIds.some(id=>(stmts.evidenceSource.get(owner,id)?.observedAt??0)>at);
  const clearLegacy=(row,manual)=>row.origin==='automatic'&&['owner-statement','owner-edit'].includes(row.evidence)&&
    (manual?!manual.has(row.id):!stmts.confirmed.get(owner,row.id)&&!stmts.explicitOne.get(owner,row.id));

  function originalIds(claim,{channel=null,scope=null}={}){
    const ids=claim?.evidenceIds;
    if(!ids?.length||!stmts.originalSources)return [];
    const live=new Set(stmts.originalSources.all(owner,JSON.stringify(ids),channel,channel,scope).map(r=>r.lineId));
    return ids.filter(id=>live.has(id));
  }
  function find(id){
    if(typeof id!=='string'||!/^mem-[0-9a-f]{40}$/u.test(id))return null;
    const row=stmts.one.get(owner,id);
    if(!row||typed(id)?.state==='withdrawn')return null;
    const {owner:omit,...record}=row;
    return {...record,supersedes:JSON.parse(record.supersedes)};
  }
  function eligible(row,t){
    if(!['superseded','expired'].includes(stateOf(row,t))||
       (row.originalStatus!=='current'&&!stmts.confirmed.get(owner,row.id))||
       row.observedAt!=null&&row.observedAt>t||stmts.activeChild.get(row.id,owner,owner,owner,row.id))return false;
    return !row.externalId||!stmts.activeSibling.get(owner,row.kind,row.sourceId,row.externalId,row.id);
  }
  function view(row,t=now(),disputes=null){
    if(!row)return null;
    const change=describe(stmts.last.get(owner,row.id)),base=stateOf(row,t);
    const rawClaim=typed(row.id),claim=rawClaim&&JSON.parse(rawClaim.body);
    const at=base==='current'
      ?(disputes?disputes.get(row.id):stmts.contestedOne?.get(owner,row.id)?.at)
      :null;
    const conflict=base==='current'&&doubtful(row,at,claim);
    const old=clearLegacy(row),missing=unlocated(row),status=(old||missing||conflict)&&base==='current'?'candidate':base;
    return {...row,status,active:status==='current',version:change.version,
      ...(claim&&{claim,originalIds:originalIds(claim)}),...(old&&{unverified:true}),...(missing&&{unlocated:true}),...(conflict&&{conflict:true}),
      ...(rawClaim?.state.startsWith('evicted')&&{sourceEvicted:true}),
      reason: viewReason(missing, old, conflict, status, change.reason),
      successor:change.successor&&find(change.successor)?change.successor:null,
      canRestore:eligible(row,t)&&within(row,t)};
  }
  function putTime(record,at,claim,temporary,inactive){
    if(!record||!stmts.timePut)return;
    stmts.timePut.run(owner,record.id,at,claim.eventAt??null,claim.eventAt?'day':'unknown',record.observedAt??at,
      record.expiresAt??null,record.createdAt??now(),null,at,inactive?null:at);
  }
  function touchTime(id,at,confirmed){
    if(stmts.timeTouch)stmts.timeTouch.run(at,confirmed?at:null,owner,id);
  }
  function timeOf(id){
    const row=find(id);
    if(!row)return null;
    const side=stmts.timeGet?.get(owner,id),claim=typed(id)?JSON.parse(typed(id).body):row.claim;
    const state=stateOf(row,now()),lastChange=stmts.last.get(owner,id);
    return {id:row.id,status:state,sentAt:side?.sentAt??null,
      eventAt:side?.eventAt??claim?.eventAt??null,eventPrecision:side?.eventPrecision??(claim?.eventAt?'day':'unknown'),
      validFrom:row.observedAt??null,validTo:state==='expired'?row.expiresAt??null:
        row.status==='superseded'?lastChange?.at??null:row.expiresAt??null,recordedAt:row.createdAt,
      importedAt:row.origin==='import'?row.createdAt:side?.importedAt??null,
      lastMentionedAt:side?.lastMentionedAt??null,lastConfirmedAt:side?.lastConfirmedAt??null,
      originalObservedAt:row.originalObservedAt??null,originalExpiresAt:row.originalExpiresAt??null};
  }
  return {typed,disputeMap,doubtful,clearLegacy,originalIds,find,eligible,view,putTime,touchTime,timeOf};
}

function queryHistory(v, id) {
  return v.read(() => {
    const record = v.core.view(v.core.find(id));
    if (!record) return null;
    const entries = v.stmts.log.all(v.owner, id)
      .map(describe)
      .map(c => ({ ...c, successor: c.successor && v.core.find(c.successor) ? c.successor : null }));
    if (record.status === 'expired') {
      entries.push({
        action: 'expired', at: record.expiresAt, actor: 'clock',
        reason: '有效期已结束', successor: null, version: record.version,
      });
    }
    return {
      record, changes: entries,
      predecessors: v.stmts.parents.all(v.owner, id).map(x => x.id).filter(x => v.core.find(x)),
      successors: [...new Set(entries.map(x => x.successor).filter(Boolean))],
    };
  });
}

function projectRowsWith(v, rows, {
  includeLegacy = false, history = false, includeCandidates = false, forAdjudication = false,
} = {}) {
  const needsManual = rows.some(row => row.origin === 'automatic' && ['owner-statement', 'owner-edit'].includes(row.evidence));
  const manual = needsManual ? new Set(v.stmts.explicit.all(v.owner).map(r => r.id)) : new Set();
  const claims = new Map((v.stmts.claimRows?.all(v.owner) ?? []).map(r => [r.id, r]));
  const disputes = v.core.disputeMap();
  const t = v.now();
  return rows.flatMap(row => {
    const proof = claims.get(row.id);
    const unverified = v.core.clearLegacy(row, manual);
    const missing = unlocated(row);
    if (proof?.state === 'withdrawn') return [];
    if ((unverified && !includeLegacy) || (missing && !includeCandidates)) return [];
    const state = stateOf(row, t);
    const claim = proof && JSON.parse(proof.body);
    const doubt = state === 'current' && v.core.doubtful(row, disputes.get(row.id), claim);
    if (doubt && !forAdjudication && !includeCandidates) return [];
    const allowHistory = history && ['superseded', 'expired'].includes(state);
    const allowCandidate = includeCandidates && ['candidate', 'rejected', 'future'].includes(state);
    if (state !== 'current' && !allowHistory && !allowCandidate) return [];
    const { owner: _ignored, ...fixed } = row;
    return [{
      ...fixed,
      supersedes: typeof row.supersedes === 'string' ? JSON.parse(row.supersedes) : row.supersedes,
      status: unverified || doubt || missing ? 'candidate' : state,
      ...(unverified && { unverified: true, reason: '旧规则录入，待核对原话' }),
      ...(missing && { unlocated: true, reason: '旧记录缺少可定位依据' }),
      ...(doubt && { conflict: true, reason: '较新的相关原话含义未确定' }),
      ...(proof && { claim }),
      ...(proof?.state.startsWith('evicted') && { sourceEvicted: true }),
    }];
  });
}

function pagedCurrentRowsWith(v, t, offset, limit) {
  if (limit <= 0) return [];
  const target = offset + limit;
  const out = [];
  let sqlOffset = 0;
  const batchSize = Math.max(32, Math.min(256, target * 2));
  let disputes = null;
  let manual = null;
  const getDisputes = () => { disputes ??= v.core.disputeMap(); return disputes; };
  const getManual = () => { manual ??= new Set(v.stmts.explicit.all(v.owner).map(r => r.id)); return manual; };
  for (;;) {
    const raw = v.stmts.currentRows.all(v.owner, t, t, batchSize, sqlOffset);
    if (!raw.length) break;
    sqlOffset += raw.length;
    for (const row of raw) {
      const proof = v.stmts.claimAt?.get(v.owner, row.id) ?? null;
      if (proof?.state === 'withdrawn') continue;
      const needsManual = row.origin === 'automatic' && ['owner-statement', 'owner-edit'].includes(row.evidence);
      if ((needsManual && v.core.clearLegacy(row, getManual())) || unlocated(row)) continue;
      const claim = proof && JSON.parse(proof.body);
      const contestedAt = v.stmts.contested ? getDisputes().get(row.id) : undefined;
      if (v.core.doubtful(row, contestedAt, claim)) continue;
      const { owner: _ignored, ...fixed } = row;
      out.push({
        ...fixed,
        supersedes: typeof row.supersedes === 'string' ? JSON.parse(row.supersedes) : row.supersedes,
        status: 'current',
        ...(proof && { claim }),
        ...(proof?.state.startsWith('evicted') && { sourceEvicted: true }),
      });
      if (out.length >= target) return out.slice(offset, target);
    }
    if (raw.length < batchSize) break;
  }
  return out.slice(offset, target);
}

function isCacheHit(cached, stamp, t) {
  return Boolean(cached && cached.stamp === stamp && (cached.t === t || (t >= cached.t && t < cached.nextBoundary)));
}

function loadRawRecords(v, { history = false, includeCandidates = false } = {}) {
  const t = v.now();
  const key = `${history ? 1 : 0}:${includeCandidates ? 1 : 0}`;
  const stamp = v.cacheStamp();
  const cached = v.rowsCache.get(key);
  if (isCacheHit(cached, stamp, t)) return cached.selected;
  const rows = history || includeCandidates
    ? v.stmts.allRows.all(v.owner)
    : v.stmts.currentRows.all(v.owner, t, t, -1, 0);
  const selected = projectRowsWith(v, rows, { history, includeCandidates, includeLegacy: includeCandidates });
  // Check both selected rows AND future-scheduled rows (which were excluded by observedAt<=t)
  // so advancing `now` past a future row's observedAt or an active row's expiresAt invalidates the cache.
  const nextExp = v.stmts.nextBoundary.get(v.owner, t, v.owner, t)?.t;
  v.rowsCache.set(key, { stamp, t, nextBoundary: nextExp ?? Infinity, selected });
  return selected;
}

function queryRecords(v, { history = false, includeCandidates = false, offset = 0, limit = -1 } = {}) {
  return v.read(() => {
    const t = v.now();
    const key = `${history ? 1 : 0}:${includeCandidates ? 1 : 0}`;
    const stamp = v.cacheStamp();
    const cached = v.rowsCache.get(key);
    if (isCacheHit(cached, stamp, t)) {
      const slice = limit === -1 ? cached.selected.slice(offset) : cached.selected.slice(offset, offset + limit);
      return slice.map(cloneRow);
    }
    // On cache miss for a bounded page of current records, push LIMIT/OFFSET down into SQLite
    // via bounded batching instead of materializing all 10k active rows.
    if (!history && !includeCandidates && limit > 0) {
      return pagedCurrentRowsWith(v, t, offset, limit);
    }
    const selected = loadRawRecords(v, { history, includeCandidates });
    const slice = limit === -1 ? selected.slice(offset) : selected.slice(offset, offset + limit);
    return slice.map(cloneRow);
  });
}

function queryIndexable(v, { audit = false } = {}) {
  return v.read(() => {
    if (!audit) return queryRecords(v).filter(r => r.kind !== 'identity');
    const rows = v.api.indexable({ audit: true });
    const manual = new Set(v.stmts.explicit.all(v.owner).map(r => r.id));
    const claims = new Map((v.stmts.claimRows?.all(v.owner) ?? []).map(r => [r.id, r]));
    const disputes = v.core.disputeMap();
    return rows.map(row => {
      const proof = claims.get(row.id);
      const claim = proof ? JSON.parse(proof.body) : null;
      return {
        ...row,
        ...(v.core.clearLegacy(row, manual) && row.status === 'current' && { status: 'candidate', unverified: true }),
        ...(row.status === 'current' && v.core.doubtful(row, disputes.get(row.id), claim) && { status: 'candidate', conflict: true }),
        ...(claim && { claim }),
        ...(proof?.state.startsWith('evicted') && { sourceEvicted: true }),
        ...(proof?.state === 'withdrawn' && { status: 'superseded', sourceWithdrawn: true }),
      };
    });
  });
}

function invalidationReason(row) {
  if (row.reason != null) return row.reason;
  if (row.status === 'expired') return '有效期已结束';
  return row.successor ? '新版取代' : '不再有效';
}

function queryInvalidated(v, { days = 7, limit = 4, matching } = {}) {
  if (matching !== undefined) return v.read(() => v.exclusions(matching));
  if (!integer(days, 0, 90) || !integer(limit, 0, 64)) bad('失效查询范围不合法');
  const t = v.now();
  return v.read(() => v.stmts.recent.all(v.owner, t, t - days * DAY, t, limit).map(row => ({
    ...row,
    successor: row.successor && v.core.find(row.successor) ? row.successor : null,
    reason: invalidationReason(row),
  })));
}

function queryChatRewindEffects(v, rows) {
  return v.read(() => {
    const captured = [];
    const disputes = v.core.disputeMap();
    let active = false;
    for (const row of rows) {
      if (row.role !== 'user' || typeof row.external_message_id !== 'string') continue;
      const source = ownerTurnId(row.session, row.external_message_id);
      const direct = v.stmts.linked.get(v.owner, 'receipt-' + digest([v.owner, 'owner-chat', source]))?.memoryId;
      const item = direct && v.stmts.rewindSource.get(v.owner, direct);
      if (item?.externalId === source) {
        if (v.core.view(v.core.find(direct), v.now(), disputes)?.active) active = true;
        if (item.source === '主人私人聊天') captured.push(item.observedAt ?? item.createdAt);
      }
      for (const related of v.stmts.rewindCorrections.all(v.owner, editRef(v.owner, source))) {
        if (v.core.view(v.core.find(related.successor), v.now(), disputes)?.active) active = true;
      }
    }
    return { active, captured };
  });
}

function queryLayers(v, { world, diary, continuity = [], archives = [], query = '' } = {}) {
  return v.read(() => {
    const t = v.now();
    const rows = queryRecords(v);
    const L0 = [];
    const hot = [];
    const cold = [];
    const L4 = v.stmts.arch.all(v.owner, t, t).map(x => ({ ...x, status: stateOf(x, t) }));
    const refs = list => (Array.isArray(list) ? list : []).slice(0, 64)
      .filter(x => privateReference(x, v.owner) && textOK(x.id, 160) && !x.id.startsWith('mem-'))
      .map(x => ({ id: x.id, at: stamp(x.at ?? x.observedAt ?? x.ts), kind: 'reference', evidence: 'reference-only' }));
    const L2 = refs(continuity).slice(-8);
    L4.push(...refs(continuity), ...refs(archives));
    const selected = new Map(query ? choose(rows, query, { limit: 5 }).map((x, i) => [x.id, 2 - i / 10]) : []);
    for (const row of rows) {
      if (stable(row.kind)) { L0.push(row); continue; }
      const age = Math.max(0, t - (row.observedAt ?? row.createdAt)) / DAY;
      const days = row.kind === 'state' || row.kind === 'commitment' ? 7 : 2;
      if (age >= days && !selected.has(row.id)) { cold.push(row); continue; }
      // Reheating is a projection, never evidence of higher confidence.
      hot.push({ ...row, heat: (selected.get(row.id) ?? 0) + (row.kind === 'commitment' ? 1 : 0) + Math.max(0, 1 - age / days) });
    }
    projectExternalLayers(v.owner, t, { world, diary }, hot, cold, L4);
    L0.sort((a, b) => a.id.localeCompare(b.id));
    hot.sort((a, b) => b.heat - a.heat || a.id.localeCompare(b.id));
    const L1 = hot.slice(0, 8);
    // Keep unused items available in the original ledger; never discard
    // them to fit a model's context. Archived text needs explicit search.
    const all = hot.slice(8).filter(x => x.source !== 'World').concat(cold);
    return {
      L0: L0.slice(0, 16), L1, L2, L3: all.slice(0, 32), L4: L4.slice(0, 32),
      counts: { L0: L0.length, L1: L1.length, L2: L2.length, L3: all.length, L4: L4.length },
    };
  });
}

function queryStatus(v) {
  return v.read(() => {
    const state = v.api.status();
    const all = loadRawRecords(v, { includeCandidates: true });
    let active = 0;
    const reviewing = [];
    for (const x of all) {
      if (x.status === 'current') active++;
      else if (x.unverified || x.unlocated || x.conflict) reviewing.push(cloneRow(x));
    }
    const candidates = [
      ...reviewing,
      ...state.candidates.filter(row => v.core.typed(row.id)?.state !== 'withdrawn'),
    ].slice(0, 50);
    return {
      ...state, active, candidates,
      counts: { ...state.counts, candidate: state.counts.candidate + reviewing.length },
    };
  });
}

export function createArbiterViews(ctx) {
  const core = createCoreAccessors(ctx);
  const exclusions = createExclusionGuard(ctx);
  // Process-local read cache keyed by SQLite data_version + total_changes + query flags (at most 4 keys).
  // Any write through this connection bumps total_changes; any write from another connection
  // bumps PRAGMA data_version. Returned rows are cloned on exit so caller mutations cannot
  // pollute cached records, supersedes arrays, or nested claim objects.
  const dataVerStmt = ctx.sql('PRAGMA data_version');
  const totalChgStmt = ctx.sql('SELECT total_changes() AS n');
  const rowsCache = new Map();
  const cacheStamp = () => `${dataVerStmt.get().data_version}:${totalChgStmt.get().n}`;
  const v = { ...ctx, core, exclusions, rowsCache, cacheStamp };
  const projectRows = (rows, opts) => projectRowsWith(v, rows, opts);
  const records = opts => queryRecords(v, opts);
  return {
    ...core,
    projectRows,
    records,
    publicApi: {
      history: id => queryHistory(v, id),
      records,
      indexable: opts => queryIndexable(v, opts),
      status: () => queryStatus(v),
      invalidated: opts => queryInvalidated(v, opts),
      layers: opts => queryLayers(v, opts),
      chatRewindEffects: rows => queryChatRewindEffects(v, rows),
    },
  };
}
function cloneClaim(claim){
  if(!claim||typeof claim!=='object')return claim;
  const copy={...claim};
  if(Array.isArray(claim.evidenceIds))copy.evidenceIds=[...claim.evidenceIds];
  return copy;
}
function cloneRow(row){
  const copy={...row};
  if(Array.isArray(row.supersedes))copy.supersedes=[...row.supersedes];
  if(row.claim)copy.claim=cloneClaim(row.claim);
  return copy;
}
