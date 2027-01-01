/** 将连续性设置、仲裁器、原话检索、旧对话衔接、海马体整理与缓存看板统一桥接到原生运行时；不直接暴露 HTTP 路由，整合 continuity/* 与 memory/core/store.mjs。 */
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {openContinuitySettings, QX_OWNER, isPrivateWebId, isUnboundSession} from './settings.mjs';
import {openArbiter, ownerTurnId, editRef, sessionPartition} from './arbiter.mjs';
import {openDialogue, extractDialogue} from './extract.mjs';
import {openSamples} from './samples.mjs';
import {openQuotes} from './quote.mjs';
import {openHandoffs} from './handoff.mjs';
import {createHandoffDecorator} from './handoff-host.mjs';
import {dailyBudget} from './daily-budget.mjs';
import {backgroundHistory, hipProgress} from './hippocampus.mjs';
import {installPrivateCache} from './cache.mjs';
import {currentPrivateTurn} from './turn-scope.mjs';
import {createScopedMemory} from '../memory/core/store.mjs';
import {openCacheDashboard} from './cache-dashboard.mjs';
import { chatDocumentsOf } from './chat-documents.mjs';
import {noteSources, createSessionDecorator} from './native-bridge-session.mjs';
import {mountLocalRoutes} from './native-bridge-local.mjs';
import {createTurnHooks} from './native-bridge-turns.mjs';

