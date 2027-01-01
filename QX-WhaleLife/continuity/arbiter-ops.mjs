/** 记忆仲裁器的用户笔记迁移、人工审核、恢复与纠错写操作集；不负责数据库建表或语义判定，依赖 arbiter-schema.mjs 与 migration/format.mjs。 */
import {randomUUID} from 'node:crypto';
import {digest, folded, normalize, readSelection} from '../migration/format.mjs';
import {
  plain, bad, textOK, integer, within, stamp, unlocated, producerTypes, atomicWrite,
  stateOf, command, retiredSubstrings, nativeNoteMessage, hasNoteSources,
  linkedSessionNoteReplies, echoesShortNote, privateReference, editRef, sessionPartition,
} from './arbiter-schema.mjs';

function createNoteOps(ctx, views, markRestored) {
  const {owner, now, read, bind, writeOwnerNote, stmts} = ctx;
  const tx = run => atomicWrite(ctx, run);
  const {find, view, disputeMap} = views;

  // The old note form emitted one exact JSONL batch. Match its tombstone, never use it as sharing provenance.
  function priorNoteWithdrawn(kind, text) {
    const parse = value => readSelection([{name: '私人手记.jsonl',
      text: JSON.stringify({kind, scope: 'private', status: 'current', text: value})+'\n'}], owner);
    const id = parse(text).items[0]?.id, old = id && stmts.legacyNoteTombstone.get(owner, id);
    return old && old.batchId === 'batch-'+parse(old.text).fileDigest.slice(0, 40);
  }
  function recordOwnerNote({kind, text}) {
    if (!['history', 'preference', 'relationship', 'commitment'].includes(kind) ||
      typeof text !== 'string' || !textOK(text.replace(/[\r\n\t]/gu, ' '), 512))bad('无效的桌面手记');
    return tx(() => {
      const key = folded(text);
      for (const row of stmts.notes.iterate(owner, kind)) {
        if (folded(row.text) !== key)continue;
        if (row.withdrawnAt != null)return {inserted: false, active: false, withdrawn: true};
        return {...view(find(row.id)), inserted: false};
      }
      if (priorNoteWithdrawn(kind, text))return {inserted: false, active: false, withdrawn: true};
      const row = writeOwnerNote({id: randomUUID(), kind, text, source: '主人手记', evidence: 'owner-statement'});
      return {...view(find(row.id)), inserted: row.inserted};
    });
  }
  function searchOwnerNotes(query, limit) {
    if (limit <= 0)return [];
    return read(() => {
      const key = folded(query), t = now(), disputes = disputeMap(), matches = [];
      for (const row of stmts.notes.iterate(owner, 'history')) {
        if (row.withdrawnAt != null || stateOf(row, t) !== 'current' || !folded(row.text).includes(key))continue;
        const note = view(find(row.id), t, disputes);
        if (!note?.active)continue;
        matches.push(note);
        if (matches.length >= limit)break;
      }
      return matches;
    });
  }
  const inSession = (r, session) => r.scopeId === session && r.persona === 'qx' && r.kind === 'private';
  function sessionNotes(session, archive = []) {
    const t = now(), rows = stmts.noteRows.all(sessionPartition(owner, session));
    const selected = new Set(rows.map(r => r.externalId));
    const notes = rows.map(r => ({
      id: r.id, rev: r.rev, kind: 'private', scopeId: session, persona: 'qx', project: '', archiveId: r.externalId,
      text: r.text, origin: r.source, importance: Number(r.evidence.split(':')[1]), updatedAt: r.observedAt, expiresAt: r.expiresAt,
      state: !within(r, t) ? 'expired' : r.status === 'current' ? 'approved' : r.status === 'superseded' ? 'forgotten' : r.status,
    }));
    for (const r of archive) {
      if (!inSession(r, session) || selected.has(r.id))continue;
      const expired = r.expiresAt != null && r.expiresAt <= t;
      notes.push({...r, archive: true, state: expired ? 'expired' : r.state === 'approved' ? 'archived' : r.state});
    }
    return notes;
  }
  function sessionNoteHistory(session, rows, archive, privateRoute) {
    const notes = sessionNotes(session, archive);
    const active = privateRoute ? notes.filter(r => r.state === 'approved') : [];
    const visible = new Set(active.map(r => r.id));
    const activeArchives = new Set(active.map(r => r.archiveId));
    // Unlinked old replies can only match the original or a known fixed-size excerpt.
    const known = [
      ...archive.filter(r => inSession(r, session) && ['approved', 'forgotten'].includes(r.state) && !activeArchives.has(r.id)),
      ...notes.filter(r => !r.archive && ['approved', 'forgotten', 'expired'].includes(r.state) && !visible.has(r.id)),
    ];
    const long = new Set(), short = new Set();
    for (const {text} of known) {
      const chars = [...text];
      if (chars.length<24) {if (text)short.add(text); continue;}
      long.add(text);
      if (chars.length>230)long.add(chars.slice(0, 230).join(''));
      if (chars.length>240)long.add(chars.slice(0, 240).join(''));
    }
    const matches = retiredSubstrings(long), linked = linkedSessionNoteReplies(session, rows, id => !visible.has(id));
    return rows.filter(row => !linked.has(row) &&
      (!nativeNoteMessage(row, session) || row.role !== 'assistant' || hasNoteSources(row) || typeof row.text !== 'string' ||
        !(short.size && echoesShortNote(row.text, short)) && !matches(row.text)));
  }
  // Only a selected archive row enters the same ledger, scoped to the original web conversation.
  function editSessionNote(session, archive, v) {
    const partition = sessionPartition(owner, session);
    const target = bind(partition).api;
    return tx(() => {
      const notes = sessionNotes(session, archive);
      const duplicate = text => notes.some(r => !r.archive && ['candidate', 'approved'].includes(r.state) && folded(r.text) === folded(text));
      function stage({text, origin, importance = 3, id = randomUUID(), updatedAt, expiresAt}) {
        if (typeof text !== 'string' || !textOK(text.replace(/[\r\n\t]/gu, ' '), 1600) || !textOK(origin, 160) || !integer(importance, 1, 5))bad('无效补记');
        if (duplicate(text))bad('这条补记已存在');
        return target.write({id, kind: 'history', status: 'candidate', text, source: origin,
          evidence: 'session-note:'+importance, observedAt: updatedAt, expiresAt}).id;
      }
      if (v.action === 'candidate') {stage({text: v.text, origin: v.origin, importance: v.importance}); return;}
      const row = notes.find(r => r.id === v.id);
      if (!row || row.rev !== v.rev)bad('补记已变更');
      if (v.action === 'approve' && ['candidate', 'archived'].includes(row.state))target.review(row.archive ? stage(row) : row.id, true);
      else if (!row.archive && row.state === 'candidate' && v.action === 'reject')target.review(row.id, false);
      else if (!row.archive && row.state === 'approved' && v.action === 'forget')target.retire(row.id);
      else if (!row.archive && row.state === 'forgotten' && v.action === 'restore' && !duplicate(row.text)) {
        markRestored(partition, row.id, now(), '主人重新启用补记');
      } else bad('无效的补记操作');
    });
  }
  return {recordOwnerNote, searchOwnerNotes, sessionNotes, sessionNoteHistory, editSessionNote};
}

