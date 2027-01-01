/** 记忆仲裁器只读视图、分层投影、失效排除与版本历史查询，不包含写入或裁决逻辑。 */
import {choose} from '../migration/recall.mjs';
import {digest, folded} from '../migration/format.mjs';
import {
  DAY, stable, bad, textOK, integer, within, stamp, unlocated, stateOf, describe,
  retiredSubstrings, privateReference, ownerTurnId, editRef, sameClaim,
  storedJSON, storedParents, memoryId, validClaim, evidenceList, damagedRecord, hasParentsSQL,
} from './arbiter-schema.mjs';

function projectExternalLayers(owner, t, {world, diary}, hot, cold, L4) {
  if (privateReference(world, owner)) {
    for (const a of Array.isArray(world.activities) ? world.activities : []) {
      if (a.source !== 'owner' || a.kind !== 'appointment' || !['scheduled', 'due'].includes(a.state) ||
        !textOK(a.id, 100) || !textOK(a.title, 180) || stamp(a.dueAt) == null || !privateReference(a, owner))continue;
      if (a.dueAt>t+7*DAY)continue;
      hot.push({id: 'world-'+a.id, kind: 'commitment', text: a.title, dueAt: a.dueAt, state: a.state, version: a.rev,
        observedAt: stamp(a.createdAt), source: 'World', sourceId: a.id, evidence: 'plan', heat: 5-(a.dueAt-t)/DAY/7});
    }
    for (const d of Array.isArray(world.diaries) ? world.diaries : []) {
      if (d?.state === 'active' && textOK(d.date, 10))cold.push({id: 'world-diary-'+d.date, kind: 'diary',
        source: 'World', sourceId: d.date, observedAt: stamp(d.at), evidence: 'review-only'});
    }
    for (const e of Array.isArray(world.events) ? world.events : []) {
      if (textOK(e?.id, 200))L4.push({id: 'world-event-'+e.id, kind: 'receipt', at: stamp(e.at), sourceId: e.id});
    }
  }
  if (diary?.status === 'saved' && textOK(diary.day, 10) && privateReference(diary, owner))
    cold.push({id: 'diary-'+diary.day, kind: 'diary', sourceId: diary.day, source: '本机日记', evidence: 'review-only'});
}

function createExclusionGuard(ctx, core) {
  const {owner, now, stmts} = ctx;
  // This guard has no seven-day cliff. It never returns the wording (or
  // even the memory ID) of a withdrawn, superseded or unconfirmed source.
  return function exclusions(rows) {
    if (!Array.isArray(rows))bad('无效原话集合');
    if (!rows.length)return [];
    const key = text => folded(text).replace(/[\s\p{P}]/gu, '');
    const ids = new Set(), t = now();
    const deniedLinks = new Set(stmts.blockedLinks.all(owner, t, t).map(row => row.receipt));
    const sourceIds = new Set(), short = new Set(), long = new Set();
    const lines = new Set(), cycles = new Map();
    for (const m of stmts.blocked.iterate(t, t, owner)) {
      const proof = joinedProof(m);
      if (!m.inactive && core.decode(m, proof, false, cycles))continue;
      // A broken body cannot supply a fact, but the explicit source and
      // literal are still useful for excluding a withdrawn original.
      if (m.claimSource)sourceIds.add(m.claimSource);
      const evidence = proof?.claim?.evidenceIds;
      if (Array.isArray(evidence))for (const line of evidence)if (typeof line === 'string')lines.add(line);
      if (m.externalId)sourceIds.add(m.externalId);
      const needle = key(m.text);
      if (needle)(needle.length<4 ? short : long).add(needle);
    }
    if (lines.size)for (const row of stmts.blockedSemantic.iterate(owner, JSON.stringify([...lines])))sourceIds.add(row.id);
    const contains = retiredSubstrings(long);
    const hasText = short.size>0 || long.size>0;
    for (const r of rows) {
      if (!textOK(r?.id, 256))continue;
      if (!privateReference(r, owner) || typeof r.text !== 'string' || r.text.length>64000 || r.eligible === false) {
        ids.add(r.id); continue;
      }
      const message = r.ref?.messageId ?? r.ref?.rowId;
      const external = (deniedLinks.size || sourceIds.size) && r.session && message ? ownerTurnId(r.session, message) : null;
      if (deniedLinks.size && external) {
        const receipt = 'receipt-'+digest([owner, 'owner-chat', external]);
        // A correction link is the fallback for messages with no owner receipt.
        if (deniedLinks.has(receipt) || deniedLinks.has('edit-'+digest([owner, external])) && !stmts.linked.get(owner, receipt)) {
          ids.add(r.id); continue;
        }
      }
      const body = hasText ? key(r.text) : null;
      if (sourceIds.has(external) || short.has(body) || body && contains(body))ids.add(r.id);
    }
    return [...ids].map(id => ({id}));
  };
}

