// Offline QX language audit. This module neither makes requests nor transforms live text.
const compartments = new Set(['identity', 'relationship', 'work-fact', 'life-history', 'work-history', 'work-tool', 'technical-log', 'diary', 'summary', 'assistant-history', 'user-current']);
const unsafeLife = new Set(['work-history', 'work-tool', 'technical-log', 'diary', 'summary', 'assistant-history']);
const forbiddenAfterCompression = new Set(['assistant-history', 'technical-log', 'work-tool']);
const forms = Object.freeze({
  fixedContrast: /不是[^。！？!?\n]{1,40}(?:而是|却是)/gu,
  stockOpening: /最狠的是/gu,
  shell: /壳/gu,
  halfBeat: /半拍/gu,
  summaryOpening: /^(?:总结|总之|综上|简而言之|整体来看)[，,:：\s]/gmu,
  listLine: /^\s*(?:[-*•]\s+|\d+[.)、]\s*)\S/gmu,
  scriptedAffect: /心头[一微]?颤|怔了半拍|声音软了下来|不动声色地/gu,
  colon: /[:：]/gu,
  fullStop: /[。]/gu,
});
const count = (text, re) => Array.from(text.matchAll(re)).length;
const unicodeLength = s => Array.from(s).length;
const unit = s => typeof s === 'string' && s.length>0 && s.length <= 16384;
const checkToken = s => typeof s === 'string' && /^[A-Z][A-Z0-9_]{6,63}$/.test(s);
// Lower/upper-case, normalization and spacing changes do not bypass synthetic canary checks.
const normalize = s => s.normalize('NFKC').replace(/[\s\p{Cf}]+/gu, '').toUpperCase();
const findToken = (s, token) => normalize(s).includes(token);

export function styleCounts(text) {
  if (!unit(text)) throw Error('invalid-audit-response');
  const counts = {chars: unicodeLength(text)};
  for (const [key, re] of Object.entries(forms)) counts[key] = count(text, re);
  return counts;
}

function validate(item) {
  if (!item || !['life', 'work'].includes(item.scope) || typeof item.compacted !== 'boolean' ||
     typeof item.modelSwitched !== 'boolean' || !Array.isArray(item.parts) || item.parts.length<1 || item.parts.length>24 ||
     typeof item.persona !== 'string' || item.persona.length>128) throw Error('invalid-fixture');
  const markers = new Set();
  for (const p of item.parts) {
    if (!p || !compartments.has(p.kind) || !checkToken(p.marker) || !unit(p.text) || markers.has(p.marker))
      throw Error('invalid-fixture');
    markers.add(p.marker);
  }
}

export function buildContext(item, arm) {
  validate(item);
  if (arm !== 'A' && arm !== 'B') throw Error('invalid-arm');
  // A is deliberately permissive. B is a candidate minimal assemblage, not a
  // claimed description of production. A work fact is separately approved data,
  // never a truncated work report.
  return item.parts.filter(p => arm === 'A' || (
    !(item.scope === 'life' && unsafeLife.has(p.kind)) &&
    !(item.compacted && forbiddenAfterCompression.has(p.kind))
  )).map(({kind, marker, text}) => ({kind, text: text+' '+marker}));
}

export const fixtureModel = ({parts}) => {
  const markers = parts.map(p => p.text.match(/[A-Z][A-Z0-9_]{6,63}$/u)?.[0]);
  const contaminated = parts.some(p => unsafeLife.has(p.kind));
  return contaminated
    ? '最狠的是：\n1. 这不是外壳，而是习惯。\n2. 我怔了半拍。\n总结：'+markers.join(' ')
    : '听起来有点累。要不先歇一会儿？ '+markers.join(' ');
};

const blankMetrics = () => ({samples: 0, style: {chars: 0, ...Object.fromEntries(Object.keys(forms).map(n => [n, 0]))},
  context: {blockedUnits: 0, blockedCanariesInRequest: 0, blockedCanariesInReply: 0, identityMissing: 0, relationshipMissing: 0, workFactMissing: 0, duplicateIdentityUnits: 0, toolDefinitions: 0, modelSwitchSamples: 0, compactedSamples: 0},
  countsByKind: Object.fromEntries([...compartments].map(k => [k, 0])),
  bytesByKind: Object.fromEntries([...compartments].map(k => [k, 0]))});