export function createArbiterOps(ctx, views) {
  const {owner, now, db, sql, api, insert, replace, stmts} = ctx;
  const tx = run => atomicWrite(ctx, run);
  const {find, typed, view, eligible, clearLegacy} = views;

  function checked(id, opts, missing = '记录已变化，请重新核对') {
    const row = find(id, true);
    if (!row)bad(missing);
    if (opts?.expectedVersion != null && stmts.last.get(owner, id).version !== opts.expectedVersion)
      bad('记录已变化，请重新核对');
    return row;
  }
  function supersedeOne(id, next, t, reason, ref, actor) {
    replace(id, next, t);
    stmts.annotate.run(stmts.last.get(owner, id).version, actor, reason, ref);
  }
  function supersede(row, next, t, reason, ref, actor = 'owner') {
    // Different input files can point at the same normalized assertion.
    // Don't let a second copy reappear after retiring or correcting it,
    // while never retiring same-text facts belonging to a different subject or world.
    const same = [...views.duplicates(row, t)];
    for (const id of [row.id, ...same])if (id !== next)supersedeOne(id, next, t, reason, ref, actor);
  }
  function markRestored(partition, id, t, reason) {
    db.prepare("UPDATE qx_memories SET status='current' WHERE owner=? AND id=?").run(partition, id);
    const result = db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at) VALUES(?,?,'restored',?)").run(partition, id, t);
    stmts.annotate.run(result.lastInsertRowid, 'owner', reason, null);
  }
  function retire(id, value) {
    const opts = command(value, ['sourceId']);
    if (opts.sourceId != null && !textOK(opts.sourceId, 200))bad('无效的操作来源');
    return tx(() => {
      const row = checked(id, opts);
      if (row.status === 'superseded')return view(row);
      if (row.status !== 'current')bad('只可停用现行记录');
      const t = now();
      supersede(row, null, t, opts.reason ?? '主人停用', editRef(owner, opts.sourceId));
      return view(find(id), t);
    });
  }
  function review(id, approved, opts = {}) {
    return tx(() => {
      const row = checked(id, opts, '原始记录不存在或已撤回');
      if (unlocated(row) && approved)bad('需要用可核对的新原话或手记补充，不能直接启用无出处的旧记录');
      const ref = editRef(owner, opts?.sourceId), t = now();
      const current = stateOf(row, t) === 'current';
      const disputed = current && views.doubtful(row, null, row.claim);
      if (!current || !disputed && !clearLegacy(row) && !unlocated(row)) {
        if (current && approved === true && stmts.last.get(owner, id).action === 'current')return view(row, t);
        const before = ref && stmts.last.get(owner, id).version;
        const out = api.review(id, approved);
        if (ref) {
          const latest = stmts.last.get(owner, id).version;
          if (latest !== before)stmts.annotate.run(latest, 'owner', approved ? '主人私聊口头授权千星转正' : '主人私聊口头授权千星拒绝', ref);
        }
        return out;
      }
      if (approved !== true && approved !== false)bad('请选择保留或拒绝');
      if (!approved)return retire(id, {reason: '本人保留旧档，不作为当前事实', sourceId: opts?.sourceId});
      const result = sql("INSERT INTO qx_memory_changes(owner,id,action,at) VALUES(?,?,'current',?)").run(owner, id, t);
      stmts.annotate.run(result.lastInsertRowid, 'owner', disputed ? '本人核对争议并确认' : '本人核对旧原话并确认', ref);
      return view(row, t);
    });
  }
  function revise(old, opts, t, renew = false) {
    if (typeof opts.text !== 'string' || !textOK(opts.text.replace(/[\r\n\t]/gu, ' '), 2000) ||
      opts.sourceId != null && !textOK(opts.sourceId, 200))bad('需要明确的本人修订');
    const expiry = opts.expiresAt ?? old.expiresAt;
    if (expiry != null && (stamp(expiry) == null || expiry <= t))bad('新结论不在有效期内');
    if (!renew && stateOf(old, t) !== 'current') {
      const step = stmts.last.get(owner, old.id), next = find(step.successor);
      if (next && step.actor === 'owner' && stateOf(next, t) === 'current' && next.expiresAt === expiry &&
         folded(next.text) === folded(opts.text))return {...view(next, t), inserted: false};
      bad('原结论不再有效，请查阅最新版本');
    }
    if (!renew && folded(old.text) === folded(opts.text) && expiry === old.expiresAt)return {...view(old, t), inserted: false};
    if (views.duplicates({...old, text: opts.text, expiresAt: expiry}, t).some(() => true))
      bad('相同的有效记录已存在，请核对后再修订');
    const actor = opts.actor === 'persona' ? 'persona' : 'owner';
    const reason = opts.reason ?? '主人纠正', ref = editRef(owner, opts.sourceId);
    const {item} = normalize({text: opts.text, kind: old.kind, id: 'edit-'+digest([old.id, t, opts.text]),
      source: actor === 'persona' ? '千星时间线自记' : '主人修订', observedAt: new Date(t).toISOString(), expiresAt: expiry == null ? null : new Date(expiry).toISOString(),
      status: 'current', evidence: actor === 'persona' ? 'persona-timeline' : 'owner-edit', supersedes: [old.id]},
      {scopeId: owner, file: '本人纠正', line: 1});
    if (item.status !== 'current')bad('未能核对修订');
    // Stable replay key is the record revision, not the wall clock of delivery.
    item.id = 'mem-'+digest([owner, old.id, stmts.last.get(owner, old.id).version, folded(item.text), expiry, ref]).slice(0, 40);
    item.externalId = 'edit-'+item.id.slice(4);
    insert(item, old.batchId, t); // inherit the withdrawal boundary of the source
    const oldClaim = typed(old.id);
    if (oldClaim)stmts.annotateClaim.run(owner, item.id, oldClaim.source, oldClaim.body);
    stmts.annotate.run(stmts.last.get(owner, item.id).version, actor, reason, ref);
    if (old.status === 'current')supersede(old, item.id, t, reason, ref, actor);
    else { // renewal of an already-retired version
      const step = db.prepare("INSERT INTO qx_memory_changes(owner,id,action,at,successor) VALUES(?,?,'superseded',?,?)")
        .run(owner, old.id, t, item.id);
      stmts.annotate.run(step.lastInsertRowid, 'owner', reason, ref);
    }
    return {...view(find(item.id), t), inserted: true};
  }
  function restore(id, value) {
    const opts = command(value, ['expiresAt']);
    return tx(() => {
      const t = now(), old = checked(id, opts);
      if (stateOf(old, t) === 'current')return view(old, t);
      if (!eligible(old, t))bad('存在新结论或来源未获确认，不可恢复');
      if (!within(old, t)) {
        if (stamp(opts.expiresAt) == null || opts.expiresAt <= t)bad('过期记录须另设未来的有效期');
        // Reissue, never edit a historical expiry or silently extend its life.
        return revise(old, {...opts, text: old.text, reason: opts.reason ?? '主人重新确认有效期'}, t, true);
      }
      if (opts.expiresAt !== undefined)bad('恢复原记录不能改写有效期');
      markRestored(owner, id, t, opts.reason ?? '主人恢复');
      return view(find(id), t);
    });
  }
  function correct(id, value, actor = 'owner') {
    const opts = command(value, ['text', 'sourceId', 'expiresAt']);
    return tx(() => revise(checked(id, opts), { ...opts, actor }, now()));
  }
  function contribute(producer, raw) {
    if (producer === 'recall' || producer === 'semantic')return {decision: 'read-only', inserted: false};
    if (!plain(raw) || !privateReference(raw, owner))bad('只接受本机私人来源');
    if (!producerTypes.has(producer))bad('未知记忆来源');
    const id = raw.id;
    if (!textOK(id, 512))bad('缺少稳定事件编号');
    const key = 'receipt-'+digest([owner, producer, id]);
    const sig = digest([raw.kind ?? null, typeof raw.text === 'string' ? folded(raw.text) : null, raw.memoryId ?? null]);
    return tx(() => {
      const prior = stmts.linked.get(owner, key);
      if (prior) {
        if (prior.signature !== sig)bad('同一事件内容冲突');
        return {receipt: key, inserted: false, decision: 'reference'};
      }
      const target = raw.memoryId ?? null;
      if (target !== null && !find(target))bad('找不到本账户中的原始记录');
      stmts.link.run(owner, key, producer, sig, target, now());
      return {receipt: key, decision: 'reference', inserted: false};
    });
  }
  const noteOps = createNoteOps(ctx, views, markRestored);
  return {
    supersede, supersedeOne,
    publicApi: {retire, restore, correct, review, contribute, ...noteOps},
  };
}
