import {promptSessionEdits,promptContextEdits,promptWebEdits,promptPluginEdits} from './qx-prompt-host.mjs';
import {promptBrowserEdits} from './qx-prompt-console.mjs';
import {shellBrowserEdits} from './qx-shell-console.mjs';
import {modelSessionEdits,modelReplyEdits,modelTransportEdits} from './qx-model-host.mjs';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {archiveConsole} from './qx-archive-console.mjs';
import {contextConsole} from './qx-context-console.mjs';
import {rewindCSS,rewindBrowserEdits,rewindWebEdits,rewindEngineEdits,rewindMemoryEdits,rewindAdminEdits} from './qx-chat-rewind.mjs';
import {chatDocumentsCss,documentBrowserEdits,documentServerEdits,documentSessionEdits} from './qx-chat-documents.mjs';
import {toolActivityCSS,toolActivityBrowserEdits,toolActivityInputEdits,toolActivitySessionEdits,toolActivityWebEdits} from './qx-tool-activity.mjs';

// The launcher's existing pin and clean-tree checks run before this overlay.
// Anchors are exact for that pin; do not silently fall back to two fact writers.
function rewrite(source, edits, file) {
  let text=source.replace(/\r\n/g,'\n');
  for(const [index,[from,to]] of edits.entries()){
    const at=text.indexOf(from);
    if(at<0||text.indexOf(from,at+from.length)!==-1)
      throw Error(`Pinned WhaleLife entry changed (${file}, edit ${index+1})`);
    text=text.slice(0,at)+to+text.slice(at+from.length);
  }
  return text;
}

// Size the chat workspace itself instead of masking document overflow.
const chatViewport = `
.workspace:has(> #content > .chat-panel) {
  height: 100dvh;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0,1fr);
}
#content:has(> .chat-panel) {
  width: 100%;
  min-width: 0;
  display: grid;
  grid-template-rows: auto minmax(0,1fr);
  padding-block: clamp(10px,2dvh,22px);
}
#content > .page-heading:has(+ .chat-panel) {
  align-items: center;
  flex-wrap: nowrap;
  gap: 8px 12px;
  margin-bottom: 12px;
}
#content > .page-heading:has(+ .chat-panel) h1 { overflow-wrap: anywhere; }
#content > .page-heading:has(+ .chat-panel) .heading-actions { max-width: 52%; min-width: 0; }
#content > .page-heading:has(+ .chat-panel) .heading-actions .btn { max-width: 100%; min-width: 0; }
#content > .page-heading:has(+ .chat-panel) .heading-actions .btn span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#content > .chat-panel { height: auto; min-height: 0; }
#content > .chat-panel .chat-header .avatar,
#content > .chat-panel .chat-header > .btn,
#content > .chat-panel .composer-footer :is(label,button) { flex: none; }
#content > .chat-panel .chat-header > div { min-width: 0; overflow-wrap: anywhere; }
#content > .chat-panel .messages { overscroll-behavior-y: contain; }
#content > .chat-panel :is(#pending-attachments,#nudge-unsent) { max-height: min(18dvh,8rem); overflow-y: auto; }
#content > .chat-panel .composer-footer { gap: 6px; }
@media (max-width: 520px), (max-height: 650px) {
  #content > .chat-panel .chat-header { gap: 8px; padding-inline: 10px; }
  #content > .chat-panel .chat-header > div:not(.spacer) { flex: 1; }
  #content > .chat-panel .chat-header > .spacer { display: none; }
  #content > .chat-panel .composer { padding: 10px 12px; }
  #content > .chat-panel .composer textarea { min-height: 2lh; }
  #content > .chat-panel #composer-images { gap: 8px; padding-inline: 4px; }
  #content > .chat-panel #composer-images img { width: 50px; height: 50px; }
}
@media (max-height: 540px) {
  .workspace:has(> #content > .chat-panel) > .topbar { height: 48px; }
  #content:has(> .chat-panel) { padding-block: 8px; }
  #content > .page-heading:has(+ .chat-panel) { margin-bottom: 8px; }
  #content > .chat-panel :is(.chat-header,.composer) { padding-block: 8px; }
  #content > .chat-panel .messages { padding-block: 12px; }
}
`;

