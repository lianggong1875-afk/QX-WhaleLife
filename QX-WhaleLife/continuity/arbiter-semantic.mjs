/** 语义记忆整理结果的落地控制器，处理新鲜度校验、冲突记录、短期状态与长期偏好分流及去重合并；依赖 semantic-memory.mjs、arbiter-schema.mjs 与 migration/recall.mjs。 */
import {meaningOperations} from './semantic-memory.mjs';
import {choose, rankTargets} from '../migration/recall.mjs';
import {digest, folded, normalize} from '../migration/format.mjs';
import {DAY, stable, bad, textOK, unlocated, stateOf, editRef, sameClaim, atomicWrite,
  storedJSON, validClaim, damagedRecord, hasParentsSQL} from './arbiter-schema.mjs';

const sameSource = (row, source) => row && row.id === source.id && row.signature === source.signature &&
  row.lineId === source.lineId && row.observedAt === source.at;
const isDurable = row => ['identity', 'relationship'].includes(row?.kind) ||
  row?.kind === 'preference' || row?.claim?.persistence === 'lasting';

function lookupReceipt({stmts, owner}, channel, scope, id) {
  // SQLite binds JS numbers as REAL. Older TEXT keys can contain either
  // "42.0" (numeric bind) or "42" (text bind). Prefer the exact binding.
  return stmts.sourceFor.get(owner, channel, scope, id) ??
    (Number.isSafeInteger(id) ? stmts.sourceFor.get(owner, channel, scope, String(id)) : undefined);
}

function classify({action, kind, claim, old}) {
  const inactive = claim?.certainty === 'uncertain' || action === 'conflict' || claim?.persistence === 'uncertain';
  const lastingState = kind === 'state' && claim?.persistence === 'lasting' && claim.world === 'real';
  const temporaryPreference = kind === 'preference' && claim?.persistence === 'temporary';
  const storedKind = lastingState ? 'preference' : temporaryPreference ? 'state' : kind;
  const temporary = !inactive && (storedKind === 'state' || claim?.persistence === 'temporary');
  const separate = action === 'revise' && isDurable(old) && temporary;
  return {inactive, lastingState, temporaryPreference, storedKind, temporary, separate};
}

function uniqueOperations(planned) {
  const seen = new Set(), targets = new Set(), operations = [];
  for (const op of planned) {
    const {old, action, kind, text, claim} = op;
    if (action === 'noop')continue;
    const key = digest([action, old?.id, kind, text, claim]);
    if (seen.has(key))continue;
    seen.add(key);
    const shape = classify(op);
    if (old && !shape.separate) {
      if (targets.has(old.id))return null;
      targets.add(old.id);
    }
    operations.push({...op, ...shape});
  }
  return operations;
}

function checkedOperations(ctx, views, ops, source, t) {
  const {owner, stmts} = ctx;
  const {find} = views;
  const checked = [];
  for (const op of ops) {
    const {old} = op;
    if (!old) {checked.push(op); continue;}
    const fresh = find(old.id, true);
    if (!fresh || stateOf(fresh, t) !== 'current' || (fresh.observedAt ?? fresh.createdAt)>source.at)return false;
    const last = stmts.last.get(owner, old.id);
    if (last.version !== old.version || (last.action !== 'created' || last.actor === 'owner') && last.at >= source.at)return false;
    const disputedAt = stmts.contestedOne.get(owner, old.id).at;
    if (disputedAt != null && disputedAt >= source.at)return false;
    if (fresh.claim && stmts.newerEvidence.get(owner, JSON.stringify(fresh.claim.evidenceIds), source.at))return false;
    checked.push({...op, old: fresh});
  }
  return checked;
}

