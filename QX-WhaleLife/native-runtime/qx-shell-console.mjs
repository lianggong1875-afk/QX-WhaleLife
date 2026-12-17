// First-party QX console presentation only. No service calls, auth, saved UI
// preferences or extra routes. Browser code is evaluated in the pinned console.
function bindConsole(css) {
  const shell=document.getElementById('shell'), sidebar=document.getElementById('sidebar');
  const workspace=shell?.querySelector('.workspace'), menu=document.getElementById('menu-toggle');
  const scrim=document.getElementById('sidebar-scrim'), extensions=document.getElementById('extension-nav');
  const extras=extensions?.parentElement, primary=sidebar?.querySelector('nav[aria-label="主要导航"]');
  const admin=sidebar?.querySelector('nav[aria-label="管理导航"]');
  const chat=primary?.querySelector('a[data-page="chat"]'), memory=admin?.querySelector('a[data-page="memory"]');
  const brand=sidebar?.querySelector('.brand'), brandLabel=brand?.lastElementChild, mark=brand?.firstElementChild;
  if(![shell,sidebar,workspace,menu,scrim,extensions,extras,primary,admin,chat,memory,brandLabel,mark,
      primary?.previousElementSibling,admin?.previousElementSibling].every(Boolean))return ()=>{};
  const node=(tag,cls,text)=>{
    const el=document.createElement(tag);if(cls)el.className=cls;if(text)el.textContent=text;return el;
  };
  const stroke=(paths)=>{
    const ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('class','icon');
    svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
    svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.65');
    svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
    for(const d of paths){const path=document.createElementNS(ns,'path');path.setAttribute('d',d);svg.append(path);}
    return svg;
  };
  const cssNode=node('style');
  cssNode.textContent=css;
  document.head.append(cssNode);
  mark.removeAttribute('data-whale');
  mark.replaceChildren(stroke(['M12 2.5c.4 5.9 3.6 9.1 9.5 9.5-5.9.4-9.1 3.6-9.5 9.5C11.6 15.6 8.4 12.4 2.5 12 8.4 11.6 11.6 8.4 12 2.5Z','M18 4v4m-2-2h4']));
  brandLabel.replaceChildren(document.createTextNode('千星工作台'),node('small','', '由 WhaleLife 提供运行环境'));
  brand.setAttribute('aria-label','千星工作台，打开概览');
  const close=node('button','icon-btn qx-nav-close');
  close.type='button';close.setAttribute('aria-label','关闭导航');
  close.append(stroke(['m6 6 12 12M18 6 6 18']));brand.after(close);
  primary.setAttribute('aria-label','设置与管理');
  primary.previousElementSibling.textContent='设置与管理';
  // These are the real upstream links; all their hrefs and the model count ID stay unchanged.
  for(const page of ['bindings','personas','models','plugins','logs','overview']){
    const entry=sidebar.querySelector('a[data-page="'+page+'"]');
    if(entry)primary.append(entry);
  }
  admin.previousElementSibling.remove();admin.remove();
  if(window.chrome?.webview?.postMessage&&window.chrome.webview.addEventListener){
    const desktop=node('a');
    desktop.setAttribute('role','button');desktop.tabIndex=0;
    desktop.append(stroke(['M3 4h18v12H3zM8 20h8m-4 0v-4']),node('span','','窗口与后台'));
    desktop.onclick=()=>{dismiss();window.chrome.webview.postMessage('qx.desktop.options');};
    desktop.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();desktop.click();}};
    function available({data}){
      if(data!=='qx.desktop.available')return;
      window.chrome.webview.removeEventListener('message',available);
      primary.append(desktop);
    }
    window.chrome.webview.addEventListener('message',available);
    window.chrome.webview.postMessage('qx.desktop.probe');
  }
  const offline=node('span','qx-offline','云端离线');
  offline.append(node('span','',' · 本机资料仍可用'));
  offline.title='当前网络已断开。云端对话暂不可用，本机资料和菜圃仍可查看。';
  offline.setAttribute('role','status');
  workspace.querySelector('.topbar-left')?.append(offline);
  function network(){offline.hidden=navigator.onLine!==false;}
  window.addEventListener('offline',network);window.addEventListener('online',network);network();
  extras.firstElementChild.textContent='常用';
  primary.previousElementSibling.before(extras);
  extensions.setAttribute('aria-label','日常与资料入口');
  const daily=node('div','qx-daily-nav');
  daily.id='qx-daily-nav';daily.setAttribute('role','group');daily.setAttribute('aria-label','日常');
  const side=node('div','qx-extra-nav');
  side.setAttribute('role','group');side.setAttribute('aria-label','资料与插件入口');
  const sideTitle=node('div','nav-group qx-extra-title','资料与插件');
  const artFront={
    life:['M3.5 10 12 3.5l8.5 6.5M5.5 9v11h13V9M10 20v-6h4v6'],
    qq:['M7 5h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-4l-5 3v-3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3ZM8 11h.02m4 0h.02m4 0h.02'],
  };
  const pathKey=part=>'extension:'+encodeURIComponent('/plugins/qx-life/'+part);
  const designated=[['life',pathKey('life.html')],['qq',pathKey('qq.html')]];
  const qxRoutes=new Set([pathKey('life.html'),pathKey('qq.html'),pathKey('assets.html'),pathKey('starmap/starmap.html')]);
  chat.dataset.qxDestination='chat';memory.dataset.qxDestination='memory';
  memory.firstElementChild?.replaceWith(stroke(['M5 5h12a2 2 0 0 1 2 2v12H7a2 2 0 0 1-2-2V5Zm0 12a2 2 0 0 1 2-2h12M9 9h6m-6 3h4']));

  // A mobile drawer has the same targets as the desktop rail. Inert prevents
  // tabbing into a closed drawer or hidden workspace, not use of a page.
  const mobile=matchMedia('(max-width: 760px)');
  const getDrawer=()=>mobile.matches&&document.body.classList.contains('sidebar-open');
  let open=false,openedHash='';
  menu.setAttribute('aria-controls','sidebar');
  function syncDrawer(){
    const active=getDrawer(), collapsed=!mobile.matches&&document.body.classList.contains('collapsed');
    if(!mobile.matches&&document.body.classList.contains('sidebar-open')){
      document.body.classList.remove('sidebar-open');scrim.hidden=true;
    }
    menu.setAttribute('aria-expanded',String(mobile.matches?active:!collapsed));
    sidebar.inert=mobile.matches?!active:collapsed;
    workspace.inert=active;
    if(active&&!open){openedHash=location.hash;sidebar.scrollTop=0;close.focus({preventScroll:true});}
    else if(!active&&open){
      if(openedHash!==location.hash)document.getElementById('content')?.focus({preventScroll:true});
      else menu.focus({preventScroll:true});
    }
    open=active;
  }
  function dismiss(){
    if(!getDrawer())return;
    document.body.classList.remove('sidebar-open');scrim.hidden=true;syncDrawer();
  }
  close.onclick=dismiss;
  sidebar.addEventListener('click',event=>{
    const link=event.target.closest('a[href^="#"]');
    if(!event.defaultPrevented&&event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&
        link&&link.hash===location.hash)dismiss();
  });
  new MutationObserver(syncDrawer).observe(document.body,{attributes:true,attributeFilter:['class']});
  mobile.addEventListener('change',syncDrawer);
  document.addEventListener('keydown',event=>{
    if(!getDrawer()||event.defaultPrevented||document.querySelector('.plugin-nav-menu:popover-open, dialog[open]'))return;
    if(event.key==='Escape'){event.preventDefault();dismiss();return;}
    if(event.key!=='Tab')return;
    const targets=[...sidebar.querySelectorAll('button:not([disabled]),a[href],a[role=button]')].filter(el=>el.getClientRects().length);
    if(!targets.length)return;
    const edge=event.shiftKey?targets[0]:targets.at(-1);
    if(document.activeElement===edge){event.preventDefault();(event.shiftKey?targets.at(-1):targets[0]).focus();}
  });
  shell.dataset.qxShell='ready';
  syncDrawer();

  let wallpaper,loadedWallpaper=false;
  return app=>{
    if(wallpaper)wallpaper.sync();
    else if(!loadedWallpaper&&app.authenticated&&app.state.status?.persona==='qx'){
      loadedWallpaper=true;
      void import('/plugins/qx-life/wallpaper-ui.js').then(({mountWallpaperConsole})=>{
        wallpaper=mountWallpaperConsole(app);wallpaper.sync();
      }).catch(()=>{});
    }
    // Upstream creates fresh extension anchors when its registry/pins change.
    // Adopt those anchors only on that rebuild. Staying inside #extension-nav
    // preserves menu handlers, labels, ordering, drag/focus and deep links.
    if(!extensions.contains(daily)){
      const existing=[...extensions.querySelectorAll('a[data-page]')];
      const moved={};
      for(const [kind,key] of designated){
        const link=existing.find(a=>a.dataset.page===key&&a.dataset.pinPlugin==='qx-life');
        if(!link)continue;
        link.dataset.qxDestination=kind;
        link.querySelector(':scope > .icon')?.replaceWith(stroke(artFront[kind]));
        moved[kind]=link;
      }
      daily.replaceChildren(...[chat,moved.life,memory,moved.qq].filter(Boolean));
      side.replaceChildren(...existing.filter(a=>!Object.values(moved).includes(a)));
      sideTitle.hidden=!side.childElementCount;side.hidden=!side.childElementCount;
      extensions.replaceChildren(daily,sideTitle,side);
    }
    extras.hidden=false;
    shell.classList.toggle('qx-feature-page',qxRoutes.has(app.state.page)||
      app.state.page==='memory'&&app.state.status?.persona==='qx');
  };
}
function bindProjectLookup() {
  let view;
  const owns=app=>app.authenticated&&['127.0.0.1','localhost'].includes(location.hostname)&&app.state.page==='chat'&&
    app.state.status?.persona==='qx'&&/^web_[a-f0-9]{32}$/u.test(app.state.session??'');
  function closed(app){
    if(view?.app===app){view.controller.abort();view=undefined;}
  }
  function clear(){
    const old=view;
    if(!old)return;
    closed(old.app);
    if(old.target.isConnected&&document.getElementById('dialog')?.open)old.app.closeDialog();
  }
  const invalidate=()=>clear();
  const changes=new BroadcastChannel('qx-local-dsh-progress');
  changes.addEventListener('message',invalidate);
  window.addEventListener('hashchange',invalidate);
  window.addEventListener('blur',invalidate);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});
  const match=text=>{
    const words=text.normalize('NFKC').replace(/\s|[？?。!！]+$/gu,'').toLowerCase();
    return /^(?:请)?(?:(?:帮我|给我)?(?:查(?:一下|看)?|看看|看一下)(?:当前|最近)?dsh(?:的)?(?:工程|项目)?(?:的)?进度(?:吧|吗)?|dsh(?:的)?(?:工程|项目)?(?:的)?(?:进度(?:呢|怎么样|如何|到哪了)|到哪(?:一步)?了))$/u.test(words);
  };
  async function show(app){
    if(!owns(app))return app.toast('请在当前千星的本机私聊查看。',true);
    clear();
    const session=app.state.session,controller=new AbortController(),connection=app.chatWS;
    app.dialog('DSH 工程进度','<p id="qx-local-project-note" role="status">正在查看…</p>'+
      '<p class="hint">仅在本机临时显示，不发送给模型，也不写入聊天。</p>');
    const target=document.getElementById('qx-local-project-note');
    const request={app,session,controller,target,connection};
    view=request;
    const valid=()=>view===request&&owns(app)&&session===app.state.session&&connection===app.chatWS&&target.isConnected;
    try{
      const {result}=await api('/plugins/qx-life/local-dsh-progress',{session},controller.signal);
      if(!valid())return;
      if(!result){target.textContent='当前没有已授权的工程来源。可在「工程委托」中选择。';return;}
      const statuses={ended:'一轮已结束',failed:'一轮遇到错误',stopped:'一轮未走完'};
      const at=result.activity?.at;
      const date=Number.isFinite(at)?new Intl.DateTimeFormat('zh-CN',{
        timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'
      }).format(at):'';
      target.textContent=[result.label,date?'最近观察：'+statuses[result.activity.status]+' · '+date:'尚无可显示的回合。',
        result.note,''].filter(Boolean).join('\n');
    }catch(error){
      if(valid()&&!controller.signal.aborted)target.textContent=error.status===403||error.status===409?
        '当前会话已变化，未显示进度。':'暂时没有读到本机工程进度，请重新查看。';
    }
  }
  function bind(app){
    if(view?.app===app&&(!owns(app)||app.state.session!==view.session))clear();
    if(!owns(app))return;
    const header=app.content.querySelector('.chat-header');
    if(!header||header.querySelector('[data-qx-project-lookup]'))return;
    const button=document.createElement('button');
    button.type='button';button.className='btn small';button.dataset.qxProjectLookup='';
    button.textContent='DSH 进度';button.setAttribute('aria-label','本机查看 DSH 工程进度');
    button.onclick=()=>void show(app);
    header.querySelector('a.btn')?.before(button);
  }
  function consume(app,text,hasFiles){
    if(app.state.status?.persona!=='qx'||!match(text))return false;
    if(hasFiles){app.toast('本机查看进度不发送附件。请用按钮查看，或另发附件。',true);return true;}
    if(!owns(app)){app.toast('请在当前千星的本机私聊查看。',true);return true;}
    app.state.chatDraft='';document.getElementById('chat-input').value='';
    void show(app);return true;
  }
  return {bind,clear,closed,consume};
}
const shellCss = `
#qx-local-project-note{white-space:pre-line;overflow-wrap:anywhere}
#shell[data-qx-shell=ready]{--accent:#5346a9;--accent-hover:#43368d;--accent-soft:#eeebfc;--muted:#5f6477;
  --bg:#f5f5fa;--line:#e0e0ee;--text:#24253c;color:var(--text);background:var(--bg)}
#shell[data-qx-shell=ready] .sidebar{padding:18px 14px 15px;background:#fbfaff}
#shell[data-qx-shell=ready] .brand{gap:11px;padding:5px 4px 18px;font-size:19px;line-height:1.18;letter-spacing:0}
#shell[data-qx-shell=ready] .brand small{color:var(--muted);font-size:11px;letter-spacing:0;margin:3px 0 0}
#shell[data-qx-shell=ready] .brand .brand-mark{width:36px;height:36px;color:#5645a7;background:#ebe6fd;border-radius:11px}
#shell[data-qx-shell=ready] .brand .brand-mark svg{width:25px;height:25px}
#shell[data-qx-shell=ready] #extension-nav-group > .nav-group,
#shell[data-qx-shell=ready] .qx-extra-title,
#shell[data-qx-shell=ready] .sidebar > .nav-group{font-size:11px;font-weight:650;letter-spacing:.09em;color:#565c74;padding:9px 9px 6px}
#shell[data-qx-shell=ready] .sidebar > .nav-group{border-top:1px solid var(--line);margin-top:12px;padding-top:13px}
#shell[data-qx-shell=ready] #extension-nav,#shell[data-qx-shell=ready] .sidebar > nav,
#shell[data-qx-shell=ready] :is(.qx-daily-nav,.qx-extra-nav){display:grid;gap:3px}
#shell[data-qx-shell=ready] :is(.qx-extra-title,.qx-extra-nav)[hidden]{display:none}
#shell[data-qx-shell=ready] .sidebar nav a{min-height:36px;min-width:0;padding:7px 10px;gap:9px;line-height:1.45;
  font-size:13px;color:#4e5269;border:1px solid transparent;border-radius:8px}
#shell[data-qx-shell=ready] .sidebar nav a:hover{background:#f0eef9}
#shell[data-qx-shell=ready] .sidebar nav a:focus-visible{outline-offset:-2px}
#shell[data-qx-shell=ready] .sidebar nav a[aria-current=page]{background:var(--accent-soft);color:#413484;font-weight:650;border-color:#ded8f2}
#shell[data-qx-shell=ready] .sidebar nav a.active:before{top:8px;bottom:8px;left:0;border-radius:5px;width:3px}
#shell[data-qx-shell=ready] .qx-daily-nav a{min-height:43px;font-size:14px;font-weight:610;color:var(--text)}
#shell[data-qx-shell=ready] .sidebar nav a>.icon{width:18px;height:18px}
#shell[data-qx-shell=ready] .sidebar-bottom{margin-top:auto;padding:13px 7px 0;color:var(--muted)}
#shell[data-qx-shell=ready] .sidebar-bottom small{color:var(--muted)}
#shell[data-qx-shell=ready] .topbar-left:has(.qx-offline:not([hidden])) .breadcrumb{display:none}
#shell[data-qx-shell=ready] .qx-offline:not([hidden]){padding:5px 8px;color:#704819;background:#fff1d4;font-size:13px;border-radius:8px}
@media(max-width:960px){#shell[data-qx-shell=ready] .qx-offline span{display:none}}
#shell[data-qx-shell=ready] .sidebar nav a[role=button]{cursor:pointer}
#shell[data-qx-shell=ready] .topbar{background:#fbfaff;border-color:var(--line);gap:8px;min-width:0}
#shell[data-qx-shell=ready] .topbar-left,#shell[data-qx-shell=ready] .breadcrumb{min-width:0;gap:8px}
#shell[data-qx-shell=ready] .topbar :is(.icon-btn,.avatar){flex:none}
#shell[data-qx-shell=ready] .breadcrumb{white-space:nowrap;overflow:hidden;color:var(--muted)}
#shell[data-qx-shell=ready] .breadcrumb strong{overflow:hidden;text-overflow:ellipsis;color:var(--text);font-weight:610}
#shell[data-qx-shell=ready] .topbar-right{flex:none}
#shell[data-qx-shell=ready] .avatar{background:var(--accent-soft);color:var(--accent)}
#shell[data-qx-shell=ready] .qx-nav-close{display:none}
/* Match the host's chat viewport strategy: resize the QX page shell so
   the iframe owns content scrolling, without masking document overflow. */
#shell[data-qx-shell=ready].qx-feature-page .workspace:has(> #content > .extension-panel){
  height:100dvh;min-height:0;display:grid;grid-template-rows:auto minmax(0,1fr)
}
#shell[data-qx-shell=ready].qx-feature-page #content:has(> .extension-panel){
  width:100%;min-width:0;min-height:0;padding-block:clamp(12px,2dvh,22px);
  display:grid;grid-template-rows:auto minmax(0,1fr)
}
#shell[data-qx-shell=ready].qx-feature-page #content>.extension-panel{min-height:0;min-width:0}
#shell[data-qx-shell=ready].qx-feature-page #content>.page-heading{align-items:center;gap:10px;margin-bottom:14px}
#shell[data-qx-shell=ready].qx-feature-page #content>.page-heading p{display:none}
#shell[data-qx-shell=ready].qx-feature-page #content>.page-heading>.btn{font-size:12px;padding:6px 10px}
#shell[data-qx-shell=ready].qx-feature-page #content>.extension-panel>.extension-frame{height:100%;min-height:0}
@media(max-width:760px){
  #shell[data-qx-shell=ready] .sidebar{width:min(265px,calc(100vw - 38px));padding:13px 12px 14px}
  #shell[data-qx-shell=ready] .brand{padding-right:32px}
  #shell[data-qx-shell=ready] .qx-nav-close{display:inline-flex;position:absolute;right:11px;top:12px}
  #shell[data-qx-shell=ready] .topbar{padding-inline:10px}
  #shell[data-qx-shell=ready] .topbar-right{gap:5px}
}
@media(pointer:coarse){
  #shell[data-qx-shell=ready] .sidebar nav a{min-height:44px}
}
@media(prefers-reduced-motion:reduce){
  #shell[data-qx-shell=ready] :is(.sidebar,.workspace){transition:none}
}
@media(forced-colors:active){
  #shell[data-qx-shell=ready] .sidebar nav a[aria-current=page]{border-color:Highlight}
}
`;
const boot='const qxShell = ('+bindConsole.toString()+')('+JSON.stringify(shellCss)+');\n'+
  'const qxProjectLookup = ('+bindProjectLookup.toString()+')();\n';
export const shellBrowserEdits=[
  ['const pages = {',boot],
  ['    const active = extensionActiveKey(this.state.status, this.state.page);','    qxShell(this);\n'],
  ['    qxChatFiles.bind(this);','    qxProjectLookup.bind(this);\n'],
  ['    if ((!text && !images.length && !documents.length) || !this.chatConnected || $("send").disabled) return;',
    '    if (qxProjectLookup.consume(this,text,images.length||documents.length)) return;\n'],
  ['    this.state.session = id;','    if(this.state.session!==id)qxProjectLookup.clear();\n'],
  ['    $("dialog").close();','    qxProjectLookup.closed(this);\n'],
  ['      if (kind === "chat" && this.state.chatBusy) {','      if(kind==="chat")qxProjectLookup.clear();\n'],
].map(([anchor,before])=>[anchor,before+anchor]);