const studio='this.state.page === "memory" && this.state.status?.persona === "qx"';
// Keep the native context form separate from QX's memory writer and from
// upstream's facts page. Mount it only when the owner opens the context view.
const contextPage=`
const nativeContextLink = (app, markup) => app.state.status?.persona === "qx"
  ? markup.replace('href="#memory">会话与上下文设置', 'href="#session-context">会话与上下文设置')
  : markup;

function nativeChatMarkup(app, markup) {
  const content = nativeContextLink(app, markup);
  if (app.state.status?.persona !== "qx") return content;
  const name = sessionName(app.state);
  const label = name === app.state.session || !app.state.session ? "会话设置" : "当前会话：" + name;
  return content
    .replace('<div class="eyebrow">PLAYGROUND</div>', '')
    .replace('<p>测试当前人格的回复，也可以要求记下一条事实。</p>', '')
    .replace('当前会话：' + e(name) + ' ', () => '<span title="' + e(label) + '">' + e(label) + '</span> ');
}
function bindQxSessionContext(app) {
  const content = app.content.querySelector("#qx-session-context"), session = app.state.session;
  const state = { session, sessions: app.state.sessions.filter(x => x.id === session), chatBusy: app.state.chatBusy };
  const view = { content, state, toast: app.toast.bind(app) };
  const paint = () => {
    paintQxContext(app.content.querySelector('#qx-context-inspector'),state.memoryContext);
    content.innerHTML = renderContextPanel(view);
    const shared = content.querySelector('[name="include_facts"]');
    if (shared) shared.closest("label").hidden = true; // Preserve the value for other personas.
    bindContextSettings(view, reload);
    const daily = content.querySelector("[data-diary-settings]");
    if(!daily || !state.memoryContext?.qx_context)return;
    const previous = state.memoryContext.policy.budget_tokens;
    const budget = document.createElement("select");
    budget.name = "budget_tokens";
    budget.id = "qx-input-budget";
    budget.add(new Option("原生 · 按模型窗口",[32768,65536].includes(previous)?6000:previous));
    budget.add(new Option("日常 · 32,768 tokens",32768));
    budget.add(new Option("长聊 · 65,536 tokens",65536));
    budget.value = String(previous);
    const label = document.createElement("label");
    label.textContent = "对话输入预算";
    label.htmlFor = budget.id;
    const block = document.createElement("div");
    block.className = "context-session-select";
    block.append(label,budget);
    const hint = document.createElement("small");
    hint.textContent = "日常和长聊按有效输入计量，尽量保留最近 20 轮原话。整理对话不影响独立的生活日记。";
    block.append(hint);
    daily.prepend(block);
    const reset = daily.querySelector("[data-diary-defaults]");
    const presets = change => {
      const [trigger,target] = budget.selectedIndex===0?[80,50]:[75,45];
      reset.textContent = "恢复推荐值 "+trigger+"% / "+target+"%";
      if(!change)return;
      daily.querySelector('[name="compression_trigger_percent"]').value=trigger;
      daily.querySelector('[name="compression_target_percent"]').value=target;
    };
    budget.onchange=reset.onclick=()=>presets(true);
    presets(false);
  };
  const reload = async () => {
    state.memoryContext = await api("/api/session/context?id=" + encodeURIComponent(session))
      .catch(error => ({ error: error.message }));
    state.memoryLoadedSession = session;
    if (content.isConnected) paint();
  };
  paint();
  void reload();
}
`;
const browserEdits=[
  ['import { api, escapeHTML as e, availableModels } from "./api.js";',
    'import { api, escapeHTML as e, availableModels, sessionName } from "./api.js";'],
  ['import { renderContextMeter } from "./context.js";',
    'import { renderContextMeter, renderContextPanel, bindContextSettings } from "./context.js";'],
  ['const pages = {', 'const qxChatViewport = document.createElement("style");\n' +
    'qxChatViewport.textContent = ' + JSON.stringify(chatViewport+rewindCSS+chatDocumentsCss+toolActivityCSS) + ';\n' +
    'document.head.append(qxChatViewport);\n' + contextPage + contextConsole + archiveConsole + 'const pages = {\n  "session-context": { name: "会话与上下文",\n' +
    '    render: () => \'<div class="page-heading"><div><h1>会话与上下文</h1><p>管理当前会话的历史范围和原生日记，不改变千星的记忆。</p></div><a class="btn" href="#memory">返回记忆管理</a></div><section id="qx-context-inspector" class="panel" aria-labelledby="qx-stat-title"></section><div id="qx-session-context"></div>\',\n' +
    '    bind: bindQxSessionContext },'],
  ['$("chat-context").innerHTML = renderContextMeter(value, true);',
    '$("chat-context").innerHTML = nativeContextLink(this, renderContextMeter(value, true));'],
  ['const markup = page.render(this);',
    'const markup = this.state.page === "chat" ? nativeChatMarkup(this, page.render(this)) : page.render(this);'],
  ['        this.replyPersonaName = data.personaName;',
    '        this.replyPersonaName = data.personaName;\n        this.replyPersonaId = data.personaId;'],
  ['    this.replyPersonaName = this.state.status.personaName;',
    '    this.replyPersonaName = this.state.status.personaName;\n    this.replyPersonaId = null;'],
  ['this.reply = { role: "assistant", text: "", personaName: this.replyPersonaName };',
    'this.reply = { role: "assistant", text: "", personaName: this.replyPersonaName, personaId: this.replyPersonaId };'],
  ['        personaName: row.persona_name,',
    '        personaName: row.persona_name,\n        personaId: row.persona_id,'],
  ['<span class="mini-avatar" title="${e(m.personaName || "助手")}">',
    '<span class="mini-avatar"${m.role === "assistant" && m.personaId === "qx" ? " data-qx-portrait" : ""} title="${e(m.personaName || "助手")}">'],
  ['    const stick = opts.anchor === "keep" ? false : pinBottom || prevNearBottom;',
    '    this.qxPortrait?.paint();\n    const stick = opts.anchor === "keep" ? false : pinBottom || prevNearBottom;'],
  ['    page.bind?.(this);\n    this.updateConnection();',
    '    page.bind?.(this);\n    this.updateConnection();\n    if(this.qxPortrait) void this.qxPortrait.sync();\n    else if(!this.qxPortraitLoading && this.authenticated && this.state.status?.persona === "qx" && ["chat","personas"].includes(this.state.page)) {\n      this.qxPortraitLoading=import("/plugins/qx-life/portrait-ui.js").then(({mountNativePortrait})=>{\n        this.qxPortrait=mountNativePortrait(this); return this.qxPortrait.sync();\n      }).catch(()=>{}).finally(()=>{this.qxPortraitLoading=null;});\n    }'],

  ['if (this.state.page === "memory") loadMemory(this);',
    'if (this.state.page === "memory" && this.state.status?.persona !== "qx") loadMemory(this);'],
  ['if (this.state.page === "memory") await loadMemory(this);',
    'if (this.state.page === "memory" && this.state.status?.persona !== "qx") await loadMemory(this);'],
  ['const page = pages[this.state.page] || extensionPage(this);',
    'const qxMemory = '+studio+';\n    const page = qxMemory ? qxMemoryPage(this) : pages[this.state.page] || extensionPage(this);'],
  ['if (!preserveExtension || !updateExtensionContent(this.content, markup)) this.content.innerHTML = markup;',
    'if (!(preserveExtension || qxMemory) || !updateExtensionContent(this.content, markup)) this.content.innerHTML = markup;'],
  ['try {\n        await this.refreshStatus();\n        if (page === "chat") {',
    'try {\n        const persona = this.state.status?.persona;\n        await this.refreshStatus();\n        if (this.state.page === "memory" && persona !== this.state.status?.persona) {\n          this.state.qxArchive = false;\n          this.state.memoryFactsDraft = undefined;\n          this.state.memoryLoadedTab = null;\n          this.render(true);\n          if(this.state.status?.persona !== "qx") await loadMemory(this);\n        }\n        if (page === "chat") {'],
];
const serverEdits=[
  ['await sessions.contextStatus(memoryUrl.searchParams.get("id")),',
    'await sessions.contextStatus(memoryUrl.searchParams.get("id"),undefined,memoryUrl.searchParams.get("reply")),'],
  ['      if (await routes.serve(req.method!, memoryUrl.pathname, req, res)) return;',
   '      if (req.method === "POST" && ["/plugins/qx-life/local-dsh-progress", "/plugins/qx-life/connections", "/plugins/qx-life/private-note"].includes(memoryUrl.pathname)) {\n'+
   '        for (let at=req.rawHeaders.length-2;at>=0;at-=2)\n'+
   '          if(["x-qx-checked-desktop","x-qx-binding-epoch"].includes(req.rawHeaders[at].toLowerCase())) req.rawHeaders.splice(at,2);\n'+
   '        const id = req.socket.remoteAddress === "127.0.0.1" && config.channels.web.persona === "qx" ? await sessions.current({}, lifetime.signal) : null;\n'+
   '        const route = id && isChatDocumentSession(id) ? await memory.qxSessionRoute(id) : null;\n'+
   '        if (route?.current && route.binding !== null && config.channels.web.persona === "qx")\n'+
   '          req.rawHeaders.push("X-QX-Checked-Desktop", id!, "X-QX-Binding-Epoch", route.binding);\n'+
   '        else if (memoryUrl.pathname === "/plugins/qx-life/local-dsh-progress")\n'+
   '          return send(403, { error: "只在当前未绑定其他渠道的千星本机私聊查看工程进度。" });\n'+
   '      }\n      if (await routes.serve(req.method!, memoryUrl.pathname, req, res)) return;'],
  ['res.end(await readFile(new URL("./ui/" + asset, import.meta.url)));',
   'res.end(asset === "app.js" && services.qxMemoryConsoleScript ? services.qxMemoryConsoleScript\n          : asset === "context.js" && services.qxMemoryContextScript ? services.qxMemoryContextScript\n          : await readFile(new URL("./ui/" + asset, import.meta.url)));'],
  ['const memoryUrl = new URL(req.url!, access.localUrl);',
   'const memoryUrl = new URL(req.url!, access.localUrl);\n      if (req.method === "POST" && config.channels.web.persona === "qx" &&\n          ["/api/memory/facts", "/api/memory/local-facts", "/api/memory/knowledge"].includes(memoryUrl.pathname))\n        return send(409, { error: "千星正在使用自己的记忆。请在侧栏「记忆管理」里保存或修订；旧档案未修改。" });'],
];
const stableClockImport = 'import { useStablePrivateClock } from ' + JSON.stringify(new URL('../continuity/cache.mjs',import.meta.url).href) + ';\n'+
  'import { dailyAllowance, dailyPrefix } from '+JSON.stringify(new URL('../continuity/daily-budget.mjs',import.meta.url).href)+';\n';