function viewReason(missing, old, conflict, status, fallback) {
  if (missing) return '旧记录缺少可定位依据';
  if (old) return '旧规则录入，待核对原话';
  if (conflict) return '较新的相关原话含义未确定';
  if (status === 'expired') return '有效期已结束';
  return fallback;
}

const legacyStatement = row => row.origin === 'automatic' && ['owner-statement', 'owner-edit'].includes(row.evidence);
const joinedProof = row => row.claimBody == null ? null : {
  state: row.claimState, lineId: row.claimLine, claim: storedJSON(row.claimBody),
};
const readProof = proof => proof && {...proof, claim: storedJSON(proof.body)};

function createCoreAccessors(ctx) {
  const {owner, now, stmts} = ctx;
  const typed = id => stmts.claimAt?.get(owner, id);
  function disputeMap() {
    const times = new Map();
    let earliest = Infinity;
    for (const {memoryId, at} of stmts.contested?.iterate(owner) ?? []) {
      times.set(memoryId, at);
      earliest = Math.min(earliest, at);
    }
    // lineId has no index on historical stores. Share a single lookup map
    // within this projection, only when evidence actually needs checking.
    let evidence;
    return {times, observedAt(line) {
      if (!evidence) {
        evidence = new Map();
        for (const r of stmts.evidenceTimes.iterate(owner, earliest))evidence.set(r.lineId, r.observedAt);
      }
      return evidence.get(line);
    }};
  }
  function doubtful(row, disputes, claim) {
    const at = disputes ? disputes.times.get(row.id) : stmts.contestedOne?.get(owner, row.id)?.at;
    if (at == null || at<(row.observedAt ?? row.createdAt))return false;
    if (!claim)return true;
    return disputes ? !claim.evidenceIds.some(id => disputes.observedAt(id)>at) :
      !stmts.newerEvidence.get(owner, JSON.stringify(claim.evidenceIds), at);
  }
  const clearLegacy = (row, manual) => legacyStatement(row) &&
    (manual ? !manual.has(row.id) : !stmts.confirmed.get(owner, row.id) && !stmts.explicitOne.get(owner, row.id));

  function originalIds(claim, {channel = null, scope = null} = {}) {
    const ids = claim?.evidenceIds;
    if (!evidenceList(ids) || !stmts.originalSources || channel != null && scope == null)return [];
    const live = new Set(stmts.originalSources.all(owner, JSON.stringify(ids), channel, channel, scope, scope).map(r => r.lineId));
    return ids.filter(id => live.has(id));
  }
  // Iterative Kosaraju traversal, scoped to this projection. Resolve each
  // reachable component once. A descendant of a cycle is not itself cyclic.
  function cyclic(row, parents, known = new Map()) {
    if (known.has(row.id))return known.get(row.id);
    const reverse = new Map(), order = [], seen = new Set(), stack = [{id: row.id}];
    while (stack.length) {
      const {id, leaving} = stack.pop();
      if (leaving) {order.push(id); continue;}
      if (seen.has(id) || known.has(id))continue;
      seen.add(id);
      stack.push({id, leaving: true});
      const node = id === row.id ? row : stmts.rawParents.get(owner, id);
      if (!node)continue;
      const links = new Set(id === row.id ? parents : storedParents(node.supersedes));
      if (node.hasLogParents)for (const link of stmts.parents.iterate(owner, id))links.add(link.id);
      for (const parent of links) {
        if (!reverse.has(parent))reverse.set(parent, []);
        reverse.get(parent).push(id);
        stack.push({id: parent});
      }
    }
    for (const id of order.reverse()) {
      if (known.has(id))continue;
      const group = new Set([id]);
      for (const parent of group)for (const child of reverse.get(parent) ?? []) {
        if (!known.has(child))group.add(child);
      }
      const loop = group.size>1 || reverse.get(id)?.includes(id) === true;
      for (const member of group)known.set(member, loop);
    }
    return known.get(row.id);
  }
  function decode(row, proof, writing = false, cycles) {
    if (proof?.state === 'withdrawn')return null;
    const parents = storedParents(row.supersedes);
    const missing = proof ? !proof.state || !validClaim(proof.claim, proof.lineId) :
      ['owner-grounded-model', 'verified-life-event'].includes(row.evidence);
    if (missing || !parents || (parents.length || row.hasLogParents) && cyclic(row, parents, cycles)) {
      if (writing)damagedRecord();
      return null;
    }
    return {supersedes: parents, ...(proof && {claim: proof.claim}),
      ...(proof?.state.startsWith('evicted') && {sourceEvicted: true})};
  }
  function lookup(id, writing = false, cycles) {
    if (!memoryId(id))return null;
    const row = stmts.one.get(owner, id);
    if (!row)return null;
    const data = decode(row, readProof(typed(id)), writing, cycles);
    if (!data)return null;
    const {owner:omit, hasLogParents, ...record} = row;
    return {...record, ...data};
  }
  const visibleParents = (ids, cycles) => ids.filter(id => lookup(id, false, cycles));
  function find(id, writing = false, cycles = new Map()) {
    const row = lookup(id, writing, cycles);
    if (row)row.supersedes = visibleParents(row.supersedes, cycles);
    return row;
  }
  // Keep the first hit cheap. If many events have the same wording, resolve
  // their claims in bounded groups without changing newest-first ordering.
  function* matchingClaims(rows, text, expiresAt) {
    const key = folded(text), batch = [], cycles = new Map();
    function* match(row, raw) {
      const proof = readProof(raw);
      if (decode(row, proof, false, cycles))yield [row, proof];
    }
    function* flush() {
      const ids = JSON.stringify(batch.map(x => x.id));
      const proofs = new Map(stmts.claimBatch.all(owner, ids).map(x => [x.id, x]));
      for (const row of batch)yield* match(row, proofs.get(row.id));
      batch.length = 0;
    }
    let first = true;
    for (const row of rows) {
      if (row.expiresAt !== expiresAt || !row.text || folded(row.text) !== key)continue;
      if (first || !stmts.claimBatch) {
        first = false;
        yield* match(row, typed(row.id));
      } else {
        batch.push(row);
        if (batch.length === 128)yield* flush();
      }
    }
    if (batch.length)yield* flush();
  }
  function* duplicates(row, t) {
    const {claim} = row;
    const rows = stmts.sameKindActive.iterate(owner, row.kind, row.id, t, t);
    for (const [x, other] of matchingClaims(rows, row.text, row.expiresAt)) {
      if (claim ? other && sameClaim(claim, other.claim, row.kind) : !other)yield x.id;
    }
  }
  function eligible(row, t) {
    if (!['superseded', 'expired'].includes(stateOf(row, t)) || unlocated(row) ||
       (row.originalStatus !== 'current' && !stmts.confirmed.get(owner, row.id)) ||
       row.observedAt != null && row.observedAt>t || stmts.activeChild.get(row.id, owner, owner, owner, row.id))return false;
    if (row.externalId && stmts.activeSibling.get(owner, row.kind, row.sourceId, row.externalId, row.id))return false;
    return !duplicates(row, t).some(() => true);
  }
  function view(row, t = now(), disputes = null) {
    if (!row)return null;
    const change = describe(stmts.last.get(owner, row.id)), base = stateOf(row, t);
    const {claim} = row;
    const conflict = base === 'current' && doubtful(row, disputes, claim);
    const old = clearLegacy(row), missing = unlocated(row), status = (old || missing || conflict) && base === 'current' ? 'candidate' : base;
    return {...row, status, active: status === 'current', version: change.version,
      ...(claim && {originalIds: originalIds(claim)}), ...(old && {unverified: true}), ...(missing && {unlocated: true}), ...(conflict && {conflict: true}),
      reason: viewReason(missing, old, conflict, status, change.reason),
      successor: change.successor && find(change.successor) ? change.successor : null,
      canRestore: eligible(row, t) && within(row, t)};
  }
  function putTime(record, at, claim, temporary, inactive) {
    if (!record || !stmts.timePut)return;
    stmts.timePut.run(owner, record.id, at, claim.eventAt ?? null, claim.eventAt ? 'day' : 'unknown', record.observedAt ?? at,
      record.expiresAt ?? null, record.createdAt ?? now(), null, at, inactive ? null : at);
  }
  function touchTime(id, at, confirmed) {
    if (stmts.timeTouch)stmts.timeTouch.run(at, confirmed ? at : null, owner, id);
  }
  function timeOf(id) {
    const row = view(find(id));
    if (!row)return null;
    const side = stmts.timeGet?.get(owner, id), claim = row.claim;
    return {id: row.id, status: row.status, sentAt: side?.sentAt ?? null,
      eventAt: side?.eventAt ?? claim?.eventAt ?? null, eventPrecision: side?.eventPrecision ?? (claim?.eventAt ? 'day' : 'unknown'),
      validFrom: row.observedAt ?? null, validTo: row.status === 'superseded'
        ? stmts.last.get(owner, id).at : row.expiresAt ?? null, recordedAt: row.createdAt,
      importedAt: row.origin === 'import' ? row.createdAt : side?.importedAt ?? null,
      lastMentionedAt: side?.lastMentionedAt ?? null, lastConfirmedAt: side?.lastConfirmedAt ?? null,
      originalObservedAt: row.originalObservedAt ?? null, originalExpiresAt: row.originalExpiresAt ?? null};
  }
  return {typed, disputeMap, doubtful, clearLegacy, originalIds, decode, lookup, find, visibleParents, matchingClaims, duplicates,
    eligible, view, putTime, touchTime, timeOf};
}

