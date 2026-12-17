// Live progress is scoped to the web turn that actually called the registered tool.
// No provider payloads, diagnostics, new archive, or data writes.
export const toolActivityInputEdits=[
  ['  private resetHandler?: () => void;',
    '  private resetHandler?: () => void;\n  qxToolActivity?: (name: string, phase: "running" | "completed" | "failed" | "interrupted") => void;'],
];

export const toolActivityWebEdits=[
  ['          webInboxes.set(turnId, inbox);',
    '          if (req.socket.remoteAddress === "127.0.0.1" && isChatDocumentSession(data.session) && data.expectedSession === data.session) {\n            let toolSequence = 0;\n            inbox.qxToolActivity = (name, phase) => {\n              if (phase === "running") toolSequence++;\n              send({ type: "qx-tool-activity", turn: turnId, sequence: toolSequence, name, phase });\n            };\n          }\n          webInboxes.set(turnId, inbox);'],
];

export const toolActivitySessionEdits=[
  [
    '            const runTool = () => tools.call(\n              call.name,\n              JSON.parse(call.arguments),\n              mediaSignals.length ? { ...session, signal: toolSignal } : session,\n              call.id,\n              turn,\n            );',
    '            const runTool = async () => {\n              const args = JSON.parse(call.arguments);\n              const entry = tools.entries?.get(call.name);\n              const report = p.id === "qx" && route?.channel === "web" && route.account === "local" && route.peer === id &&\n                route.origin?.plugin === "core" && route.origin.channel === "web" && !route.sender && !route.senderProfile &&\n                !transient && !contextScope && privateDocumentScope(meta) && offeredNames.has(call.name) &&\n                typeof entry?.name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(entry.name) ? input?.qxToolActivity : undefined;\n              report?.(entry.name, "running");\n              let status: "completed" | "failed" = "failed";\n              try {\n                const receipt = await tools.call(call.name, args,\n                  mediaSignals.length ? { ...session, signal: toolSignal } : session, call.id, turn);\n                status = receipt.ok === true ? "completed" : "failed";\n                return receipt;\n              } finally { report?.(entry.name, status === "failed" && toolSignal.aborted ? "interrupted" : status); }\n            };',
  ],
];

const browser = String.raw`
const qxToolLabels = Object.freeze({running:"调用中",completed:"调用完成",failed:"调用失败",interrupted:"调用中断",unknown:"状态未确认"});
function paintQxToolActivity(app) {
  const body = $("messages")?.closest(".chat-body");
  if (!body) return;
  const group = app.qxToolActivity;
  const items = group?.session === app.state.session && app.state.status?.persona === "qx"
    ? [...group.items.values()].reverse() : [];
  let bar = $("qx-tool-activity");
  if (!items.length) { bar?.remove(); return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "qx-tool-activity";
    bar.innerHTML = '<span class="qx-tool-title"></span><ul tabindex="0" aria-label="当前窗口最近一轮的工具"></ul><span class="qx-tool-announce" role="status" aria-atomic="true"></span>';
    body.before(bar);
  }
  const current = items[0];
  bar.querySelector(".qx-tool-title").textContent = current.phase === "running" ? "工具" : "最近工具";
  const list = bar.querySelector("ul");
  list.innerHTML = items.map(({name,phase}) =>
    '<li data-phase="'+phase+'" title="'+e(name)+' · '+qxToolLabels[phase]+'"><b>'+e(name)+'</b><span>'+qxToolLabels[phase]+'</span></li>').join("");
  const announcement = bar.querySelector('[role="status"]');
  const next = current.name + " " + qxToolLabels[current.phase];
  if (announcement.textContent !== next) announcement.textContent = next;
}
function readQxToolActivity(app, data) {
  if (!app.state.chatBusy || !app.turn || data.turn !== app.turn || app.turnSession !== app.state.session ||
      app.state.status?.persona !== "qx" || !["running","completed","failed","interrupted"].includes(data.phase) ||
      typeof data.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(data.name) || !Number.isSafeInteger(data.sequence)) return;
  let group = app.qxToolActivity;
  if (group?.turn !== data.turn) app.qxToolActivity = group = {
    turn:data.turn, session:app.state.session, latest:0, items:new Map(),
  };
  const previous = group.items.get(data.name);
  if (data.phase === "running") {
    if (data.sequence <= group.latest) return;
    group.latest = data.sequence;
  } else if (previous?.sequence !== data.sequence || previous.phase !== "running") return;
  group.items.delete(data.name);
  group.items.set(data.name, {name:data.name, sequence:data.sequence, phase:data.phase});
  if (group.items.size > 5) group.items.delete(group.items.keys().next().value);
  if (app.state.page === "chat") paintQxToolActivity(app);
}
function endQxToolActivity(app) {
  const group = app.qxToolActivity;
  if (!group || group.turn !== app.turn) return;
  const active = [...group.items.values()].find(item => item.phase === "running");
  if (!active) return;
  active.phase = "unknown";
  if (app.state.page === "chat") paintQxToolActivity(app);
}
`;