const contextClockEdits=[
  // Reuse the host's stable layout on opted-in private turns; legacy can also carry summaries.
  ['time: string, layout: ContextLayout) {',
   'time: string, layout: ContextLayout, appendClock = false) {\n  if (appendClock && layout === "standard") layout = "stable";'],
  ['personaMemory(options.facts, "");',
   '(appendClock ? personaMemory(options.facts, overviewText(options)) + shortText(options) : personaMemory(options.facts, ""));'],
  ['if (layout !== "glm" || sentTime === undefined) {', 'if ((layout !== "glm" && !appendClock) || sentTime === undefined) {'],
];
const collectReferenceValues=`        const skip = (plugin: string, reason: string) => logger.warn("已跳过插件上下文", { plugin, reason });
        const values = await this.contextProviders.collect({
          sessionId: id, personaId: p.id, channel: channelId, text, signal,
        }, skip);
        signal.throwIfAborted();`;
const chatEdits=[
  ['this.readContextStatus(id, signal, route)', 'this.readContextStatus(id, signal, route, replyId)'],
  ['readContextStatus(id: string, signal: AbortSignal, route?: ChannelRoute)',
    'readContextStatus(id: string, signal: AbortSignal, route?: ChannelRoute, replyId: string|null=null)'],
  ['async contextStatus(id: string, route?: ChannelRoute) {',
    'async contextStatus(id: string, route?: ChannelRoute, replyId: string|null=null) {'],
  ['SessionContextProviders, contextReference } from "./session-context-provider.ts";',
    'SessionContextProviders, contextReference, readContextProvider } from "./session-context-provider.ts";'],
  [`      // The history/diary decision is final. A provider cannot displace history,
      // move clock anchors or add anything to a preview or technical task.
      let reference: ReturnType<typeof contextReference>;
      if (!transient && this.contextProviders.size) {
${collectReferenceValues}
        reference = contextReference(values, estimateTokens, skip);
        if (reference) messages.splice(messages.length - 1, 0, reference);
      }`,
   `      if (!qxDaily) await qxCollect();
      if (reference) messages.splice(messages.length - 1, 0, reference);
      if (qxDaily) {
        qxDaily.after = requestTokens(messages);
        qxDaily.recent = diary.remaining.filter((row:any) => row.role === "assistant").length;
        const latest = diary.entries.at(-1);
        qxDaily.covered = latest?.source_ids.length ?? 0;
        if (latest?.time_range) qxDaily.range = latest.time_range;
        qxDaily.paused ||= !!diary.paused;
      }`],
  [`      let memoryNotice: string | undefined;
      if (!legacy && diaryEnabled && engine) {`,
   `      let memoryNotice: string | undefined;
      const qxDaily = qxPrivateWeb && diaryEnabled && this.services.qxDailyBudget?.(id, policy, requestBudget);
      let reference: ReturnType<typeof contextReference>;
      const qxCollect = async () => {
        if (transient || !this.contextProviders.size) return;
${collectReferenceValues}
        const setReference=(values:Awaited<ReturnType<SessionContextProviders["collect"]>>)=>{
          reference = contextReference(values, estimateTokens, skip);
        };
        setReference(values);
        refreshQxReference=(text)=>{
          const at=reference ? messages.indexOf(reference) : -1;
          if(at<0)return;
          const next=values.filter(item=>item.plugin!=="qx-life");
          if(text)next.push({plugin:"qx-life",text});
          setReference(next.sort((a,b)=>a.plugin<b.plugin?-1:a.plugin>b.plugin?1:0));
          if(reference)messages[at]=reference;else messages.splice(at,1);
        };
      };
      if (qxDaily) await qxCollect();
      const withReference = (frames: ChatMessage[]) => {
        if (reference) frames.splice(frames.length - 1, 0, reference);
        return requestTokens(frames);
      };
      const qxInput = qxDaily && withReference(assembled());
      if (qxDaily) qxDaily.before = qxInput;
      if (qxDaily?.paused) memoryNotice = "连续性整理已暂停，保留本轮和原档。";
      else if (!legacy && diaryEnabled && engine) {`],
  [`        else if (requestTokens(assembled()) + reserve >= limit.tokens * policy.compression_trigger_percent! / 100) {
          const inputTokens = requestTokens(assembled());`,
   `        else if (qxDaily ? qxInput >= qxDaily.trigger :
            requestTokens(assembled()) + reserve >= limit.tokens * policy.compression_trigger_percent! / 100) {
          const inputTokens = qxDaily ? qxInput : requestTokens(assembled());`],
  [`          const target = limit.tokens * policy.compression_target_percent! / 100 - reserve;
          // Output is a request ceiling, not a forced diary length or a source truncation limit.
          const outputTokens = Math.max(256, Math.min(8192, Math.floor(requestBudget * 0.1)));
          const cost = (rows: any[]) => estimateTokens(JSON.stringify(renderHistory(rows.map(historyEntry), zone, historyReference)));
          const desired = diaryPrefix(diary.remaining, inputTokens - target + outputTokens, cost);
          const selected = fittingDiaryPrefix(desired, rows => diaryRequestPlan({ rows, scope, timezone: zone,
            outputTokens }).reserved <= limit.tokens!);
          if (diary.paused) memoryNotice = "日记整理已暂停：" + diary.paused.reason;
          else if (requestTokens(assembled([])) >= target)
            memoryNotice = "已有日记和固定内容已接近压后目标；不会再次压缩旧日记，请提高目标比例或封存后新建会话。";
          else if (!selected.length) memoryNotice = "没有可在模型容量内归档的完整旧对话；请更换更大容量模型或封存后新建会话。";
          else {`,
   `          // The diary ceiling is independent of the reply's output reserve.
          const outputTokens = Math.max(256, Math.min(qxDaily ? 2048 : 8192, Math.floor((qxDaily?.input ?? requestBudget) * 0.1)));
          const fixedTokens = withReference(assembled([]));
          // The percentage is a soft target, not a reason to block a request
          // that fits after compaction. Keep the original hard request budget.
          const configuredTarget = limit.tokens * policy.compression_target_percent! / 100 - reserve;
          const target = qxDaily ? qxDaily.target : qxPrivateWeb ? Math.min(requestBudget, Math.max(
            Math.floor(configuredTarget), fixedTokens + outputTokens)) : configuredTarget;
          const cost = (rows: any[]) => estimateTokens(JSON.stringify(renderHistory(rows.map(historyEntry), zone, historyReference)));
          const desired = qxDaily ? dailyPrefix({budget:qxDaily,rows:diary.remaining,measured:inputTokens,
            fixed:fixedTokens,outputTokens,prefix:diaryPrefix,cost,remainingCost:(rows:any[])=>withReference(assembled(qxHistory(rows)))})
            : !qxPrivateWeb || (fixedTokens < requestBudget && inputTokens > target)
            ? diaryPrefix(diary.remaining, inputTokens - target + outputTokens, cost) : [];
          const allowance = qxDaily ? dailyAllowance(await engine.state(id),limit.tokens) : limit.tokens;
          if (qxDaily) Object.assign(qxDaily,{fixed:fixedTokens,allowance});
          const fitsDiary = (rows: any[]) => diaryRequestPlan({ rows, scope, timezone: zone,
            outputTokens }).reserved <= allowance;
          let selected = fittingDiaryPrefix(desired, fitsDiary);
          // The only automatic write must make room for this reply. Test the
          // most optimistic case: the same frame, with no new diary prose yet.
          const hasRoom = (prefix: any[]) =>
            withReference(assembled(qxHistory(diary.remaining.slice(prefix.length)))) < requestBudget;
          let noRoom = qxPrivateWeb && !diary.paused && selected.length > 0 && !hasRoom(selected);
          if (noRoom && selected.length === desired.length && desired.length < diary.remaining.length) {
            // Only search farther if the old soft target, not the maintenance window, ended this prefix.
            const longer = fittingDiaryPrefix(diary.remaining, fitsDiary);
            if (longer.length > selected.length && hasRoom(longer)) { selected = longer; noRoom = false; }
          }
          if (diary.paused) memoryNotice = "日记整理已暂停：" + diary.paused.reason;
          else if (qxDaily && fixedTokens >= qxDaily.trigger)
            memoryNotice = "本轮和固定资料已达日常整理线，保留原文，不重复压缩。";
          else if (qxDaily && !selected.length && allowance < limit.tokens)
            memoryNotice = "今日剩余整理预算不足以写入完整对话，原文保留。";
          else if (!qxPrivateWeb && fixedTokens >= target)
            memoryNotice = "已有日记和固定内容已接近压后目标；不会再次压缩旧日记，请提高目标比例或封存后新建会话。";
          else if (qxPrivateWeb && fixedTokens >= requestBudget && inputTokens > requestBudget)
            memoryNotice = "固定内容与本轮输入已用尽可用容量，整理旧对话也无法腾出空间。";
          else if (noRoom && inputTokens > requestBudget)
            memoryNotice = "即使不计新日记，整理一次旧对话仍无法容纳本轮。";
          else if (!selected.length && (!qxPrivateWeb || inputTokens > target))
            memoryNotice = "没有可在模型容量内归档的完整旧对话；请更换更大容量模型或封存后新建会话。";
          else if (selected.length && !noRoom) {`],
  ['if (result.status === "written" && requestTokens(assembled()) > target)',
    'if (qxDaily) qxDaily.result = result.status;\n            if (result.status === "written" && withReference(assembled()) > target)'],
  ['import { conversationRows } from "./channel-history.ts";',stableClockImport+'import { conversationRows } from "./channel-history.ts";'],
  ['const frame = contextFrame(materials(compressed), rows, historyReference, timing(), layout);',
   'const frame = contextFrame(materials(compressed), rows, historyReference, timing(), layout, useStablePrivateClock(p.provider));'],
  ['    const status = {\n      id,\n      name: meta?.name || null,',
    "\n    // Add only numeric composition to the authenticated desktop context plan.\n    // Adapter status, other sessions, channel bindings and Move are\n    // outside this scope. Re-check current selection after reading the plan.\n    const qx_context = await (async () => {\n      if (route || p.id !== \"qx\" || !/^web_[a-f0-9]{32}$/.test(id) || !this.services.qxContextSnapshot) return null;\n      try {\n        return await this.services.memory.serial(async () => {\n          const fresh = await this.services.memory.sessionMeta(id);\n          const bindings = fresh?.channel_bindings;\n          if (this.config.channels.web.persona !== \"qx\" || !fresh || fresh.deleted ||\n            bindings !== undefined && (!bindings || typeof bindings !== \"object\" || Array.isArray(bindings) || Object.keys(bindings).length) ||\n            await this.services.memory.qxCurrentWebSelection() !== id) return null;\n          const history = contextPolicy(this.config.memory, fresh.context);\n          if (JSON.stringify(history) !== JSON.stringify(policy)) return null;\n          signal.throwIfAborted();\n          return this.services.qxContextSnapshot(id, preview.messages, toolList, history.history_enabled === true, replyId);\n        });\n      } catch { return null; }\n    })();\n    const status = {\n      id,\n      name: meta?.name || null,\n      ...(qx_context ? { qx_context } : {}),"],
  // Preserve the archive, but don't replay old fact-tool receipts into the new authority.
  ['const FACT_WRITE_TOOLS = new Set(["remember_fact", "edit_facts"]);',
    'const FACT_WRITE_TOOLS = new Set(["remember_fact", "edit_facts"]);\nconst nativeMemoryToolName = (name: string) => name === "recall_memory" || FACT_WRITE_TOOLS.has(name);\nconst qxLegacyFactReceipt = (row: any) => row.type === "tool" && nativeMemoryToolName(row.name);'],
  ['const rows = engine ? await engine.contextRows(id, storedRows) : storedRows;',
    'let rows = engine ? await engine.contextRows(id, storedRows) : storedRows;\n    if (p.id === "qx") rows = rows.filter((row: any) => !qxLegacyFactReceipt(row));'],
  ['(engine ? await engine.contextRows(id) : conversationRows(await memory.readSession(id))).filter(\n        (row: any) => row.type !== "channel_receipt",',
    '(engine ? await engine.contextRows(id) : conversationRows(await memory.readSession(id))).filter(\n        (row: any) => row.type !== "channel_receipt" && (p.id !== "qx" || !qxLegacyFactReceipt(row)),'],
  // Native primary event ID links appends and tool replies without reading message content.
  ['      const context = {\n        persona_id: p.id,',
    '      const userEventId = randomUUID();\n      const context = {\n'+
    '        ...(p.id === "qx" && channelId === "web" && source.account === "local" && source.peer === id &&\n'+
    '          route?.origin?.plugin === "core" && route.origin.channel === "web" && !contextScope && input?.assistantMessageId &&\n'+
    '          { qx_turn: userEventId }),\n        persona_id: p.id,'],
  ['      const userEventId = randomUUID();\n      const userRow = {','      const userRow = {'],
  ['        personaId: p.id,\n        permission: channel.permission ?? p.permission,',
    '        personaId: p.id,\n        ...(qxPrivateWeb && policy.history_enabled && {qxMemoryTurn:userEventId}),\n        permission: channel.permission ?? p.permission,'],
  ['      // Late user input, image descriptions and tool results also take precedence.',
    '      let qxMeaning: any;\n'+
    '      const qxMeaningProvider = (engine as any)?.qxMeaning;\n'+
    '      if (qxMeaningProvider && qxMeaningTool && session.qxMemoryTurn && !input?.hasPending()) {\n'+
    '        const prior = storedHistory.filter((r:any)=>r.type==="message" && r.role==="user" && r.persona_id==="qx").slice(-3);\n'+
    '        const body = await readContextProvider(qxMeaningProvider,{channel:"web",personaId:p.id,sessionId:id,qxMessageId:userEventId,text,prior,\n'+
    '          signal:AbortSignal.any([signal,AbortSignal.timeout(350)])} as any).catch(()=>undefined);\n'+
    '        signal.throwIfAborted();\n'+
    '        if (body) {\n'+
    '          qxMeaning = {role:"system",content:body};\n'+
    '          messages.splice(messages.length-1,0,qxMeaning);\n'+
    '          if (requestTokens(messages,[...toolList,qxMeaningTool])<=requestBudget) toolList.push(qxMeaningTool);\n'+
    '          else {messages.splice(messages.indexOf(qxMeaning),1);qxMeaning=undefined;}\n'+
    '        }\n'+
    '      }\n'+
    '      const consumeQxMeaning = () => {\n'+
    '        if (!qxMeaning || !qxMeaningTool) return;\n'+
    '        messages.splice(messages.indexOf(qxMeaning),1); qxMeaning=undefined;\n'+
    '        for (const list of new Set([toolList,toolsAfterWriteRejection])) {\n'+
    '          const slot=list?.indexOf(qxMeaningTool) ?? -1; if(slot>=0)list!.splice(slot,1);\n'+
    '        }\n'+
    '        offeredNames.delete(qxMeaningTool.function.name);\n'+
    '      };\n'+
    '      // Late user input, image descriptions and tool results also take precedence.'],
  ['      const historyReference = thinkingToolHistory(p.provider, toolList) ||',
    '      const qxMeaningSlot = toolList.findIndex((x:any)=>x.function.name==="qx_organize_memory");\n'+
    '      const qxMeaningTool = qxMeaningSlot<0 ? undefined : toolList.splice(qxMeaningSlot,1)[0];\n'+
    '      const historyReference = thinkingToolHistory(p.provider, toolList) ||'],
  ['        if (!reference) return true;',
    '        consumeQxMeaning();\n'+
    '        if (!reference) return requestTokens(messages,activeTools)>requestBudget;'],
  ['sessionId: id, personaId: p.id, channel: channelId, text, signal,',
    'sessionId: id, personaId: p.id, channel: channelId, text, signal,\n          ...(p.id === "qx" && channelId === "web" && policy.history_enabled && { qxMessageId: userEventId }),'],
  // The archived reply keeps only IDs of session notes delivered in a successful model call.
  ['let reference: ReturnType<typeof contextReference>;',
    'let reference: ReturnType<typeof contextReference>;\n'+
    '      let refreshQxReference:((text?:string)=>void)|undefined;\n'+
    '      const qxSentNotes = new Set<string>();'],
  ['          reply = await llm.chat({',
    '          const qxRoundNotes = this.services.qxSessionNoteSources?.(id, reference, messages) ?? [];\n          reply = await llm.chat({'],
  ['          frame.markSent(requestTime);',
    '          for (const note of qxRoundNotes) qxSentNotes.add(note);\n          frame.markSent(requestTime);'],
  ['        request_usage: measured,',
    '        ...(qxSentNotes.size && {qx_note_sources:[...qxSentNotes]}),\n        request_usage: measured,'],
  // A provider that repeats a now-unoffered one-shot cannot keep the dialogue alive on empty calls.
  ['        if (reply.toolCalls.length) stream?.flushUnclassified();',
    '        if (qxMeaningTool && !offeredNames.has(qxMeaningTool.function.name) && reply.toolCalls.length &&\n'+
    '            reply.toolCalls.every((call:any)=>call.name===qxMeaningTool.function.name))\n'+
    '          reply={...reply,toolCalls:[],...(reply.text?.trim()?{}:{reasoning_content:undefined})};\n'+
    '        if (reply.toolCalls.length) stream?.flushUnclassified();'],
  ['        let superseded = false;\n        for (const call of reply.toolCalls) {',
    '        let superseded = false;\n        let qxMeaningChanged=false;\n        for (const call of reply.toolCalls) {'],
  ['          const media = tools.multimodal?.(result);',
    '          if(qxMeaning && call.name===qxMeaningTool?.function.name){\n'+
    '            consumeQxMeaning();\n'+
    '            qxMeaningChanged=result.ok && result.result?.changed===true;\n'+
    '          }\n'+
    '          const media = tools.multimodal?.(result);'],
  ['        messages.push(...attachments);',
    '        messages.push(...attachments);\n'+
    '        if (qxMeaningChanged && reference && qxMeaningProvider && refreshQxReference) {\n'+
    '          const updated=await readContextProvider(qxMeaningProvider,{channel:"web",personaId:p.id,sessionId:id,qxMessageId:userEventId,text,refresh:true,\n'+
    '            signal:AbortSignal.any([requestSignal,AbortSignal.timeout(350)])} as any).catch(()=>undefined);\n'+
    '          requestSignal.throwIfAborted();\n'+
    '          refreshQxReference(updated);\n'+
    '        }'],
  // Same-conversation diary compression remains context, not a second facts source.
  ['const facts = policy.include_facts ? [...new Set<string>(await this.services.memory.readFacts())]',
    'const facts = p.id !== "qx" && policy.include_facts ? [...new Set<string>(await this.services.memory.readFacts())]'],
  ['const local = engine ? await engine.localFacts(id) : { text: "" };',
    'const local = engine && p.id !== "qx" ? await engine.localFacts(id) : { text: "" };'],
  ['const recalled = engine ? await engine.search(id, query, { persistTrace: false,',
    'const recalled = engine && p.id !== "qx" ? await engine.search(id, query, { persistTrace: false,'],
  ['this.services.tools?.list?.() ?? [];',
    '(this.services.tools?.list?.() ?? []).filter(({function:{name}}: any) => p.id !== "qx" || !nativeMemoryToolName(name));'],
  ['shortContext(engine, id, shortSummaryKey(summaryKey), window.short)',
    'shortContext(engine, id, shortSummaryKey(summaryKey), window.short, p.id === "qx")'],
  ['const overview = legacy && policy.history_enabled ?',
    'const overview = legacy && p.id !== "qx" && policy.history_enabled ?'],
  ['zone, engine: !!engine, local: local.text,',
    'zone, engine: !!engine && p.id !== "qx", local: local.text,'],
  ['overviewSource: legacy && engine ? await engine.summaryState(id, summaryKey) : {},',
    'overviewSource: legacy && engine && p.id !== "qx" ? await engine.summaryState(id, summaryKey) : {},'],
  ['await engine.contextRevision(id, storedRows)',
    'await engine.contextRevision(id, storedRows, p.id !== "qx")'],
  ['if (!isolated && !task && policy.memory_mode === "legacy" && policy.history_scope === "session") {',
    'if (p.id !== "qx" && !isolated && !task && policy.memory_mode === "legacy" && policy.history_scope === "session") {'],
  ['const allFacts = !isolated && policy.include_facts ?',
    'const allFacts = p.id !== "qx" && !isolated && policy.include_facts ?'],
  ['const local = engine && !isolated ? await engine.localFacts(id) : { text: "" };',
    'const local = engine && !isolated && p.id !== "qx" ? await engine.localFacts(id) : { text: "" };'],
  ['let summary = policy.history_enabled && legacy',
    'let summary = p.id !== "qx" && policy.history_enabled && legacy'],
  ['? await shortContext(engine, id, shortKey, shortRows)',
    '? await shortContext(engine, id, shortKey, shortRows, p.id === "qx")'],
  ['short = await shortContext(engine, id, shortKey, shortRows);',
    'short = await shortContext(engine, id, shortKey, shortRows, p.id === "qx");'],
  ['const summaryOrigin = engine && !isolated ? await engine.summaryState(id, summaryId) : {};',
    'const summaryOrigin = engine && !isolated && p.id !== "qx" ? await engine.summaryState(id, summaryId) : {};'],
  ['zone, engine: !!engine && !isolated, local: local.text,',
    'zone, engine: !!engine && !isolated && p.id !== "qx", local: local.text,'],
  ['!(await shouldDeferShortToLong(',
    '!(p.id !== "qx" && await shouldDeferShortToLong('],
  ['if (!task && legacy && engine && !shortAttempted) {',
    'if (p.id !== "qx" && !task && legacy && engine && !shortAttempted) {'],
  ['const recalled = engine && !isolated ? await engine.search(id, text, {',
    'const recalled = engine && !isolated && p.id !== "qx" ? await engine.search(id, text, {'],
  ['const toolList = session.permission === "off" ? [] : tools.list().filter((item: any) => !allowed || allowed.has(item.function.name));',
    'const nativeMemoryTool = (name: string) => name === "qx_organize_memory" ? !session.qxMemoryTurn : p.id === "qx" && nativeMemoryToolName(name);\n      const toolList = session.permission === "off" ? [] : tools.list().filter(({function:{name}}: any) =>\n        (!allowed || allowed.has(name)) && !nativeMemoryTool(name));'],
  ['if (allowed && (!offeredNames.has(call.name) || !allowed.has(call.name) || tools.entries?.get(call.name) !== allowed.get(call.name)))',
    'if (call.name === "qx_organize_memory" && (!qxMeaning || !offeredNames.has(call.name))) throw Error("本轮没有可整理的原始记录。");\n'+
    '            if (nativeMemoryTool(call.name)) throw Error("千星记忆由当前私聊管理；旧会话事实工具未执行。");\n            if (allowed && (!offeredNames.has(call.name) || !allowed.has(call.name) || tools.entries?.get(call.name) !== allowed.get(call.name)))'],
  ['await engine.contextRevision(id, storedHistory)',
    'await engine.contextRevision(id, storedHistory, p.id !== "qx")'],
];
// QX's projected prefix must still match the native checkpoint's covered row count.
const shortSummaryEdits=[
  ['export const SHORT_SUMMARY_CHARS = 200;',
   'import {legacyShortEvidence} from '+JSON.stringify(new URL('../continuity/handoff-host.mjs',import.meta.url).href)+
   ';\nexport const SHORT_SUMMARY_CHARS = 200;'],
  ['if (valid && saved.last_offset && remaining.length)',
   'if (valid && saved.last_offset && remaining.length && !verifyCoverage)'],
  ['return { checkpoint, text: valid ? trim(saved.text || "", SHORT_SUMMARY_CHARS) : "", remaining };',
   'if (valid && verifyCoverage) {\n'+
   '    const text=legacyShortEvidence(id,rows.slice(0,index+(saved.last_offset?0:1)),SHORT_SUMMARY_CHARS);\n'+
   '    return {checkpoint:{...checkpoint,text},text,remaining};\n'+
   '  }\n  return { checkpoint, text: valid ? trim(saved.text || "", SHORT_SUMMARY_CHARS) : "", remaining };'],
  ['key: string, rows: any[]) {\n  const saved = engine ? await engine.summaryState(id, key) : { covered: 0 };',
    'key: string, rows: any[], verifyCoverage = false) {\n  const saved = engine ? await engine.summaryState(id, key) : { covered: 0 };'],
  ['saved.start_id === rows[0]?.id && index >= 0 &&',
    'saved.start_id === rows[0]?.id && index >= 0 &&\n    (!verifyCoverage || saved.covered === index + (saved.last_offset ? 0 : 1)) &&'],
];
const legacySummaryAdminEdits=[
  ['      views.push({ id, text, bytes: Buffer.byteLength(text), chars: Array.from(text).length,',
   '      if (personaId === "qx" && owner && mode === "short" && policy.memory_mode === "legacy" && available)\n'+
   '        statusMessage="旧摘要正文保留供核对，不直接带入；当前只从覆盖范围内的有效原话衔接。";\n'+
   '      views.push({ id, text, bytes: Buffer.byteLength(text), chars: Array.from(text).length,'],
];
const effectiveRows='function effectiveRows(session: string, rows: any[], state: { records: any[] }) {';
const memoryEdits=host=>[
  // History, search, diary validation and the review UI share this projection.
  [effectiveRows,'import {createLifeContextRows} from '+JSON.stringify(new URL('../continuity/extract.mjs',import.meta.url).href)+
    ';\nconst projectLifeRows = createLifeContextRows('+JSON.stringify(host??null)+');\nasync '+
    effectiveRows.replace(' }) {',' }, noteRows?: (id: string, rows: any[]) => Promise<any[]>) {')+
    '\n  rows = await projectLifeRows(rows, session);\n  if (noteRows) rows = await noteRows(session, rows);'],
  ['return effectiveRows(id, rows ?? await this.memory.readSession(id, Infinity, qxRewoundIds(state)), state);',
    'return effectiveRows(id, rows ?? await this.memory.readSession(id, Infinity, qxRewoundIds(state)), state, (this as any).qxSessionNoteRows);'],
  ['rows = effectiveRows(id, await this.memory.readSession(id), s);',
    'rows = await effectiveRows(id, await this.memory.readSession(id), s, (this as any).qxSessionNoteRows);'],
  ['effectiveRows(id, await this.memory.readSession(id), s).filter(row => diaryRowInScope(row, id, entry.scope));',
    '(await effectiveRows(id, await this.memory.readSession(id), s, (this as any).qxSessionNoteRows)).filter(row => diaryRowInScope(row, id, entry.scope));'],
  ['      readDocument: <Data = unknown>(id: string, key: string) => {',`
      ...(owner === "qx-life" ? {
        registerMeaning: (provide:(input:any)=>string|null|Promise<string|null>) => {
          check();
          const engine:any=this;
          engine.qxMeaning=provide;
          return ()=>{if(engine.qxMeaning===provide)delete engine.qxMeaning;};
        },
        meaningSources: async (session:string, ids?:string[]) => {
          check();
          if((await this.memory.qxSessionRoute(session)).binding===null)return [];
          const rows=(await this.contextRows(session)).filter((r:any)=>r.role==="user" && r.type==="message" && r.persona_id==="qx");
          check();
          if((await this.memory.qxSessionRoute(session)).binding===null)return [];
          if(!ids)return rows.slice(-96);
          const wanted=new Set(ids);
          return rows.filter((r:any,i:number)=>wanted.has(r.id)||rows.slice(i+1,i+3).some((near:any)=>wanted.has(near.id)));
        },
        lifeSources: async (id:string) => {
          check();
          const rows = await this.contextRows(id);
          const last = rows.findLast((r:any)=>r.type==="message");
          check();
          return {
            latest: last?.role==="assistant" && last.persona_id==="qx" && !last.context_scope &&
              last.channel==="web" && last.account==="local" && last.peer===id ? last.id : null,
            ids: rows.filter((r:any)=>r.type==="message" && r.role==="user" && r.origin?.plugin==="core" &&
              r.persona_id==="qx" && !r.context_scope && r.channel==="web" && r.account==="local" && r.peer===id).map((r:any)=>r.id),
          };
        },
        appendLifeContact: async (id:string, input:any) => {
          check();
          if(!input || !input.last || !input.binding || !/^web_[a-zA-Z0-9_-]+$/.test(id) ||
            typeof input.text!=="string" || !input.text.trim() || input.text.length>1800 ||
            !/^[a-f0-9-]{36}$/.test(input.turn)) return false;
          const line:any={type:"message",role:"assistant",qx_life_contact:true,id:"life_"+input.turn,
            session:id,channel:"web",account:"local",peer:id,origin:{channel:"web",plugin:"qx-life",action:"自主联系"},
            persona_id:"qx",text:input.text};
          await this.memory.appendEvent(line,{once:true,beforeLifeWrite: async()=>{
            const route=await this.memory.qxSessionRoute(id);
            const prior=(await this.contextRows(id)).findLast((r:any)=>r.type==="message");
            check();
            if(!route.current || route.binding!==input.binding || !prior || prior.id!==input.last ||
               prior.role!=="assistant" || prior.peer!==id || prior.channel!=="web" || prior.account!=="local" ||
               prior.persona_id!=="qx" || prior.context_scope) throw Error("生活会话发生变化");
            for(const k of ["persona_revision","persona_name","timezone","summary_id","context_policy"])line[k]=prior[k];
          }});
          return true;
        },
      } : {}),
      readDocument: <Data = unknown>(id: string, key: string) => {`],
  ['readSession: async (id: string, limit = 100, beforeId?: string) => {',
    'readSession: async (id: string, limit = 100, beforeId?: string, options?: {life?:boolean,quote?:string}) => {'],
  ['if (beforeId === undefined) return this.memory.readSession(id, count);',
    'if (owner === "qx-life" && options?.life === true) {\n          if (typeof options.quote === "string") return this.qxConversation(id,beforeId,options.quote);\n          return count ? (await this.contextRows(id)).slice(-count) : [];\n        }\n        if (beforeId === undefined) return this.memory.readSession(id, count);'],
  ['async contextRevision(id: string, rows?: any[]) {',
    'async contextRevision(id: string, rows?: any[], nativeFacts = true) {'],
  ['        s.facts.revision,','        nativeFacts ? s.facts.revision : null,'],
  ['        await this.memory.readFacts(),','        nativeFacts ? await this.memory.readFacts() : [],'],
  ['localFacts: async (id: string) => {\n        check();\n        return this.localFacts(id);',
    'localFacts: async (id: string, options?: {scopeOnly?:boolean}) => {\n        check();\n        if (owner === "qx-life") return this.memory.serial(async () => {\n          const route = await this.memory.qxSessionRoute(id);\n          check();\n          if (options?.scopeOnly === true) return route;\n          if (route.binding === null) throw Error("qx-unverified-native-fact-source");\n          return {...await this.localFacts(id), qxPrivateArchive:true};\n        });\n        return this.localFacts(id);'],
];

