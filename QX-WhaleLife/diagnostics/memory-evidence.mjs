/** 将单轮已观测的记忆与上下文证据归一、诊断遗忘原因并脱敏生成匿名报告的纯函数；不查询数据库、不调模型，严格区分 null（未观测）与 0/false。 */
// Normalizes already-observed turn evidence for "why doesn't she remember".
// It performs no lookup and no model/embedding/rerank call, and owns no store.
// null means unobserved; observed zero/false stays distinct from null.
const number = v => Number.isFinite(v) && v >= 0 ? v : null;
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const flag = v => typeof v === 'boolean' ? v : null;
const str = v => typeof v === 'string' && v ? v : null;
const recallSources = value => Array.isArray(value)
  ? [...new Set(value.filter(v => ['memory.lexical', 'memory.semantic', 'memory.inventory', 'life.diary',
    'life.appointment', 'life.assets', 'private.letters', 'workspace.note'].includes(v)))] : [];

function state(value, observed, detail = null) {
  return {state: observed === null ? 'unknown' : observed, observed, detail};
}

export function buildMemoryEvidence(raw = {}) {
  const turn = raw.turn ?? {};
  const admission = raw.admission ?? {};
  const formation = raw.formation ?? {};
  const writes = raw.writes ?? {};
  const recall = raw.recall ?? {};
  const request = raw.request ?? {};
  const tools = Array.isArray(raw.tools) ? raw.tools.map(t => ({
    name: str(t?.name), ok: flag(t?.ok), partial: flag(t?.partial),
    status: ['completed', 'failed', 'interrupted', 'cancelled', 'partial'].includes(t?.status) ? t.status : null,
    unknown: t?.ok === undefined && t?.partial === undefined && t?.status === undefined && t?.result === undefined
  })) : [];
  return {
    schema: 'qx.memory-evidence.v2',
    source: 'existing-receipts-only',
    message: {
      receivedAt: Number.isFinite(turn.receivedAt) ? turn.receivedAt : null,
      hostTime: Number.isFinite(turn.hostTime) ? turn.hostTime : null,
      pluginTime: Number.isFinite(turn.pluginTime) ? turn.pluginTime : null,
      channel: str(turn.channel), sessionId: str(turn.sessionId),
      clockSkewMs: Number.isFinite(turn.hostTime) && Number.isFinite(turn.pluginTime)
        ? turn.pluginTime - turn.hostTime : null
    },
    admission: state(str(admission.outcome), admission.outcome === undefined ? null : str(admission.outcome),
      str(admission.reason)),
    formation: {
      entered: flag(formation.entered), pending: count(formation.pending),
      taskId: str(formation.taskId), failed: flag(formation.failed)
    },
    candidates: {
      selected: count(raw.candidates?.selected), budgetTrimmed: count(raw.candidates?.budgetTrimmed),
      actuallyInput: count(raw.candidates?.actuallyInput),
      targetCovered: flag(raw.candidates?.targetCovered)
    },
    writes: {
      written: count(writes.written), updated: count(writes.updated),
      retiredOldFacts: count(writes.retiredOldFacts), failed: count(writes.failed)
    },
    archive: {rawExists: flag(recall.rawArchiveExists)},
    recall: {
      executed: flag(recall.executed),
      hits: count(recall.hits), filtered: count(recall.filtered),
      budgetTrimmed: count(recall.budgetTrimmed), injected: count(recall.injected),
      sources: recallSources(recall.sources),
      semantic: ['disabled', 'attempted', 'used', 'failed', 'timeout', 'skipped'].includes(recall.semanticStatus)
        ? recall.semanticStatus : null,
      rerank: ['disabled', 'failed', 'timeout', 'used', 'skipped'].includes(recall.rerankStatus)
        ? recall.rerankStatus : null
    },
    policyOutcome: str(recall.policyOutcome), timeout: flag(recall.timedOut),
    tools,
    finalRequest: {
      sent: flag(request.sent),
      relatedMaterialDelivered: flag(request.relatedMaterialDelivered),
      completed: flag(request.completed),
      modelUsedMaterial: null, // never inferred from wording or keyword overlap
      note: 'material in the outgoing request does not prove the model read or used it'
    }
  };
}