// Follow edges through hidden intermediates without returning their IDs or
// bodies. Stop at the nearest visible node on each branch, even in old cycles.
function visibleNeighbours(v, id, edges) {
  const seen = new Set([id]), pending = [id], result = [], cycles = new Map();
  for (const current of pending) {
    for (const {id: next} of edges.all(v.owner, current)) {
      if (seen.has(next)) continue;
      seen.add(next);
      if (v.core.lookup(next, false, cycles)) result.push(next);
      else pending.push(next);
    }
  }
  return result;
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
      predecessors: visibleNeighbours(v, id, v.stmts.parents),
      successors: visibleNeighbours(v, id, v.stmts.children),
    };
  });
}

function projectRowsWith(v, rows, {
  history = false, includeCandidates = false, t = v.now(), take = Infinity,
} = {}) {
  const disputes = v.core.disputeMap();
  const selected = [], cycles = new Map();
  let manual;
  for (const row of rows) {
    const state = stateOf(row, t);
    const allowHistory = history && ['superseded', 'expired'].includes(state);
    const allowCandidate = includeCandidates && ['candidate', 'rejected', 'future'].includes(state);
    if (state !== 'current' && !allowHistory && !allowCandidate) continue;
    if (legacyStatement(row)) manual ??= new Set(v.stmts.explicit.all(v.owner).map(r => r.id));
    const unverified = v.core.clearLegacy(row, manual);
    const missing = unlocated(row);
    if (!includeCandidates && (unverified || missing)) continue;
    const { owner: _ignored, claimBody, claimState, claimLine, hasLogParents, ...fixed } = row;
    const data = v.core.decode(row, joinedProof(row), false, cycles);
    if (!data) continue;
    const doubt = state === 'current' && v.core.doubtful(row, disputes, data.claim);
    if (doubt && !includeCandidates) continue;
    selected.push({
      ...fixed, ...data,
      supersedes: v.core.visibleParents(data.supersedes, cycles),
      status: state === 'current' && (unverified || doubt || missing) ? 'candidate' : state,
      ...(unverified && { unverified: true }),
      ...(missing && { unlocated: true }),
      ...(doubt && { conflict: true }),
      ...((unverified || missing || doubt) && { reason: viewReason(missing, unverified, doubt, state, row.reason) }),
    });
    if (selected.length >= take) break;
  }
  return selected;
}

