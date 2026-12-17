const states = Object.freeze({
  installed: '已安装', enabled: '已启用', paused: '已暂停', disabled: '已停用',
  uninstalled: '已卸载', error: '需要检查', active: '已启用', failed: '运行异常',
});
const actionNames = Object.freeze({
  enable: '启用', pause: '暂停', disable: '停用', uninstall: '卸载',
  grant: '授权', revoke: '撤回授权', install: '安装', upgrade: '升级',
});
const transitionCandidates = Object.freeze({
  installed: ['enable','uninstall'], disabled: ['enable','uninstall'],
  enabled: ['pause','disable'], active: ['pause','disable'],
  paused: ['enable','disable'], uninstalled: [], error: ['enable','disable'],
});
const transitionNotes = Object.freeze({
  enable: '启用后，插件只使用已批准的权限。',
  pause: '暂停后不再接收新的调用。已有数据保留；恢复后需重新授权。',
  disable: '停用后不再接收新的调用。已有数据保留；启用后需重新授权。',
  uninstall: '移除此插件的使用入口，不删除作品、记忆或历史记录。',
  grant: '只授权这项能力，不会执行调用。',
  revoke: '撤回这项能力的许可，不影响其他已授权能力。',
});
const errors = Object.freeze({
  'private-scope-required':'请先打开千星的私聊，再管理能力。',
  'session-changed':'当前对话已经切换。请核对后重新确认。',
  'stale-revision':'插件状态已经变化，请重新确认。',
  'dependency-unavailable':'此插件依赖的其他插件尚未启用，或版本不匹配。',
  'active-dependent':'其他启用中的插件正在用到它，请先停用依赖方。',
  'invalid-manifest':'清单格式不受支持，请按开发者示例检查。',
  'invalid-capability':'清单包含不支持的能力声明。',
  'disable-before-upgrade':'请先暂停或停用插件，再升级。',
  'permission-required':'此能力已不可用或尚未授权。',
  'version-not-newer':'请使用比当前版本更新的清单。',
  'same-version-content-changed':'此清单与已归档的同版本不一致。',
  'unsupported-config-migration':'新版未提供可用的数据配置迁移。',
});
const describeError = (error, fallback) => Object.hasOwn(errors,error?.message)
  ? errors[error.message] : error?.message || fallback;
const obj = x => x && typeof x === 'object' && !Array.isArray(x);
function node(tag, text, className) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = String(text);
  if (className) result.className = className;
  return result;
}
const hostModules=Object.freeze([
  ['surf','网上冲浪'],['computer','电脑与文件'],['qq','官方 QQ'],['qq/group','社区 QQ 群聊'],['studio','社区画室'],
]);
function modulesIn(payload) { return Array.isArray(payload?.modules) ? payload.modules : null; }

