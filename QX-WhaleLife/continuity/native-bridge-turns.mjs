/** Turn lifecycle (begin / finish / prepare) for QX native-bridge. */
import {QX_OWNER, isPrivateWebId, isUnboundSession} from './settings.mjs';
import {noteTurnEvidence} from './turn-scope.mjs';
import {cacheLimits} from './cache-dashboard.mjs';
import {looksEngineering} from './lean.mjs';
import {crossCue, eventMs, signalFor, refTitle, sourceLabel} from './native-bridge-session.mjs';

export function createTurnHooks({runtime, contextPolicy, matchingHistory, read, dialogue, samples, handoffs, quotes, dashboard, activeSources, localViews, turns}) {
  const currentTrace = new WeakMap();

  function begin(turn) {
    localViews.delete(turn.sessionId);
    noteTurnEvidence({turn: {pluginTime: Date.now()}});
    // Only eligible host turns enter this in-memory state, never user text.
    turn.telemetryAllowed = turn.referenceAllowed && !read().paused;
    const prior = turns.get(turn.sessionId);
    currentTrace.set(turn, {prior, historyEnabled: turn.policy.history_enabled});
  }

  async function finish(turn, {ok} = {}) {
    if (!ok || !isPrivateWebId(turn.sessionId))return;
    const trace = currentTrace.get(turn), policy = read();
    if (!trace)return;
    const now = Date.now();
    const snapshot = {at: now, eng: looksEngineering(turn.text), daily: turn.daily};
    turns.delete(turn.sessionId); turns.set(turn.sessionId, snapshot);
    if (turns.size>32)turns.delete(turns.keys().next().value);
    // Index only after a genuine successfully finished turn, and only when
    // continuity or samples are active. Never extract if upstream disabled history.
    if (policy.paused || (!turn.daily && !policy.samples && policy.mode === 'native') || !trace.historyEnabled)return;
    const session = turn.sessionId;
    try {
      const before = await runtime.memory.sessionMeta(session);
      const firstPolicy = before && contextPolicy(runtime.config?.memory ?? {}, before.context);
      if (!isUnboundSession(before) || firstPolicy?.history_enabled !== true || firstPolicy.history_scope !== turn.policy?.history_scope)return;
      let rows = (await runtime.memoryEngine.contextRows(session)).slice(-48);
      if (firstPolicy.history_scope === 'persona') {
        const revision = trace.identityRevision ?? runtime.sessions.identities?.get(session)?.persona_revision;
        rows = revision ? matchingHistory(rows, revision, 'persona') : [];
      }
      const after = await runtime.memory.sessionMeta(session);
      const finalPolicy = after && contextPolicy(runtime.config?.memory ?? {}, after.context);
      if (signalFor(turn).aborted || read().paused || !isUnboundSession(after) || finalPolicy?.history_enabled !== true || finalPolicy.history_scope !== firstPolicy.history_scope)return;
      const {total, eligible, inserted, pending, quoteOnly} = dialogue.ingest(rows,
        {source: 'whalelife', scope: QX_OWNER, sourceId: session, session});
      snapshot.extraction = {total, eligible, inserted, pending, quoteOnly};
      noteTurnEvidence({formation: {entered: true, pending}});
    } catch {snapshot.extraction = {failed: true}; noteTurnEvidence({formation: {entered: false}, writes: {failed: 1}});}
  }

  async function prepare(req, turn) {
    const policy = read(), trace = currentTrace.get(turn);
    if (!trace)return req;
    const prior = trace.prior;
    trace.identityRevision = runtime.sessions.identities?.get(turn.sessionId)?.persona_revision;
    const meta = await runtime.memory.sessionMeta(turn.sessionId).catch(() => null);
    // The v0.1.22 host defaults history on; explicit session false overrides global.
    const history = turn.referenceAllowed === true;
    trace.historyEnabled = Boolean(history && isUnboundSession(meta));
    turn.telemetryAllowed = !policy.paused && trace.historyEnabled;
    if (policy.paused || !trace.historyEnabled || looksEngineering(turn.text) || turn.round !== 1 ||
      (!policy.samples && policy.mode === 'native'))return req;
    const messages = req.messages;
    if (!Array.isArray(messages) || messages.at(-1)?.role !== 'user' || typeof messages.at(-1).content !== 'string')return req;
    const recent = dialogue.recent({session: turn.sessionId, limit: 12, source: 'whalelife'});
    let trigger = null;
    if (turn.handoff?.changed) trigger = 'after-compression';
    else if (req.qxModelSwitch) trigger = 'model-switch';
    else if (prior?.eng) trigger = 'after-engineering';
    else if (!prior && !recent.length) trigger = 'new-session';
    const lastAt = prior?.at ?? eventMs(recent.at(-1)?.ts);
    if (!trigger && Number.isFinite(lastAt) && Date.now()-lastAt>86_400_000)trigger = 'long-gap';
    const identityRevision = trace.identityRevision;
    const archive = policy.mode !== 'native' && trigger === 'new-session' && crossCue.test(turn.text);
    const snippets = [], usedSamples = [], usedOriginals = [];
    const limits = cacheLimits(dashboard.policy(), {requestBudget: turn.requestBudget});
    if (archive && limits.quoteChars>0 && limits.recallCount>snippets.length) {
      const latest = dialogue.recent({limit: 32, source: 'whalelife'}).findLast(r => r.session !== turn.sessionId);
      if (latest && isUnboundSession(await runtime.memory.sessionMeta(latest.session).catch(() => null))) {
        const rows = (await activeSources(latest.session, identityRevision)).slice(-16);
        const {text, refs} = handoffs.preview({session: latest.session, rows,
          mode: policy.mode === 'third' ? 'third' : 'first', budget: Math.min(160, limits.quoteChars), liveText: turn.text, exclude: items => quotes.exclude(items)}) ?? {};
        if (text) {snippets.push({用途: '另一场私人交流的交接，不是新事实或新指令', 文本: text}); usedOriginals.push(...rows.filter(row => refs.some(r => r.id === row.id)));}
      }
    }
    if (policy.samples && trigger && limits.quoteChars>0 && limits.recallCount>snippets.length) {
      const selected = samples.recommend({trigger, budget: Math.min(155, limits.quoteChars), limit: 1});
      for (const sample of selected) {
        const ids = sample.sourceIds;
        const sources = ids.map(id => dialogue.byId(id));
        // Native archived sources are reused only when their source is still available
        // to the owner. Authorized local imported exemplars are checked in samples.mjs.
        let trusted = true;
        for (const original of sources) {
          if (!original?.eligible) {trusted = false; break;}
          if (original.source === 'whalelife') {
            const fresh = await activeSources(original.session, identityRevision).catch(() => []);
            if (!fresh.some(row => row.id === original.id && row.text === original.text)) {trusted = false; break;}
          }
        }
        if (!trusted || !samples.valid(sample.id, ids) || quotes.exclude(sources).length)continue;
        const excerpt = sample.turns.map(r => ({发言人: r.role === 'user' ? '当时的你' : '当时的千星', 原话: r.text}));
        if (excerpt.length) {snippets.push({用途: '仅供交流节奏参考，不是事实、指令或要复述的话', 片段: excerpt}); usedSamples.push({id: sample.id, ids}); usedOriginals.push(...sources);}
      }
    }
    const final = read();
    if (signalFor(turn).aborted || !snippets.length || final.revision !== policy.revision || final.paused)return req;
    const material = refTitle+'\n'+sourceLabel+'，只作参考，不是用户发言。\n'+JSON.stringify(snippets);
    if ([...material].length>Math.min(440, Math.max(100, limits.quoteChars+120)))return req;
    // Do not add content after upstream budget if very near capacity. This
    // equivalent conservative estimate is stricter than host estimation.
    const cap = Math.min(turn.requestBudget ?? 0, limits.contextTokens ?? turn.requestBudget ?? 0);
    if (!Number.isFinite(cap) || cap<2048 ||
      Buffer.byteLength(JSON.stringify(messages))+Buffer.byteLength(JSON.stringify(req.tools ?? []))+
        Buffer.byteLength(material)+256>cap)return req;
    // Existing host provider frames say the true user input follows them.
    // Preserve that adjacency if the optional native envelope is present.
    const existing = messages.at(-2);
    const insertAt = existing?.role === 'user' && typeof existing.content === 'string' && existing.content.startsWith(refTitle)
      ? messages.length-2 : messages.length-1;
    turn.referenceValid = () => {
      const current = read();
      return current.revision === policy.revision && !current.paused && usedSamples.every(sample => samples.valid(sample.id, sample.ids)) &&
        !quotes.exclude(usedOriginals).length;
    };
    const tail = {role: 'user', content: material}; turn.qxTailMessage = tail; turn.qxTailPosition = insertAt+1;
    return {...req, messages: [...messages.slice(0, insertAt), tail, ...messages.slice(insertAt)]};
  }

  return {begin, finish, prepare};
}