// Lists checkpoints that were actually observed and worth investigating.
// zero hits, zero writes and unchanged old facts can all be normal outcomes;
// they are reported as info or stage state, not promoted to faults.
export function diagnoseMemoryGap(evidence) {
  const e = evidence;
  const findings = [];
  const add = (level, stage, code, detail = null) => findings.push({level, stage, code, detail});
  const info = (stage, code, detail) => add('info', stage, code, detail);
  const warn = (stage, code, detail) => add('warn', stage, code, detail);

  if (e.message.receivedAt === null) warn('message', 'receive-time-unknown');
  if (e.message.clockSkewMs !== null && Math.abs(e.message.clockSkewMs) >= 60_000)
    warn('message', 'clock-skew', {ms: e.message.clockSkewMs});

  if (e.admission.observed === 'rejected') warn('admission', 'admission-rejected', e.admission.detail);
  else if (e.admission.observed && e.admission.observed !== 'admitted')
    warn('admission', 'admission-not-admitted', {outcome: e.admission.observed, reason: e.admission.detail});

  if (e.formation.entered === false) info('formation', 'formation-not-entered');
  if (e.formation.failed === true) warn('formation', 'formation-failed');
  if (e.formation.pending > 0) warn('formation', 'formation-pending', {pending: e.formation.pending});

  if (e.writes.failed > 0) warn('writes', 'memory-write-failed', {failed: e.writes.failed});
  if (e.writes.written === 0 && e.writes.updated === 0 && e.writes.retiredOldFacts === 0 &&
      e.writes.failed === 0 && e.formation.entered === true)
    info('writes', 'writes-unchanged', {entered: true});

  if (e.timeout === true || e.policyOutcome === 'timeout') warn('recall', 'recall-timeout');
  else if (e.policyOutcome === 'skipped') info('recall', 'recall-skipped');
  else if (e.policyOutcome === 'selection-unavailable') warn('recall', 'recall-selection-unavailable');
  if (e.recall.semantic === 'timeout') warn('recall', 'semantic-timeout');
  else if (e.recall.semantic === 'failed') warn('recall', 'semantic-failed');
  if (e.recall.rerank === 'timeout') warn('recall', 'rerank-timeout');
  else if (e.recall.rerank === 'failed') warn('recall', 'rerank-failed');
  if (e.recall.executed === false && e.policyOutcome !== 'skipped')
    warn('recall', 'recall-not-executed');
  if (e.archive.rawExists === false) info('archive', 'raw-archive-missing');

  const counts = {hits: e.recall.hits, filtered: e.recall.filtered, injected: e.recall.injected};
  if (e.recall.hits !== null && e.timeout !== true && e.policyOutcome !== 'timeout') {
    if (e.recall.hits === 0) {
      if (e.recall.executed === true || e.policyOutcome === 'empty')
        info('recall', 'zero-hits', counts);
    } else if (e.recall.injected === 0) {
      if (e.candidates.budgetTrimmed > 0)
        info('recall', 'hits-explained-by-budget-trim', {hits: e.recall.hits, trimmed: e.candidates.budgetTrimmed});
      else if (e.recall.filtered !== null && e.recall.filtered >= e.recall.hits)
        warn('recall', 'all-hits-filtered', counts);
      else warn('recall', 'hits-not-injected', counts);
    }
  }

  if (e.candidates.targetCovered === false) warn('candidates', 'target-not-covered');
  if (e.candidates.budgetTrimmed > 0)
    warn('candidates', 'budget-trimmed', {selected: e.candidates.selected,
      budgetTrimmed: e.candidates.budgetTrimmed, actuallyInput: e.candidates.actuallyInput});
  if (e.candidates.actuallyInput === 0 && (e.recall.injected > 0 || e.recall.hits > 0))
    warn('candidates', 'material-not-in-input', {injected: e.recall.injected, actuallyInput: 0});

  if (e.tools.some(t => t.partial === true)) warn('tools', 'tool-return-partial');
  if (e.tools.some(t => t.ok === false)) warn('tools', 'tool-failed');
  if (e.tools.some(t => t.status === 'interrupted' || t.status === 'cancelled'))
    info('tools', 'tool-cancelled');

  if (e.finalRequest.sent === false) warn('request', 'model-request-not-sent');
  if (e.finalRequest.completed === false) warn('request', 'model-request-incomplete');
  if (e.finalRequest.relatedMaterialDelivered === false) warn('request', 'related-material-not-in-request');
  if (e.finalRequest.relatedMaterialDelivered === true) info('request', 'material-delivered-model-use-unknown');

  const allZero = (a) => a.every(v => v === 0);
  const stageStates = {
    admission: e.admission.observed ?? 'unknown',
    formation: e.formation.entered === false ? 'not-entered' : e.formation.pending > 0 ? 'backlog' :
      e.formation.entered === true ? 'entered' : 'unknown',
    writes: e.writes.failed > 0 ? 'failed' :
      (e.writes.written > 0 || e.writes.updated > 0 || e.writes.retiredOldFacts > 0) ? 'changed' :
      [e.writes.written, e.writes.updated, e.writes.retiredOldFacts, e.writes.failed].every(v => v === 0) ? 'no-change' : 'unknown',
    recall: (e.timeout === true || e.policyOutcome === 'timeout') ? 'timeout' :
      e.policyOutcome === 'skipped' ? 'skipped' : e.recall.executed === false ? 'not-executed' :
      e.recall.hits === null ? 'unknown' : e.recall.hits === 0 ? 'zero-hits' : 'hits',
    injection: e.recall.injected === null ? 'unknown' : e.recall.injected === 0 ? 'not-injected' : 'injected',
    request: e.finalRequest.completed === false ? 'incomplete' :
      e.finalRequest.completed === true ? 'completed' : 'unknown'
  };
  return {
    findings, stageStates,
    unknownStages: [
      ['admission', e.admission.observed], ['formationEntered', e.formation.entered],
      ['pending', e.formation.pending], ['candidateSelected', e.candidates.selected],
      ['budgetTrimmed', e.candidates.budgetTrimmed], ['candidateTargetCovered', e.candidates.targetCovered],
      ['written', e.writes.written], ['failedWrites', e.writes.failed],
      ['retiredOldFacts', e.writes.retiredOldFacts], ['rawArchiveExists', e.archive.rawExists],
      ['recallExecuted', e.recall.executed], ['hits', e.recall.hits], ['filtered', e.recall.filtered],
      ['injected', e.recall.injected], ['requestCompleted', e.finalRequest.completed],
      ['relatedMaterialDelivered', e.finalRequest.relatedMaterialDelivered]
    ].filter(([, v]) => v === null).map(([k]) => k)
  };
}

