// This page runs inside the pinned console and uses its authenticated API and escaping helper.
function bindQxPrompt(app){
  const root=app.content.querySelector('#qx-prompts'),session=app.state.session;
  const modes={original:'原版',life:'生活精简',engineering:'工程',custom:'自定义',off:'停用预设',inherit:'跟随上级'};
  const help={original:'保留宿主默认说明',life:'只留日常所需',engineering:'补充进度与执行说明',custom:'逐层决定带什么'};
  const channels={desktop:'桌面私聊','qq-owner':'QQ 主人私聊','qq-group':'QQ 群聊'};
  const scopes={session:'当前会话',channel:'当前渠道',model:'指定模型',global:'全局默认'};
  const labels={main:'开场说明',boost:'场景增强',protocol:'工具用法说明',source:'资料来源',environment:'时间与环境',
    persona:'人格',host:'宿主附加',history:'历史',input:'当轮输入',tool:'工具往返',tools:'工具定义',
    context:'动态背景',memory:'记忆',plugins:'插件参考',task:'任务',clock:'本轮时间',tide:'潮汐'};
  const purposes={world:'生活唤醒',diary:'私人日记',memory:'记忆整理',compression:'会话压缩'};
  const models=Object.fromEntries(app.state.config.models.filter(x=>x.type==='chat'&&x.enabled!==false).map(m=>[m.id,m.name||m.id]));
  const $=id=>root.querySelector('#qp-'+id);
  const options=(items,value)=>Object.entries(items).map(([k,v])=>`<option value="${e(k)}" ${k===value?'selected':''}>${e(v)}</option>`).join('');
  const check=(key,label,checked)=>`<label class="qp-flag"><input id="qp-${key}" type="checkbox" ${checked?'checked':''}> ${label}</label>`;
  const priority=r=>r.choices.map(([s,m])=>scopes[s]+' · '+modes[m]).join('  ›  ')+(r.excluded?'  ›  已排除，使用原版':'');
  const summarize=r=>{
    const seen=r.hit,ok=seen?.match&&seen.status>=200&&seen.status<300;
    return `<div class="qp-tally"><span class="qp-status ${ok?'seen':''}" id="qp-status">${!seen?'待观察下一轮':seen.unsupported?'仅记录大小':!seen.match?'实际前缀不符':ok?'请求已命中':'HTTP '+seen.status}</span>
      <b>${modes[r.mode]}</b> · ${scopes[r.source]}</div><p>${r.legacy?'沿用旧版偏好：千星生活开启时，日常短聊只改变工具说明，不减少工具或参考资料。':
        r.choices.length>1||r.excluded?priority(r):'Purge · 分开管理开场说明、场景增强与工具用法，保留当前人格。'}</p>`;
  };
  function report({hit,background}){
    const row=r=>`<div class="qp-wire"><b>${labels[r.source]}${r.count>1?' × '+r.count:''}</b><code>${e(r.role)}</code><span>${r.bytes.toLocaleString()} B</span><span>≈${r.tokens.toLocaleString()} 词元</span></div>`;
    const lines=[];
    for(const item of hit?.rows??[]){
      if(item.source!=='history'){lines.push(row(item));continue;}
      let block=lines.at(-1);
      if(!Array.isArray(block)){block=[];lines.push(block);}
      block.push(item);
    }
    const rows=lines.map(x=>Array.isArray(x)&&x.length>2?
      `<details><summary>历史 · ${x.reduce((n,r)=>n+r.count,0)} 条 · ${x.reduce((n,r)=>n+r.bytes,0).toLocaleString()} B</summary>${x.map(row).join('')}</details>`:
      Array.isArray(x)?x.map(row).join(''):x).join('');
    return `<section><div class="qp-head"><h2>最近一次请求</h2><button class="btn small" id="qp-refresh">刷新</button></div>
      ${hit?.unsupported?`<p>HTTP ${hit.status} · ${hit.bytes.toLocaleString()} B · 本次没有分层数据。</p>`:hit?`<p>${new Date(hit.at).toLocaleTimeString()} · HTTP ${hit.status} · ${hit.stream?'流式':'非流式'} · ${hit.bytes.toLocaleString()} B · ${hit.tools} 项工具 · ${hit.duplicates} 处重复</p>
      <div class="qp-rows">${rows}</div>`:'<p>这个组合还没有回执。发一条消息后刷新，就能看到实际发送的内容结构。</p>'}
      <p>仅统计本次启动后的请求。字节数来自实际请求体，分项词元按内容估算，不含封装。</p>
      ${Object.keys(background).length?`<h3>独立后台任务</h3>${Object.entries(background).map(([key,x])=>`<p>${purposes[key]} · HTTP ${x.status} · ${x.bytes} B · ${x.tools??'—'} 项工具</p>`).join('')}`:''}</section>`;
  }
  function compare(r){
    const blocks=Object.entries(r.after).map(([key,after])=>{
      const before=r.before[key],changed=before.text!==after.text;
      const item=x=>`<div><small>${x.bytes} B · ≈${x.tokens} 词元</small><pre>${e(x.text)||'不添加'}</pre></div>`;
      return `<div><h3>${labels[key]} · ${changed?'已变化':'保留'}</h3><div class="qp-pair">${changed?item(before):''}${item(after)}</div></div>`;
    }).join('');
    const flags=['plugins','directory'].filter(k=>r.parts[k]!==r.previous[k]).map(k=>
      `<p>${k==='plugins'?'可选插件参考':'执行检查工具'} · ${r.previous[k]?'已开启 → 关闭':'已关闭 → 开启'}</p>`).join('');
    $('compare').innerHTML=`<h2>仅预览 · ${modes[r.mode]}</h2><p>${priority(r)}</p>
      <p>变化项按「当前 → 预览」排列。人格用占位符替代，不显示私人正文。</p>${flags}${blocks}`;
    $('compare').hidden=false;$('compare').scrollIntoView({block:'nearest'});
  }
  function render(r,notice){
    const desktop=r.channel==='desktop';
    const enabledScopes={...scopes};if(!desktop)delete enabledScopes.session;
    if(!r.model)delete enabledScopes.model;
    const radio=Object.entries(help).map(([k,v])=>`<label class="qp-choice"><input type="radio" name="qp-mode" value="${k}"><span><b>${modes[k]}</b><small>${v}</small></span></label>`);
    const edit=Object.entries(r.custom).filter(([,v])=>typeof v==='string').map(([k,v])=>`<div>
      ${check('use-'+k,labels[k],!!v&&!r.custom.muted?.includes(k))}<textarea id="qp-layer-${k}" maxlength="2048" rows="2" placeholder="写下你想保留的说明" aria-label="${labels[k]}" ${v?'':'disabled'}>${e(v)}</textarea></div>`);
    const exclusions=['life','engineering','custom'].map(k=>check('exclude-'+k,modes[k],r.excludedPresets.includes(k)));
    root.innerHTML=`<div class="qp-head"><div><a href="#bindings">‹ 使用配置</a><h1>提示与预设</h1></div>
      <button class="btn" id="qp-export">导出设置摘要</button></div>
      <div class="qp-hero">${summarize(r)}</div>
      <div class="qp-layout"><div><section>
      <div class="qp-filters"><label>对话渠道<select id="qp-channel">${options(channels,r.channel)}</select></label>
      <label>查看模型<select id="qp-model" ${Object.keys(models).length?'':'disabled'}>${r.model?'':'<option value="">未选择模型</option>'}${options(models,r.model)}</select></label>
      <label>应用范围<select id="qp-scope">${options(enabledScopes,r.source)}</select></label></div>
      <div class="qp-modes">${radio.join('')}</div>
      <div class="qp-head"><label><input type="radio" name="qp-mode" value="off"> 此范围停用</label>
      <label id="qp-inherit"><input type="radio" name="qp-mode" value="inherit"> 跟随上级</label></div>
      <p>会话优先，其次是渠道、模型、全局。这里只查看匹配规则，不会切换聊天模型。</p>
      <div id="qp-edit"><h3>${channels[r.channel]} · 自定义内容</h3>
      <p>同一渠道共用这些文字。取消勾选就不添加该层，不会改变实际工具权限。</p>
      <div class="qp-fields">${edit.join('')}</div>
      ${desktop?check('plugins','附带其他插件的可选参考',r.custom.plugins)+check('directory','列出执行检查工具',r.custom.directory):''}</div>
      <details><summary>全局排除${r.excludedPresets.length?' · '+r.excludedPresets.map(k=>modes[k]).join('、'):''}</summary>
        <p>匹配到这些预设时改用原版，不再往下匹配。</p>${exclusions.join('')}</details>
      <div class="qp-actions"><button class="btn primary" id="qp-apply">应用</button><button class="btn" id="qp-preview">对比</button>
        <button class="btn link" id="qp-reset" title="清除所有范围与自定义内容，恢复宿主原版">恢复全部默认</button></div>
      <p id="qp-notice" role="status">${e(notice)}</p></section>
      <section id="qp-compare" hidden></section></div>${report(r)}</div>`;
    const mode=()=>root.querySelector('[name=qp-mode]:checked')?.value;
    function fields(){
      $('compare').hidden=true;$('edit').hidden=mode()!=='custom';
      for(const k of Object.keys(r.custom))if($('layer-'+k))$('layer-'+k).disabled=!$('use-'+k).checked;
    }
    function choose(){
      const scope=$('scope').value;
      const selection=new Map(r.choices).get(scope)??'inherit';
      root.querySelector('[value="'+selection+'"][name=qp-mode]').checked=true;
      $('inherit').hidden=scope==='global';fields();
    }
    function form(){
      const custom={muted:[]};
      if(mode()==='custom')for(const k of Object.keys(r.custom)){
        if($('layer-'+k)){
          custom[k]=$('layer-'+k).value;
          if(!$('use-'+k).checked)custom.muted.push(k);
        }else if(desktop&&$(k))custom[k]=$(k).checked;
      }
      return {scope:$('scope').value,mode:mode(),...(mode()==='custom'?{custom}:{}),
        excluded:['life','engineering','custom'].filter(k=>$('exclude-'+k).checked)};
    }
    choose();
    root.oninput=()=>{$('notice').textContent='已修改，尚未应用';fields();};
    $('scope').onchange=choose;
    $('channel').onchange=()=>run('read',{model:undefined});
    $('model').onchange=$('refresh').onclick=()=>run('read');
    $('reset').onclick=()=>run('reset');
    $('export').onclick=()=>run('export');
    $('apply').onclick=()=>run('apply',form());
    $('preview').onclick=()=>run('preview',form());
    root.dataset.revision=r.revision;
  }
  async function run(action,change={}){
    root.inert=true;
    try{
      const data=await api('/api/qx/prompts',{session,action,channel:$('channel')?.value,model:$('model')?.value||undefined,
        revision:Number(root.dataset.revision),...change});
      if(!root.isConnected)return;
      if(action==='preview')return compare(data);
      if(action==='export'){
        const a=document.createElement('a');
        a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
        a.download='qx-prompt-modes.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
        $('notice').textContent='已导出设置摘要，不含正文、会话或账号。';return;
      }
      const status=action==='read'?'应用后从下一轮生效，无需重启。':'已保存 · 下一轮生效，无需重启。';
      render(data,data.model?status:'尚未绑定模型。可以先保存预设，在使用配置里选择模型后再验证。');
    }catch(error){
      ($('notice')??root).textContent=error.message;
    }finally{root.inert=false;}
  }
  void run('read');
}

