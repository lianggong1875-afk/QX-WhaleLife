// Run as a standalone Node process against an idle local profile. No plugin
// bootstrap, HTTP listener, credential decryption, schema creation or persisted report.
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomBytes} from 'node:crypto';
import {channel} from 'node:diagnostics_channel';
import {execFileSync} from 'node:child_process';
import {createReadStream, existsSync, readFileSync, lstatSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {localDirectory, localFile, unchanged} from '../assets/sqlite-snapshot.mjs';
import {admitOwnerTurn, openArbiter} from '../continuity/arbiter.mjs';
import {openHippocampus} from '../continuity/hippocampus.mjs';
import {QX_OWNER as owner, isPrivateWebId, isUnboundSession} from '../continuity/settings.mjs';
import {cacheLimits} from '../continuity/cache-dashboard.mjs';
import {useStablePrivateClock} from '../continuity/cache.mjs';
import {evaluateAutoRecall} from '../memory/auto-recall.mjs';
import {evidenceReader} from '../memory/lifecycle/store.mjs';
import {localSemanticModel, createMemoryProvider} from '../memory/hybrid/providers.mjs';
import {auditScopedVectors} from '../memory/hybrid/index.mjs';
import {appendRecallItems, auditCloudIndex} from '../memory/cloud.mjs';
import {matchesClaim} from '../migration/recall.mjs';
import {summarizeWire} from '../native-runtime/request-audit.mjs';

const fail = code => {throw Object.assign(Error(code), {diagnosis: code});};
const utf8 = path => new TextDecoder('utf-8', {fatal: true}).decode(readFileSync(path));
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const inside = (base, path) => {
  const part = relative(base, path);
  if (part === '..' || part.startsWith('..'+sep) || isAbsolute(part))fail('outside-host');
  return path;
};
const present = (db, table) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);

// Immutable reads avoid even a -shm side effect. A live WAL or rollback journal
// must be closed by the owner before the audit: never silently read past it.
function snapshot() {
  const files = new Map(), dbs = [], dirs = new Map(), absent = new Set();
  function file(path) {
    localDirectory(dirname(path));
    files.set(path, localFile(path));
    return path;
  }
  function exists(path) {
    if (existsSync(path))return true;
    absent.add(path);
    return false;
  }
  function sqlite(path, optional = false) {
    if (optional && !exists(path))return;
    for (const side of ['-journal', '-wal', '-shm']) {
      const extra = path+side;
      if (exists(extra))file(extra);
      if (files.get(extra)?.size)fail('close-profile-first');
    }
    const db = new DatabaseSync(pathToFileURL(file(path)).href+'?mode=ro&immutable=1', {readOnly: true, allowExtension: false});
    dbs.push(db);
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN');
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get())fail('sqlite-inconsistent');
    return db;
  }
  return {file, exists, sqlite,
    directory(path) {const dir = localDirectory(path); dirs.set(dir, lstatSync(dir, {bigint: true})); return dir;},
    check() {
      for (const [path, stat] of files)if (!unchanged(stat, localFile(path)))fail('snapshot-changed');
      for (const path of absent)if (existsSync(path))fail('snapshot-changed');
      for (const [dir, stat] of dirs)if (!unchanged(stat, lstatSync(dir, {bigint: true})))fail('snapshot-changed');
      return dbs.length;
    },
    close() {for (const db of dbs)if (db.isOpen)db.close();},
  };
}

async function jsonlHealth(snap, storage, index, proof) {
  const out = {sessions: 0, excludedSessions: 0, files: 0, rows: 0, malformed: 0};
  const decode = new TextDecoder('utf-8', {fatal: true});
  for (const [id, meta] of Object.entries(index.sessions)) {
    if (!isPrivateWebId(id) || !isUnboundSession(meta)) {out.excludedSessions++; continue;}
    out.sessions++;
    const dir = join(storage.sessionDir(id), 'episodes');
    if (snap.exists(dir))snap.directory(dir);
    for (const path of await storage.episodePaths(id)) {
      out.files++;
      // Latin-1 keeps bytes 1:1 while readline finds CR/LF boundaries. Strict
      // UTF-8 per line distinguishes malformed input from a genuine U+FFFD.
      const reader = createInterface({input: createReadStream(snap.file(path), {encoding: 'latin1'}), crlfDelay: Infinity});
      for await(const raw of reader) {
        try {
          const line = decode.decode(Buffer.from(raw, 'latin1'));
          if (!line.trim())continue;
          const row = JSON.parse(line);
          if (!row || typeof row !== 'object' || Array.isArray(row) || row.session !== undefined && row.session !== id)out.malformed++;
          else if (proof.known.size && row.role === 'user') {
            const source = admitOwnerTurn(row, owner, proof.time);
            if (proof.known.has(source?.lineId))proof.found.add(source.lineId);
          }
        } catch {out.malformed++;}
        out.rows++;
      }
    }
  }
  return out;
}