function isCacheHit(cached, stamp, t) {
  return Boolean(cached && cached.stamp === stamp && (cached.t === t || (t >= cached.t && t < cached.nextBoundary)));
}

function loadRawRecords(v, { history = false, includeCandidates = false, offset = 0, limit = -1 }, t, cacheable) {
  const key = `${history ? 1 : 0}:${includeCandidates ? 1 : 0}`;
  const stamp = cacheable && v.cacheStamp();
  const cached = cacheable && v.rowsCache.get(key);
  if (isCacheHit(cached, stamp, t)) return cached.selected;
  // Stream until the requested number of visible rows has passed arbitration.
  const bounded = limit > 0;
  const rows = history
    ? v.stmts.allRows.iterate(v.owner)
    : includeCandidates ? v.stmts.candidateRows.iterate(v.owner, t)
      : v.stmts.currentRows.iterate(v.owner, t, t, -1, 0);
  const selected = projectRowsWith(v, rows, { history, includeCandidates, t, take: bounded ? offset + limit : Infinity });
  if (bounded || !cacheable) return selected;
  // Check both selected rows AND future-scheduled rows (which were excluded by observedAt<=t)
  // so advancing `now` past a future row's observedAt or an active row's expiresAt invalidates the cache.
  const nextExp = v.stmts.nextBoundary.get(v.owner, t, v.owner, t)?.t;
  v.rowsCache.set(key, { stamp, t, nextBoundary: nextExp ?? Infinity, selected });
  return selected;
}

