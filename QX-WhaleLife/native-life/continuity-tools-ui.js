export function mountContinuityTools(api,currentSession,bindFolderPicker) {
  const $=id=>document.getElementById(id);
  const q=$('qx-lookup'),h=$('qx-hippocampus'),c=$('qx-cache');
  const panels=[q,h,c];
  const visible=panel=>!panel.closest('[hidden]');
  for(const panel of panels)panel.addEventListener('qx-pane-close',()=>{
    epoch++;$('qx-tools-state').textContent='';
    if(panel===h)$('qx-hip-assisted').open=false;
  });
  const cacheNumbers=['contextTokens','quoteChars','recallCount','compressionPercent','consolidationHours','backgroundPerDay'];
  const el=(tag,text)=>{const n=document.createElement(tag);n.textContent=text??'';return n;};
  let epoch=0,cacheRead=0,thoughts=new Map();
  const actions=async(action,body={},panel=q)=>{
    const at=epoch,current=currentSession();
    if(!current||!visible(panel))return null;
    const route=(action==='quote'||action==='revokeQuote')&&!body.source?'local-quote':'continuity';
    const r=await api(route,{action,session:current,...body});
    return at===epoch&&current===currentSession()&&visible(panel)?r:null;
  };
  async function run(fn){
    const at=epoch;
    try{await fn();}
    catch(e){if(at===epoch)$('qx-tools-state').textContent=e.message;}
  }
  const btn=(text,on)=>{const n=el('button',text);n.type='button';n.onclick=()=>run(on);return n;};
  const fmtTime=ts=>ts==null?'原始时间未知':typeof ts==='number'?new Date(ts).toLocaleString('zh-CN'):ts;
  function showArchiveSessions(sessions,choice){
    if(!Array.isArray(sessions))return;
    const menu=$('qx-lookup-archive-session');menu.replaceChildren(el('option','请选择一场已授权会话'));
    menu.firstChild.value='';
    sessions.forEach((id,i)=>{const option=el('option','档案会话 '+(i+1)+' · '+id);option.value=id;menu.append(option);});
    if(choice&&sessions.includes(choice))menu.value=choice;
    else if(sessions.length===1)menu.value=sessions[0];
  }
  function lookups(results,b){
    const target=$('qx-lookup-results');
    target.replaceChildren();
    if(!results.length)target.append(el('li','没有找到这条可显示的原话。'));
    for(const row of results){
      const container=el('li'),label=el('strong',(row.role==='user'?'千夏':'千星')+' · '+fmtTime(row.ts));
      const pre=el('pre',row.text??'这条原话太长，先留定位，不截取。');
      pre.className='quote-text';
      container.append(label,pre,el('small',(row.engineering?'工程归档 · ':'')+row.id),
        btn('停止引用这条原话',async()=>{
          const r=await actions('revokeQuote',{id:row.id,source:b.source,sourceId:b.sourceId,archiveSession:b.archiveSession});
          if(!r)return;
          container.remove();$('qx-tools-state').textContent='已停用原话引用，原始档案未修改。';
        }));
      if(row.referenceOnly)container.append(btn('按 ID 查看完整原话',async()=>{
        const r=await actions('quote',{...b,query:undefined,id:row.id});
        if(r)lookups(r.results,b);
      }));
      target.append(container);
    }
  }
  const sourceMenu=$('qx-lookup-source'), oldHome=() => sourceMenu.selectedOptions[0]?.dataset.oldHome==='true';
  function showQuoteScope(){
    const home=oldHome(), manual=sourceMenu.value!=='whalelife'&&!home;
    for(const field of q.querySelectorAll('[data-quote-archive]'))field.hidden=!manual;
    $('qx-lookup-engineering').closest('label').hidden=home;
    $('qx-lookup-old-home-help').hidden=$('qx-old-home-retract').hidden=!home;
  }
  function showQuoteSources(sources,preferred=sourceMenu.value){
    const previous=sourceMenu.value;
    const archives=(sources??[]).filter(row=>row.source==='world'&&row.sourceId.startsWith('world-home-'));
    sourceMenu.querySelector('[data-old-home-group]')?.remove();
    if(archives.length){
      const group=document.createElement('optgroup');group.label='旧家私人档案';group.dataset.oldHomeGroup='';
      archives.forEach((row,i)=>{
        const option=new Option((archives.length===1?'旧家私档':'旧家私档 '+(i+1))+' · '+row.eligible+' 条可查',row.sourceId);
        option.dataset.oldHome='true';group.append(option);
      });
      sourceMenu.append(group);
    }
    sourceMenu.value=Array.from(sourceMenu.options).some(option=>option.value===preferred)?preferred:'whalelife';
    if(sourceMenu.value!==previous)$('qx-lookup-results').replaceChildren();
    showQuoteScope();
  }
  async function readQuoteSources(){
    const r=await actions('read');
    if(r)showQuoteSources(r.importedSources);
  }
  const importHome=$('qx-old-home-form'),oldHomePath=$('qx-old-home-directory');
  const status=text=>{$('qx-tools-state').textContent=text;};
  const resetHomePicker=bindFolderPicker($('qx-old-home-choose'),()=>currentSession()&&visible(q)?currentSession()+':'+epoch:null,directory=>{
    oldHomePath.value=directory;
    status('已选目录，尚未读取；点“接入本机原话”开始。');
  },()=>status('打不开目录选择器，可以粘贴旧 World 的目录。'));
  importHome.onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const directory=oldHomePath.value.trim().replace(/^"(.+)"$/u,'$1');
      const submit=$('qx-old-home-import');
      submit.disabled=true;
      try{
        const r=await actions('importWorldHome',{directory,confirmed:true});
        if(!r)return;
        importHome.reset();
        showQuoteSources(r.importedSources,r.receipt.sourceId);
        status(r.receipt.inserted?'已接入旧家私人原话，可查 '+r.receipt.eligible+' 条。没有请求模型。':'这份旧家档案已经接入，没有重复写入。');
      }finally{submit.disabled=false;}
    });
  };
  $('qx-old-home-retract').onclick=()=>run(async()=>{
    if(!oldHome())return;
    const r=await actions('retractExamples',{sourceId:sourceMenu.value});
    if(!r)return;
    showQuoteSources(r.importedSources,'whalelife');
    status('已撤回该档案索引，旧 World 原件没有修改。');
  });
  q.addEventListener('qx-pane-close',()=>{resetHomePicker();importHome.reset();});
  q.addEventListener('qx-pane-open',()=>run(readQuoteSources));
  sourceMenu.onchange=()=>{
    epoch++;$('qx-lookup-results').replaceChildren();$('qx-tools-state').textContent='';
    showArchiveSessions([]);showQuoteScope();
  };
  $('qx-lookup-form').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const input=$('qx-lookup-query').value.trim();
      const id=/^line-[0-9a-f]{64}$/u.test(input);
      const src=sourceMenu.value, home=oldHome();
      const b={...(!input?{}:id?{id:input}:{query:input}),role:$('qx-lookup-role').value,engineering:!home&&$('qx-lookup-engineering').checked,
        ...(home?{source:'world',sourceId:src}:src==='whalelife'?{}:{source:src,sourceId:$('qx-lookup-sourceid').value.trim(),
          ...($('qx-lookup-archive-session').value?{archiveSession:$('qx-lookup-archive-session').value}:{})})};
      const r=await actions('quote',b);
      if(r){showArchiveSessions(r.sessions,b.archiveSession);if(r.sessions?.length===1&&!b.archiveSession)b.archiveSession=r.sessions[0];lookups(r.results,b);$('qx-tools-state').textContent='只在本机搜索；没有请求模型。';}
    });
  };
  $('qx-engineering-file-form').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const file=$('qx-engineering-file').files[0],at=epoch;
      if(!file||file.size>800_000)throw Error('请选择小于 800 KB 的已授权私人导出。');
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      if(at!==epoch||!visible(q))return;
      const source=$('qx-engineering-source').value;
      const r=await actions('importQuoteArchive',{source,name:file.name,text});
      if(!r)return;
      $('qx-lookup-source').value=source;$('qx-lookup-sourceid').value=r.sourceId;showArchiveSessions(r.sessions);
      $('qx-lookup-engineering').checked=true;showQuoteScope();
      $('qx-tools-state').textContent='已读入工程档案。只用于明确查询，不进入表达样本。';
    });
  };
  const groups={recent:'最近形成',active:'当前有效',cognition:'长期认识',shared:'共同经历',fading:'逐渐淡出',reactivated:'最近想起',history:'原档定位',revisions:'最近修订',conflicts:'待核对',thoughts:'可修订的自述',runs:'整理记录'};
  function hipShow(v){
    thoughts=new Map((v.thoughts??[]).map(row=>[row.id,row.version]));
    const host=$('qx-hip-results');host.replaceChildren();
    for(const [key,title] of Object.entries(groups)){
      const rows=v[key];
      if(!Array.isArray(rows)||!rows.length)continue;
      const section=el('details');section.append(el('summary',title+' · '+rows.length));
      for(const row of rows.slice(0,8)){
        const article=el('article');
        article.append(el('p',row.text??row.title??row.message??row.kind??row.status??row.id??'本机整理'));
        if(row.id)article.append(btn('查看依据',async()=>{
          const r=await actions('hipExplain',{id:row.id},h);
          if(r){
            $('qx-hip-detail').textContent=r.trace
              ? [r.trace.why,...(r.trace.evidence??[]).map(e=>(e.source??'本机证据')+' · '+fmtTime(e.at)+' · '+(e.text??e.id))].filter(Boolean).join('\n')
              :'没有可显示的证据。';
          }
        }));
        if(row.id&&key==='thoughts')article.append(btn('在新版本中修订',()=>{
          $('qx-hip-thought-replaces').value=row.id;$('qx-hip-thought-text').value=row.text??'';
          $('qx-hip-thought-evidence').value=(row.evidence??[]).join('\n');
          $('qx-hip-thought-text').focus();
        }));
        if(row.id&&key==='cognition'){
          article.append(btn('撤回这条认识',async()=>{
            await actions('hipRevise',{id:row.id,change:{action:'retire',reason:'主人明确撤回',expectedVersion:row.version}},h);
            await readHip();
          }));
        }
        if(row.id&&['cognition','thoughts'].includes(key)&&Number.isSafeInteger(row.version)){
          const box=el('details'), form=el('form'), input=el('textarea');
          input.value=row.text??'';input.maxLength=300;input.setAttribute('aria-label','修订后的内容');
          form.className='form';form.append(input,el('button','保存有来源的新版本'));
          form.onsubmit=e=>{e.preventDefault();run(async()=>{
            await actions('hipRevise',{id:row.id,change:{action:'correct',text:input.value,reason:'主人从管理面板修订',expectedVersion:row.version}},h);
            await readHip();
          });};
          box.append(el('summary','修订这条认识'),form);article.append(box);
        }
        if(row.id&&key==='history'&&row.status==='retired')article.append(btn('恢复认识',async()=>{
          await actions('hipRevise',{id:row.id,change:{action:'restore',reason:'主人明确恢复',expectedVersion:row.version}},h);await readHip();
        }));
        section.append(article);
      }
      host.append(section);
    }
    if(!host.childNodes.length)host.append(el('p','还没有可显示的整理记录。'));
    const opts=v.config??{};if(Number.isInteger(opts.revision))$('qx-hip-schedule').dataset.rev=String(opts.revision);
    $('qx-hip-enabled').checked=opts.enabled===true;
    for(const key of ['dailyDays','weeklyDays','monthlyDays']){
      if(Number.isSafeInteger(opts[key]))$('qx-hip-'+key).value=String(opts[key]);
    }
  }
  async function readHip(){
    const r=await actions('hipRead',{},h);
    if(r){
      hipShow(r.memory);
      const pending=r.semantic?.pending??0,conflicts=r.semantic?.conflict??0;
      $('qx-hip-queue').textContent=pending||conflicts?'待理解 '+pending+' 条，另有 '+conflicts+' 条待核对。原话仍在原会话。':'没有待理解的原话。';
    }
  }
  h.addEventListener('qx-pane-open',()=>{if(visible(h))run(readHip);});
  $('qx-hip-run').onclick=()=>run(async()=>{
    await actions('hipRun',{},h);await readHip();$('qx-tools-state').textContent='本机整理完毕。';
  });
  $('qx-hip-schedule').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const config=Object.fromEntries(['dailyDays','weeklyDays','monthlyDays'].map(k=>[k,Number($('qx-hip-'+k).value)]));
      await actions('hipConfig',{config:{revision:Number($('qx-hip-schedule').dataset.rev??0),enabled:$('qx-hip-enabled').checked,...config}},h);await readHip();
    });
  };
  $('qx-hip-thought').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const evidence=$('qx-hip-thought-evidence').value.trim().split(/[\s,，]+/u).filter(Boolean);
      const previousId=$('qx-hip-thought-replaces').value.trim();
      const r=await actions('hipReflect',{thought:{text:$('qx-hip-thought-text').value.trim(),evidence,...(previousId?{previousId,expectedVersion:thoughts.get(previousId)}:{})}},h);
      if(r){$('qx-hip-thought').reset();await readHip();}
    });
  };
  const consent=$('qx-hip-plan-consent'),model=$('qx-hip-model');
  model.onchange=()=>{consent.checked=false;};
  $('qx-hip-assisted').addEventListener('toggle',()=>{
    consent.checked=false;model.replaceChildren();
    if(!$('qx-hip-assisted').open)return;
    run(async()=>{
      const result=await actions('hipModels',{},h);
      if(!result||!$('qx-hip-assisted').open)return;
      const select=model;select.replaceChildren();consent.checked=false;
      for(const m of result.choices){const item=el('option',m.label+(m.paid?' · 可能扣费':' · 本机端口'));item.value=m.id;item.dataset.revision=m.revision;select.append(item);}
      if(!result.choices.length)$('qx-hip-plan-state').textContent='未配置受支持的模型。';
    });
  });
  $('qx-hip-plan').onsubmit=e=>{
    e.preventDefault();
    if(!consent.checked||!model.value)return;
    const modelId=model.value,revision=model.selectedOptions[0].dataset.revision;
    consent.checked=false;
    run(async()=>{
      const result=await actions('hipPlan',{modelId,revision,confirmed:true},h);
      if(!result)return;
      $('qx-hip-plan').reset();
      const done=result.result??{};
      $('qx-hip-plan-state').textContent=({applied:'已核对 '+done.applied+' 条；'+done.conflicts+' 条有歧义，未生效。',
        pending:'原话或相关记录已有变化；这次没有应用旧判断。',uncertain:'结果未确认，原话仍保留。',
        budget:'没有可用预算。','cached-or-limited':'今天已处理或尝试过这批材料。','no-evidence':'此范围没有待整理的原话。',disabled:'未开启整理。'})[done.status]??'已结束。';
      await readHip();
    });
  };
  const viewKeys={requests:'已记录请求',prompt_tokens:'输入 Token',prompt_cache_hit_tokens:'命中 Token',
    prompt_cache_miss_tokens:'未命中 Token',completion_tokens:'输出 Token',reasoning_tokens:'推理 Token',
    cache_hit_ratio:'命中比例',ttft_ms:'首个增量毫秒',first_visible_ms:'首个可见文本毫秒',total_ms:'响应总耗时毫秒',
    generated_tokens_per_second:'生成速度',reported_cost:'服务商回传费用',reference_cost:'按公开费率估算',
    cache_savings:'理论命中差额',serializedBytes:'请求字节',common_prefix_bytes:'本地共用前缀下界'};
  const metricValue=value=>value==null?'未知':Array.isArray(value)&&!value.length?'未知':typeof value==='object'?JSON.stringify(value):typeof value==='number'&&!Number.isInteger(value)?Number(value.toPrecision(5)).toString():String(value);
  async function readCache(){
    const request=++cacheRead,session=currentSession();
    const r=await actions('cacheView',{period:$('qx-cache-period').value},c);
    if(!r||request!==cacheRead||session!==currentSession())return;
    const v=r.cache;const result=$('qx-cache-results');
    result.replaceChildren();
    const table=el('dl');
    table.append(el('dt','此私聊最近成功的请求模型'),el('dd',metricValue(v.modelState?.requestedModel)),
      el('dt','接入端实报的公开型号'),el('dd',v.modelState?.responseModel??'未记录 · 详见会话与上下文设置'));
    for(const [key,title] of Object.entries(viewKeys))table.append(el('dt',title),el('dd',metricValue(v.summary?.[key])));
    result.append(table);
    for(const [key,title] of [['byModel','按请求模型'],['byActivity','按活动'],['byOptimization','按优化方式'],['byCompression','按压缩'],['byPlugins','按工具/插件结构'],['bySwitch','按请求模型切换'],['rows','最近实际请求结构']]){
      if(!v[key]||(Array.isArray(v[key])&&!v[key].length))continue;
      const details=el('details'), pre=el('pre',JSON.stringify(v[key],null,2));
      pre.className='quote-text';details.append(el('summary',title),pre);result.append(details);
    }
    if(v.policy?.mode)$('qx-cache-policy').value=v.policy.mode;
    for(const k of cacheNumbers)if(Number.isSafeInteger(v.policy?.[k]))$('qx-cache-'+k).value=String(v.policy[k]);
    if(v.policy?.tools)$('qx-cache-tools').value=v.policy.tools;
    if(Number.isInteger(v.policy?.revision))$('qx-cache-policy').dataset.rev=String(v.policy.revision);
  }
  c.addEventListener('qx-pane-open',()=>{if(visible(c))run(readCache);});
  $('qx-cache-period').onchange=()=>run(readCache);
  $('qx-cache-form').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const mode=$('qx-cache-policy').value;
      const numeric=Object.fromEntries(cacheNumbers.map(k=>[k,Number($('qx-cache-'+k).value)]));
      const custom=mode==='custom'?{...numeric,tools:$('qx-cache-tools').value}:{};
      await actions('cachePolicy',{policy:{mode,revision:Number($('qx-cache-policy').dataset.rev??0),...custom}},c);
      await readCache();
    });
  };
  return {reset(){
    epoch++;thoughts.clear();
    resetHomePicker();importHome.reset();
    $('qx-hip-assisted').open=false;model.replaceChildren();
    sourceMenu.querySelector('[data-old-home-group]')?.remove();
    $('qx-lookup-archive-session').replaceChildren(new Option('当前私聊或先选择档案',''));
    for(const id of ['qx-lookup-results','qx-tools-state','qx-hip-results','qx-hip-detail','qx-hip-plan-state','qx-cache-results'])$(id).replaceChildren();
    for(const id of ['qx-lookup-form','qx-hip-schedule','qx-hip-thought','qx-hip-plan','qx-cache-form','qx-engineering-file-form'])$(id).reset();
    showQuoteScope();
  }};
}