function originalReferences(db, rows, time) {
  const links = new Map(rows.filter(r => r.claim).map(r => [r.id, [...r.claim.evidenceIds]]));
  for (const {memoryId, lineId} of db.prepare('SELECT memoryId,lineId FROM qx_hip_receipts WHERE owner=? AND lineId IS NOT NULL').iterate(owner)) {
    if (memoryId && !links.has(memoryId))links.set(memoryId, []);
    if (memoryId)links.get(memoryId).push(lineId);
  }
  return {links, known: new Set([...links.values()].flat()), found: new Set(), time};
}

function oldMemoryPreview(snap, db, host, scope, memory, rows, proof, tag) {
  const groups = Object.fromEntries(['ownerConfirmed', 'manualImport', 'automatic', 'sessionNotes', 'unattributed']
    .map(key => [key, {total: 0, locatable: 0, verifiedWeb: 0}]));
  const reviewed = new Set(db.prepare("SELECT c.id FROM qx_memory_changes c LEFT JOIN qx_rulings r ON r.seq=c.seq " +
    "WHERE c.owner=? AND (r.actor='owner' OR (r.actor IS NULL AND c.action='current'))").all(owner).map(r => r.id));
  const projections = [];
  const project = (id, decision, locatable, verifiedWeb = false) => {
    if (projections.length<24)projections.push({tag: tag(id), decision, locatable, verifiedWeb});
  };
  function add(key, located, verified = false) {
    const g = groups[key]; g.total++; if (located)g.locatable++; if (verified)g.verifiedWeb++;
  }
  for (const row of rows) {
    const from = proof.links.get(row.id) ?? [], verified = from.some(id => proof.found.has(id));
    let key = 'unattributed';
    if (row.origin === 'owner-note' || reviewed.has(row.id)) key = 'ownerConfirmed';
    else if (row.origin === 'import') key = 'manualImport';
    else if (row.origin === 'automatic') key = 'automatic';
    const located = verified || !row.unlocated && (key !== 'automatic' || from.length>0);
    add(key, located, verified);
    if (row.sourceWithdrawn || row.withdrawnAt != null)project(row.id, 'withdrawn-excluded', located, verified);
    else if (row.conflict)project(row.id, 'hold-conflict', located, verified);
    else if (row.unverified)project(row.id, 'old-rule-awaits-review', located, verified);
    else if (!located)project(row.id, 'no-original-locator', located);
  }
  const adopted = memory.sessionNotes(scope.id), copied = new Set(adopted.map(x => x.archiveId));
  for (const note of adopted) {add('sessionNotes', true); if (note.state !== 'approved')project(note.id, 'scoped-archive-only', true);}
  const old = snap.sqlite(join(host, 'qx-reviewed-memory.sqlite'), true);
  if (old) {
    for (const note of old.prepare("SELECT id FROM qx05_approved_memory WHERE persona=? AND kind='private' AND scopeId=? AND project=''").iterate(scope.persona, scope.id)) {
      if (!copied.has(note.id)) {add('sessionNotes', true); project(note.id, 'scoped-archive-only', true);}
    }
  }
  const withoutLocator = Object.values(groups).reduce((n, g) => n+g.total-g.locatable, 0);
  for (const g of Object.values(groups))g.locatableRatio = g.total ? g.locatable/g.total : null;
  return {readonly: true, notesScope: 'active-session-only', checkedSource: 'verified-desktop-jsonl',
    groups, withoutLocator, automaticNotVerifiedInDesktop: groups.automatic.total-groups.automatic.verifiedWeb, projections};
}

