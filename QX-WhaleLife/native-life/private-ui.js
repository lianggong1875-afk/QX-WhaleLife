import {mountContinuityTools} from './continuity-tools-ui.js';
import {createContinuityPanel} from './continuity-ui.js';

function bindFolderPicker(button,current,selected,failed){
  const picker=window.chrome?.webview;
  if(!picker)return ()=>{};
  const ticket=()=>crypto.randomUUID().replaceAll('-',''),probe=ticket();
  let pending=null;
  const reset=()=>{pending=null;button.disabled=false;};
  button.onclick=()=>{
    const scope=current();
    if(!scope||pending)return;
    pending={scope,request:ticket()};button.disabled=true;
    try{picker.postMessage('qx.workspace.choose:'+pending.request);}
    catch{reset();failed();}
  };
  picker.addEventListener('message',({data})=>{
    if(data?.type==='qx.workspace.available'&&data.request===probe){button.hidden=false;return;}
    if(data?.type!=='qx.workspace.folder'||!pending||pending.request!==data.request)return;
    const same=pending.scope===current();
    reset();
    if(!same)return;
    if(typeof data.directory==='string')selected(data.directory);
    else if(data.failed)failed();
  });
  try{picker.postMessage('qx.workspace.probe:'+probe);}catch{} // An older shell keeps the path field.
  return reset;
}