const css=`
#qx-prompts{--ink:#24223e;--faded:#656781;--line:#e3e4f2;--indigo:#5442b7;max-width:1370px;margin:auto;color:var(--ink);overflow-wrap:anywhere;container-type:inline-size}
#qx-prompts [hidden]{display:none}
#qx-prompts h1{margin:6px 0 0;font-size:27px;letter-spacing:.02em}
#qx-prompts h2{font-size:17px;margin:0}
#qx-prompts h3{font-size:15px;margin:18px 0 6px}
#qx-prompts :is(p,small){font-size:13px;line-height:1.6;color:var(--faded);margin:8px 0 0}
#qx-prompts a{color:var(--indigo);text-decoration:none;font-weight:600;font-size:13px}
#qx-prompts .qp-head,#qx-prompts .qp-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:center}
#qx-prompts .qp-hero{background:radial-gradient(ellipse at 96% 35%,#e0f6fe,transparent 54%),linear-gradient(110deg,#ebe6ff,#f3f4ff);border:1px solid #dfdef2;padding:18px 22px;border-radius:18px;margin:18px 0}
#qx-prompts .qp-tally{font-size:15px;display:flex;flex-wrap:wrap;align-items:center;gap:8px}
#qx-prompts .qp-tally b{font-size:18px}
#qx-prompts .qp-status{border-radius:99px;color:#594f8a;background:#fff9;font-size:13px;font-weight:600;padding:6px 12px;margin-right:6px}
#qx-prompts .qp-status.seen{color:#126453;background:#cfefe4}
#qx-prompts section{min-width:0;background:#ffffffef;border:1px solid var(--line);padding:22px;border-radius:18px;box-shadow:0 4px 16px #31276905}
#qx-prompts :is(.qp-layout,.qp-fields,.qp-filters,.qp-modes,.qp-pair){display:grid;gap:14px;grid-template-columns:repeat(2,minmax(0,1fr))}
#qx-prompts .qp-layout{grid-template-columns:minmax(0,1.55fr) minmax(360px,1fr);gap:18px;align-items:start}
#qx-prompts .qp-filters{grid-template-columns:repeat(3,minmax(0,1fr))}
#qx-prompts .qp-modes{margin:22px auto;gap:10px}
#qx-prompts .qp-fields{margin:16px auto}
#qx-prompts .qp-choice{padding:14px;border:1px solid var(--line);border-radius:13px;display:flex;gap:8px;cursor:pointer;align-items:baseline}
#qx-prompts .qp-choice:has(input:checked){background:#f5f3ff;border-color:#7664e3;color:var(--indigo);box-shadow:0 0 0 1px #7664e3}
#qx-prompts .qp-choice small{display:block;margin-top:2px}
#qx-prompts :is(textarea,select){max-width:100%;width:100%;font:inherit;margin-top:7px;border:1px solid #dcddea;background:white;border-radius:9px;color:var(--ink);padding:9px;resize:vertical}
#qx-prompts textarea:disabled{background:#f3f4fa;color:var(--faded)}
#qx-prompts input{accent-color:var(--indigo)}
#qx-prompts :is(label,summary){font-size:14px}
#qx-prompts .qp-flag{display:inline-flex;gap:6px;align-items:center;margin:6px 14px 0 0}
#qx-prompts details{padding-block:15px;border-block:1px solid var(--line);margin:18px 0}
#qx-prompts summary{color:var(--indigo);cursor:pointer}
#qx-prompts .qp-actions{justify-content:flex-start}
#qx-prompts #qp-reset{margin-inline-start:auto;color:var(--faded)}
#qx-prompts .qp-rows{margin:14px 0 20px}
#qx-prompts .qp-wire{display:grid;grid-template-columns:minmax(70px,1fr) 65px minmax(50px,.8fr) minmax(77px,.8fr);align-items:center;gap:5px;font-size:12px;line-height:19px;border-top:1px solid var(--line);padding:9px 0}
#qx-prompts .qp-wire span:last-child{color:var(--faded)}
#qx-prompts .qp-wire span{text-align:right}
#qx-prompts code{color:var(--indigo);font-size:12px}
#qx-prompts .qp-pair>div:only-child{grid-column:1/-1}
#qx-prompts #qp-compare{margin-top:18px}
#qx-prompts pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f7fc;padding:10px;border-radius:8px;font-size:14px;line-height:1.65;font-family:inherit}
@container(max-width:880px){
 #qx-prompts .qp-layout{grid-template-columns:minmax(0,1fr)}
}
@container(max-width:530px){
 #qx-prompts :is(.qp-filters,.qp-fields,.qp-pair,.qp-modes){grid-template-columns:minmax(0,1fr)}
 #qx-prompts :is(section,.qp-hero){padding:14px}
 #qx-prompts .qp-choice{padding:10px}
 #qx-prompts #qp-reset{margin-inline-start:0}
 #qx-prompts .qp-wire{grid-template-columns:1fr auto}
 #qx-prompts .qp-wire span{text-align:left}
}
`;
const page=`<style>${css}</style><div id="qx-prompts" aria-label="Purge · 提示与预设">读取当前设置…</div>`;
const entry='<a class="btn tonal" href="#qx-prompts">提示与预设</a>';
export const promptBrowserEdits=[
  ['const pages = {',bindQxPrompt.toString()+'\nconst pages = {\n  "qx-prompts": { name:"提示与预设", render:()=>'+JSON.stringify(page)+', bind: bindQxPrompt },'],
  ['bindings: { name: "使用配置", render: renderBindings, bind: bindBindings },',
    'bindings: { name:"使用配置", render: app=>app.state.status?.persona==="qx" ? renderBindings(app).replace(\'<div class="heading-actions">\',\'<div class="heading-actions">\'+'+
    JSON.stringify(entry)+') : renderBindings(app), bind:bindBindings },'],
];