function closeDeferred(views, ops, state) {
  const {deferred, created, t, ref} = state;
  const targeted = new Set(deferred.map(x => x.old.id));
  const matches = (old, x) => old.kind === x.kind && old.claim && old.claim.subject === x.claim.subject &&
    old.claim.world === x.claim.world && old.claim.eventAt === x.claim.eventAt;
  for (const {action, old} of deferred) {
    const row = views.find(old.id);
    if (!row || stateOf(row, t) !== 'current')continue;
    let successor = null;
    if (action === 'retire') {
      // Infer a successor only for a one-to-one pairing. Explicit revisions
      // and cancellations cannot be linked to another operation this way.
      const durable = isDurable(old);
      const pool = [...created.values()].filter(x => !x.target && !targeted.has(x.id) &&
        matches(old, x) && !(durable && x.temporary));
      if (pool.length === 1 && deferred.filter(d => d.action === 'retire' && matches(d.old, pool[0])).length === 1)
        successor = pool[0].id;
      const exception = [...created.values()].some(x => x.temporary && (x.target === old.id ||
        !x.target && old.kind === 'preference' && folded(x.text) === folded(old.text) &&
        (!old.claim || old.claim.subject === x.claim.subject && old.claim.world === x.claim.world)));
      if (durable && !successor && exception)continue;
    }
    ops.supersedeOne(row.id, successor, t, action === 'cancel' ? '对话中取消' : successor ? '新版取代' : '对话中不再有效', ref, 'semantic');
    state.changed = true;
  }
}

function applySemanticOperation(ctx, views, matchingFacts, state, op, ordinal) {
  const {owner, api, stmts, replace} = ctx;
  const {find, putTime, touchTime} = views;
  const {source, t, ref, created, deferred} = state;
  const {action, old, text, claim} = op;
  if (action === 'conflict' || claim?.certainty === 'uncertain')state.conflict = true;
  if (action === 'conflict' && old) {
    stmts.link.run(owner, 'semantic-conflict-'+digest([source.id, old.id]), 'semantic-conflict', source.id, old.id, t);
    state.changed = true;
  }
  if (action === 'cancel' || action === 'retire') {
    deferred.push({action, old});
    return;
  }
  if (!claim)return;
  if (!validClaim(claim, source.lineId))damagedRecord();
  const {inactive, lastingState, temporaryPreference, storedKind, temporary, separate} = op;
  const expiresAt = temporary ? source.at+7*DAY : undefined;
  const revision = action === 'revise' && !inactive && !separate ? old : null;
  const sameKind = revision?.kind === storedKind;
  const externalId = ordinal || separate ? source.id+':'+ordinal : source.id;
  const item = normalize({id: externalId, text, kind: storedKind, source: source.channel === 'world' ? '千星生活原始凭据' : '主人私人聊天',
    observedAt: source.at, expiresAt, status: inactive ? 'candidate' : 'current',
    evidence: source.channel === 'world' ? 'verified-life-event' : 'owner-grounded-model',
    ...(sameKind && {supersedes: [revision.id]})},
    {scopeId: owner, file: '本机生活', line: 1, automatic: true}).item;
  if (item.status !== (inactive ? 'candidate' : 'current'))bad('语义结果不是可采用的记忆');
  function closeRevision(next, alreadyLinked = false) {
    // Same-kind writes already link this predecessor. A semantic promotion links only the explicit target.
    if (!alreadyLinked)replace(revision.id, next, t);
    stmts.annotate.run(stmts.last.get(owner, revision.id).version, 'semantic', '新的原话修订了这一项', ref);
  }
  function remember(id) {
    if (!inactive && !revision)created.set(id, {id, kind: storedKind, claim, temporary, text, target: old?.id});
  }
  const existing = !inactive ? matchingFacts(storedKind, text, claim, item.expiresAt, t, state.closingTargets, revision?.id) : null;
  if (existing) {
    if (existing.status === 'current') {
      remember(existing.id);
      const before = existing.claim.evidenceIds;
      if (!before.includes(source.lineId)) {
        const primary = existing.evicted ? source.id : existing.source;
        stmts.advanceClaim.run(primary, JSON.stringify({...existing.claim, evidenceIds: [...before, source.lineId]}), owner, existing.id);
        touchTime(existing.id, source.at, claim.persistence !== 'uncertain');
        state.changed = true;
      }
      if (revision && revision.id !== existing.id) {
        closeRevision(existing.id);
        state.changed = true;
      }
      return;
    }
    if (!old && ((existing.observedAt ?? existing.createdAt) >= source.at ||
      ['superseded', 'rejected'].includes(existing.status) && stmts.last.get(owner, existing.id).at >= source.at))return;
  }
  const result = api.write({...item, id: externalId});
  if (result.status !== item.status)bad('记忆状态已变化');
  if (!result.inserted) {
    // A host replay must already carry the same proof. Never use an
    // ignored insert to backfill a damaged historical record.
    const prior = find(result.id, true);
    if (!prior?.claim || views.typed(result.id).source !== source.id ||
       !sameClaim(prior.claim, claim, storedKind) || folded(prior.text) !== folded(item.text))damagedRecord();
    return;
  }
  if (!stmts.annotateClaim.run(owner, result.id, source.id, JSON.stringify(claim)).changes) damagedRecord();
  let noteReason = '从已核对的原始经历理解';
  if (separate) noteReason = '稳定偏好旁记录的临时状态';
  else if (lastingState) noteReason = '长期有效的个人属性，按偏好保存';
  else if (temporaryPreference) noteReason = '临时体验，不改变长期偏好';
  stmts.annotate.run(stmts.last.get(owner, result.id).version, 'semantic', noteReason, ref);
  if (revision && result.status === 'current') closeRevision(result.id, sameKind);
  const stored = find(result.id, true);
  if (!stored?.claim)damagedRecord();
  putTime(stored, source.at, claim, temporary, inactive);
  remember(result.id);
  state.changed = true;
}

