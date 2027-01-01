/** 主人私密记忆权威仲裁入口，以 qx_memories 为唯一事实表挂载视图、写操作与语义控制器；不直接调用外部模型，依赖 migration/index.mjs 与 arbiter-* 子模块。 */
// Owner-private authority. Keep 0.10 qx_memories as the *only* fact table.
// Other producers may attest an event by reference, never by quoting it into facts.
import {extractDialogue} from './extract.mjs';
import {preflightInheritance} from './inheritance.mjs';
import {choose} from '../migration/recall.mjs';
import {openMemory} from '../migration/index.mjs';
import {digest} from '../migration/format.mjs';
import {
  plain, textOK, integer, stateOf, linkedSessionNoteReplies,
  privateRow, ownerTurnId, editRef, sessionPartition, prepareArbiterStore,
} from './arbiter-schema.mjs';
import {createArbiterViews} from './arbiter-views.mjs';
import {createArbiterOps} from './arbiter-ops.mjs';
import {createSemanticController} from './arbiter-semantic.mjs';

export {stateOf, linkedSessionNoteReplies, privateRow, ownerTurnId, editRef, sessionPartition};

// Trusted, in-process extensions only. Keep statements/transactions on the same
// physical connection as fact writes; never put a database handle on the API.
const bindings = new WeakMap();
export function bindOwnerLedger(api, owner) {
  const link = bindings.get(api);
  if (!link || link.owner !== owner)throw Error('记忆账户不匹配');
  return link;
}

export function admitOwnerTurn(row, owner, at) {
  if (!plain(row) || row.role !== 'user' || !/^web_[\w-]{4,40}$/u.test(row.external_message_id ?? '') ||
    !/^web_[a-f0-9]{32}$/u.test(row.session ?? '') || !textOK(row.text?.replace?.(/[\r\n\t]/gu, ' '), 4096) ||
    row.context_policy?.history_enabled === false || !privateRow(row, owner) || !privateRow(row.origin, owner) ||
    [row.meta, row.metadata, row.routing, row.provenance, row.context, row.identity, row.metadata?.identity, row.meta?.identity]
      .some(x => x != null && !privateRow(x, owner)))return null;
  // The external ID deduplicates the turn but does not prove a persisted original.
  const [line] = extractDialogue([{...row, id: row.id ?? row.external_message_id}],
    {scope: owner, source: 'whalelife', session: row.session, sourceId: row.session});
  if (!line?.eligible || line.kind !== 'user' || line.ts == null || line.expiresAt != null)return null;
  const observed = typeof line.ts === 'string' ? Date.parse(line.ts) : line.ts;
  if (!integer(observed, 0, at))return null;
  return {id: ownerTurnId(row.session, row.external_message_id),
    at: observed, lineId: row.id != null ? line.id : null, nativeId: row.id ?? null, text: row.text.trim(), signature: digest(row.text.trim()),
    channel: 'web', scope: row.session, actor: 'owner'};
}

/** The host supplies dataRoot, owner, clock and source *outside* user text,
 * model arguments or plugin payloads. The returned service is not itself a tool.
 */
export function openArbiter(dataRoot, owner, {now = Date.now, readOnlyDb} = {}) {
  // Transaction boundary: openMemory owns the single physical SQLite connection and
  // its tx/read helpers. All sub-modules (schema/views/ops/semantic) run synchronously
  // inside that shared connection so fact writes, revision annotations, semantic
  // receipts, and retractions commit or roll back atomically without nested commits
  // or a second DB handle.
  return openMemory(dataRoot, owner, {now, readOnlyDb, extend(api, hooks) {
    const ctx = {owner, now, api, ...hooks, ...prepareArbiterStore({db: hooks.db, tx: hooks.tx, readOnlyDb})};
    const views = createArbiterViews(ctx);
    const ops = createArbiterOps(ctx, views);
    const semantic = createSemanticController(ctx, views, ops);
    const {write:_rawWrite, ...stock} = api;
    const service = Object.freeze({
      ...stock,
      // Only close the physical connection when openArbiter created it; a caller-owned
      // readOnlyDb snapshot remains under the caller's lifecycle.
      close: () => readOnlyDb ? undefined : stock.close(),
      time: id => hooks.read(() => views.timeOf(id)),
      preflightInheritance: files => preflightInheritance(files, {existing: hooks.read(() => views.records({history: true, includeCandidates: true}))}),
      ...ops.publicApi,
      ...views.publicApi,
      retractWebSources: semantic.retractWebSources,
      hasLedger: () => !!ctx.stmts.any.get(owner),
      hasSessionNotes: session => !!ctx.stmts.any.get(sessionPartition(owner, session)),
      sessionRecords: session => hooks.activeRecords(sessionPartition(owner, session)),
      current: id => hooks.read(() => {const row = views.view(views.find(id)); return row?.active ? row : null;}),
      recall: (query, options) => choose(views.records(), query, {...options, now: now()}),
      // Preserve the host's ranking and limit. Historical visibility is
      // explicit and cannot recover records omitted by the host search.
      search: (query, limit, options = {history: true}) => hooks.read(() => {
        const t = now(), disputes = views.disputeMap(), cycles = new Map();
        return api.search(query, limit).flatMap(hit => {
          const row = views.view(views.find(hit.id, false, cycles), t, disputes);
          if (!row || !row.active && !(options?.history === true &&
            ['candidate', 'rejected', 'expired', 'superseded', 'future'].includes(row.status)))return [];
          return [{...hit, ...row}];
        });
      }),
    });
    bindings.set(service, Object.freeze({
      owner, db: hooks.db, tx: hooks.tx, read: hooks.read,
      originalIds: views.originalIds,
      ...semantic.ledgerBindings,
    }));
    return service;
  }});
}