export const toolActivityBrowserEdits=[
  ['const pages = {',browser+'const pages = {'],
  ['      if (data.type === "started") {',
    '      if (data.type === "qx-tool-activity") { readQxToolActivity(this,data); return; }\n      if (data.type === "started") {'],
  ['      if (data.type === "done" || data.type === "error") {',
    '      if (data.type === "done" || data.type === "error") {\n        endQxToolActivity(this);'],
  ['      if (kind === "chat" && this.state.chatBusy) {',
    '      if (kind === "chat" && this.state.chatBusy) {\n        endQxToolActivity(this);'],
  ['    this.state.chatBusy = true;\n    this.state.chatDraft = "";',
    '    this.qxToolActivity = null;\n    this.state.chatBusy = true;\n    this.state.chatDraft = "";'],
  ['      this.state.sessionContext = null;\n      // 换个会话',
    '      this.qxToolActivity = null;\n      this.state.sessionContext = null;\n      // 换个会话'],
  ['    this.state.messages = [];\n    this.detailsOpen = new Set();',
    '    this.qxToolActivity = null;\n    this.state.messages = [];\n    this.detailsOpen = new Set();'],
  ['    this.ensureChatScroll();\n    this.renderOutline();\n    if (this.pendingRestore)',
    '    this.ensureChatScroll();\n    paintQxToolActivity(this);\n    this.renderOutline();\n    if (this.pendingRestore)'],
  ['        app.detailsOpen=new Set();\n        delete app.state.sessionNotice[session];',
    '        app.qxToolActivity = null;\n        app.detailsOpen=new Set();\n        delete app.state.sessionNotice[session];'],
];

export const toolActivityCSS = String.raw`
#qx-tool-activity { display:flex; align-items:center; gap:9px; padding:3px 16px; min-width:0;
  border-bottom:1px solid var(--line); background:color-mix(in srgb,var(--accent-soft) 42%,white); color:var(--text); font-size:11px; }
#qx-tool-activity .qx-tool-title { flex:none; color:var(--muted); }
#qx-tool-activity ul { display:flex; gap:7px; align-items:center; min-width:0; max-width:100%; margin:0; padding:3px 0;
  overflow-x:auto; overscroll-behavior-inline:contain; list-style:none; }
#qx-tool-activity li { flex:none; display:flex; align-items:center; gap:6px; padding:2px 8px;
  border:1px solid var(--line); border-radius:999px; background:white; white-space:nowrap; }
#qx-tool-activity li b { overflow:hidden; text-overflow:ellipsis; max-width:min(40vw,22ch); font-weight:600; font-family:ui-monospace,monospace; }
#qx-tool-activity [data-phase=running] span { color:#4b3999; }
#qx-tool-activity [data-phase=completed] span { color:#24624e; }
#qx-tool-activity [data-phase=failed] span { color:#9c2d52; }
#qx-tool-activity [data-phase=interrupted] span { color:#855c13; }
#qx-tool-activity .qx-tool-announce { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
@media(max-width:640px) { #qx-tool-activity { padding-inline:9px; gap:5px; } }
`;