function queryRecords(v, { history = false, includeCandidates = false, offset = 0, limit = -1 } = {}, t) {
  // total_changes() includes writes subsequently rolled back. Do not share
  // snapshots taken inside a caller's transaction with later reads.
  const cacheable = !v.db.isTransaction;
  return v.read(() => {
    if (limit === 0) return [];
    const selected = loadRawRecords(v, { history, includeCandidates, offset, limit }, t ?? v.now(), cacheable);
    const slice = limit === -1 ? selected.slice(offset) : selected.slice(offset, offset + limit);
    return slice.map(cloneRow);
  });
}

// History deliberately excludes withdrawn batches. Verify only explicitly marked
// audit hits against this owner's ledger, without making those facts visible.
function auditWithdrawals(v, rows) {
  const ids = rows.filter(r => r.withdrawnAt != null && memoryId(r.id)).map(r => r.id);
  const verified = new Map();
  if (!ids.length) return verified;
  const keys = JSON.stringify(ids), cycles = new Map();
  const proofs = new Map((v.stmts.claimBatch?.all(v.owner, keys) ?? []).map(r => [r.id, r]));
  const facts = v.sql(`SELECT m.id,m.batchId,m.evidence,m.supersedes,b.withdrawnAt,${hasParentsSQL},
    (SELECT max(seq) FROM qx_memory_changes WHERE owner=m.owner AND id=m.id) AS version
    FROM qx_memories m JOIN qx_batches b USING(owner,batchId)
    WHERE m.owner=? AND b.withdrawnAt IS NOT NULL AND m.id IN (SELECT value FROM json_each(?))`);
  for (const fact of facts.iterate(v.owner, keys)) {
    if (stamp(fact.withdrawnAt) != null && integer(fact.version, 1, Number.MAX_SAFE_INTEGER) &&
        v.core.decode(fact, readProof(proofs.get(fact.id)), false, cycles)) verified.set(fact.id, fact);
  }
  return verified;
}

