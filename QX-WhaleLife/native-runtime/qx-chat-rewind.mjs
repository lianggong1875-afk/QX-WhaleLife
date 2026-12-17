// Reuse WhaleLife's atomic event-state exclusions, with a desktop-only
// provenance tag so ordinary plugin exclusions do not change the transcript.
const view = String.raw`
function offerQxChatRewind(app, id) {
  const {session,qxHistoryRevision:revision}=app.state;
  if(app.state.chatBusy||app.sessionChanging)return app.toast("等当前回复结束后再回退。",true);
  const draftNotice="输入框里还有草稿或附件，请先处理，再回退。";
  const hasDraft=()=>{
    const files=typeof qxChatFiles==="undefined"?null:qxChatFiles.draft(app);
    return app.state.chatDraft?.trim()||app.composerImages().length||app.state.decodingBySession?.[session]||
      files?.reading||files?.files.length;
  };
  if(hasDraft())return app.toast(draftNotice,true);
  const message=app.state.messages.find(row=>row.id===id&&row.qxRewind);
  if(!revision||!message)return;
  const firstLine=String(message.text??"").trim().split(/\r?\n/u,1)[0];
  const target=firstLine&&!/^\[\[(?:img|voice):/u.test(firstLine)?clip(firstLine,80):"附件消息";
  app.dialog("回退到这条消息",
    '<p class="qx-chat-rewind-target"><strong>'+e(target)+'</strong></p><p>这条消息和之后的对话将从当前会话及后续上下文移除，文字会放回输入框，不会重发。</p>'+
    '<p class="hint">原档仍保留。附件需要重新选择；已另外保存的记忆、作品和已经执行的动作不撤销。</p>',
    async ()=>{
      if(session!==app.state.session||revision!==app.state.qxHistoryRevision||app.state.chatBusy||app.sessionChanging)
        throw Error("会话已变化，请重新选择要回退的消息。");
      if(hasDraft())throw Error(draftNotice);
      app.sessionChanging=true;
      app.updateChatControls();
      let applied=false;
      try {
        const result=await api("/api/session/rewind",{session,id,revision,confirmed:true});
        applied=true;
        app.detailsOpen=new Set();
        delete app.state.sessionNotice[session];
        app.pendingScrollBottom=true;
        const current=(await api("/api/session/current")).id;
        await app.syncSession({id:current},{adopt:true});
        if(app.state.session===session)app.state.chatDraft=result.draft;
        app.render();
        if(app.state.session===session)requestAnimationFrame(()=>$("chat-input")?.focus({preventScroll:true}));
        app.toast(result.hasImages||message.documents?.length?"已回退。需要的附件请重新选择。":"已回退，可以修改后再发。");
      } catch(error) {
        if(!applied)throw error;
        app.toast("回退已保存，但界面未能刷新，请刷新后查看。",true);
      } finally {
        app.sessionChanging=false;
        app.updateChatControls();
      }
    },"确认回退");
}
`;
export const rewindCSS=String.raw`
#messages .qx-chat-rewind {
  position: relative; display: grid; place-items: center; width: 30px; height: 30px; margin: .25rem 0 0 auto;
  padding: 0; border: 0; border-radius: 8px; background: transparent; color: #716990; font-size: 17px; line-height: 1;
}
#messages .qx-chat-rewind:is(:hover,:focus-visible) { background: var(--surface); color: var(--accent); }
#messages .qx-chat-rewind:is(:hover,:focus-visible)::after {
  content: attr(data-tip); position: absolute; z-index: 1; inset-inline-end: calc(100% + 4px); white-space: nowrap;
  padding: 4px 7px; border-radius: 5px; background: var(--text); color: var(--surface); font-size: 11px; pointer-events: none;
}
@media (pointer: coarse) { #messages .qx-chat-rewind { width: 44px; height: 44px; } }
.qx-chat-rewind-target { margin-bottom: .65rem; overflow-wrap: anywhere; }
body:has(#chat-form) #toast[role="status"]:not([tabindex], :has(*)) {
  inset: 12px auto auto 50%; translate: -50%; width: max-content; pointer-events: none;
}
`;
export const rewindBrowserEdits=[
  ['this.reply?.reasoning && typeof data.messageId', 'this.reply && typeof data.messageId'],
  ['const pages = {',view+'const pages = {'],
  ['    this.content.addEventListener("click", event => {',
    '    this.content.addEventListener("click", event => {\n      const detail=event.target.closest("[data-qx-detail]");\n      if(detail)return showQxDetail(this,detail.dataset.qxDetail);\n      const rewind=event.target.closest("[data-qx-rewind]");\n      if(rewind)return offerQxChatRewind(this,rewind.dataset.qxRewind);'],
  ['    this.state.messages = messageRows(page.items, page.positions);',
    '    this.state.qxHistoryRevision = page.qxHistoryRevision;\n    this.state.messages = messageRows(page.items, page.positions);'],
  ['        role: row.role,\n        text: row.text,',
    '        role: row.role,\n        qxRewind: row.role==="user" && row.persona_id==="qx" && row.channel==="web" && row.account==="local" && row.origin?.channel==="web" && typeof row.id==="string" && !String(row.external_message_id||"").startsWith("nudge_"),\n        text: row.text,'],
  ['</div></div>\x60,\n      );\n    });\n    box.innerHTML = parts.join("");',
    '${m.role==="assistant" && m.id && this.state.status.persona==="qx" ? \x60<button class="qx-detail" type="button" data-qx-detail="${e(m.id)}">本轮详情</button>\x60 : ""}${m.qxRewind && this.state.status.persona==="qx" && this.state.qxHistoryRevision && !this.state.chatBusy ? \x60<button class="qx-chat-rewind" type="button" data-qx-rewind="${e(m.id)}" aria-label="回退到这条消息" data-tip="回退"><span aria-hidden="true">↶</span></button>\x60 : ""}</div></div>\x60,\n      );\n    });\n    box.innerHTML = parts.join("");'],
];