export function createPrivatePanel({api,$,label,control,empty,selectOptions,openSection,memoryReady}){
  const continuityPanel=createContinuityPanel(api,()=>session);
  const continuityTools=mountContinuityTools(api,()=>session,bindFolderPicker);
  const kinds={identity:'身份',relationship:'关系',preference:'偏好',state:'近期状态',commitment:'约定',history:'共同经历',event:'事件',experience:'经历',activity:'活动',interest:'兴趣',diary:'日记',count:'资料概况',reference:'笔记',letter:'信件'};
  const recallPaths={local:'本机记忆检索',semantic:'语义排序',workspace:'工作区摘录',life:'生活记录',summary:'状态说明'};
  const statusNames={current:'现行',candidate:'待确认',superseded:'已替代',expired:'已过期',withdrawn:'已撤回',rejected:'未启用',future:'未生效'};
  const kindText=x=>Object.hasOwn(kinds,x)?kinds[x]:'其他';
  const date=x=>Number.isFinite(x)&&Number.isFinite(new Date(x).getTime())?new Date(x).toLocaleString('zh-CN',{hour12:false}):'';
  const say=(id,text,error=false)=>{const el=$(id);el.textContent=text;el.dataset.state=error?'error':'status';};
  const openTab=target=>document.querySelector('[data-view='+target+']').click();
  $('go-private').onclick=()=>openSection('memory','browse');
  $('go-diary').onclick=()=>openSection('preferences','daily');
  $('go-cloud').onclick=$('private-cloud-link').onclick=()=>openSection('preferences','search');
  const key=$('cloud-key'), bucket=$('private-selection');
  const previewArea=$('private-preview'), confirm=$('private-confirm');
  let epoch=0, previewNumber=0, session=null, previewId=null, waitingOnly=false, sources=[], service=null, busy=false, pageOffset=0, pageSize=0;
  const active=n=>epoch===n;
  function resetPreview(){
    previewNumber++;previewId=null;waitingOnly=false;$('private-check').disabled=false;
    previewArea.hidden=true;confirm.hidden=true;confirm.disabled=true;
    for(const tag of ['private-rows','private-warnings','private-kinds'])$(tag).replaceChildren();
    $('private-inspect').open=$('private-issues').open=false;
    say('private-result','');
  }
  function clearFiles(){
    resetPreview();
    $('private-folder').value=$('private-files').value='';
    sources=[];$('private-source-files').replaceChildren();
    $('private-file-review').hidden=false;bucket.hidden=true;
  }
  function clearSearch(){
    $('private-query').value='';$('private-results').replaceChildren();say('private-found','');
  }
  function release(){
    epoch++;busy=false;session=null;service=null;key.value='';clearFiles();clearSearch();$('private-note-form').reset();say('private-note-status','');
    continuityPanel.reset();continuityTools.reset();
    $('workspace-form').reset();
    $('life-permission-form').reset();
    resetWorkspacePicker();
    for(const id of ['workspace-state','workspace-current','workspace-feedback'])say(id,'');
    say('life-permission-feedback','');
    $('private-hits').replaceChildren();$('private-batches').replaceChildren();$('private-records').replaceChildren();
    $('private-pages').hidden=true;pageOffset=pageSize=0;say('private-page-error','');
    $('private-pending').hidden=true;$('private-candidates').replaceChildren();
    $('diary-personal').hidden=true;$('diary-personal').inert=false;
    $('diary-personal-entries').replaceChildren();say('diary-personal-status','');
    $('private-content').hidden=$('cloud-content').hidden=$('private-life').hidden=true;
    $('cloud-form').reset();say('cloud-status','');
    daily=null;$('life-auto-form').reset();$('life-diary-text').textContent='';
    $('life-diary-latest').open=false;$('life-diary-model').replaceChildren();say('life-auto-status','');
    $('private-sources').open=false;
    $('cloud-key').placeholder='';$('cloud-alert').textContent='';
  }
  function request(action,input={}){
    if(!session)throw Error('请先切换到千星的本机私聊，再刷新。');
    return api('private',{action,session,...input});
  }
  function revise(id,approved){
    return run('private-result',async n=>{
      await request('review',{id,approved});if(!active(n))return;
      clearSearch();resetPreview();$('private-candidates').replaceChildren();
      say('private-result',approved?'已确认，可用于私人对话。':'已保留记录，不用于对话。');
      await updateMemory(n);
    });
  }
  function updateRecord(item,action,message,changes={}){
    return run('private-found',async n=>{
      await api('continuity',{action,session,id:item.id,expectedVersion:item.version,...changes});
      if(!active(n))return;
      resetPreview();$('private-results').replaceChildren();
      say('private-found',message);
      await updateMemory(n);
    });
  }
  function provenance({source,file,line}){
    const location=file&&file!==source?file:'';
    return [source?'来源：'+source:'',location,Number.isSafeInteger(line)&&line>0?'第 '+line+' 行':''].filter(Boolean).join(' · ');
  }
  function memoryItem(item,canEdit=false){
    const li=document.createElement('li');
    const current=item.status==='current'&&item.expiresAt!=null&&item.expiresAt<=Date.now()?'expired':item.status;
    const attr=[kindText(item.kind),item.withdrawn?'已撤回':Object.hasOwn(statusNames,current)?statusNames[current]:'',
      item.existing?'已存在':'',item.expiresAfterDays?'有效 '+item.expiresAfterDays+' 天':'',
      item.expiresAt?'有效至 '+date(item.expiresAt):'', provenance(item)];
    li.append(label('p',item.text),label('p',attr.filter(Boolean).join(' · '),'meta'));
    if(canEdit&&item.status==='candidate')li.append(control('确认这条记忆',()=>revise(item.id,true)),control('不启用',()=>revise(item.id,false)));
    if(canEdit&&Number.isSafeInteger(item.version)){
      if(current==='current')li.append(control('不再作为现行记忆',()=>updateRecord(item,'retire','已标记为过往记录。')));
      const history=document.createElement('details');
      const head=label('summary','修订历史');
      const rows=document.createElement('ol');
      history.append(head,rows);
      history.addEventListener('toggle',()=>{
        if(history.open)void run('private-found',async n=>{
          if(!session)return;
          const result=await api('continuity',{action:'recordHistory',session,id:item.id});
          if(!active(n))return;
          rows.replaceChildren(...(result.history?.changes??[]).map(change=>label('li',
            (change.at?date(change.at)+' · ':'')+change.reason)));
        });
      });
      li.append(history);
      if(current==='current'){
        const edit=document.createElement('details'),form=document.createElement('form'),
          newText=document.createElement('textarea'), reason=document.createElement('input');
        form.className='form';newText.value=item.text;newText.maxLength=2000;newText.required=true;
        newText.setAttribute('aria-label','修正后的原文');
        reason.maxLength=180;reason.placeholder='修正原因（可不填）';reason.setAttribute('aria-label','修正原因');
        form.append(newText,reason,label('button','保存新版本'));
        edit.append(label('summary','修正这条记录'),form);
        form.onsubmit=event=>{
          event.preventDefault();
          void updateRecord(item,'correct','已保存新版本。旧结论仍可追溯。',{text:newText.value,reason:reason.value});
        };
        li.append(edit);
      }
      if(item.canRestore)li.append(control('恢复此结论',()=>updateRecord(item,'restore','已经恢复。可再次查找确认。')));
    }
    return li;
  }
  function paintMemory(data){
    const m=data.memory, list=$('private-batches'),hits=$('private-hits');
    $('memory-total').textContent=m.total;
    $('memory-active').textContent=data.recallPaused?'已暂停':m.active;
    $('memory-pending').textContent=m.counts.candidate;
    say('private-state',data.recallPaused?'资料还在。对话召回已暂停，可在设置里恢复。':
      m.total?'已连接本机记忆库。相关内容才会出现在对话里。':'还没有迁入记忆。可以先查已挂载的工作区，或导入一批。');
    const workspace=data.workspace;
    const permission=workspace?.permission??'full';
    for(const input of $('life-permission-form').elements['life-permission'])input.checked=input.value===permission;
    say('life-permission-feedback',permission==='full'?'当前：完全权限。千星可自主使用自己的生活资料与工具。':'当前：工作区。只开放已指定的生活笔记目录。');
    const folder=['topic','explicit'].includes(workspace?.mode);
    const selected=workspace?.mode==='topic'?'相关话题':folder?'明确点名':'原清单';
    say('workspace-state',workspace?.status==='已挂载'?
      '已挂载 '+workspace.files+' 份候选笔记 · '+selected+(workspace.partial?' · 部分目录未列出':''):
      (workspace?.status??'未核对'));
    say('workspace-current',workspace?.directory?'当前目录：'+workspace.directory:'选择一处只放生活笔记的文件夹。');
    $('workspace-directory').value=folder?workspace.directory:'';
    $('workspace-mode').value=folder?workspace.mode:'explicit';
    $('workspace-list').hidden=workspace?.mode==='list';
    $('workspace-off').hidden=workspace?.mode==='off';
    const {items,offset,pageSize:size}=data.records;
    pageOffset=offset;pageSize=size;
    $('private-records').replaceChildren(...items.map(item=>memoryItem(item)));
    if(!items.length)empty($('private-records'),'还没有已确认、在有效期内的记忆。待确认和旧记忆仍可在本机查找。');
    $('private-pages').hidden=m.active<=size;
    $('private-prev').disabled=!offset;
    $('private-next').disabled=offset+items.length>=m.active;
    $('private-page').textContent=(offset+1)+'–'+(offset+items.length)+' / '+m.active;
    say('private-page-error','');
    list.replaceChildren();hits.replaceChildren();
    const pending=m.candidates??[];
    $('private-pending').hidden=!pending.length;
    $('private-pending-title').textContent='等待确认 · '+m.counts.candidate+' 条'+(pending.length<m.counts.candidate?'（显示最近 '+pending.length+' 条）':'');
    $('private-candidates').replaceChildren(...pending.map(item=>memoryItem(item,true)));
    for(const hit of data.hits??[]){
      const li=document.createElement('li');
      li.append(label('strong',kindText(hit.kind)+' · '+(recallPaths[hit.path]??'参考资料')),label('p',provenance(hit)||'来源未注明','meta'));hits.append(li);
    }
    if(!hits.children.length)empty(hits,'没有可显示的准备记录。当前会话可能没有匹配资料，或者尚未开始新一轮对话。');
    for(const batch of m.batches??[]){
      const li=document.createElement('li');
      li.append(label('strong',date(batch.createdAt)+' · '+(batch.origin==='owner-note'?'手记':batch.total+' 条')));
      if(batch.withdrawnAt)li.append(label('p','已撤回 · '+date(batch.withdrawnAt),'meta'));
      else li.append(control(batch.origin==='owner-note'?'撤回手记':'撤回这批记忆',()=>run('private-result',async n=>{
        await request('retract',{batchId:batch.batchId});
        if(!active(n))return;
        clearSearch();resetPreview();hits.replaceChildren();list.replaceChildren();
        say('private-result','已撤回，这一批不会再被召回。旧对话和已发出的请求不变。');
        await updateMemory(n);
      })));
      list.append(li);
    }
    if(!list.children.length)empty(list,'还没有迁入记录。');
  }
  async function updateMemory(n){
    try{
      const data=await request('read',{view:'memory',offset:pageOffset});
      if(!active(n))return;
      paintMemory(data);
    }catch{if(active(n))say('private-state','列表暂未刷新。请点“刷新记忆”核对最新状态。',true);}
  }
  const showPage=offset=>run('private-page-error',async n=>{
    const data=await request('read',{view:'memory',offset});
    if(!active(n))return;
    paintMemory(data);
    $('private-records').scrollTop=0;
  });
  $('private-prev').onclick=()=>showPage(pageOffset-pageSize);
  $('private-next').onclick=()=>showPage(pageOffset+pageSize);
  function setBusy(value){
    busy=value;
    for(const id of ['private-content','cloud-content','diary-personal']){
      const pane=$(id);
      pane.setAttribute('aria-busy',String(value));
      // 子面板自行决定按钮是否可用，不能在请求结束时一律解锁。
      pane.inert=value;
    }
    $('cloud-refresh').disabled=$('private-refresh').disabled=value;
  }
  async function run(id,job){
    if(busy||!session)return;
    const n=epoch;setBusy(true);
    try{await job(n);}
    catch(error){if(active(n))say(id,error.message||'暂时无法完成，请刷新后重试。',true);}
    finally{if(active(n))setBusy(false);}
  }
  function setWorkspace(mode){
    return run('workspace-feedback',async n=>{
      const directory=$('workspace-directory').value.trim().replace(/^"(.+)"$/u,'$1');
      await request('workspace',{mode,...(['topic','explicit'].includes(mode)?{directory}:{})});
      if(!active(n))return;
      clearSearch();
      await updateMemory(n);
      if(active(n))say('workspace-feedback',mode==='off'?'工作区已关闭。':mode==='list'?'已切回原文件清单。':'目录已保存。可在下方用关键词试查。');
    });
  }

  const resetWorkspacePicker=bindFolderPicker($('workspace-choose'),()=>session&&!busy?session+':'+epoch:null,directory=>{
    $('workspace-directory').value=directory;
    say('workspace-feedback','已选目录，点“使用此目录”保存。');
  },()=>say('workspace-feedback','打不开目录选择器，可以直接粘贴路径。',true));
  $('workspace-form').onsubmit=e=>{e.preventDefault();void setWorkspace($('workspace-mode').value);};
  $('workspace-list').onclick=()=>setWorkspace('list');
  $('workspace-off').onclick=()=>setWorkspace('off');
  function setLifePermission(permission){
    return run('life-permission-feedback',async n=>{
      const saved=await request('lifePermission',{permission});
      if(!active(n))return;
      await updateMemory(n);
      if(active(n))say('life-permission-feedback',saved.permission==='full'?
        '已保存：完全权限。千星可自主使用自己的生活资料与工具。':'已保存：工作区。只开放已指定的生活笔记目录。');
    });
  }
  $('life-permission-form').onchange=e=>{
    if(e.target.name==='life-permission')void setLifePermission(e.target.value);
  };
  function showPreview(p){
    const inserts=p.pendingInsert??p.total;
    previewId=inserts>0&&!p.withdrawn&&typeof p.previewId==='string'?p.previewId:null;
    previewArea.hidden=false;confirm.hidden=!previewId;confirm.disabled=!previewId;
    confirm.textContent='确认导入 '+inserts+' 条';
    const c=p.counts;
    waitingOnly=c.candidate>0&&!c.current;
    $('private-summary').textContent=`共 ${p.total} 条：${c.current} 条现行，${c.candidate} 条待确认，${c.superseded} 条已替代。`+(c.expired?'另有 '+c.expired+' 条已过期。':'');
    $('private-kinds').replaceChildren(...Object.entries(p.kinds).filter(([,count])=>count>0).map(([k,count])=>label('span',kindText(k)+' '+count,'badge')));
    $('private-rows').replaceChildren(...p.items.map(item=>memoryItem(item)));
    $('private-inspect').hidden=!p.items.length;
    const warnings=p.warnings??[],skipped=p.skipped??[];
    $('private-issues').hidden=!warnings.length&&!skipped.length;
    $('private-issue-summary').textContent=`${warnings.length} 条提示，${skipped.length} 项跳过`;
    $('private-issues').open=skipped.length>0&&p.total===0;
    const issue=(prefix,row)=>label('li',[prefix,row.file,row.line?'第 '+row.line+' 行':'',row.message].filter(Boolean).join(' · '));
    $('private-warnings').replaceChildren(...warnings.map(row=>issue('提示',row)),...skipped.map(row=>issue('跳过',row)));
    $('private-notice').hidden=!previewId;
    if(p.total&&!inserts){say('private-result',p.withdrawn?'这批记忆已撤回，未重新启用。':'这批资料已存在，没有重复写入。');return;}
    const cloud=p.semanticDestination?'已开启云端检索，符合条件的记忆可同步到 '+p.semanticDestination+'。':'';
    say('private-result',p.total?'预览完成，尚未写入。'+cloud:'没有识别到可迁入的记忆。请检查文件或重新选择。',!p.total);
  }
  function picked(){
    const indices=[...$('private-source-files').querySelectorAll('input:checked')].map(x=>Number(x.value));
    $('private-file-summary').textContent=`已选 ${indices.length} / ${sources.length} 份资料 · 调整范围`;
    return indices.map(i=>sources[i]);
  }
  async function previewFiles(){
    resetPreview();
    const chosen=picked(), rev=previewNumber, n=epoch;
    const tooMany='每批最多 24 份，传入本机的预览内容不能超过 2 MiB。请减选后重新预览。';
    if(!chosen.length||chosen.length>24||chosen.reduce((sum,s)=>sum+s.file.size,0)>2*1024*1024){

      say('private-result',!chosen.length?'没有自动勾选的记忆。请核对文件，勾选后点“重新预览”。':tooMany,true);return;
    }
    const current=()=>active(n)&&rev===previewNumber;
    say('private-result','正在本机识别记忆…');$('private-check').disabled=true;
    try{
      const files=[];
      for(const {file,name} of chosen){
        if(!current())return;
        const bytes=await file.arrayBuffer();
        files.push({name,text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)});
      }
      if(!current())return;
      if(new TextEncoder().encode(JSON.stringify({action:'preview',session,files})).length>2*1024*1024)throw Error(tooMany);
      const p=await request('preview',{files});
      if(current())showPreview(p);
    }catch(e){
      if(!current())return;
      say('private-result',e instanceof TypeError?'请检查文件是否为 UTF-8，或检查本机连接后重试。':e.message,true);

    }finally{if(current())$('private-check').disabled=false;}
  }
  function selectFiles(input){
    const entries=[...input.files];
    if(!entries.length||busy||!session)return;
    clearFiles();
    // Never read an unrelated document, answer key or chat example by default.
    // An explicitly selected file still goes through a local-only preview.
    const folder=input.id==='private-folder';
    const allow=/\.(?:jsonl|ndjson|json|txt|md|markdown)$/iu;
    const companion=/盲测|评分|题库|试题|验收|样例|样本|示例|报告|问题|提示词|计划书|交接|需求|\b(?:prompt|examples?|samples?|evaluation|rubric|tests?)\b/iu;
    const memory=/记忆|回忆|共同经历|关系|自我认识|偏好|约定|身份|近况|memory|memories|identity|history|preference/iu;
    const structured=/\.(?:jsonl|ndjson)$/iu;
    sources=entries.filter(f=>allow.test(f.name)&&!/(^|\/)\./u.test(f.webkitRelativePath||f.name)).map(file=>({
      file,name:file.webkitRelativePath||file.name,
      selected:!folder||(!companion.test(file.name)&&(structured.test(file.name)||memory.test(file.name))),
    }));
    if(!sources.length){say('private-result','未找到可读取的记忆。支持 JSONL、NDJSON、JSON、TXT 或 Markdown。',true);return;}
    bucket.hidden=false;
    const list=$('private-source-files');
    for(const [i,source] of sources.entries()){
      const li=document.createElement('li'),row=label('label','', 'check'),box=document.createElement('input');
      box.type='checkbox';box.value=String(i);box.checked=source.selected;
      box.onchange=()=>{
        resetPreview();picked();
        say('private-result','选择有变化，请重新预览。');
      };
      row.append(box,label('span',source.name));li.append(row);list.append(li);
    }
    void previewFiles();
  }
  $('private-choose').onclick=()=>$('private-folder').click();
  $('private-select').onclick=()=>$('private-files').click();
  $('private-native-fact-preview').onclick=()=>run('private-result',async n=>{
    clearFiles();
    say('private-result','正在核对本会话的旧事实…');
    const preview=await request('preview',{source:'whalelife-local'});
    if(!active(n))return;
    bucket.hidden=false;$('private-file-review').hidden=true;
    showPreview(preview);$('private-inspect').open=true;
  });
  for(const input of [$('private-folder'),$('private-files')])input.onchange=()=>selectFiles(input);
  $('private-clear').onclick=clearFiles;
  $('private-check').onclick=previewFiles;
  confirm.onclick=()=>run('private-result',async n=>{
    if(!previewId)return;
    const pending=waitingOnly;
    say('private-result','正在写入并核对记忆…');
    let receipt;
    try{receipt=await request('import',{previewId});}
    catch(e){
      if(active(n)){resetPreview();}
      throw e;
    }
    if(!active(n))return;
    clearFiles();
    const good=receipt.verified===true;
    const result=receipt.replayed?'这批资料已导入，没有重复写入。':`已导入 ${receipt.inserted} 条。`;
    say('private-result',result+(good?(pending?'已放到「等待确认」，核对后再用于对话。':'核对通过。'):'请刷新记忆，核对这批资料的状态。'),!good);
    await updateMemory(n);
  });
  $('private-note-form').onsubmit=event=>{
    event.preventDefault();
    const text=$('private-note-text').value.trim();
    if(!text){say('private-note-status','请先写下想记住的内容。',true);return;}
    void run('private-note-status',async n=>{
      resetPreview();
      const {inserted,active:inUse,withdrawn}=await api('private-note',{session,kind:$('private-note-kind').value,text});
      if(!active(n))return;
      if(!inserted){say('private-note-status',withdrawn?'这条记忆已撤回，没有重新启用。':'这条记忆已存在，没有重复写入。');return;}
      $('private-note-form').reset();pageOffset=0;
      say('private-note-status',inUse?'已记下，可用于私人对话。':'已保存为待确认记忆。');
      await updateMemory(n);
    });
  };
  $('private-search').onsubmit=event=>{
    event.preventDefault();const query=$('private-query').value.trim();if(!query)return;
    $('private-results').replaceChildren();say('private-found','正在本机查找…');
    void run('private-found',async n=>{
      const {results,workspace}=await request('search',{query});if(!active(n))return;
      const notes=(workspace?.items??[]).map(item=>{
        const li=document.createElement('li');
        li.append(label('p',item.text),label('p','工作区笔记 · '+item.file+' · 第 '+item.line+' 行','meta'));
        return li;
      });
      $('private-results').replaceChildren(...results.map(item=>memoryItem(item,true)),...notes);
      const count=results.length+notes.length;
      say('private-found',count?'找到 '+results.length+' 条已迁记忆、'+notes.length+' 条工作区摘录。':
        '这次没有找到对应内容。可换一个关键词。'+(workspace?.status==='未挂载'?' 工作区笔记尚未挂载。':''));
    });
  };
  let daily=null;
  function paintCloud(cfg){
    service=cfg;key.value='';
    $('cloud-enabled').checked=cfg.enabled;
    $('cloud-base').value=cfg.baseUrl;
    key.placeholder=cfg.hasKey?'密钥已保存，留空保持不变':'填写所选服务的密钥';
    $('cloud-embed').value=cfg.embeddingModel;
    $('cloud-reranker').value=cfg.rerankModel;
    $('cloud-rerank').checked=cfg.rerank;
    $('cloud-auto').checked=cfg.autoSync;
    $('cloud-dimensions').value=cfg.dimensions;
    $('cloud-minutes').value=cfg.syncMinutes;
    $('cloud-limit').value=cfg.dailyLimit;
    $('cloud-state').textContent=cfg.enabled?'已允许云端检索':'云端检索已关闭';
    $('cloud-budget').textContent=`今日请求 ${cfg.usedToday} / ${cfg.dailyLimit}`;
    const last=cfg.lastSyncAt?'上次同步：'+date(cfg.lastSyncAt):'尚未同步';
    const counts=cfg.coverage;
    $('cloud-progress').textContent=`适用 ${counts.eligible} 条记忆 · 排除 ${counts.excluded} 条。分块去重后已索引 ${cfg.indexed} 条，待索引 ${cfg.remaining} 条。${last}。`;
    const issues=[
      ['缺失',counts.missing],['排队中',counts.pending],['结果未知',counts.uncertain],['损坏',counts.invalid],
      ['孤立',counts.orphan],['撤回残留',counts.withdrawn],['版本不符',counts.staleVersion],
      ['来源变化',counts.sourceChanged],['定位悬空',counts.dangling+counts.unlocated],['待关联',counts.unbound],
      ['仅含首段',counts.limited],
    ].filter(([,n])=>n).map(([key,n])=>key+' '+n);
    $('cloud-index-issues').textContent=issues.join(' · ');
    $('cloud-index-issues').hidden=!issues.length;
    $('cloud-upgrade').hidden=cfg.fullChunks===true;
    $('cloud-chunks').checked=false;
    $('cloud-alert').textContent=cfg.uncertain>0?'有结果未知的向量请求，重新同步可能重复计费。':cfg.lastError||'';
    $('cloud-sync').textContent=cfg.uncertain>0?'确认重试（可能重复计费）':'立即同步';
    $('cloud-sync').disabled=!cfg.enabled;
    $('cloud-revoke').disabled=!(cfg.enabled||cfg.hasKey);
  }
  function cloudSettings(){
    const baseUrl=$('cloud-base').value.trim(),apiKey=key.value.trim();
    const enabled=$('cloud-enabled').checked;
    let addr;
    try{addr=new URL(baseUrl);}catch{throw Error('请填写完整的服务地址。');}
    if(addr.username||addr.password||addr.search||addr.hash||
       !(addr.protocol==='https:'||(addr.protocol==='http:'&&addr.hostname==='127.0.0.1'&&addr.port))){
      throw Error('请使用 HTTPS 地址或本机环回服务。密钥只能填写在 API Key 一栏。');
    }
    const changed=addr.href.replace(/\/+$/u,'')!==service.baseUrl;
    if(!apiKey&&((service.hasKey&&changed)||(enabled&&addr.protocol==='https:'&&!service.hasKey))){
      throw Error(changed?'切换服务请重新填写密钥，旧密钥不会转给新服务。':'请先填写此服务的 API Key。');
    }
    const embeddingModel=$('cloud-embed').value.trim(),rerankModel=$('cloud-reranker').value.trim();
    if(![embeddingModel,rerankModel].every(x=>/^[A-Za-z0-9_][A-Za-z0-9/:._-]{0,159}$/u.test(x))){
      throw Error('请核对向量和重排模型名称。');
    }
    return {enabled,baseUrl,embeddingModel,rerankModel,fullChunks:!!service.fullChunks||(enabled&&$('cloud-chunks').checked),...(apiKey?{apiKey}:{}),
      dimensions:$('cloud-dimensions').valueAsNumber,syncMinutes:$('cloud-minutes').valueAsNumber,
      dailyLimit:$('cloud-limit').valueAsNumber,autoSync:$('cloud-auto').checked,rerank:$('cloud-rerank').checked};
  }
  function cloudAction(action,input={}){
    return run('cloud-status',async n=>{
      say('cloud-status',action==='sync'?'正在同步…':'正在保存…');
      const data=await request(action,{...input,revision:service.revision});
      if(!active(n))return;
      paintCloud(data.semantic);
      if(action==='sync'){
        const error=data.semantic.lastError;
        say('cloud-status',error||`同步完成，本次新增 ${data.result?.added??0} 条索引。`,!!error);
      }else if(action==='revoke')say('cloud-status','授权已撤销。已移除保存的服务密钥。');
      else say('cloud-status','设置已保存。'+(data.semantic.enabled?'新请求将按以上授权执行。':'不会再发起云端语义请求。'));
    });
  }
  $('cloud-form').onsubmit=event=>{
    event.preventDefault();
    try{
      const settings=cloudSettings();
      key.value='';void cloudAction('configure',{settings});
    }catch(error){say('cloud-status',error.message,true);}
  };
  $('cloud-sync').onclick=()=>cloudAction('sync',service?.uncertain>0?{retryUncertain:true}:{});
  $('cloud-revoke').onclick=()=>{key.value='';void cloudAction('revoke');};
  const diaryStates={saved:'已写入今天的回顾。',uncertain:'本次结果未知，今天不会重复请求。',
    paused:'自动生活已暂停。','daily-budget-used':'今天已尝试过一次，不会重复请求。',
    'reselect-model':'日记模型不可用，请重新选择。','no-evidence':'还没有可供回顾的记录。',
    'disabled-or-not-due':'日记未开启，或尚未到回顾时间。'};
  function paintLife(life){
    daily=life;$('private-life').hidden=!life;
    if(!life)return;
    $('life-auto-memory').checked=life.autoMemory;
    $('life-auto-diary').checked=life.enabled;
    $('life-pause-recall').checked=life.recallPaused;
    $('life-diary-time').value=life.dailyAt;
    selectOptions($('life-diary-model'),life.models??[],life.modelId);
    const unresolved=life.callsToday&&['uncertain','attempted'].includes(life.diaryAttempt?.status);
    $('life-diary-usage').textContent=`今天已尝试 ${life.callsToday} / 1 次。`;
    $('life-diary-now').disabled=!life.enabled||life.callsToday>=1;
    const last=life.latestDiary;
    $('life-diary-latest').hidden=!last;
    $('life-diary-text').textContent=last?last.day+' · '+last.text:'';
    if(unresolved)$('life-diary-usage').textContent+=' 本次未保存，今天不会重复请求。';
  }
  $('life-auto-form').onsubmit=event=>{
    event.preventDefault();
    const settings={revision:daily?.revision,enabled:$('life-auto-diary').checked,modelId:$('life-diary-model').value,
      autoMemory:$('life-auto-memory').checked,recallPaused:$('life-pause-recall').checked,dailyAt:$('life-diary-time').value};
    if(settings.enabled&&!settings.modelId){say('life-auto-status','请先在“模型服务”中添加可用的模型，再选择日记模型。',true);return;}
    void run('life-auto-status',async n=>{
      const data=await request('lifeSettings',{settings});if(!active(n))return;
      paintLife(data.life);say('life-auto-status','日常设置已保存。');
    });
  };
  $('life-diary-now').onclick=()=>run('life-auto-status',async n=>{
    say('life-auto-status','正在回顾今天…');
    const data=await request('diaryNow');if(!active(n))return;
    paintLife(data.life);
    say('life-auto-status',diaryStates[data.result?.status]||'请刷新后查看日记状态。');
  });
  async function showJournal(n,before=null){
    const data=await api('private',{action:'read',view:'journal',...(session?{session}:{}),...(before?{before}:{})});
    if(!active(n))return;
    session=data.session;
    const {entries,enabled,nextBefore}=data.life;
    const rows=$('diary-personal-entries');
    rows.replaceChildren();
    if(!entries.length)empty(rows,before?'没有更早的日记。':enabled?'还没有留下日记。':'还没有开启自动日记。');
    for(const {day,text} of entries){
      const li=document.createElement('li');
      const withdraw=control('撤回',()=>run('diary-personal-status',async current=>{
        await request('diaryWithdraw',{day});
        if(!active(current))return;
        say('diary-personal-status','已撤回 '+day+' 的日记。');
        await showJournal(current,before);
      }));
      withdraw.setAttribute('aria-label','撤回 '+day+' 的日记');
      li.append(label('strong',day),label('p',text),withdraw);
      rows.append(li);
    }
    const latest=$('diary-latest'),older=$('diary-older');
    latest.hidden=!before;older.hidden=!nextBefore;
    latest.onclick=()=>run('diary-personal-status',showJournal);
    older.onclick=()=>run('diary-personal-status',current=>showJournal(current,nextBefore));
    $('diary-personal').hidden=false;
  }
  async function activate(target,legacyOpening){
    release();
    if(target==='journal'){
      const rev=epoch;
      try{await showJournal(rev);}
      catch(error){if(active(rev)&&error.status!==404)say('feedback','私人日记读取失败：'+error.message,true);}
      return;
    }
    if(!['memory','preferences'].includes(target))return;
    const n=epoch,mem=target==='memory';
    const where=mem?'private-state':'cloud-availability';
    say(where,'正在读取私人设置…');
    setBusy(true);
    try{
      const opened=mem?await legacyOpening:null;
      if(!active(n))return;
      if(opened?.trial){say(where,'试迁目录只显示独立账本，不会转为正式私人记忆。');return;}
      const data=await api('private',{action:'read',view:target,...(mem?{session:opened.session}:{})});
      if(!active(n))return;
      if(!data.available||!data.session||data.mode!=='private')throw Error('当前窗口不是千星的正式私人环境。请先切换到千星的桌面私聊。');
      session=data.session;
      if(mem){paintMemory(data);$('private-content').hidden=false;memoryReady();}
      else{
        paintCloud(data.semantic);paintLife(data.life);
        $('cloud-content').hidden=false;say(where,'');

      }
      return session;
    }catch(error){
      if(active(n))say(where,error.message||'请先打开千星的桌面私聊，再刷新。',true);
      if(error.status===403||error.status===409)return null;
    }
    finally{if(active(n))setBusy(false);}
  }
  $('private-refresh').onclick=()=>openTab('memory');
  $('cloud-refresh').onclick=()=>openTab('preferences');
  window.addEventListener('pagehide',release);
  return {activate};
}