function queryIndexable(v, { audit = false } = {}) {
  return v.read(() => {
    if (!audit) return queryRecords(v).filter(r => r.kind !== 'identity');
    const rows = v.api.indexable({ audit: true }).filter(r => r && (r.owner === undefined || r.owner === v.owner));
    const visible = new Map(queryRecords(v, {history: true, includeCandidates: true}).map(r => [r.id, r]));
    const withdrawn = auditWithdrawals(v, rows);
    return rows.flatMap(row => {
      if (row.withdrawnAt != null) {
        const fact = withdrawn.get(row.id);
        if (!fact || !Object.hasOwn(row, 'withdrawnAt') || fact.withdrawnAt !== row.withdrawnAt || fact.version !== row.version ||
            row.batchId !== undefined && fact.batchId !== row.batchId) return [];
        withdrawn.delete(row.id);
        const {id, version, withdrawnAt} = fact;
        return [{id, version, withdrawnAt}];
      }
      const record = visible.get(row.id);
      return record ? [{...row, ...record}] : [];
    });
  });
}

function invalidationReason(row) {
  if (row.reason != null) return row.reason;
  if (row.status === 'expired') return '有效期已结束';
  return row.successor ? '新版取代' : '不再有效';
}

function* visibleHistory(v, rows) {
  const cycles = new Map();
  for (const row of rows) if (v.core.lookup(row.id, false, cycles)) yield row;
}

function queryInvalidated(v, { days = 7, limit = 4, matching } = {}) {
  if (matching !== undefined) return v.read(() => v.exclusions(matching));
  if (!integer(days, 0, 90) || !integer(limit, 0, 64)) bad('失效查询范围不合法');
  const t = v.now();
  return v.read(() => visibleHistory(v, v.stmts.recent.iterate(v.owner, t, t - days * DAY, t)).take(limit).map(row => ({
    ...row,
    successor: row.successor && v.core.find(row.successor) ? row.successor : null,
    reason: invalidationReason(row),
  })).toArray());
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
    const rows = queryRecords(v, {}, t);
    const L0 = [];
    const hot = [];
    const cold = [];
    const L4 = visibleHistory(v, v.stmts.arch.iterate(v.owner, t, t)).take(32).map(x => ({ ...x, status: stateOf(x, t) })).toArray();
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
  const cacheable = !v.db.isTransaction;
  return v.read(() => {
    const state = v.api.status();
    const all = loadRawRecords(v, { includeCandidates: true }, v.now(), cacheable);
    let active = 0;
    const pending = new Map();
    const reviewing = [];
    for (const x of all) {
      if (x.status === 'current') active++;
      else if (x.status === 'candidate') {
        pending.set(x.id, x);
        if (reviewing.length<50 && (x.unverified || x.unlocated || x.conflict)) reviewing.push(cloneRow(x));
      }
    }
    const candidate = pending.size;
    for (const row of reviewing) pending.delete(row.id);
    const candidates = reviewing.length === 50 ? reviewing : [
      ...reviewing,
      ...state.candidates.filter(row => pending.has(row?.id)).map(row => cloneRow({...row, ...pending.get(row.id)})),
    ].slice(0, 50);
    return {
      ...state, active, candidates,
      counts: { ...state.counts, candidate },
    };
  });
}

export function createArbiterViews(ctx) {
  const core = createCoreAccessors(ctx);
  const exclusions = createExclusionGuard(ctx, core);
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
function cloneRow(row) {
  const copy = {...row};
  if (Array.isArray(row.supersedes))copy.supersedes = [...row.supersedes];
  if (row.claim)copy.claim = structuredClone(row.claim);
  return copy;
}
