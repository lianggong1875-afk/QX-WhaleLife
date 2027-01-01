/** QX-Hippocampus: projections over the single owner ledger, never a second
 * authority. No listeners, network, clocks or model calls at import time.
 * Call ingest only from admitted host turns, not model/tool/route arguments. */
import {bindOwnerLedger} from './arbiter.mjs';
import {cycles, fail, checkedConfig, ddl, hipConfig, calendar} from './hippocampus-model.mjs';
import {createHipQueries} from './hippocampus-query.mjs';
import {createHipRunner} from './hippocampus-run.mjs';

// Project stored outcomes only. Diary timestamps describe attempts, including later withdrawals.
export function backgroundHistory(db, owner, reviews = []) {
  const journal = db.prepare("SELECT attempted_at AS at,state FROM qx_private_diary ORDER BY attempted_at DESC LIMIT 20").all()
    .map(({at, state}) => ({at, kind: 'diary', state: ['saved', 'withdrawn', 'attempted', 'uncertain'].includes(state) ? state : 'unknown'}));
  const runs = db.prepare(`SELECT at, json_extract(body,'$.created') AS created,
    json_extract(body,'$.updated') AS updated, json_extract(body,'$.archived') AS archived
    FROM qx_hip_runs WHERE owner=? AND json_valid(body) ORDER BY seq DESC LIMIT 20`).all(owner)
    .map(({at, created, updated, archived}) => {
      const amount = x => Number.isSafeInteger(x) && x >= 0 ? x : null;
      return {at, kind: 'hip', created: amount(created), updated: amount(updated), archived: amount(archived)};
    });
  return [...journal, ...runs, ...reviews].sort((a, b) => b.at-a.at).slice(0, 20);
}

// Empty checks advance the calendar without creating a recorded run.
export function hipProgress(db, owner, at = Date.now()) {
  const config = hipConfig(db, owner);
  const {last, dueAt} = calendar(db, owner, config);
  const latest = db.prepare('SELECT at,body FROM qx_hip_runs WHERE owner=? ORDER BY seq DESC LIMIT 1').get(owner);
  const checked = Math.max(0, ...[...last.values()].map(r => r.stamp));
  const next = Math.min(...cycles.map(dueAt));
  const result = latest && JSON.parse(latest.body);
  const changed = result ? result.created+result.updated : 0;
  let status = 'not-due';
  if (!config.enabled) status = 'disabled';
  else if (!checked) status = 'pending';
  else if (next <= at) status = 'due';
  else if (!latest || checked > latest.at || !changed) status = 'unchanged';
  return {checked: checked || null, next: config.enabled && next || null, success: latest?.at ?? null, changed, status};
}

// No connection created here. bindOwnerLedger enforces the owner partition,
// enables atomic writes of chat evidence + corrections + dedupe receipts.
/** @param {any} settingsDb @param {string} owner @param {{memory: any, now?: () => number, readOnly?: boolean, onSemanticsApplied?: any}} [options] */
export function openHippocampus(settingsDb, owner, {memory, now = Date.now, readOnly = false, onSemanticsApplied} = {}) {
  const {db, tx, read, semanticTargets, applySemantics, originalIds} = bindOwnerLedger(memory, owner);
  const path = d => d.prepare('PRAGMA database_list').get().file;
  if (!path(db) || path(db) !== path(settingsDb))fail('海马体需要复用同一个私人记忆库');
  if (!readOnly)tx(() => db.exec(ddl));
  const stmt = s => db.prepare(s);
  const get = (s, ...params) => stmt(s).get(owner, ...params);
  const put = (s, ...params) => stmt(s).run(owner, ...params);
  const all = (s, ...params) => stmt(s).all(owner, ...params);
  const currentConfig = () => hipConfig(db, owner);
  const configure = patch => tx(() => {
    const next = checkedConfig(currentConfig(), patch);
    put('INSERT OR REPLACE INTO qx_hip_policy VALUES(?,?)', JSON.stringify(next));
    return next;
  });
  const heats = () => new Map(all('SELECT * FROM qx_hip_signals WHERE owner=?').map(s => [s.id, s]));
  const signal = (id, at, kind, ref) => put(`INSERT INTO qx_hip_signals VALUES(?,?,?,?,?,?)
    ON CONFLICT(owner,id) DO UPDATE SET at=excluded.at,kind=excluded.kind,ref=excluded.ref,
      confirmedAt=coalesce(excluded.confirmedAt,qx_hip_signals.confirmedAt)
    WHERE excluded.at>qx_hip_signals.at OR (excluded.at=qx_hip_signals.at AND
      excluded.kind='confirm' AND qx_hip_signals.kind<>'confirm')`, id, at, kind, ref, kind === 'confirm' ? at : null);
  const edge = (a, b, kind) => {if (a && b && a !== b)put('INSERT OR IGNORE INTO qx_hip_links VALUES(?,?,?,?)', a, b, kind);};
  const latest = 'SELECT v.* FROM qx_hip_versions v WHERE v.owner=? AND v.version=(SELECT max(w.version) FROM qx_hip_versions w WHERE w.owner=v.owner AND w.id=v.id)';
  const versions = id => all('SELECT * FROM qx_hip_versions WHERE owner=? AND id=? ORDER BY version', id);
  const append = ({id, kind, status = 'inferred', text, refs, topic = '', actor = 'local', reason, version = 0}, at) => {
    const next = version+1;
    put('INSERT INTO qx_hip_versions VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, next, kind, status, at, text, JSON.stringify(refs), topic, actor, reason);
    return next;
  };
  const h = {owner, db, tx, read, memory, now, stmt, get, put, all, currentConfig, heats, signal, edge, latest, versions, append,
    semanticTargets, applySemantics, originalIds, onSemanticsApplied};
  const queries = createHipQueries(h);
  const runner = createHipRunner(h);
  return Object.freeze({currentConfig, configure, ...queries, ...runner});
}