function shortHash(value) {
  let h = 2166136261;
  for (const ch of String(value ?? '')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

// Builds the payload shown/copied from the owner's turn detail. Raw session
// and task ids, chat text, private documents, paths and model requests never
// enter this object; local catalog lookup still has the full evidence.
export function buildAnonymousReport(evidence, meta = {}) {
  const d = diagnoseMemoryGap(evidence);
  const m = evidence.message;
  const correlation = typeof meta.correlationId === 'string' && /^[a-f0-9]{8}$/u.test(meta.correlationId)
    ? meta.correlationId
    : m.sessionId || evidence.formation.taskId
      ? shortHash(`${m.sessionId ?? ''}:${evidence.formation.taskId ?? ''}`) : null;
  const safeTime = Number.isFinite(m.receivedAt) && m.receivedAt >= 0 ? new Date(m.receivedAt).toISOString() : null;
  const ms = v => Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  return {
    schema: 'qx.anonymous-diagnostics.v1',
    generatedAt: new Date().toISOString(),
    versions: {
      qx: typeof meta.qxVersion === 'string' ? meta.qxVersion : null,
      whaleLife: typeof meta.hostSha === 'string' && /^[a-f0-9]{40}$/u.test(meta.hostSha) ? meta.hostSha : null
    },
    turn: {
      time: safeTime, channelType: m.channel, correlationId: correlation,
      receivedAtKnown: m.receivedAt !== null, clockSkewMs: ms(m.clockSkewMs)
    },
    request: {model: typeof meta.model === 'string' ? meta.model : null,
      status: d.stageStates.request, toolDefinitionCount: count(meta.toolDefinitionCount),
      messageCount: count(meta.messageCount)},
    timings: {firstTokenMs: ms(meta.firstTokenMs), requestMs: ms(meta.requestMs), turnMs: ms(meta.turnMs)},
    memory: {
      stages: d.stageStates,
      admission: evidence.admission.observed,
      formation: {entered: evidence.formation.entered, pending: evidence.formation.pending},
      candidates: evidence.candidates,
      archive: evidence.archive,
      recall: evidence.recall,
      writes: evidence.writes,
      request: {sent: evidence.finalRequest.sent,
        relatedMaterialDelivered: evidence.finalRequest.relatedMaterialDelivered,
        completed: evidence.finalRequest.completed, modelUsedMaterial: null}
    },
    tools: evidence.tools.map(t => ({name: t.name,
      status: t.status === 'cancelled' || t.status === 'interrupted' ? 'cancelled' :
        t.ok === false ? 'failed' : t.partial === true ? 'partial' : t.ok === true ? 'ok' : 'unknown'})),
    findings: d.findings.map(({level, stage, code}) => ({level, stage, code})),
    unknownStages: d.unknownStages
  };
}