export function createCapabilityPanel(api) {
  const $ = id => document.getElementById(id);
  const panel = $('view-capabilities'), list = $('registry-modules'), feedback = $('registry-feedback');
  const dialog = $('registry-dialog'), fileInput = $('registry-file');
  let epoch = 0, active = false, busy = false, session, snapshot, submitting = false;
  const say = (message, kind='status') => {
    feedback.textContent = message;
    feedback.dataset.kind = kind;
  };
  const isCurrent = expected => active && expected === epoch;
  const request = args => api('registry', args);
  const hostList=$('registry-host-list');
  async function readHost(expected) {
    let plugins=null;
    try{
      const response=await fetch('/api/status',{cache:'no-store'});
      if(response.ok){const data=await response.json();if(Array.isArray(data.plugins))plugins=data.plugins;}
    }catch{}
    if(!isCurrent(expected))return;
    hostList.replaceChildren(...hostModules.map(([id,title])=>{
      const plugin=plugins?.find(item=>item.id===id);
      const state=!plugins?'状态未读取':!plugin?'商店可选':plugin.status==='active'?'已运行':plugin.enabled?'待检查':'已安装 · 未开启';
      const row=node('li');row.append(node('strong',title),node('span',state,'badge'));return row;
    }));
  }
  function markBusy(on) {
    busy = on;
    list.setAttribute('aria-busy', String(on));
    $('registry-refresh').disabled = on;
    for (const btn of panel.querySelectorAll('[data-registry-change]')) btn.disabled = on || !session;
    for (const btn of $('registry-install').querySelectorAll('input,button')) btn.disabled = on || !session;
  }
  async function reload(message='', focusKey='') {
    const expected = ++epoch;
    session = null;
    snapshot = null;
    list.replaceChildren();
    hostList.replaceChildren();
    $('registry-receipts-detail').hidden = true;
    say('正在读取已注册的能力…');
    markBusy(true);
    try {
      const located = await request({action:'locate'});
      if (!isCurrent(expected)) return;
      if (typeof located?.session !== 'string' || !located.session) throw Error('请先打开有权管理能力的千星对话。');
      void readHost(expected);
      const read = await request({action:'read',session:located.session});
      if (!isCurrent(expected)) return;
      if (!modulesIn(read)) throw Error('此版本未返回能力清单。');
      session = located.session;
      snapshot = read;
      render();
      const count=modulesIn(read).filter(module=>module?.state!=='uninstalled').length;
      say(message || (count ? count+' 个声明式插件' : '尚未导入自定义插件。上方内置入口照常可用。'));
    } catch (error) {
      if (isCurrent(expected)) say(describeError(error,'未能读取能力。'), 'error');
      return false;
    } finally {
      if (isCurrent(expected)) {
        markBusy(false);
        if (focusKey) {
          const target = [...list.querySelectorAll('button[data-registry-focus]')].find(x=>x.dataset.registryFocus===focusKey);
          const details = target?.closest('details');
          if (details) details.open = true;
          (target || $('registry-refresh')).focus();
        }
      }
    }
    return true;
  }
  async function confirm(title, message, buttonText) {
    $('registry-dialog-title').textContent = title;
    $('registry-dialog-body').textContent = message;
    dialog.querySelector('button[value=confirm]').textContent = buttonText;
    dialog.returnValue = 'cancel';
    const pending = new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue === 'confirm'), {once:true}));
    dialog.showModal();
    return pending;
  }
  async function change(action, fields, subject, details, focusKey='') {
    if (!active || busy || !session || submitting) return;
    const expected = epoch, confirmedSession = session;
    const verb = actionNames[action] || '应用';
    submitting = true;
    try {
      const allowed = await confirm(verb+'「'+subject+'」？', details, verb);
      if (!allowed || !isCurrent(expected) || confirmedSession !== session) return;
      markBusy(true);
      say('正在'+verb+'…');
      const result = await request({action, ...fields, session:confirmedSession, confirm:true});
      if (!isCurrent(expected)) return;
      if (result?.ok === false) throw Error(result.error || verb+'未完成。');
      await reload('已完成：'+verb+'「'+subject+'」。',focusKey);
    } catch (error) {
      if (isCurrent(expected)) {
        const reloadEpoch=epoch+1;
        await reload('', focusKey);
        if (isCurrent(reloadEpoch)) say(describeError(error,'操作未完成。请刷新后检查。'), 'error');
      }
    } finally {
      submitting = false;
      if (isCurrent(expected)) markBusy(false);
    }
  }
  function changeButton(action, fields, subject, notes, focusKey) {
    const button = node('button', actionNames[action]);
    button.type = 'button';
    button.dataset.registryChange = '';
    button.dataset.registryFocus = focusKey;
    button.setAttribute('aria-label',actionNames[action]+' '+subject);
    button.onclick = () => { void change(action, fields, subject, notes, focusKey); };
    return button;
  }
  function granted(module,cap) {
    if (cap.granted === true) return true;
    if (cap.granted === false) return false;
    return Array.isArray(snapshot.grants)&&snapshot.grants.some(g =>
      obj(g)&&(g.module===module.id||g.provider===module.id||g.moduleId===module.id)
      &&(g.capability===cap.id||g.capabilityId===cap.id)
      &&g.allowed!==false&&g.state!=='revoked');
  }
  function invocationForm(module,cap) {
    if(!obj(cap.inputSchema))return null;
    const entries=Object.entries(cap.inputSchema);
    if(!entries.length||entries.length>4||entries.some(([key,rule])=>!['query','text'].includes(key)||rule?.type!=='string'||!Number.isSafeInteger(rule.maxLength)||rule.maxLength<1||rule.maxLength>2000))return null;
    const form=node('form',undefined,'form'), inputs=new Map();
    for(const [key,rule] of entries){
      const label=node('label',key==='text'?'输入文字':'查询词');
      const input=document.createElement('input');
      input.maxLength=rule.maxLength; input.required=true;
      label.append(input); form.append(label); inputs.set(key,input);
    }
    const trigger=node('button','本机执行'); trigger.type='submit'; trigger.dataset.registryChange='';
    const result=node('p',undefined,'help'); result.setAttribute('role','status');
    form.append(trigger,result);
    let retained;
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!active||busy||!session||submitting)return;
      const expected=epoch;
      const input=Object.fromEntries([...inputs].map(([key,box])=>[key,box.value]));
      const signature=JSON.stringify(input);
      if(retained?.signature!==signature)retained={signature,key:globalThis.crypto.randomUUID()};
      markBusy(true);
      result.textContent='正在本机执行…';
      try{
        const data=await request({action:'invoke',session,capability:cap.id,provider:module.id,key:retained.key,input});
        if(!isCurrent(expected))return;
        const receipt=data.result;
        if(receipt?.status!=='completed')throw Error('未完成，没有可用结果。');
        const value=receipt.result;
        result.textContent=Array.isArray(value?.matches)
          ? (value.matches.length?value.matches.join('；'):'没有匹配项。')
          : Number.isInteger(value?.codepoints) ? ('字符 '+value.codepoints+' 个，非空行 '+value.nonemptyLines+' 行。')
          : '已完成。';
        retained=null;
        if(Array.isArray(data.receipts)){snapshot.receipts=data.receipts;renderReceipts();}
      }catch(error){if(isCurrent(expected))result.textContent=describeError(error,'操作失败。');}
      finally{if(isCurrent(expected))markBusy(false);}
    };
    return form;
  }
  function render() {
    const items=modulesIn(snapshot).filter(module=>obj(module)&&module.state!=='uninstalled');
    for (const module of items) {
      const title=module.name||module.id;
      const card=node('li',undefined,'registry-module');
      const meta=node('div',undefined,'registry-title');
      meta.append(node('h3',title),node('span',states[module.state]||'状态未知','badge'));
      card.append(meta);
      if (module.description) card.append(node('p',module.description));
      if(module.health==='blocked')card.append(node('p','缺少可用的依赖。','help'));
      if (module.version) card.append(node('p','版本 '+module.version,'help'));
      const actions=node('div',undefined,'registry-actions');
      const fields={module:module.id,rev:module.rev};
      for (const action of transitionCandidates[module.state]||[]) {
        if (module.builtin && action==='uninstall') continue;
        actions.append(changeButton(action,fields,title,transitionNotes[action],module.id+':'+action));
      }
      if(actions.childElementCount) card.append(actions);
      if(Array.isArray(module.capabilities)&&module.capabilities.length){
        const details=node('details'), caps=node('ul',undefined,'registry-list');
        details.append(node('summary','权限与能力（'+module.capabilities.length+'）'),caps);
        for(const cap of module.capabilities.filter(obj)){
          const line=node('li');
          const subject=cap.title||cap.name||cap.id;
          line.append(node('strong',subject));
          if(cap.description) line.append(node('p',cap.description,'help'));
          if(cap.implemented===false||cap.available===false){
            line.append(node('p',cap.reason||'当前环境暂不可用。','help'));
          } else if(cap.permission==='none'||cap.requiresGrant===false){
            line.append(node('p','无需额外授权。','help'));
          } else {
            const allowed=granted(module,cap);
            line.append(node('p',allowed?'已授权':'未授权','help'));
            if(module.state==='enabled'||module.state==='active'){
              const action=allowed?'revoke':'grant';
              line.append(changeButton(action,{...fields,capability:cap.id},subject,transitionNotes[action],module.id+':'+cap.id));
              if(allowed&&cap.cost==='free'&&cap.autonomous===false&&cap.permission==='private-manual') {
                const form=invocationForm(module,cap);
                if(form)line.append(form);
              }
            }
          }
          caps.append(line);
        }
        card.append(details);
      }
      list.append(card);
    }
    renderReceipts();
  }
  function renderReceipts(){
    const listOfReceipts=$('registry-receipts');
    listOfReceipts.replaceChildren();
    for(const receipt of (Array.isArray(snapshot.receipts)?snapshot.receipts:[]).slice(0,8)){
      if(!obj(receipt)) continue;
      const parts=[receipt.title||receipt.capability||receipt.action,({completed:'完成',failed:'失败',cancelled:'已取消',pending:'处理中'})[receipt.state||receipt.status]||'状态未知'].filter(x=>typeof x==='string');
      if(parts.length)listOfReceipts.append(node('li',parts.join(' · ')));
    }
    $('registry-receipts-detail').hidden=!listOfReceipts.childElementCount;
  }
  $('registry-refresh').onclick = () => { void reload(); };
  const importPanel=$('registry-install-panel');
  $('registry-add').onclick=()=>{importPanel.hidden=false;fileInput.focus();};
  $('registry-close-import').onclick=()=>{importPanel.hidden=true;$('registry-add').focus();};
  $('registry-install').onsubmit = async event => {
    event.preventDefault();
    const expected = epoch;
    const file = fileInput.files?.[0];
    if (busy || submitting || !session || !file) return;
    if (file.size>32768) { say('清单必须小于或等于 32 KiB。','error'); return; }
    let manifest;
    try { manifest=JSON.parse(await file.text()); } catch { if(isCurrent(expected))say('清单必须是有效的 JSON。','error');return; }
    if (!isCurrent(expected)) return;
    if(!obj(manifest)||typeof manifest.id!=='string'||typeof manifest.name!=='string'||typeof manifest.version!=='string'){
      say('清单缺少插件标识、名称或版本。','error');return;
    }
    const installed=modulesIn(snapshot)?.find(x=>x.id===manifest.id);
    if(installed?.state==='enabled'){say('请先暂停或停用插件，再升级。','error');return;}
    const caps=Array.isArray(manifest.capabilities)?manifest.capabilities.flatMap(c=>obj(c)&&typeof(c.title||c.id)==='string'?[c.title||c.id]:[]):[];
    const message=('版本 '+(installed?installed.version+' → ':'')+manifest.version
      +'。\n声明的能力：'+(caps.slice(0,12).join('、')||'无')+(caps.length>12?' 等 '+caps.length+' 项':'')
      +'。\n清单会由本机检查。安装不会运行外部代码。');
    await change(installed&&installed.state!=='uninstalled'?'upgrade':'install',{manifest,...(installed?{module:installed.id,rev:installed.rev}:{})},manifest.name,message);
    if (active) fileInput.value='';
  };
  markBusy(false);
  return {setActive(value){
    if(active===value)return;
    active=value;
    if(active) { void reload(); return; }
    ++epoch;
    if(dialog.open)dialog.close('cancel');
    session=null; snapshot=null; submitting=false; fileInput.value='';
    list.replaceChildren(); $('registry-receipts').replaceChildren(); say('');
    markBusy(false);
  }};
}