// A bind followed by a rebind between reads must not revive an old project grant.
const bindingEdits=[
  ['  appendEvent(line: any, options: { once?: boolean } = {}) {\n    return this.serial(async () => {',
    '  appendEvent(line: any, options: { once?: boolean; beforeLifeWrite?:()=>Promise<void> } = {}) {\n    return this.serial(async () => {\n      if(options.beforeLifeWrite) await options.beforeLifeWrite();'],
  ['  private async sessionIndex(): Promise<SessionIndex> {',
    '  async qxSessionRoute(id: string) {\n    const index = await this.sessionIndex();\n    const meta = indexSessionMeta(index, safeId(id));\n'+
    '    const epoch = meta?.qx_binding_epoch ?? "initial";\n    const binding = privateDocumentScope(meta) && typeof epoch === "string" ? epoch : null;\n'+
    '    return {current:index.current_session === id,binding};\n  }\n  private async sessionIndex(): Promise<SessionIndex> {'],
  ['index.sessions[other] = { ...meta, channel_bindings: bindings };',
    'index.sessions[other] = { ...meta, channel_bindings: bindings, qx_binding_epoch: randomUUID() };'],
  ['index.sessions[id] = { ...previous, channel_bindings: { ...previous?.channel_bindings, [key]: binding } };',
    'index.sessions[id] = { ...previous, channel_bindings: { ...previous?.channel_bindings, [key]: binding }, qx_binding_epoch: randomUUID() };'],
  ['import { createHash, randomUUID } from "node:crypto";',
    'import { createHash, randomUUID } from "node:crypto";\nimport {privateDocumentScope} from '+JSON.stringify(new URL('./qx-chat-documents.mjs',import.meta.url).href)+';'],
];