function schedule(db, hip, now) {
  const config = hip.currentConfig(), day = ms => Math.floor((ms+28800000)/86400000);
  const stamps = new Map(db.prepare('SELECT cycle,stamp FROM qx_hip_schedule WHERE owner=?').all(owner).map(r => [r.cycle, r.stamp]));
  const cadence = {};
  for (const cycle of ['daily', 'weekly', 'monthly']) {
    const stamp = stamps.get(cycle), due = stamp == null || day(now)-day(stamp) >= config[cycle+'Days'];
    cadence[cycle] = {lastCheck: count(stamp), state: !config.enabled ? 'disabled' : due ? 'due' : 'not-due'};
  }
  const last = db.prepare('SELECT at,body FROM qx_hip_runs WHERE owner=? ORDER BY seq DESC LIMIT 1').get(owner);
  const run = last && JSON.parse(last.body);
  return {cadence, lastRecordedRun: count(last?.at), created: count(run?.created), updated: count(run?.updated),
    linkedOriginals: present(db, 'qx_dialogue_rows') ? db.prepare(
      'SELECT count(*) n FROM qx_hip_receipts h JOIN qx_dialogue_rows r ON h.owner=r.owner AND r.id=h.lineId WHERE h.owner=? AND r.eligible=1'
    ).get(owner).n : null};
}

function localIndex(snap, host, models, memory, scope, now) {
  const opts = snap.sqlite(join(host, 'qx-semantic-preferences-v07.sqlite'), true);
  const index = snap.sqlite(join(host, 'qx-vectors-v07.sqlite'), true);
  if (!index)return {mode: 'manual', available: false};
  const prefs = opts?.prepare('SELECT * FROM qx_semantic_v07 WHERE scope=?').get(scope.id);
  const emb = prefs && localSemanticModel(models, prefs.embed, 'embedding');
  const rr = prefs?.rerank && localSemanticModel(models, prefs.rerank, 'rerank');
  const provider = emb && emb.attestation === prefs.embed_hash && (!prefs.rerank || rr?.attestation === prefs.rerank_hash)
    ? createMemoryProvider({enabled: true, allowExternal: false, embedding: {...emb, apiKey: undefined}}) : null;
  const old = snap.sqlite(join(host, 'qx-evidence-v06.sqlite'), true);
  const records = memory.sessionNotes(scope.id);
  if (old)records.push(...evidenceReader(old).snapshot(scope, [], {worldOnly: true}).records);
  return {...auditScopedVectors(index, {scope, records, provider, now}), available: true, ambient: !!(provider && prefs.ambient), changedBinding: !!prefs && !provider};
}

async function assembler(upstream, host) {
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', upstream, ...args], {encoding: 'utf8', windowsHide: true, stdio: 'pipe'}).trim();
  const {HOST_PIN} = await import('../native-runtime/host-release.mjs');
  if (git('rev-parse', 'HEAD') !== HOST_PIN ||
     git('status', '--porcelain=v1', '--untracked-files=all', '--', 'core', 'package.json', 'package-lock.json'))fail('unverified-host');
  const {promptDefaults, openPromptStudio} = await import('../native-runtime/qx-prompts.mjs');
  process.env.QX_RUNTIME_ROOT ??= resolve(import.meta.dirname, '..');
  const core = name => import(pathToFileURL(join(upstream, 'core', name+'.ts')));
  const api = Object.assign({}, ...await Promise.all(['memory', 'model-config', 'persona', 'context-material',
    'session-context-provider', 'session-context', 'memory-engine', 'time', 'llm', 'provenance'].map(core)));
  return {...api, openPromptStudio, defaults: await promptDefaults(upstream)};
}

const cue = {identity: '你是谁', relationship: '我们是什么关系', preference: '我的偏好', state: '最近的状态',
  commitment: '以前的约定', history: '你还记得那次', event: '你还记得那次'};
function probes(rows) {
  const picked = new Set(), sample = [];
  for (const x of rows)if (!picked.has(x.kind)) {sample.push(x); picked.add(x.kind);}
  for (const x of rows)if (sample.length<5 && !sample.includes(x))sample.push(x);
  return sample.slice(0, 5);
}