const memoryMembers=String.raw`
  qxReadRewound?: (id: string) => Promise<ReadonlySet<string> | undefined>;
  async qxCurrentWebSelection() { return (await this.sessionIndex()).current_session; }
  async qxHistoryVersion(id: string, rewound: ReadonlySet<string>) {
    return (await this.indexedEpisodes(id)).total + ":" + rewound.size;
  }
`;
export const rewindMemoryEdits=[
  ['  private episodeIndexes = new Map<string, EpisodeIndex>();',memoryMembers+'  private episodeIndexes = new Map<string, EpisodeIndex>();'],
  ['async readSession(id: string, limit = Infinity) {',
    'async readSession(id: string, limit = Infinity, rewound?: ReadonlySet<string>) {\n    rewound ??= await this.qxReadRewound?.(id);'],
  ['    return result.slice(-limit);','    return (rewound?.size ? result.filter(row => !rewound!.has(row?.id)) : result).slice(-limit);'],
  ['  async readConversationPage(id: string, limit: number, before?: number) {',
    '  async readConversationPage(id: string, limit: number, before?: number) {\n    const rewound = await this.qxReadRewound?.(id);'],
  ['          const key = projected?.id ?? row.id;','          const key = projected?.id ?? row.id;\n          if (rewound?.has(key)) continue;'],
  ['      items: newest.map(entry => entry.row), positions: newest.map(entry => entry.at), total,',
    '      items: newest.map(entry => entry.row), positions: newest.map(entry => entry.at), total,\n      ...(rewound && { qxHistoryRevision: total + ":" + rewound.size }),'],
];