// Edit groups are the single source for both the production overlay and the
// maintenance inventory. Order here is replacement order in each host file.
const contextDiaryBudgetEdits=[
  ['diary_enabled: data.has("diary_enabled"),',
    'diary_enabled: data.has("diary_enabled"),\n          ...(data.has("budget_tokens") && { budget_tokens: Number(data.get("budget_tokens")) }),'],
];
const diaryCompressionEdits=[
  ['services.llm.chat({ provider: requestProvider, messages,',
    'services.llm.chat({ provider: requestProvider, messages, qxPromptChannel:"compression",'],
];
const personaMemoryEntryEdits=[
  ['    "独立事实优先保存称呼、长期偏好等稳定资料；一次饮食、运动或当日安排留在会话经历中，不自行写为常驻事实。用户明确要求长期记住的合适资料，用可用记忆工具保存，不要仅口头承诺；保存事实不等于设置提醒。",',
    '    "独立事实优先保存称呼、长期偏好等稳定资料；一次饮食、运动或当日安排留在会话经历中，不自行写为常驻事实。用户明确要求长期记住的合适资料，用当前可用的长期记忆入口保存，不要仅口头承诺；没有可用写入入口时，如实说明未能保存，不把口头答应当作已写入。保存事实不等于设置提醒。",'],
];