function createSemanticRetraction(ctx, views, ops) {
  const {owner, now, sql, api, stmts} = ctx;
  const tx = run => atomicWrite(ctx, run);
  const {find} = views;

  // The index is local to one change set and built only if a surviving
  // proof is needed. A line-by-line query would repeatedly scan receipts.
  function evidenceIndex() {
    const index = new Map();
    for (const proof of stmts.uniqueEvidence.iterate(owner))index.set(proof.lineId, proof);
    return index;
  }

  function retractSources(sources) {
    const targets = new Map();
    for (const source of sources)if (source && source.state !== 'withdrawn')targets.set(source.id, source.lineId);
    if (!targets.size)return 0;
    // Remove the entire batch before choosing a surviving primary source.
    const lines = new Set(targets.values()), t = now();
    const linkedClaims = sql(`SELECT c.id,c.source,c.body,m.status,m.supersedes,r.lineId,r.observedAt,r.state,${hasParentsSQL}
      FROM qx_semantic_claims c
      JOIN qx_memories m USING(owner,id) JOIN qx_batches b USING(owner,batchId)
      JOIN qx_semantic_receipts r ON r.owner=c.owner AND r.id=c.source
      WHERE c.owner=? AND b.withdrawnAt IS NULL AND r.state<>'withdrawn'`);
    // Match the explicit primary even when evidenceIds is missing. Never
    // pass untrusted ledger JSON to json_each or treat it as an empty proof.
    const affected = [], cycles = new Map();
    let surviving;
    for (const row of linkedClaims.iterate(owner)) {
      const claim = storedJSON(row.body);
      // source is a scoped receipt ID. A line-only match is actionable only
      // when it identifies one receipt, including across historical scopes.
      if (!targets.has(row.source)) {
        const ids = claim?.evidenceIds;
        if (!Array.isArray(ids) || !ids.some(line => lines.has(line) && (surviving ??= evidenceIndex()).has(line)))continue;
      }
      views.decode(row, {claim, lineId: row.lineId, state: row.state}, true, cycles);
      affected.push({...row, claim});
    }
    for (const {id, source, claim, status, lineId, observedAt, state} of affected) {
      const other = [];
      let primary, latest = 0;
      for (const line of claim.evidenceIds) {
        if (line === lineId ? targets.has(source) : lines.has(line))continue;
        const proof = line === lineId ? {id: source, observedAt, state} : (surviving ??= evidenceIndex()).get(line);
        if (!proof)continue;
        other.push(line);
        latest = Math.max(latest, proof.observedAt);
        if (!primary || primary.state.startsWith('evicted') && !proof.state.startsWith('evicted'))primary = proof;
      }
      if (primary) {
        stmts.advanceClaim.run(primary.id, JSON.stringify({...claim, evidenceIds: other}), owner, id);
        stmts.timeRecompute?.run(latest, latest, owner, id);
      } else if (status === 'current') {
        ops.supersedeOne(id, null, t, '原始消息已撤回', editRef(owner, source), 'source');
      } else if (status === 'candidate')api.review(id, false);
    }
    const refs = [...targets.keys()].map(id => editRef(owner, id));
    const dependents = sql(`SELECT c.id,c.seq FROM qx_memory_changes c JOIN qx_rulings a ON a.seq=c.seq
      WHERE c.owner=? AND c.action='superseded' AND a.actor='semantic'
      AND a.ref IN (SELECT value FROM json_each(?))`);
    for (const {id, seq} of dependents.all(owner, JSON.stringify(refs))) {
      const row = find(id, true);
      if (row?.status !== 'superseded' || stmts.last.get(owner, id).version !== seq)continue;
      const entry = sql("INSERT INTO qx_memory_changes(owner,id,action,at) VALUES(?,?,'superseded',?)").run(owner, id, t);
      stmts.annotate.run(entry.lastInsertRowid, 'source', '产生失效判断的原话已撤回，先保留历史待核', null);
    }
    sql("UPDATE qx_semantic_receipts SET state='withdrawn' WHERE owner=? AND id IN (SELECT value FROM json_each(?))")
      .run(owner, JSON.stringify([...targets.keys()]));
    return targets.size;
  }
  const retract = (channel, scope, id) => tx(() => retractSources([lookupReceipt(ctx, channel, scope, id)])>0);
  function evictQQ(scope, ids) {
    return tx(() => {
      const sources = new Set();
      for (const id of new Set(ids)) {
        const source = lookupReceipt(ctx, 'qq', scope, id);
        if (!source || source.state === 'withdrawn' || source.state.startsWith('evicted'))continue;
        sources.add(source.id);
      }
      if (!sources.size)return false;
      const keys = JSON.stringify([...sources]);
      sql(`UPDATE qx_semantic_receipts SET state=CASE WHEN state='pending' THEN 'evicted' ELSE 'evicted-'||state END
        WHERE owner=? AND id IN (SELECT value FROM json_each(?))`).run(owner, keys);
      const claims = sql(`SELECT c.id,c.body,m.supersedes,r.lineId,r.state,${hasParentsSQL} FROM qx_semantic_claims c
        JOIN qx_memories m USING(owner,id) JOIN qx_semantic_receipts r ON r.owner=c.owner AND r.id=c.source
        WHERE c.owner=? AND c.source IN (SELECT value FROM json_each(?))`).all(owner, keys);
      const cycles = new Map();
      let proofs;
      for (const row of claims) {
        const {id, body, lineId, state} = row;
        const {claim:{evidenceIds}} = views.decode(row, {claim: storedJSON(body), lineId, state}, true, cycles);
        if (evidenceIds.length<2)continue;
        proofs ??= evidenceIndex();
        for (const line of evidenceIds) {
          const proof = proofs.get(line);
          if (!proof || proof.state.startsWith('evicted'))continue;
          stmts.advanceClaim.run(proof.id, body, owner, id);
          break;
        }
      }
      return true;
    });
  }
  function clearSemanticQQ() {
    return tx(() => {
      const sources = sql("SELECT id,lineId,state FROM qx_semantic_receipts WHERE owner=? AND channel='qq' AND state<>'withdrawn'").all(owner);
      return retractSources(sources);
    });
  }
  function retractWebSources(rows) {
    return tx(() => {
      const sources = [];
      for (const row of rows)if (row.role === 'user')sources.push(lookupReceipt(ctx, 'web', row.session, row.id));
      return retractSources(sources)>0;
    });
  }
  return {retract, evictQQ, clearSemanticQQ, retractWebSources};
}