async function wireChecks(api, {config, persona, meta, db, session, scope, memory, hip, now, paused, all, tag}) {
  const pref = present(db, 'qx_cache_config') && db.prepare('SELECT policy FROM qx_cache_config WHERE owner=?').get(owner);
  const budget = pref ? cacheLimits(JSON.parse(pref.policy)) : null;
  const limit = paused ? 0 : budget?.revision ? budget.recallCount : 5;
  const read = () => ({lean: !!(present(db, 'qx_continuity_policy') && db.prepare('SELECT lean FROM qx_continuity_policy WHERE owner=?').get(owner)?.lean)});
  const studio = api.openPromptStudio({db, read}, api.defaults, {readOnly: true});
  const policy = api.contextPolicy(config.memory, meta.context);
  const zone = api.timezone(config.timezone), received = new Date(now).toISOString();
  const provider = persona.provider;
  const layout = api.sessionContextLayout(provider, policy.memory_mode === 'legacy', policy.history_enabled);
  const llm = new api.LLM({info() {}, warn() {}, error() {}});
  let stops = 0, providerCalls = 0, skipped = 0;
  const network = channel('undici:request:create'), observe = () => providerCalls++;
  async function probe(text) {
    const plan = studio.desktop(persona, session, meta, text);
    if (!plan)fail('unverified-scope');
    const signal = new AbortController().signal;
    const input = {channel: 'web', personaId: 'qx', sessionId: session, text, signal};
    const gate = evaluateAutoRecall({input, scope});
    const selected = [], skip = () => {skipped++;};
    const providers = new api.SessionContextProviders();
    providers.register('qx-life', signal, () => {
      if (!limit || !gate.enabled)return null;
      const rows = hip.recall(gate.query, {session, limit});
      appendRecallItems(selected, rows, {overview: gate.historyOverview, mode: gate.mode});
      return selected.length ? JSON.stringify(selected.map(x => x.value)) : null;
    });
    const values = await providers.collect(input, skip);
    const reference = api.contextReference(plan.contributions(values), api.estimateTokens, skip);
    // Deliberately fresh, single-turn probe: replaying old turns would mistake
    // a quotation in the transcript for successful private memory selection.
    const origin = {plugin: 'core', channel: 'web', platform: '控制台'};
    const frame = api.contextFrame({persona, facts: [], origin, zone, engine: true, local: '', snippets: [], qxPrompt: plan},
      [], false, api.timeContext(zone, received, [], now), layout, !!plan.rules || useStablePrivateClock(provider));
    if (reference)frame.messages.push(reference);
    const speaker = api.speakerOf({role: 'user', origin, account: 'local', peer: session});
    frame.messages.push({role: 'user', content: api.speakerText(speaker, text)});
    let body;
    const previous = globalThis.fetch;
    network.subscribe(observe);
    globalThis.fetch = async(_url, options) => {stops++; body = options.body; throw Error('local-stop-before-transport');};
    try {
      await llm.chat({provider: {...provider, base_url: 'http://127.0.0.1:1/v1', api_key: '', proxy_url: undefined},
        messages: frame.messages, tools: [], signal, qxPrompt: plan});
    } catch {if (!body)fail('host-did-not-serialize');}
    finally {globalThis.fetch = previous; network.unsubscribe(observe);}
    const messages = JSON.parse(body).messages;
    const present = !!reference && messages.some(x => x.role === 'user' && x.content === reference.content);
    const emitted = present && reference.content.includes(JSON.stringify(JSON.stringify(selected.map(x => x.value))));
    const included = emitted ? selected : [];
    return {selected, included, messages, bytes: summarizeWire(body).serializedBytes};
  }
  const base = await probe('你好。');
  const resident = persona.prompt.split(/\r?\n/u).filter(x => x.trim()).slice(0, 5).map((line, i) => ({
    tag: tag('resident:'+i), included: base.messages.some(x => x.role === 'system' && x.content.includes(line)),
  }));
  const rows = [...memory.records(), ...memory.sessionRecords(session)];
  const current = new Set(rows.map(x => x.id));
  const conditional = probes(rows.filter(x => matchesClaim(x))), excluded = probes(all.filter(x => !current.has(x.id) || !matchesClaim(x)));
  const checks = async list => {
    const results = [];
    for (const row of list) {
      const words = [...row.text.trim()];
      const topic = words.slice(0, Math.min(12, Math.ceil(words.length*.7))).join('');
      const result = await probe((cue[row.kind] ?? '还记得')+' '+topic+'？');
      results.push({tag: tag(row.id), selected: result.selected.some(x => x.id === row.id),
        included: result.included.some(x => x.id === row.id), bytes: result.bytes});
    }
    return results;
  };
  const out = {boundary: 'fetch-intercept', history: 'fresh-turn', lanes: 'desktop-lexical-only',
    limit, paused, historyEnabled: policy.history_enabled, resident, conditional: await checks(conditional), excluded: await checks(excluded)};
  return {...out, stops, providerCalls, skipped, shortSamples: ['resident', 'conditional', 'excluded'].filter(k => out[k].length<3)};
}

