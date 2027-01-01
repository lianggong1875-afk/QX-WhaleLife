/** 同步渲染对话页与人格页的头像裁剪视图，并通过 BroadcastChannel 广播变更；不负责上传或裁剪保存，数据源为 gallery 接口。 */
// Both surfaces render the same crop of the approved album image.
export function portraitCrop(img, {zoom, x, y}) {
  const scale = zoom/100, offset = p => (0.5-p/100)*(scale-1)*100;
  Object.assign(img.style, {display: 'block', width: '100%', height: '100%', objectFit: 'cover', objectPosition: x+'% '+y+'%',
    transform: 'translate('+offset(x)+'%, '+offset(y)+'%) scale('+scale+')'});
}
const channelName = 'qx-private-portrait';
export function portraitChanged() {
  const channel = new BroadcastChannel(channelName);
  channel.postMessage('changed'); channel.close();
}
async function request(action, session, signal, params = {}) {
  const result = await fetch('/plugins/qx-life/gallery', {method: 'POST', cache: 'no-store', redirect: 'error',
    credentials: 'same-origin', signal, headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action, session, ...params})});
  if (!result.ok)throw Error((await result.json().catch(() => null))?.error || '头像暂时无法读取。');
  return result;
}
const validSession = id => typeof id === 'string' && /^web_[a-f0-9]{32}$/u.test(id);

export function mountNativePortrait(app) {
  let record = null, url = null, controller = null, last = 0, scope = null;
  const active = () => app.authenticated && app.state.status?.persona === 'qx' && ['chat', 'personas'].includes(app.state.page);
  let channel = new BroadcastChannel(channelName);
  function forget() {
    if (url)URL.revokeObjectURL(url);
    url = null; record = null;
  }
  function paint() {
    const allowed = active() && record && (!app.state.session || record.session === app.state.session);
    const selector = '.chat-header .avatar, .persona-list [data-persona=qx] .avatar, [data-qx-portrait]';
    const topbar = document.querySelector('header .topbar-right > .avatar');
    for (const holder of [...app.content.querySelectorAll(selector), ...(topbar ? [topbar] : [])]) {
      const current = holder.querySelector('img[data-qx-avatar]');
      if (!allowed || !url) {
        if (current) {
          holder.textContent = holder.dataset.qxInitial || '';
          holder.style.overflow = holder.style.borderRadius = '';
        }
        continue;
      }
      let img = current;
      if (!img) {
        holder.dataset.qxInitial = holder.textContent;
        img = document.createElement('img'); img.alt = ''; img.dataset.qxAvatar = '';
        holder.replaceChildren(img);
        holder.style.overflow = 'hidden'; holder.style.borderRadius = '50%';
      }
      if (img.src !== url)img.src = url;
      portraitCrop(img, record.portrait);
    }
    const form = app.state.page === 'personas' && app.state.personaSelection === 'qx' && active() && app.content.querySelector('#persona-form');
    if (!form)return;
    let controls = form.querySelector('[data-qx-portrait-controls]');
    if (!controls) {
      controls = document.createElement('div'); controls.dataset.qxPortraitControls = ''; controls.className = 'panel-header row';
      const label = document.createElement('strong'); label.textContent = '头像';
      const link = document.createElement('a'); link.className = 'btn small'; link.textContent = '从相册选择';
      link.href = '#extension:'+encodeURIComponent('/plugins/qx-life/portrait-gallery');
      const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'btn small'; clear.textContent = '清除头像';
      clear.onclick = async() => {
        if (!active() || !record?.portrait)return;
        const selected = record;
        clear.disabled = true;
        try {
          await request('portraitSave', selected.session, undefined, {revision: selected.revision, selection: null});
          portraitChanged(); await sync(true); app.toast('已清除千星头像；相册原图未改动。');
        } catch (error) {app.toast(error.message, true); await sync(true);}
      };
      controls.append(label, link, clear); form.querySelector('.panel-header').after(controls);
    }
    const clear = controls.querySelector('button');
    clear.hidden = !allowed || !record?.portrait;
    clear.disabled = false;
  }
  async function sync(force = false) {
    if (!active()) {
      controller?.abort(); controller = null; last = 0; scope = null; forget(); paint(); return;
    }
    const session = validSession(app.state.session) ? app.state.session : null;
    paint();
    if (!force && scope === session && (controller || Date.now()-last<1200))return;
    controller?.abort();
    const run = controller = new AbortController(), {signal} = run;
    scope = session; last = Date.now();
    const current = () => !signal.aborted && active() && (!session || app.state.session === session);
    try {
      const info = await (await request('portrait', session, signal)).json();
      if (!current() || !validSession(info.session) || session && session !== info.session)return;
      if (!info.portrait) {forget(); record = info; paint(); return;}
      const next = info.portrait;
      if (url && record?.portrait?.id === next.id && record.portrait.ref === next.ref) {
        record = info; paint(); return;
      }
      forget(); paint();
      const r = await request('media', info.session, signal, {id: next.id, ref: next.ref});
      if (!current() || Number(r.headers.get('content-length')) !== next.size || r.headers.get('content-type') !== next.mime)return;
      const bytes = await r.blob();
      if (!current() || bytes.size !== next.size)return;
      const nextUrl = URL.createObjectURL(bytes);
      const probe = new Image(); probe.src = nextUrl;
      try {await probe.decode();} catch (error) {URL.revokeObjectURL(nextUrl); throw error;}
      if (!current()) {URL.revokeObjectURL(nextUrl); return;}
      url = nextUrl; record = info; paint();
    } catch {
      if (current()) {forget(); paint();}
    } finally {if (controller === run)controller = null;}
  }
  channel.onmessage = event => {if (event.data === 'changed')void sync(true);};
  window.addEventListener('focus', () => {void sync(true);});
  window.addEventListener('pagehide', () => {
    controller?.abort();
    forget();
    if (channel) {
      channel.onmessage = null;
      channel.close();
      channel = null;
    }
  });
  return {sync, paint};
}
