function qxCreateFmt(){
  const num=x=>Number.isSafeInteger(x)&&x>=0?x:null;
  const form=new Intl.NumberFormat('zh-CN');
  const n=x=>num(x)===null?'未提供':form.format(x);
  const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const fmt=x=>Number.isFinite(x)&&x>=0&&x<=8640000000000000?date.format(x):'时间未知';
  const fraction=u=>num(u?.prompt_tokens)>0&&num(u?.prompt_cache_hit_tokens)!==null&&u.prompt_cache_hit_tokens<=u.prompt_tokens?
    100*u.prompt_cache_hit_tokens/u.prompt_tokens:null;
  const ratio=u=>fraction(u)===null?'未知':fraction(u).toFixed(2)+'%';
  const timing=ms=>Number.isFinite(ms)&&ms>=0?(ms<1000?n(Math.round(ms))+' ms':(ms/1000).toFixed(2)+' 秒'):'未提供';
  const money=(amount,currency)=>Number.isFinite(amount)&&amount>=0?
    (amount>0&&amount<1e-8?'< 0.00000001':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:8}).format(amount))+' '+currency:null;
  const sign=(v,display)=>v===0?'0':(v>0?'+':'−')+display(Math.abs(v));
  const tile=(title,value,note)=>'<div class="qx-stat-tile"><span>'+title+'</span><strong>'+value+'</strong><small>'+note+'</small></div>';
  const tokensWithCache=u=>{
    if(!u)return '尚无返回';
    const extra=u.cache_basis==='derived-hit'||u.cache_basis==='derived-miss'?' · 部分按返回数据补算':'';
    return '输入 '+n(u.prompt_tokens)+' / 输出 '+n(u.completion_tokens)+' · 命中 '+n(u.prompt_cache_hit_tokens)+extra;
  };
  const countText=v=>v===null||v===undefined?'未知':n(v);
  return {num,n,fmt,fraction,ratio,timing,money,sign,tile,tokensWithCache,countText};
}
function qxMemoryVocab(){
  const memoryWords={
    unknown:'未观测到',admitted:'已准入',rejected:'未准入','not-entered':'未进入',backlog:'已进入但有积压',
    entered:'已进入','no-change':'无写入变化',changed:'有写入或更新',failed:'失败',skipped:'按策略跳过',
    'not-executed':'未执行','zero-hits':'已执行但零命中',hits:'有命中',timeout:'超时',injected:'已注入',
    'not-injected':'未注入',completed:'已完成',incomplete:'未完成',cancelled:'已取消',interrupted:'已中断',
    partial:'部分结果',ok:'成功',used:'已使用',attempted:'已尝试',disabled:'未启用',
  };
  const findingWords={
    'receive-time-unknown':'未观测到消息接收时间','clock-skew':'本地时钟与宿主记录偏差较大',
    'admission-rejected':'消息未准入','admission-not-admitted':'消息未正常准入',
    'formation-not-entered':'消息未进入记忆形成','formation-failed':'记忆形成阶段报告失败',
    'formation-pending':'记忆形成有积压','memory-write-failed':'记忆写入失败',
    'writes-unchanged':'已进入记忆形成，本轮没有写入变化（不等于故障）','recall-timeout':'召回整体超时',
    'recall-skipped':'召回按策略跳过','recall-selection-unavailable':'召回来源选择不可用',
    'semantic-timeout':'语义检索超时','semantic-failed':'语义检索失败','rerank-timeout':'重排超时',
    'rerank-failed':'重排失败','recall-not-executed':'召回未执行','raw-archive-missing':'原始档案不存在或不可见',
    'zero-hits':'已执行召回但零命中（可能本来没有匹配）','all-hits-filtered':'命中项全部被过滤',
    'hits-explained-by-budget-trim':'召回有命中但未注入，预算裁剪足以解释',
    'hits-not-injected':'有命中但注入数为 0','target-not-covered':'本轮候选未覆盖目标主题',
    'budget-trimmed':'候选被上下文预算裁剪','material-not-in-input':'召回有材料但最终未进入输入',
    'tool-return-partial':'工具只返回部分结果','tool-failed':'工具执行失败','tool-cancelled':'工具调用被取消或中断',
    'model-request-not-sent':'最终模型请求未发送','model-request-incomplete':'模型请求未完成',
    'related-material-not-in-request':'相关材料没有送达最终请求',
    'material-delivered-model-use-unknown':'相关材料已送达请求；模型是否使用无法判定',
  };
  return {findingWords,word:v=>memoryWords[v]??String(v)};
}
function qxContextShellHtml(){
  return '<header class="qx-stat-head"><div><p class="eyebrow">上下文 · 本机统计</p><h2 id="qx-stat-title">模型看到了什么</h2></div>'+
    '<span class="qx-stat-label">不显示原文</span></header><p class="qx-stat-help">区分准备带入的内容、最近请求和整轮用量。这里只看统计，不改变记忆、工具或缓存。</p>'+
    '<div id="qx-model-state" hidden><strong></strong><span></span><small></small></div>'+
    '<div class="qx-stat-tiles"></div><div class="qx-stat-controls" hidden>'+
    '<label>查看<select id="qx-stat-turn"></select></label><label id="qx-stat-round-label">请求<select id="qx-stat-round"></select></label>'+
    '<div class="qx-stat-step"><button class="btn small" type="button" id="qx-stat-back">上一次</button><button class="btn small" type="button" id="qx-stat-next">下一次</button></div>'+
    '<label id="qx-stat-compare-label">对照<select id="qx-stat-compare"><option value="request">前一个请求</option><option value="turn">上一轮的同序请求</option></select></label></div>'+
    '<p class="qx-stat-help" id="qx-stat-note" role="status"></p><div class="qx-stat-tiles" id="qx-lifecycle" hidden></div>'+
    '<p class="qx-stat-meta" hidden></p><div class="qx-stat-breakdown"></div>'+
    '<section id="qx-memory-gap" class="qx-memory-gap" hidden><h3>记忆与工具 · 从回执看这轮</h3>'+
    '<div class="qx-memory-findings" role="status"></div><dl class="qx-memory-grid"></dl>'+
    '<div class="qx-export-actions"><button class="btn small" type="button" id="qx-export-copy">复制匿名 JSON</button>'+
    '<button class="btn small" type="button" id="qx-export-json">下载 JSON</button>'+
    '<button class="btn small" type="button" id="qx-export-md">下载可读摘要</button>'+
    '<span id="qx-export-status" role="status"></span></div>'+
    '<p class="qx-stat-help">只读已存回执；不重新召回、不调用模型。本机视图保留关联所需字段，复制和下载只给匿名版本。</p></section>';
}
function qxGapRows(d,f,v){
  const e=d.evidence,r=e.recall,c=e.candidates,t=d.diagnosis??{},st=t.stageStates??{};
  const toolText=e.tools.length?e.tools.map(x=>x.name+'（'+v.word(x.status??(x.ok===true?'ok':x.ok===false?'failed':'unknown'))+'）').join('、'):'本轮未观测到工具调用';
  return [
    ['消息准入',v.word(st.admission)+(e.admission.detail?' · '+(typeof e.admission.detail==='string'?e.admission.detail:'见本地记录'):'')],
    ['记忆形成',v.word(st.formation)+' · 积压 '+f.countText(e.formation.pending)+' 项'+(e.formation.failed?' · 失败':'')],
    ['记忆写入',v.word(st.writes)+' · 新增 '+f.countText(e.writes.written)+' / 更新 '+f.countText(e.writes.updated)+' / 失败 '+f.countText(e.writes.failed)],
    ['召回',v.word(st.recall)+' · 来源 '+(Array.isArray(r.sources)&&r.sources.length?r.sources.join('、'):'未观测到')],
    ['语义检索 / 重排','语义 '+v.word(r.semantic??'unknown')+' / 重排 '+v.word(r.rerank??'unknown')],
    ['候选与过滤','召回命中 '+f.countText(r.hits)+' · 命中后未注入 '+f.countText(r.filtered)+' · 预算裁剪 '+f.countText(c.budgetTrimmed)],
    ['实际注入',f.countText(r.injected)+' · 最终进入输入 '+f.countText(c.actuallyInput)],
    ['原始档案',e.archive.rawExists===true?'存在':e.archive.rawExists===false?'不存在/不可见':'未知'],
    ['模型请求',(e.finalRequest.sent===true?'已发送':e.finalRequest.sent===false?'未发送':'发送状态未知')+' · '+v.word(st.request)],
    ['工具',toolText],
  ];
}
function qxAnonymousMarkdown(a,f,v){
  const L=['# 千星本轮匿名诊断','', '生成时间：'+a.generatedAt+' · 关联编号：'+(a.turn.correlationId??'无'),
    '版本：千星 '+(a.versions.qx??'未知')+' · WhaleLife '+(a.versions.whaleLife??'未知'),
    '渠道：'+(a.turn.channelType??'未知')+' · 模型：'+(a.request.model??'未知'),'',
    '## 阶段',''];
  for(const [key,label] of [['admission','消息准入'],['formation','记忆形成'],['writes','记忆写入'],['recall','召回'],['injection','注入'],['request','模型请求']])
    L.push('- '+label+'：'+v.word(a.memory.stages[key]??'unknown'));
  L.push('','## 数量与耗时','',
    '- 候选 '+f.countText(a.memory.candidates.selected)+' · 命中 '+f.countText(a.memory.recall.hits)+
    ' · 过滤 '+f.countText(a.memory.recall.filtered)+' · 预算裁剪 '+f.countText(a.memory.candidates.budgetTrimmed)+
    ' · 注入 '+f.countText(a.memory.recall.injected),
    '- 工具定义 '+f.countText(a.request.toolDefinitionCount)+' 个 · 消息 '+f.countText(a.request.messageCount)+' 条',
    '- 首字 '+(a.timings.firstTokenMs??'未知')+' ms · 请求 '+(a.timings.requestMs??'未知')+
    ' ms · 整轮 '+(a.timings.turnMs??'未知')+' ms','');
  const tools=a.tools??[];
  L.push('## 工具','',tools.length?tools.map(x=>'- '+x.name+'：'+v.word(x.status)).join('\n'):'- 未观测到工具调用','');
  const findings=a.findings??[];
  L.push('## 诊断提示','',findings.length?findings.map(x=>'- '+(x.level==='warn'?'需排查':'说明')+'：'+(v.findingWords[x.code]??x.code)).join('\n'):'- 当前证据没有触发明确异常；未知项仍为未知。','');
  const unknown=a.unknownStages??[];
  if(unknown.length)L.push('未观测项：'+unknown.join('、'),'');
  return L.join('\n');
}
function qxPaintMemoryGap(target,observed,f,v){
  const $=x=>target.querySelector(x);
  const host=$('#qx-memory-gap'),d=observed?.diagnostics,status=$('#qx-export-status');if(!host)return;
  host.hidden=!d;if(!d)return;status.textContent='';
  const findingsEl=$('.qx-memory-findings'),grid=$('.qx-memory-grid');
  findingsEl.replaceChildren();
  const findings=d.diagnosis?.findings??[];
  for(const itemData of findings){
    const item=document.createElement('p');item.className='qx-memory-finding '+itemData.level;
    item.textContent=(itemData.level==='warn'?'需排查：':'说明：')+(v.findingWords[itemData.code]??itemData.code);findingsEl.append(item);
  }
  const head=document.createElement('p');head.className='qx-stat-help';
  head.textContent=findings.length?'':(d.diagnosis?'当前证据没有触发明确异常；未观测项仍为未知。':'只有回执，尚无可判断的诊断。');findingsEl.append(head);
  grid.replaceChildren();
  for(const [label,text] of qxGapRows(d,f,v)){const dt=document.createElement('dt');dt.textContent=label;const dd=document.createElement('dd');dd.textContent=text;grid.append(dt,dd);}
  const anon=d.anonymous,json=anon?JSON.stringify(anon,null,2):'',md=anon?qxAnonymousMarkdown(anon,f,v):'';
  const copy=$('#qx-export-copy'),saveJson=$('#qx-export-json'),saveMd=$('#qx-export-md');
  for(const b of [copy,saveJson,saveMd])b.disabled=!anon;
  copy.onclick=async()=>{try{await navigator.clipboard.writeText(json);status.textContent='已复制匿名 JSON';}
    catch{status.textContent='剪贴板不可用，请用下载。';}};
  const save=(name,text,type)=>{const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type}));a.href=url;a.download=name;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent='已导出 '+name;};
  saveJson.onclick=()=>save('qx-diagnostics-'+(anon.turn.correlationId??'turn')+'.json',json,'application/json');
  saveMd.onclick=()=>save('qx-diagnostics-'+(anon.turn.correlationId??'turn')+'.md',md,'text/markdown;charset=utf-8');
}
function qxPaintBackground(target,rows,f){
  const panel=document.createElement('details');
  panel.className='qx-background';
  panel.innerHTML='<summary>后台记录 · 最近 20 条</summary><p class="qx-stat-help">本机主人范围，日记按尝试时间显示当前状态。辅助审核显示请求结果，实际整理单列。空检查不记入。</p>';
  const labels={saved:'已保存',attempted:'已尝试',uncertain:'结果未确认',withdrawn:'已撤回'};
  for(const row of rows){
    const line=document.createElement('p');
    line.textContent=f.fmt(row.at)+'　'+(row.kind==='review'?
      '记忆辅助审核 · '+(row.ok?'请求成功':'请求未完成')+' · '+f.timing(row.total_ms)+' · 输入 '+f.n(row.prompt_tokens)+' / 输出 '+f.n(row.completion_tokens):
      row.kind==='diary'?'日记 · '+(labels[row.state]??'未知'):
      '记忆整理 · 新增 '+f.n(row.created)+' · 更新 '+f.n(row.updated)+' · 归档 '+f.n(row.archived));
    panel.append(line);
  }
  if(!rows.length)panel.append('暂无记录');
  target.querySelector('header').after(panel);
}
function qxPaintModelState(target,dm,f){
  const $=x=>target.querySelector(x);
  const {current,latest,previous,change,changedAt,status,failureAt}=dm;
  const badge={first:'尚未回答',pending:'待首次成功',renamed:'仅改名',active:'已用于回复'}[status];
  const label=m=>m.reported??(m.requested||'未知')+'（未实报）';
  $('#qx-model-state').hidden=false;
  $('#qx-model-state strong').textContent=(current.name??current.requested??'当前对话')+' · '+badge;
  $('#qx-model-state span').textContent='请求 '+(current.requested??'未知')+
    (latest?'　上次回答 '+label(latest)+' · '+f.fmt(Date.parse(latest.at)):'');
  $('#qx-model-state small').textContent=[
    failureAt?'最近请求失败 · '+f.fmt(Date.parse(failureAt)):'',
    previous?'此前 '+label(previous)+' · '+change+' · '+f.fmt(Date.parse(changedAt)):'',
    '接入端可能返回别名，不代表已核实底层版本。',
  ].filter(Boolean).join('　');
}
function qxPaintLifecycle(lifecycle,view,turns,f,lines){
  lines.push('当前计划不含尚未提交的输入、后续工具结果或动态检索。它不是一次实际请求。');
  const {daily:d,hip,life,journal,extraction}=view;
  const cards=[];
  if(d){
    const why=!d.input?'窗口未知，保留原文':d.result==='failed'?'整理未成功，原档仍在':d.paused?'已暂停':
      d.before<d.trigger?'还未触发':d.result==='written'?'已整理':
      d.fixed>=d.trigger?'固定内容已达整理线':'暂无合适的完整交流可整理';
    lines.push('最近一轮：'+why+'。输入预算 '+f.n(d.input)+'，触发 '+f.n(d.trigger)+'，目标 '+f.n(d.target)+
      '；含工具和本轮检索的估算 '+f.n(d.before)+' → '+f.n(d.after)+'，保留 '+f.n(d.recent)+' 轮。');
    if(d.covered)lines.push('最近一次整理 '+f.n(d.covered)+' 条：'+f.fmt(Date.parse(d.range?.start))+' 至 '+
      f.fmt(Date.parse(d.range?.end))+(d.range?.incomplete?'（部分时间未知）':'')+'。');
  }
  if(extraction)cards.push(f.tile('交流提取 · 上轮',extraction.failed?'未完成':'可查 '+f.n(extraction.eligible)+' 条',
    extraction.failed?'原档仍在':'检查 '+f.n(extraction.total)+' 条 · 排除 '+
      f.n(extraction.total-extraction.eligible-extraction.pending-extraction.quoteOnly)+
      ' · 仅原档 '+f.n(extraction.quoteOnly)+' · 待核对 '+f.n(extraction.pending)));
  if(hip){
    const labels={disabled:'已关闭',pending:'等待首次检查',due:'空闲时整理',unchanged:'暂无更新','not-due':'未到时间'};
    cards.push(f.tile('海马体整理',labels[hip.status],
      (hip.success?'上次 '+f.fmt(hip.success)+' · 新增或更新 '+f.n(hip.changed)+' 条':'尚未整理')+
      (hip.next?' · 下次 '+f.fmt(hip.next)+' 起':'')));
  }
  if(life){
    const status={saved:'已保存',uncertain:'未确认成功',attempted:'已发起',withdrawn:'已撤回'};
    const clock=/^\d\d:\d\d$/.test(life.daily_at)?'每天 '+life.daily_at:'已开启';
    const day=journal&&/^\d{4}-\d\d-\d\d$/.test(journal.day)?journal.day:'';
    cards.push(f.tile('生活日记',life.paused?'已暂停':life.enabled?clock:'未开启',
      '日常记忆'+(life.auto?'开启':'未开启')+(journal?' · '+day+' '+status[journal.state]:'')));
  }
  lifecycle.innerHTML=cards.join('');
  lifecycle.hidden=!cards.length;
  if(!view.recent)lines.push('历史已关闭，近期请求不在这里显示。');
  else if(!turns.length)lines.push('本会话暂无可显示的模型请求。');
  else if(!turns[0]?.requests?.at(-1)?.context)lines.push('较早的请求只有用量回执，未保存逐项估算；可在列表切换查看。');
}
function qxPaintTurnNotes(req,baseline,previous,f,lines){
  lines.push(req?.ok?'此处是交给模型适配层的输入结构，不是服务器分词。':'请求未完成，不能据此推断没有计费。');
  if(!previous)lines.push('所选对照缺少组成，差值不补零。');
  if(req?.wireAttempts>1)lines.push('同一请求发现多次提交；实际用量仅为最终返回。');
  else if(req?.wireAttempts!==1)lines.push('未观测到可核对的单次线上序列。');
  if(req?.usage?.cache_basis==='inconsistent')lines.push('服务商的缓存拆分冲突，本次命中率未知。');
  if(req?.modelChanged)lines.push('模型或供应商配置有变化。');
  if(f.num(req?.firstChangedMessage)>0)lines.push('相邻本地序列从第 '+req.firstChangedMessage+' 条出现变化，不能据此断定缓存变化原因。');
  const oldPrompt=f.num(baseline?.usage?.prompt_tokens),newPrompt=f.num(req?.usage?.prompt_tokens);
  const oldRatio=f.fraction(baseline?.usage),newRatio=f.fraction(req?.usage);
  if(oldPrompt!==null&&newPrompt!==null)lines.push('相对所选对照：服务商输入 '+f.sign(newPrompt-oldPrompt,f.n)+' token'+
    (oldRatio!==null&&newRatio!==null?'，缓存 '+f.sign(newRatio-oldRatio,x=>x.toFixed(2))+' 个百分点。':'。'));
}
function qxPaintBreakdown(target,reading,previous,isPlan,f){
  const breakdown=target.querySelector('.qx-stat-breakdown');
  if(!reading){breakdown.innerHTML='<p class="qx-stat-help">本次无可核对的逐项估算。服务商用量单列在上方。</p>';return;}
  const groups=[
    ['system','系统与人格'],['history','历史对话'],['longTermMemory','记忆与日记'],['summary','压缩摘要'],
    ['pluginReference','插件参考资料'],['toolDefinitions','工具定义'],['toolMessages','工具调用与结果'],
    ['hostTime','当前时间与来源'],['input','本轮已有输入'],['unattributed','未归类'],
  ];
  const values=groups.map(([k])=>f.num(reading.tokens?.[k])??0),max=Math.max(1,...values);
  const body=groups.map(([key,label],i)=>{
    const v=values[i],old=f.num(previous?.tokens?.[key]),delta=old===null?null:v-old;
    return '<tr><th scope="row">'+label+'</th><td><span class="qx-stat-bar" style="--fill:'+Math.round(v/max*100)+'%" aria-hidden="true"></span><span>'+f.n(v)+'</span></td>'+
      '<td>'+(delta===null?'—':(delta>0?'+':delta<0?'−':'')+f.n(Math.abs(delta)))+'</td></tr>';
  }).join('');
  breakdown.innerHTML='<div class="qx-stat-foot">'+f.n(reading.messageCount)+' 条消息 · '+f.n(reading.toolCount)+' 项工具定义 · '+f.n(reading.images)+
    ' 张图。分类按宿主标识估算，系统与人格未强拆；不计图片编码和协议封装，不能拿各项相加替代总用量。</div>'+
    '<table><caption>输入组成 · '+(isPlan?'当前计划':'选中请求')+'</caption><thead><tr><th scope="col">类别</th><th scope="col">约 token</th>'+
    '<th scope="col">变化</th></tr></thead><tbody>'+body+'</tbody></table>';
}
function qxPaintTurnView(target,view,expected,limit,turns,state,detail,f,v){
  const $=x=>target.querySelector(x),{ti,ri}=state,compare=$('#qx-stat-compare');
  const chosen=turns[ti], observed=chosen??turns[0];
  const req=chosen?.requests?.[ri], latest=req??observed?.requests?.at(-1);
  const baseline=compare.value==='turn'?turns[ti+1]?.requests.find(r=>r.round===req?.round):
    ri>0?chosen?.requests[ri-1]:turns[ti+1]?.requests?.at(-1);
  const reading=ti===-1?view.plan:req?.context, previous=baseline?.context;
  $('#qx-stat-round-label').hidden=$('#qx-stat-compare-label').hidden=$('.qx-stat-step').hidden=ti<0;
  $('#qx-stat-back').disabled=ri<=0;
  $('#qx-stat-next').disabled=ri>=(chosen?.requests?.length??0)-1;
  if(detail)$('#qx-stat-compare-label').hidden=true;
  const plan=expected?'输入 '+f.n(expected.input_tokens)+' · 预留输出 '+f.n(expected.reserved_output_tokens):'尚无计划估算';
  const full=observed?.knownComplete&&!observed.possibleRetries;
  const completeness=!observed?'尚无模型请求':(full?'整轮 ':'已观测 ')+
    observed.requests.length+(f.num(observed.declared)!==null?'/'+observed.declared:'')+' 次'+
    (observed.possibleRetries?' · 存在重试，只计最终返回':'');
  $('.qx-stat-tiles').innerHTML=(detail?
    f.tile('本轮请求',f.n(observed.requests.length),f.fmt(observed.stamp)+' · '+(observed.knownComplete?'记录完整':'记录不完整')):
    f.tile('当前计划 · 宿主估算',f.n(expected?.total_tokens),
      plan+(f.num(limit)>0?' / 上限 '+f.n(limit):' · 上限未知')))+
    f.tile(latest?(ti<0?'最近请求':'选中请求')+' · 第 '+latest.round+' 次缓存':'请求缓存',f.ratio(latest?.usage),f.tokensWithCache(latest?.usage))+
    f.tile(observed&&!full?'已观测请求缓存 · 以输入量加权':'整轮缓存 · 以输入量加权',f.ratio(observed?.totals),
      completeness+(observed?' · '+f.tokensWithCache(observed.totals):'')+
      (observed?.estimatedCacheParts?' · 含按返回数据补算':''));
  const meta=$('.qx-stat-meta');
  meta.hidden=!latest;
  if(latest){
    const reported=f.money(latest.reportedCost?.total,latest.reportedCost?.currency);
    const reference=latest.referenceCost;
    const costs=reported?'费用实报 '+reported:reference?'费用未实报 · 公开价参考 '+f.money(reference.min,'CNY')+
      (reference.min===reference.max?'':' 至 '+f.money(reference.max,'CNY')):'费用未实报';
    meta.textContent=[
      '匿名统计：'+(latest.requestedModel??'未知')+(latest.responseModel?' / 实报 '+latest.responseModel:''),
      latest.context?'消息 '+f.n(latest.context.messageCount)+' 条 · 工具定义 '+f.n(latest.context.toolCount)+' 个':null,
      latest.compression===true?'本轮更新了压缩交接':null,
      '该请求 '+f.timing(latest.elapsedMs)+' · 首字 '+f.timing(latest.firstVisibleMs)+' · '+costs,
      observed?.elapsedMs!=null?'宿主整轮耗时 '+f.timing(observed.elapsedMs):null,
    ].filter(Boolean).join(' ｜ ');
  }
  const lines=[],lifecycle=$('#qx-lifecycle');
  lifecycle.hidden=true;
  if(ti<0)qxPaintLifecycle(lifecycle,view,turns,f,lines);
  else qxPaintTurnNotes(req,baseline,previous,f,lines);
  if(view.recent?.partial)lines.push('近期列表受保留期与条数限制。');
  $('#qx-stat-note').textContent=lines.join(' ');
  qxPaintMemoryGap(target,observed,f,v);
  qxPaintBreakdown(target,reading,previous,ti===-1,f);
}
async function showQxDetail(app,id){
  const session=app.state.session;
  const box=document.createElement('dialog');
  box.className='qx-turn-dialog';
  box.setAttribute('aria-label','本轮详情');
  box.innerHTML='<form method="dialog"><button class="btn small">关闭</button></form><section id="qx-context-inspector">正在读取本轮统计…</section>';
  box.onclose=()=>box.remove();
  document.body.append(box);
  box.showModal();
  const target=box.querySelector('section');
  try{
    const value=await api('/api/session/context?'+new URLSearchParams({id:session,reply:id}));
    if(!box.open||app.state.session!==session)return box.close();
    const turns=value.qx_context?.recent?.turns;
    if(turns?.length===1)paintQxContext(target,value,true);
    else target.textContent=value.qx_context?.recent===null?'历史已关闭。':'没有可唯一对应的请求记录。旧回复、本地回答或已过期的记录可能没有详情。';
  }catch{target.textContent='本轮统计读取失败，请稍后再试。';}
}
function paintQxContext(target,value,detail=false){
  if(!target)return;
  const f=qxCreateFmt(), v=qxMemoryVocab();
  const view=value?.qx_context, expected=value?.context_estimate, limit=value?.model?.context_window;
  const turns=Array.isArray(view?.recent?.turns)?view.recent.turns:[];
  target.innerHTML=qxContextShellHtml();
  const $=x=>target.querySelector(x), note=$('#qx-stat-note');
  const picked=$('#qx-stat-turn'), round=$('#qx-stat-round'), compare=$('#qx-stat-compare');
  if(!view){
    note.textContent=value?.error?'未读到当前上下文。':'仅在当前的千星本机私人会话中显示。';
    return;
  }
  if(detail){
    $('#qx-stat-title').textContent='本轮详情';
    $('.qx-stat-help').textContent='仅显示这条回复的请求与用量。各项输入为本机估算。';
    picked.parentElement.hidden=true;
  }else if(view.background)qxPaintBackground(target,view.background,f);
  if(!detail&&view.dialogueModel)qxPaintModelState(target,view.dialogueModel,f);
  const option=(text,number)=>new Option(text,String(number));
  picked.append(option('当前计划（未发送）',-1),...turns.map((row,i)=>option((i===0?'最近一轮':'往前 '+i+' 轮')+' · '+f.fmt(row.stamp),i)));
  $('.qx-stat-controls').hidden=false;
  const state={ti:detail||turns[0]?.requests?.at(-1)?.context?0:-1,ri:0};
  picked.value=String(state.ti);
  const paint=()=>qxPaintTurnView(target,view,expected,limit,turns,state,detail,f,v);
  function selectRounds(){
    const rows=turns[state.ti]?.requests??[];
    round.replaceChildren(...rows.map((r,i)=>option('第 '+r.round+' 次 · '+f.fmt(r.stamp),i)));
    state.ri=Math.max(0,rows.length-1);
    round.value=String(state.ri);
  }
  picked.onchange=()=>{state.ti=Number(picked.value);selectRounds();paint();};
  round.onchange=()=>{state.ri=Number(round.value);paint();};compare.onchange=paint;
  $('#qx-stat-back').onclick=()=>{if(state.ri>0){round.value=String(--state.ri);paint();}};
  $('#qx-stat-next').onclick=()=>{if(state.ri<((turns[state.ti]?.requests?.length??0)-1)){round.value=String(++state.ri);paint();}};
  selectRounds();paint();
}
const css = `
#messages .qx-detail{display:block;margin:.35rem 0 0 auto;padding:4px 8px;border:0;background:transparent;font-size:12px;color:var(--muted);cursor:pointer}
#messages .qx-detail:hover{color:var(--accent);text-decoration:underline}
dialog.qx-turn-dialog{width:min(760px,94vw);max-height:88dvh;overflow:auto;background:var(--surface);color:var(--text);border:1px solid var(--line);border-radius:18px;padding:0}
.qx-turn-dialog::backdrop{background:#14203955}
.qx-turn-dialog form{position:sticky;top:0;z-index:1;background:var(--surface);text-align:right;padding:10px 14px 0}
#qx-context-inspector .qx-background{margin:10px 0;padding:12px;border-radius:10px;background:var(--bg);font-size:13px;line-height:1.8}
.qx-background summary{cursor:pointer;color:var(--accent)}
#qx-context-inspector{padding:clamp(12px,2.5vw,20px);margin-bottom:14px;min-width:0;overflow-wrap:anywhere}
#qx-context-inspector :is(h2,p){margin:0}
#qx-context-inspector .qx-stat-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
#qx-context-inspector h2{font-size:20px;margin:.2rem 0 0}
#qx-context-inspector .eyebrow,#qx-context-inspector .qx-stat-help{color:var(--muted);font-size:12px}
#qx-model-state:not([hidden]){display:flex;flex-wrap:wrap;align-items:center;gap:4px 16px;margin-bottom:12px;padding:12px 14px;background:color-mix(in srgb,var(--primary,#5b54bd) 7%,var(--bg));border-radius:12px;overflow-wrap:anywhere;font-size:13px}
#qx-model-state small{flex-basis:100%;color:var(--muted)}
#qx-context-inspector .qx-stat-label{font-size:11px;padding:3px 7px;background:var(--accent-soft);color:var(--accent);border-radius:99px}
#qx-context-inspector :is(.qx-stat-help,.qx-stat-foot){margin-block:7px 10px}
#qx-context-inspector :is(.qx-stat-foot,.qx-stat-meta){font-size:12px;color:var(--muted)}
#qx-context-inspector .qx-stat-meta{margin:9px 0;padding:8px 10px;background:var(--bg);border-radius:8px}
#qx-context-inspector .qx-stat-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:10px}
#qx-context-inspector .qx-stat-tile{padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);display:grid;gap:2px}
#qx-context-inspector .qx-stat-tile>span{color:var(--muted);font-size:12px}
#qx-context-inspector .qx-stat-tile>strong{font-size:clamp(18px,2vw,25px);line-height:1.3;color:var(--text);font-variant-numeric:tabular-nums}
#qx-context-inspector .qx-stat-tile>small{font-size:11px}
#qx-context-inspector #qx-lifecycle strong{font-size:16px;color:var(--accent)}
#qx-context-inspector :is(.qx-stat-controls,.qx-stat-step){display:flex;align-items:end;gap:8px;flex-wrap:wrap}
#qx-context-inspector [hidden]{display:none !important}
#qx-context-inspector .qx-stat-controls label{display:grid;flex:1 1 9rem;gap:3px;color:var(--text);min-width:0;font-size:12px}
#qx-context-inspector .qx-stat-controls select{width:100%;min-height:36px;padding:6px 8px}
#qx-context-inspector :is(button,select):focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#qx-context-inspector table{width:100%;border-spacing:0;table-layout:fixed;text-align:left;font-variant-numeric:tabular-nums}
#qx-context-inspector caption{text-align:left;font-size:13px;font-weight:650;padding:6px 0}
#qx-context-inspector table :is(th,td){border-bottom:1px solid var(--line);padding:5px 6px;font-size:12px}
#qx-context-inspector thead th{color:var(--muted);font-weight:550}
#qx-context-inspector table th:first-child{width:43%}
#qx-context-inspector table :is(th:last-child,td:last-child){width:23%;text-align:right}
#qx-context-inspector tbody th{font-weight:550}
#qx-context-inspector tbody td:nth-child(2){position:relative;text-align:right;isolation:isolate}
#qx-context-inspector .qx-stat-bar{position:absolute;z-index:-1;left:4px;top:5px;height:calc(100% - 10px);width:var(--fill);
  max-width:calc(100% - 8px);border-radius:5px;background:var(--accent-soft)}
#qx-context-inspector .qx-memory-gap{margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
#qx-context-inspector .qx-memory-gap h3{font-size:15px;margin:0 0 8px}
#qx-context-inspector .qx-memory-finding{margin:4px 0;padding:5px 8px;border-radius:7px;font-size:12px;background:var(--bg)}
#qx-context-inspector .qx-memory-finding.warn{background:color-mix(in srgb,#d9822b 14%,var(--bg))}
#qx-context-inspector .qx-memory-grid{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:5px 12px;margin:8px 0;font-size:12px}
#qx-context-inspector .qx-memory-grid dt{color:var(--muted)}
#qx-context-inspector .qx-memory-grid dd{margin:0;overflow-wrap:anywhere}
#qx-context-inspector .qx-export-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 6px}
#qx-context-inspector .qx-export-actions span{font-size:12px;color:var(--muted)}
@media(max-width:620px){
  #qx-context-inspector .qx-stat-tiles{grid-template-columns:minmax(0,1fr)}
  #qx-context-inspector .qx-stat-tile{grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:2px 6px}
  #qx-context-inspector .qx-stat-tile small{grid-column:1/-1}
}
`;
const consoleFunctions=[
  qxCreateFmt,qxMemoryVocab,qxContextShellHtml,qxGapRows,qxAnonymousMarkdown,
  qxPaintMemoryGap,qxPaintBackground,qxPaintModelState,qxPaintLifecycle,
  qxPaintTurnNotes,qxPaintBreakdown,qxPaintTurnView,showQxDetail,paintQxContext,
];
export const contextConsole='const qxContextStyle=document.createElement("style");\n'+
  'qxContextStyle.textContent='+JSON.stringify(css)+';\n'+
  'document.head.append(qxContextStyle);\n'+consoleFunctions.map(fn=>fn.toString()).join('\n')+'\n';