async function diagnose({data, upstream}) {
  const snap = snapshot(), time = Date.now();
  const salt = randomBytes(16);
  const tag = id => createHash('sha256').update(salt).update(id).digest('hex').slice(0, 12);
  try {
    const host = localDirectory(join(localDirectory(data), 'host'));
    const api = await assembler(localDirectory(upstream), host);
    const config = JSON.parse(utf8(snap.file(join(host, 'config', 'config.json'))));
    const models = new api.ModelConfig(host, config, {secrets: [], info() {}});
    const root = localDirectory(inside(host, resolve(host, config.memory.root)));
    const index = api.parseSessionIndex(utf8(snap.file(join(root, 'index.json'))));
    const session = index.current_session;
    if (config.channels.web.persona !== 'qx' || !isPrivateWebId(session))fail('select-private-session');
    const meta = api.indexSessionMeta(index, session);
    const storage = new api.Memory(root, {warn() {}});
    const route = await storage.qxSessionRoute(session);
    if (!route.current || route.binding == null)fail('unverified-scope');
    snap.file(inside(host, resolve(host, config.personas.qx.file)));
    const persona = await api.persona(host, config, 'qx');
    const scope = {kind: 'private', id: session, persona: 'qx'};
    const db = snap.sqlite(join(data, 'qx-memory.sqlite'));
    const now = () => time;
    const memory = openArbiter(data, owner, {now, readOnlyDb: db});
    const hip = openHippocampus(db, owner, {memory, now, readOnly: true});
    const all = memory.indexable({audit: true});
    const paused = !!db.prepare('SELECT paused FROM qx_private_options WHERE id=1').get()?.paused;
    const proof = originalReferences(db, all, time);
    const history = await jsonlHealth(snap, storage, index, proof);
    const legacy = oldMemoryPreview(snap, db, host, scope, memory, all, proof, tag);
    const semantic = snap.sqlite(join(data, 'qx-cloud-memory', 'qx-semantic.sqlite'), true);
    const cloud = semantic ? auditCloudIndex(semantic, owner, all, time) : {enabled: false, available: false};
    const manual = localIndex(snap, host, models, memory, scope, time);
    const cycles = schedule(db, hip, time);
    const wire = await wireChecks(api, {config, persona, meta, db, session, scope, memory, hip, now: time, paused, all, tag});
    const problems = [];
    if (wire.providerCalls)problems.push('unexpected-transport');
    if (wire.skipped)problems.push('host-context-skip');
    if (history.malformed)problems.push('jsonl');
    if (!wire.resident.length || wire.resident.some(x => !x.included))problems.push('resident');
    if (wire.excluded.some(x => x.selected || x.included))problems.push('excluded');
    if (wire.conditional.some(x => x.selected && !x.included))problems.push('host-drop');
    if (wire.limit && wire.conditional.some(x => !x.included))problems.push('conditional-miss');
    if (cloud.coverage && Object.entries(cloud.coverage).some(([key, n]) => n &&
      (['orphan', 'withdrawn', 'staleVersion', 'sourceChanged', 'dangling', 'unlocated', 'invalid'].includes(key) ||
       cloud.enabled && ['missing', 'uncertain', 'unbound'].includes(key))))problems.push('cloud-index');
    if (manual.staleVersion || manual.sourceChanged || manual.withdrawn || manual.orphan || manual.invalid || manual.changedBinding)problems.push('manual-index');
    return {scope: 'desktop-owner', snapshot: snap.check(), history, cycles, cloud, manual, wire, legacy, problems};
  } finally {snap.close();}
}

if (import.meta.main) {
  // Cover the entire process, including initialization outside the LLM adapter.
  const sockets = channel('net.client.socket');
  let networkSockets = 0;
  const connected = () => {networkSockets++;};
  sockets.subscribe(connected);
  try {
    const {values} = parseArgs({options: {upstream: {type: 'string'}, data: {type: 'string'}}});
    const report = await diagnose(values);
    const ok = networkSockets === 0 && report.problems.length === 0;
    console.log(JSON.stringify({ok, networkSockets, ...report}));
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.log(JSON.stringify({ok: false, networkSockets, error: error.diagnosis ?? 'unavailable-or-incompatible-profile'}));
    process.exitCode = 2;
  } finally {sockets.unsubscribe(connected);}
}
