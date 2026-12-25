/**
 * Strictly read-only, privacy-preserving statistical audit of memory, assets, world, and cloud stores.
 * Outputs ONLY aggregate counts, distributions, dates, and structural diagnostics (ZERO private text).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = 'D:\\0QX-WhaleLife-Trial\\native-life';
const OUT_FILE = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit\\research\\gemini-independent-wl-audit\\results\\stage34-memory-stats.json';

function countBy(arr, fn) {
  const m = {};
  for (const x of arr) {
    const k = String(fn(x));
    m[k] = (m[k] || 0) + 1;
  }
  return m;
}

// 1. qx-memory.sqlite
const memDb = new DatabaseSync(path.join(DATA_DIR, 'qx-memory.sqlite'), { readOnly: true });
const memories = memDb.prepare(`
  SELECT m.id, m.batchId, m.kind, length(m.text) AS textLen, m.source, m.status, m.originalStatus,
         m.observedAt, m.expiresAt, m.createdAt, b.origin, b.withdrawnAt,
         sc.body AS claimBody, sr.state AS receiptState
  FROM qx_memories m
  JOIN qx_batches b USING(owner, batchId)
  LEFT JOIN qx_semantic_claims sc ON sc.owner=m.owner AND sc.id=m.id
  LEFT JOIN qx_semantic_receipts sr ON sr.owner=sc.owner AND sr.id=sc.source
`).all();

const now = Date.now();
const memParsed = memories.map((r) => {
  const claim = r.claimBody ? JSON.parse(r.claimBody) : null;
  const expired = r.status === 'current' && r.expiresAt != null && r.expiresAt <= now;
  const defaultMatchesClaim = !claim
    ? true
    : (['owner', 'joint'].includes(claim.subject) || (r.kind === 'identity' && claim.subject === 'persona')) &&
      claim.world === 'real' && claim.certainty === 'stated';
  return {
    id: r.id,
    kind: r.kind,
    textLen: r.textLen,
    source: r.source,
    origin: r.origin,
    withdrawn: r.withdrawnAt != null,
    status: r.status,
    effectiveStatus: r.withdrawnAt != null ? 'batch_withdrawn' : expired ? 'expired_by_clock' : r.status,
    hasClaim: !!claim,
    claimSubject: claim?.subject ?? null,
    claimWorld: claim?.world ?? null,
    claimCertainty: claim?.certainty ?? null,
    claimPersistence: claim?.persistence ?? null,
    claimHasEventAt: !!claim?.eventAt,
    defaultMatchesClaim,
    hasExpiresAt: r.expiresAt != null,
    createdDay: new Date(r.createdAt + 8 * 3600000).toISOString().slice(0, 10),
    observedDay: r.observedAt ? new Date(r.observedAt + 8 * 3600000).toISOString().slice(0, 10) : null,
  };
});

const batches = memDb.prepare('SELECT batchId, origin, withdrawnAt, createdAt FROM qx_batches ORDER BY createdAt ASC').all();
const receipts = memDb.prepare('SELECT channel, state, count(*) AS n FROM qx_semantic_receipts GROUP BY channel, state').all();
const rulings = memDb.prepare('SELECT actor, reason, count(*) AS n FROM qx_rulings GROUP BY actor, reason').all();
const changes = memDb.prepare('SELECT action, count(*) AS n FROM qx_memory_changes GROUP BY action').all();
const diaries = memDb.prepare('SELECT day, state, length(body) AS chars, attempted_at FROM qx_private_diary ORDER BY day ASC').all();
const diaryFailures = memDb.prepare('SELECT code, count(*) AS n FROM qx_private_diary_failures GROUP BY code').all();
const factTimes = memDb.prepare('SELECT eventPrecision, count(*) AS n, sum(CASE WHEN eventAt IS NOT NULL THEN 1 ELSE 0 END) AS withEventAt, sum(CASE WHEN validTo IS NOT NULL THEN 1 ELSE 0 END) AS withValidTo FROM qx_fact_times GROUP BY eventPrecision').all();
const dialogueRows = memDb.prepare('SELECT kind, eligible, count(*) AS n FROM qx_dialogue_rows GROUP BY kind, eligible').all();
const handoffs = memDb.prepare('SELECT count(*) AS n FROM qx_handoffs').get();
const expressions = memDb.prepare('SELECT count(*) AS n FROM qx_expression').get();
const sourceLinks = memDb.prepare('SELECT producer, count(*) AS n FROM qx_source_links GROUP BY producer').all();
memDb.close();

// 2. qx-cloud-memory/qx-semantic.sqlite
const cloudDb = new DatabaseSync(path.join(DATA_DIR, 'qx-cloud-memory', 'qx-semantic.sqlite'), { readOnly: true });
const cloudAttempts = cloudDb.prepare('SELECT day, count FROM attempts ORDER BY day ASC').all();
const cloudVecCount = cloudDb.prepare('SELECT count(*) AS total, sum(CASE WHEN data IS NOT NULL THEN 1 ELSE 0 END) AS populated, sum(CASE WHEN data IS NULL THEN 1 ELSE 0 END) AS pending FROM vectors').get();
const cloudSrcCount = cloudDb.prepare('SELECT count(*) AS total, count(DISTINCT source) AS distinctSources FROM vector_sources').get();
const cloudSettings = cloudDb.prepare('SELECT cfg, synced, lastError FROM settings').all().map((s) => ({
  cfg: JSON.parse(s.cfg), synced: s.synced ? new Date(s.synced).toISOString() : null, lastError: s.lastError
}));
cloudDb.close();

// 3. qx-assets.sqlite (counts only!)
const assetDb = new DatabaseSync(path.join(DATA_DIR, 'qx-assets.sqlite'), { readOnly: true });
const assetByKind = assetDb.prepare('SELECT kind, count(*) AS n, sum(size) AS totalBytes FROM ax_entry GROUP BY kind').all();
const assetBatches = assetDb.prepare('SELECT count(*) AS n FROM ax_batch').get();
const notebookCount = assetDb.prepare('SELECT count(*) AS n FROM qx_notebook_entry').get();
const rhythmState = assetDb.prepare('SELECT * FROM qx_rhythm_state').all();
assetDb.close();

// 4. host/qx-world-v06.sqlite (counts & non-private state only!)
const worldDb = new DatabaseSync(path.join(DATA_DIR, 'host', 'qx-world-v06.sqlite'), { readOnly: true });
const worldActivities = worldDb.prepare('SELECT kind, source, state, count(*) AS n FROM life6_activity GROUP BY kind, source, state').all();
const worldEvents = worldDb.prepare('SELECT type, class, source, count(*) AS n FROM life6_event GROUP BY type, class, source').all();
const worldThoughts = worldDb.prepare('SELECT status, visibility, count(*) AS n FROM life6_thought GROUP BY status, visibility').all();
const worldContacts = worldDb.prepare('SELECT scope, state FROM life6_contact').all().map((c) => {
  const s = JSON.parse(c.state);
  return {
    scopeType: c.scope.startsWith('owner:') ? 'owner:<REDACTED>' : c.scope,
    enabled: s.settings?.enabled,
    dailyCap: s.settings?.dailyCap,
    quiet: `${s.settings?.quietFrom}-${s.settings?.quietTo}`,
    reason: s.reason,
    used: s.used ?? 0,
    sent: s.sent ?? 0,
    waiting: s.waiting ?? false,
  };
});
const worldDiaries = worldDb.prepare('SELECT local_date, state, length(body) AS chars FROM life6_diary').all();
worldDb.close();

// 5. qq-tide json (numeric state only!)
const tideFiles = fs.readdirSync(DATA_DIR).filter((f) => f.startsWith('qx-qq-tide-') && f.endsWith('.json'));
const tideSnapshots = tideFiles.map((f) => {
  const t = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
  return {
    file: f,
    enabled: t.enabled,
    actions: t.actions,
    details: t.details,
    value: t.value,
    baseline: t.baseline,
    updatedAt: t.updatedAt,
    eventCount: t.events?.length ?? 0,
    sampleCount: t.samples?.length ?? 0,
    eventNotes: countBy(t.events ?? [], (e) => e.note),
  };
});

// 6. host/memory/sessions/ (metadata only: row counts by type/role/persona_revision, ZERO text!)
const sessDir = path.join(DATA_DIR, 'host', 'memory', 'sessions');
const sessionStats = [];
if (fs.existsSync(sessDir)) {
  for (const f of fs.readdirSync(sessDir).filter((x) => x.endsWith('.jsonl')).sort()) {
    const lines = fs.readFileSync(path.join(sessDir, f), 'utf8').split(/\r?\n/).filter(Boolean);
    const rows = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const revs = new Set(rows.map((r) => r.persona_revision).filter(Boolean));
    const models = new Set(rows.map((r) => r.qx_dialogue_model?.requested ?? r.request_usage?.model).filter(Boolean));
    sessionStats.push({
      file: f,
      totalRows: rows.length,
      byTypeRole: countBy(rows, (r) => `${r.type}:${r.role ?? r.name ?? ''}`),
      distinctPersonaRevisions: revs.size,
      distinctModels: [...models],
      firstTs: rows[0]?.ts ?? null,
      lastTs: rows.at(-1)?.ts ?? null,
    });
  }
}

const currentActive = memParsed.filter((m) => m.effectiveStatus === 'current');
const currentWithClaim = currentActive.filter((m) => m.hasClaim);
const hiddenByDefaultClaimFilter = currentWithClaim.filter((m) => !m.defaultMatchesClaim);

const result = {
  generatedAt: new Date().toISOString(),
  memories: {
    total: memParsed.length,
    byEffectiveStatus: countBy(memParsed, (m) => m.effectiveStatus),
    byKindAll: countBy(memParsed, (m) => m.kind),
    byKindCurrent: countBy(currentActive, (m) => m.kind),
    byOriginAll: countBy(memParsed, (m) => m.origin),
    bySourceCurrent: countBy(currentActive, (m) => m.source),
    byHasClaimCurrent: countBy(currentActive, (m) => m.hasClaim),
    claimSubjectCurrent: countBy(currentWithClaim, (m) => m.claimSubject),
    claimWorldCurrent: countBy(currentWithClaim, (m) => m.claimWorld),
    claimCertaintyCurrent: countBy(currentWithClaim, (m) => m.claimCertainty),
    claimPersistenceCurrent: countBy(currentWithClaim, (m) => m.claimPersistence),
    hiddenByDefaultMatchesClaim: {
      count: hiddenByDefaultClaimFilter.length,
      totalCurrentWithClaim: currentWithClaim.length,
      breakdown: countBy(hiddenByDefaultClaimFilter, (m) => `${m.kind}|${m.claimSubject}|${m.claimWorld}|${m.claimCertainty}`),
    },
    currentWithExpiresAt: currentActive.filter((m) => m.hasExpiresAt).length,
    textLenStatsCurrent: (() => {
      const lens = currentActive.map((m) => m.textLen).sort((a, b) => a - b);
      if (!lens.length) return null;
      return { min: lens[0], p50: lens[Math.floor(lens.length / 2)], max: lens.at(-1), totalChars: lens.reduce((a, b) => a + b, 0) };
    })(),
  },
  batches: { total: batches.length, byOrigin: countBy(batches, (b) => b.origin), withdrawn: batches.filter((b) => b.withdrawnAt != null).length },
  semanticReceipts: receipts,
  changes,
  rulings,
  factTimes,
  sourceLinks,
  diaries,
  diaryFailures,
  dialogueRows,
  handoffs: handoffs.n,
  expressions: expressions.n,
  cloudSemantic: { settings: cloudSettings, vectors: cloudVecCount, sources: cloudSrcCount, attempts: cloudAttempts },
  assets: { batches: assetBatches.n, byKindStatus: assetByKind, notebooks: notebookCount.n, rhythmState },
  world: { activities: worldActivities, events: worldEvents, thoughts: worldThoughts, contacts: worldContacts, diaries: worldDiaries },
  qqTide: tideSnapshots,
  desktopSessions: sessionStats,
};

fs.writeFileSync(OUT_FILE, JSON.stringify(result, null, 2), 'utf8');
console.log(JSON.stringify(result, null, 2));