export function hostEditGroups(host) {
  const group=(file,module,feature,edits)=>({file,module,feature,edits});
  return [
    group('context.js','qx-memory-authority','diary-budget',contextDiaryBudgetEdits),
    group('app.js','qx-chat-rewind','rewindBrowserEdits',rewindBrowserEdits),
    group('app.js','qx-memory-authority','browserEdits',browserEdits),
    group('app.js','qx-chat-documents','documentBrowserEdits',documentBrowserEdits),
    group('app.js','qx-tool-activity','toolActivityBrowserEdits',toolActivityBrowserEdits),
    group('app.js','qx-shell-console','shellBrowserEdits',shellBrowserEdits),
    group('app.js','qx-prompt-console','promptBrowserEdits',promptBrowserEdits),
    group('llm.ts','qx-model-host','modelReplyEdits',modelReplyEdits),
    group('model-http.ts','qx-model-host','modelTransportEdits',modelTransportEdits),
    group('persona.ts','qx-memory-authority','personaMemoryEntryEdits',personaMemoryEntryEdits),
    group('runtime.ts','qx-prompt-host','promptPluginEdits',promptPluginEdits),
    group('context-material.ts','qx-memory-authority','contextClockEdits',contextClockEdits),
    group('context-material.ts','qx-prompt-host','promptContextEdits',promptContextEdits),
    group('memory-diary.ts','qx-memory-authority','diary-compression',diaryCompressionEdits),
    group('web.ts','qx-memory-authority','serverEdits',serverEdits),
    group('web.ts','qx-prompt-host','promptWebEdits',promptWebEdits),
    group('web.ts','qx-chat-rewind','rewindWebEdits',rewindWebEdits),
    group('web.ts','qx-chat-documents','documentServerEdits',documentServerEdits),
    group('web.ts','qx-tool-activity','toolActivityWebEdits',toolActivityWebEdits),
    group('session.ts','qx-memory-authority','chatEdits',chatEdits),
    group('session.ts','qx-model-host','modelSessionEdits',modelSessionEdits),
    group('session.ts','qx-prompt-host','promptSessionEdits',promptSessionEdits),
    group('session.ts','qx-chat-documents','documentSessionEdits',documentSessionEdits),
    group('session.ts','qx-tool-activity','toolActivitySessionEdits',toolActivitySessionEdits),
    group('turn-input.ts','qx-tool-activity','toolActivityInputEdits',toolActivityInputEdits),
    group('memory-lifecycle.ts','qx-memory-authority','shortSummaryEdits',shortSummaryEdits),
    group('memory-engine.ts','qx-chat-rewind','rewindEngineEdits',rewindEngineEdits),
    group('memory-engine.ts','qx-memory-authority','memoryEdits',memoryEdits(host)),
    group('memory.ts','qx-chat-rewind','rewindMemoryEdits',rewindMemoryEdits),
    group('memory.ts','qx-memory-authority','bindingEdits',bindingEdits),
    group('memory-admin.ts','qx-chat-rewind','rewindAdminEdits',rewindAdminEdits),
    group('memory-admin.ts','qx-memory-authority','legacySummaryAdminEdits',legacySummaryAdminEdits),
  ];
}

export async function prepareMemoryAuthority(root,host) {
  const editsByFile=new Map();
  for(const {file,edits} of hostEditGroups(host)) {
    if(!editsByFile.has(file))editsByFile.set(file,[]);
    editsByFile.get(file).push(...edits);
  }
  const contextScript=rewrite(await readFile(join(root,'core/ui/context.js'),'utf8'),editsByFile.get('context.js'),'context.js');
  const consoleScript=rewrite(await readFile(join(root,'core/ui/app.js'),'utf8'),editsByFile.get('app.js'),'app.js');
  const changes=new Map([...editsByFile].map(([file,edits])=>[pathToFileURL(join(root,'core',file)).href,edits]));
  const hooks=registerHooks({
    load(url,context,nextLoad){
      const value=nextLoad(url,context);
      const edits=changes.get(url);
      return edits?{...value,source:rewrite(Buffer.from(value.source).toString('utf8'),edits,url.slice(url.lastIndexOf('/')+1))}:value;
    },
  });
  return {consoleScript,contextScript,close:()=>hooks.deregister()};
}