export function createSemanticController(ctx, views, ops) {
  const {owner, now, read, sql, hasSemantics, stmts} = ctx;
  const tx = run => atomicWrite(ctx, run);
  const {clearLegacy, projectRows} = views;
  const receiptFor = source => lookupReceipt(ctx, source.channel, source.scope, source.nativeId);

  function stage(source) {
    if (!source?.lineId || !source.nativeId || !textOK(source.text?.replace?.(/[\r\n\t]/gu, ' '), 4096))return null;
    return tx(() => {
      const existing = receiptFor(source);
      if (existing)return sameSource(existing, source) ? existing.state : null;
      // Claims only store line IDs. Reusing one under a different receipt
      // would make a later withdrawal ambiguous, even across scopes.
      if (stmts.knownLine.get(owner, source.lineId))return null;
      const inserted = stmts.stageSource.run(owner, source.id, source.channel, source.scope, source.nativeId, source.signature, source.lineId, source.at);
      if (inserted.changes && source.text && source.actor === 'owner') {
        // A unique topical match gives an as-of hint only. It never proposes a change.
        const t = now(), possible = projectRows(stmts.currentRows.all(owner, t, t, 80, 0), {t});
        const matches = choose(possible.filter(row => !stable(row.kind) && source.at>(row.observedAt ?? row.createdAt)), source.text, {
          limit: 2, now: source.at, ageWeightFor: (_, {lexical}) => lexical >= 4 ? 1 : 0,
        });
        if (matches.length === 1)stmts.link.run(owner, 'semantic-topic-'+digest([source.id, matches[0].id]),
          'semantic-topic', source.id, matches[0].id, now());
      }
      const pending = receiptFor(source);
      return sameSource(pending, source) ? pending.state : null;
    });
  }
  function openSource(channel, scope, nativeId, text) {
    const saved = lookupReceipt(ctx, channel, scope, nativeId);
    if (saved?.state !== 'pending' || typeof text !== 'string' || digest(text.trim()) !== saved.signature)return null;
    return {...saved, actor: channel === 'world' ? 'persona' : 'owner', at: saved.observedAt, text: text.trim()};
  }
  function semanticQueue(channel = 'web', limit = 8, excluded = []) {
    const channels = Array.isArray(channel) ? channel : [channel];
    return read(() => sql("SELECT r.id,r.channel,r.scope,r.nativeId,r.lineId,r.observedAt FROM qx_semantic_receipts r "+
      "WHERE r.owner=? AND r.state='pending' AND r.channel IN (SELECT value FROM json_each(?)) "+
      "AND r.id NOT IN (SELECT value FROM json_each(?)) "+
      "ORDER BY EXISTS(SELECT 1 FROM qx_source_links l WHERE l.owner=r.owner AND l.producer='semantic-topic' AND l.signature=r.id) DESC,"+
      "r.observedAt,r.rowid LIMIT ?").all(owner, JSON.stringify(channels), JSON.stringify(excluded), limit));
  }
  function semanticStatus() {
    if (!hasSemantics)return {};
    return read(() => Object.fromEntries(sql('SELECT state,count(*) n FROM qx_semantic_receipts WHERE owner=? GROUP BY state')
      .all(owner).map(({state, n}) => [state, n])));
  }
  function semanticTargets(query, recent = [], sharing = false) {
    return read(() => {
      const t = now(), options = projectRows(stmts.semanticCandidates?.iterate(owner, t, t) ?? [], {t});
      const map = new Map();
      // Distinctive topic words outrank transition wording ("later", "now
      // mainly") and general preferences, which otherwise fill the window
      // with newly written facts while their older versions are omitted.
      const ranked = rankTargets(options, query, recent, {limit: sharing ? 4 : 10});
      if (sharing) return ranked;
      for (const row of [...ranked, ...options]) {
        if (!map.has(row.id))map.set(row.id, row);
        if (map.size === 10)break;
      }
      return [...map.values()];
    });
  }
  function matchingFacts(kind, text, proposal, expiresAt, t, closingTargets, self) {
    for (const query of [stmts.duplicateRows, stmts.duplicateHistory]) {
      const rows = query.iterate(owner, kind, expiresAt ?? null);
      for (const [row, proof] of views.matchingClaims(rows, text, expiresAt ?? null)) {
        // A target being replaced elsewhere in this plan will not survive
        // the batch. Merging into it would lose the new evidence.
        if (row.id !== self && closingTargets.has(row.id))continue;
        const state = stateOf(row, t);
        if (state === 'future' || !proof || proof.state === 'withdrawn' || unlocated(row) || clearLegacy(row))continue;
        const {claim} = proof;
        if (!sameClaim(claim, proposal, kind))continue;
        // Keep new evidence on the disputed ID. The view determines visibility.
        return {...row, status: state, claim, source: proof.source, evicted: proof.state.startsWith('evicted')};
      }
    }
    return null;
  }
  function applySemantics(source, targets, args) {
    const {operations:planned, rejection, reason} = meaningOperations(args, source, targets);
    const reply = (status, changed = false, extra) => ({status, changed, ...extra});
    if (rejection)return reply('rejected', false, {rejection, reason: '本次操作未执行，之前的保存结果不变。'+reason});
    return tx(() => {
      const saved = receiptFor(source);
      if (!sameSource(saved, source) || saved.state === 'withdrawn')return reply('withdrawn');
      if (saved.state !== 'pending')return reply('duplicate');
      const t = now();
      const checked = checkedOperations(ctx, views, planned, source, t);
      if (!checked)return reply('stale');
      const operations = uniqueOperations(checked);
      if (!operations)return reply('rejected', false, {rejection: 'conflicting-target', reason: '同一记录有不相容的操作，请重新核对'});
      const closingTargets = new Set(operations.filter(op => op.old && (op.action === 'cancel' || op.action === 'retire' ||
        op.action === 'revise' && !op.inactive && !op.separate)).map(op => op.old.id));
      const state = {source, t, closingTargets, ref: editRef(owner, source.id), changed: false, conflict: false, created: new Map(), deferred: []};
      for (const [ordinal, op] of operations.entries())
        applySemanticOperation(ctx, views, matchingFacts, state, op, ordinal);
      closeDeferred(views, ops, state);
      stmts.sourceStatus.run(state.conflict ? 'conflict' : operations.length ? 'applied' : 'noop', owner, source.id);
      return reply(state.conflict ? 'conflict' : 'applied', state.changed);
    });
  }
  const latestPendingAt = () => hasSemantics ?
    sql("SELECT max(observedAt) AS at FROM qx_semantic_receipts WHERE owner=? AND state='pending'").get(owner).at : null;
  const pendingTargets = ({channel = null, scope = null, nativeId = null} = {}) => new Map(hasSemantics ? sql("SELECT l.memoryId,max(r.observedAt) AS at "+
    "FROM qx_source_links l JOIN qx_semantic_receipts r ON l.owner=r.owner AND l.signature=r.id "+
    "WHERE l.owner=? AND l.producer='semantic-topic' AND r.state='pending' "+
    "AND NOT (r.channel IS ? AND r.scope IS ? AND r.nativeId IS ?) GROUP BY l.memoryId").all(owner, channel, scope, nativeId)
    .map(x => [x.memoryId, x.at]) : []);
  const isLegacySource = id => !!stmts.linked.get(owner, 'receipt-'+digest([owner, 'owner-chat', id])) ||
    !!stmts.linked.get(owner, 'edit-'+digest([owner, id]));
  const retraction = createSemanticRetraction(ctx, views, ops);
  return {
    retractWebSources: retraction.retractWebSources,
    ledgerBindings: {
      stage, openSource, semanticQueue, semanticStatus, semanticTargets, applySemantics,
      retract: retraction.retract, evictQQ: retraction.evictQQ, clearSemanticQQ: retraction.clearSemanticQQ,
      isLegacySource, latestPendingAt, pendingTargets,
    },
  };
}