/** Owner-only hooks at the exact pinned WhaleLife host entry. Never the trial host. */
export function installContinuity(runtime, dataRoot, {publish = () => {}, contextPolicy, matchingHistory, resolvePersona} = {}) {
  const settings = openContinuitySettings(dataRoot);
  let memory, oldNotes;
  try {
    memory = openArbiter(dataRoot, QX_OWNER);
    const oldNotesPath = join(runtime.memory.root, '..', 'qx-reviewed-memory.sqlite');
    oldNotes = existsSync(oldNotesPath)
      ? createScopedMemory(oldNotesPath, {archiveOnly: true})
      : {list: () => [], close() {}};
    const provenance = (session, reference, messages) => {
      if (currentPrivateTurn()?.sessionId !== session)return [];
      return noteSources(memory.sessionNotes(session).filter(note => note.state === 'approved'), reference, messages);
    };
    const projectNotes = async(session, rows, withinSession = true) => {
      if (!isPrivateWebId(session))return rows;
      const archive = oldNotes.list({kind: 'private', persona: 'qx', scopeId: session});
      if (!archive.length && !memory.hasSessionNotes(session))return rows;
      const admitted = withinSession && isUnboundSession(await runtime.memory.sessionMeta(session));
      return memory.sessionNoteHistory(session, rows, archive, admitted);
    };
    const dialogue = openDialogue(settings.db, QX_OWNER);
    const samples = openSamples(settings.db, QX_OWNER);
    const handoffs = openHandoffs(settings.db, QX_OWNER);
    const quotes = openQuotes(settings.db, QX_OWNER, {exclude: rows => memory.invalidated({matching: rows})});
    const dashboard = openCacheDashboard(settings.db, QX_OWNER);
    const paused = () => Boolean(settings.db.prepare('SELECT paused FROM qx_private_options WHERE id=1').get()?.paused);
    const pluginActive = () => runtime.runtime.list().some(row => row.id === 'qx-life' && row.status === 'active');
    // 插件未激活或主人开启记忆暂停时统一视为 paused，确保所有下游连续性钩子一致停用。
    const read = () => ({...settings.read(), paused: !pluginActive() || paused()});
    const policyEnabled = () => {if (!pluginActive())return false; const x = read(); return x.mode !== 'native' || x.samples || x.cache || x.lean;};
    async function activeSources(session, identityRevision, limit = 64) {
      const meta = await runtime.memory.sessionMeta(session);
      const originalPolicy = meta && contextPolicy?.(runtime.config?.memory ?? {}, meta.context);
      if (!isUnboundSession(meta) || originalPolicy?.history_enabled !== true)return [];
      const exact = originalPolicy.history_scope === 'persona';
      if (exact && typeof identityRevision !== 'string')return [];
      let originals = await projectNotes(session, (await runtime.memoryEngine.contextRows(session)).slice(-limit), false);
      if (exact)originals = matchingHistory(originals, identityRevision, 'persona');
      return extractDialogue(originals,
        {source: 'whalelife', scope: QX_OWNER, sourceId: session, session})
        .filter(row => row.eligible);
    }
    async function localRows(session, policy, signal, exactId, beforeId, term) {
      if (policy?.history_enabled !== true)return [];
      const p = policy.history_scope === 'persona' ? await resolvePersona?.(runtime.sessions.root, runtime.config, 'qx') : null;
      const raw = await runtime.memoryEngine.contextRows(session);
      const known = policy.history_scope === 'persona' ? (p?.revision ? matchingHistory(raw, p.revision, 'persona') : []) : raw;
      signal?.throwIfAborted();
      const previous = exactId ? quotes.locate({source: 'whalelife', sourceId: session, channel: 'desktop', session, id: exactId}) : null;
      const previousRaw = previous?.rowId ?? null;
      const end = beforeId ? known.findIndex(row => row.id === beforeId) : known.length;
      if (end<0)return [];
      const before = previousRaw ? known.filter(row => row.id === previousRaw) : known.slice(term ? 0 : Math.max(0, end-4096), end);
      const opts = {source: 'whalelife', scope: QX_OWNER, sourceId: session, session};
      dialogue.ingest(before, opts);
      return extractDialogue(before, opts);
    }
    async function conversation(session, current, term) {
      const meta = await runtime.memory.sessionMeta(session);
      if (!current || !isUnboundSession(meta) || read().paused)return [];
      const policy = contextPolicy(runtime.config.memory, meta.context);
      const rows = await localRows(session, policy, null, null, current, term);
      const fresh = await runtime.memory.sessionMeta(session);
      if (!isUnboundSession(fresh) || JSON.stringify(policy) !== JSON.stringify(contextPolicy(runtime.config.memory, fresh.context)))return [];
      return quotes.conversation(session, rows, term);
    }
    const local = mountLocalRoutes({runtime, dataRoot, contextPolicy, pluginActive, localRows, dialogue, quotes});
    const turns = new Map();
    const desktopServices = runtime.sessions.services;
    const conflict = text => Object.assign(Error(text), {status: 409});
    const rewind = async input => {
      const result = await runtime.memoryEngine.qxRewindWebTurn(input, rows => {
        if (!pluginActive() || runtime.config.channels?.web?.persona !== 'qx')
          throw conflict('请打开千星的桌面私聊再回退。');
        if (!rows)return;
        const {active, captured} = memory.chatRewindEffects(rows);
        if (active)throw conflict('这段对话已写入有效记忆。请先在「记忆管理」处理对应记录，再回退；没有修改聊天。');
        if (captured.length) {
          const savedDiary = settings.db.prepare("SELECT 1 FROM qx_private_diary WHERE day=? AND state='saved' AND attempted_at>=?");
          if (captured.some(at => Number.isSafeInteger(at) && savedDiary.get(new Date(at+28800000).toISOString().slice(0, 10), at)))
            throw conflict('这段对话可能已写入单独保存的日记，旧日记没有逐条来源。暂不回退；原聊天和日记均未修改。');
        }
        memory.retractWebSources(rows);
      }, () => runtime.runtime.events.drain());
      local.clearQuote(input.session); local.localViews.delete(input.session); turns.delete(input.session);
      return result;
    };
    const decorateHandoff = createHandoffDecorator({
      read({session, turn}) {
        const x = read();
        const fullOnly = x.mode === 'native' && turn.policy.memory_mode === 'full' && !turn.policy.diary_enabled && settings.fullFirst(session);
        const mode = fullOnly ? 'first' : x.mode === 'native' && dailyBudget(turn.policy, turn.requestBudget) ? 'guarded' : x.mode;
        return {mode, fullOnly, revision: x.revision, paused: x.paused,
          exclude: rows => quotes.exclude(rows), invalidated: mode === 'guarded' ? memory.invalidated({days: 7, limit: 4}) : []};
      },
      build: opts => handoffs.build(opts), preview: opts => handoffs.preview(opts),
      recordDiary: (...args) => handoffs.recordDiary?.(...args), inspectDiary: (...args) => handoffs.inspectDiary?.(...args),
      record: row => publish({schema: 1, stage: 'continuity-projection', ...row}),
    });
    const decorateSession = createSessionDecorator({
      owner: QX_OWNER, settings, memory, decorateHandoff, editRef, ownerTurnId, isPrivateWebId, sessionPartition,
    });
    const turnHooks = createTurnHooks({
      runtime, contextPolicy, matchingHistory, read, dialogue, samples, handoffs, quotes, dashboard, activeSources,
      localViews: local.localViews, turns,
    });
    const stop = installPrivateCache(runtime, {
      enabled: policyEnabled, contextPolicy, observe: pluginActive, decorateObserved: true,
      hasAttachedDocuments: input => chatDocumentsOf(input).length>0,
      recognizeLocal: local.recognizeLocal, localReply: local.localReply, displayLocal: local.displayLocal,
      cacheEnabled: () => pluginActive() && read().cache,
      decorateSession, publish, ...turnHooks,
    });
    desktopServices.qxRewindWebTurn = rewind;
    desktopServices.qxSessionNoteSources = provenance;
    runtime.memoryEngine.qxSessionNoteRows = projectNotes;
    runtime.memoryEngine.qxConversation = conversation;
    local.attachObservers();
    desktopServices.qxDailyBudget = (session, policy, available) => {
      const turn = currentPrivateTurn();
      if (turn?.sessionId !== session)return null;
      const budget = dailyBudget(policy, available);
      if (!budget)return null;
      return turn.daily = {...budget, paused: read().paused};
    };
    desktopServices.qxLifecycle = session => {
      const {daily, extraction} = turns.get(session) ?? {};
      if (!pluginActive())return {daily, extraction};
      const {db} = settings;
      const life = db.prepare('SELECT enabled,auto,paused,daily_at FROM qx_private_options WHERE id=1').get();
      const journal = db.prepare('SELECT day,state FROM qx_private_diary ORDER BY day DESC LIMIT 1').get();
      return {daily, extraction, life, journal, hip: hipProgress(db, QX_OWNER), background: backgroundHistory(db, QX_OWNER, dashboard.recentMemoryRequests())};
    };
    return () => {
      delete desktopServices.qxDailyBudget;
      delete desktopServices.qxLifecycle;
      if (desktopServices.qxRewindWebTurn === rewind)delete desktopServices.qxRewindWebTurn;
      if (desktopServices.qxSessionNoteSources === provenance)delete desktopServices.qxSessionNoteSources;
      if (runtime.memoryEngine.qxSessionNoteRows === projectNotes)delete runtime.memoryEngine.qxSessionNoteRows;
      if (runtime.memoryEngine.qxConversation === conversation)delete runtime.memoryEngine.qxConversation;
      oldNotes.close();
      stop?.(); local.cleanup();
      memory.close(); settings.close();
    };
  } catch (error) {oldNotes?.close(); memory?.close(); settings.close(); throw error;}
}