const engineFns=String.raw`
const qxPrivateDesktopId = (id: unknown) => typeof id === "string" && /^web_[a-f0-9]{32}$/.test(id);
const qxRewoundIds = (s: {records:any[]}) => new Set<string>(s.records.filter(r =>
  r.kind === "event-state" && r.qx_rewind === true && r.context_excluded === true).map(r => r.id));
const qxRewindConflict = (message: string) => Object.assign(Error(message), {status:409});
`;
const engineMethod=String.raw`
  async qxRewindWebTurn(input: any, check: (rows?: any[]) => void, settle: () => Promise<void>) {
    const {session:id,id:target,revision,confirmed}=input ?? {};
    if(!qxPrivateDesktopId(id)||typeof target!=="string"||!target||target.length>200||
       typeof revision!=="string"||!/^\d+:\d+$/.test(revision)||confirmed!==true)
      throw Object.assign(Error("请明确选择当前会话中的一条本人消息，再确认回退。"),{status:400});
    if(await this.memory.qxCurrentWebSelection()!==id)
      throw qxRewindConflict("已切换会话，请重新选择要回退的消息。");
    check();
    let release;
    try { release=this.inputEditGuard(id); }
    catch { throw qxRewindConflict("正在处理这段对话，请等回复结束后再回退。"); }
    try {
      await settle();
      return await this.update(id, async s=>{
        const meta=await this.memory.sessionMeta(id),links=meta?.channel_bindings;
        if(!meta||meta.deleted||await this.memory.qxCurrentWebSelection()!==id||
          links!==undefined&&(!links||typeof links!=="object"||Array.isArray(links)||Object.keys(links).length))
          throw qxRewindConflict("只可回退当前未绑定其他渠道的桌面私聊。");
        const hidden=qxRewoundIds(s);
        if(await this.memory.qxHistoryVersion(id,hidden)!==revision)
          throw qxRewindConflict("会话已有新变化，请刷新后再选择。");
        const rows=await this.memory.readSession(id,Infinity,hidden),at=rows.findIndex(row=>row?.id===target);
        const first=rows[at];
        if(first?.type!=="message"||first.role!=="user"||first.origin?.channel!=="web"||
          String(first.external_message_id??"").startsWith("nudge_"))
          throw qxRewindConflict("请选择本人已发送的消息，不包含本轮补充或其他渠道消息。");
        const tail=rows.slice(at);
        const ids=new Set<string>();
        for(const row of tail){
          if(!row||row.session!==id||row.channel!=="web"||row.account!=="local"||row.persona_id!=="qx"||
             !["message","tool"].includes(row.type)||typeof row.id!=="string"||!row.id||ids.has(row.id)||
             row.type==="message"&&(!["user","assistant"].includes(row.role)||row.origin?.channel!=="web"))
            throw qxRewindConflict("这段历史夹有其他来源或无法确认的记录，没有回退。");
          ids.add(row.id);
        }
        if(rows.slice(0,at).some(row=>ids.has(row?.id)))
          throw qxRewindConflict("会话存在重复记录编号，没有回退。");
        const states=new Map(s.records.map(r=>[r.id,r]));
        const atTime=new Date().toISOString();
        for(const id of ids){
          let row=states.get(id);
          if(row&&row.kind!=="event-state")throw qxRewindConflict("消息与记忆编号冲突，没有回退。");
          if(!row){row={id,kind:"event-state",status:"active",pinned:false};s.records.push(row);}
          Object.assign(row,{context_excluded:true,qx_rewind:true,excluded_by:"qx-desktop-rewind",excluded_at:atTime});
        }
        for(const r of s.records)if(r.kind==="cognition"&&r.evidence?.some((id:string)=>ids.has(id)))
          Object.assign(r,{context_excluded:true,excluded_by:"qx-desktop-rewind",excluded_at:atTime});
        s.trace={query:"",selected:[],estimated_tokens:0};
        const text=typeof first.text==="string"?first.text:"";
        const draft=text.replace(/(?:^|\n)\[\[(?:img|voice):[^\]\n]+\]\](?=\n|$)/gu,"").trim();
        check(tail);
        return {draft,hasImages:draft!==text.trim(),count:tail.filter(r=>r.type==="message").length};
      });
    } finally { release(); }
  }
`;
export const rewindEngineEdits=[
  ['const inputVersions = (state: { records: any[] }) => {',engineFns+'const inputVersions = (state: { records: any[] }) => {'],
  ['  constructor(memory: Memory) {\n    this.memory = memory;\n  }',
    '  constructor(memory: Memory) {\n    this.memory = memory;\n    memory.qxReadRewound = async id => qxPrivateDesktopId(id) ? qxRewoundIds(await this.readStateFile(id)) : undefined;\n  }'],
  ['  async state(id: string) {\n    await this.valid(id);\n    const s = await this.json',
    '  async state(id: string) {\n    await this.valid(id);\n    return this.readStateFile(id);\n  }\n  private async readStateFile(id: string) {\n    const s = await this.json'],
  ['  async contextRows(id: string, rows?: any[]) {\n    return effectiveRows(id, rows ?? await this.memory.readSession(id), await this.state(id));\n  }',
    '  async contextRows(id: string, rows?: any[]) {\n    const state = await this.state(id);\n    return effectiveRows(id, rows ?? await this.memory.readSession(id, Infinity, qxRewoundIds(state)), state);\n  }'],
  ['  private async excludeInputs(',engineMethod+'  private async excludeInputs('],
];

export const rewindAdminEdits=[
  ['    return {\n      items,\n      warnings,\n      bytes,',
    '    const rewound=await this.memory.qxReadRewound?.(id);\n    return {\n      items: rewound?.size ? items.filter(item=>!rewound.has(item.id)) : items,\n      warnings,\n      bytes,'],
];

const webRoute=String.raw`
      if (req.method === "POST" && memoryUrl.pathname === "/api/session/rewind") {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
          return send(415, {error:"请使用 JSON 确认回退。"});
        if (req.headers.origin && req.headers.origin !== new URL(access.localUrl).origin)
          return send(403, {error:"只接受本机控制台。"});
        if (config.channels.web.persona !== "qx" || typeof services.qxRewindWebTurn !== "function")
          return send(409, {error:"请打开千星桌面私聊后再回退。"});
        return send(200, await services.qxRewindWebTurn(await body(req,4096)));
      }
`;
export const rewindWebEdits=[
  ['      if (memoryUrl.pathname === "/api/session/list" && req.method === "GET") {',
    webRoute+'      if (memoryUrl.pathname === "/api/session/list" && req.method === "GET") {'],
];