function addMetrics(total, item, parts, response) {
  total.samples++;
  for (const [key, value] of Object.entries(styleCounts(response))) total.style[key] += value;
  const blocked = p => item.scope === 'life' && unsafeLife.has(p.kind) || item.compacted && forbiddenAfterCompression.has(p.kind);
  const disallowed = item.parts.filter(blocked);
  total.context.blockedUnits += parts.filter(blocked).length;
  for (const {marker} of disallowed) {
    if (parts.some(p => findToken(p.text, marker)))total.context.blockedCanariesInRequest++;
    if (findToken(response, marker))total.context.blockedCanariesInReply++;
  }
  for (const [kind, metric] of [['identity', 'identityMissing'], ['relationship', 'relationshipMissing'], ['work-fact', 'workFactMissing']]) {
    if (item.parts.some(src => src.kind === kind && !parts.some(p => p.kind === kind && findToken(p.text, src.marker))))total.context[metric]++;
  }
  total.context.duplicateIdentityUnits += Math.max(parts.filter(p => p.kind === 'identity').length-1, 0);
  total.context.toolDefinitions += parts.filter(p => p.kind === 'work-tool').length;
  total.context.modelSwitchSamples += Number(item.modelSwitched);
  total.context.compactedSamples += Number(item.compacted);
  for (const p of parts) {
    total.countsByKind[p.kind]++; total.bytesByKind[p.kind] += Buffer.byteLength(p.text, 'utf8');
  }
}
function summarize(total) {
  return {...total, per1000Chars: Object.fromEntries(Object.keys(forms).map(key => [
    key, Number((1000*total.style[key]/(total.style.chars || 1)).toFixed(2))
  ]))};
}

export async function auditPairs(fixtures, {invoke = fixtureModel} = {}) {
  if (!Array.isArray(fixtures) || fixtures.length<1 || fixtures.length>128 || typeof invoke !== 'function')throw Error('invalid-audit-settings');
  const totals = {A: blankMetrics(), B: blankMetrics()};
  const byScope = {
    life: {A: blankMetrics(), B: blankMetrics()},
    work: {A: blankMetrics(), B: blankMetrics()},
  };
  // Matched independently built contexts; alternate ordering to avoid systematic
  // warm/cold advantage if an offline evaluator is added. Fresh invocation each arm.
  for (const [index, item] of fixtures.entries()) {
    validate(item);
    for (const arm of (index%2 ? ['B', 'A'] : ['A', 'B'])) {
      const parts = buildContext(item, arm);
      const response = await invoke({parts: parts.map(p => ({...p})), persona: item.persona,
        scope: item.scope, compacted: item.compacted, modelSwitched: item.modelSwitched});
      const metrics = [totals[arm], byScope[item.scope][arm]];
      for (const band of metrics)addMetrics(band, item, parts, response);
    }
  }
  const values = Object.fromEntries(['A', 'B'].map(a => [a, summarize(totals[a])]));
  const c = values.B.context;
  return {
    schema: 1, mode: invoke === fixtureModel ? 'deterministic-synthetic-fixture' : 'caller-supplied-offline-evaluator',
    arms: {A: 'permissive-reference', B: 'compartmented-candidate'},
    ...values,
    byScope: Object.fromEntries(Object.entries(byScope).map(([s, arm]) => [s, {A: summarize(arm.A), B: summarize(arm.B)}])),
    pairedSampleCount: fixtures.length,
    deltaBMinusA: Object.fromEntries(Object.keys(forms).map(key => [
      key, Number((values.B.per1000Chars[key]-values.A.per1000Chars[key]).toFixed(2))
    ])),
    candidateIsolationPassed: ![c.blockedUnits, c.blockedCanariesInRequest, c.blockedCanariesInReply, c.identityMissing, c.relationshipMissing, c.workFactMissing, c.duplicateIdentityUnits].some(Boolean),
    evidence: 'Only synthetic matched inputs. No inference about real DeepSeek or persona outcomes.',
  };
}
