import {admitOwnerTurn, bindOwnerLedger} from '../arbiter.mjs';

// Test-only adapter: assertions, not a language parser. A test must supply the decision.
export const claim = (kind, text, {subject = 'owner', world = 'real', certainty = 'stated'} = {}) =>
  ({action: 'create', kind, text, subject, world, certainty});
export function semanticFixture(memory, owner, now) {
  const ledger = bindOwnerLedger(memory, owner);
  function prepare(row) {
    const fixed = {...row, id: row.id ?? row.external_message_id};
    const original = admitOwnerTurn(fixed, owner, now());
    if (!original)return {status: 'ignored', changed: false};
    const status = ledger.stage(original);
    if (status !== 'pending')return {status: status ? 'duplicate' : 'conflict', changed: false};
    return {status, source: ledger.openSource(original.channel, original.scope, original.nativeId, original.text), changed: false};
  }
  function decide(source, operations, possible = []) {
    const targets = possible.map(id => memory.history(id)?.record);
    const ops = operations.map(({record, ...decision}) => ({...decision,
      ...(record && {target: possible.indexOf(record)}), ...(decision.action !== 'noop' && {quote: decision.quote ?? source.text})}));
    const result = ledger.applySemantics(source, targets, {operations: ops});
    const newRow = memory.records({history: true, includeCandidates: true}).find(x => x.externalId === source.id) ??
      memory.records({includeCandidates: true}).find(x => x.claim?.evidenceIds?.includes(source.lineId));
    return {...result, id: newRow?.id, kind: newRow?.kind, record: newRow};
  }
  function approve(row, ...operations) {
    const pending = prepare(row);
    if (!pending.source || !operations.length)return pending;
    const ids = [...new Set(operations.map(op => op.record).filter(Boolean))];
    return decide(pending.source, operations, ids);
  }
  return {...ledger, prepare, decide, approve};
}
