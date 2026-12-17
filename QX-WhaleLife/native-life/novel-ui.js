export function mountNovelPanel({$,api,label,control,state}) {
  let novelBusy=false,novelDraftVersion=0,novelSeed,novelRequestId,active=false,catalogLoaded=false;
  let catalogOffset=0,catalogEntry=null,novelStyle=null,catalogImport=null;
  const catalogVersion={browse:0,import:0};
  const novelCharacters=new Map();
  const catalogMessage=$('novel-catalog-status'),catalogList=$('novel-catalog-list');
  function catalogChosen(){
    $('novel-catalog-selection').textContent=[novelStyle?'画风：'+novelStyle.title:'',novelCharacters.size?'独立角色：'+[...novelCharacters.keys()].join('、'):''].filter(Boolean).join(' · ');
    $('novel-catalog-reset').hidden=!novelStyle&&!novelCharacters.size;
  }
  function clearNovelCatalog(){
    catalogVersion.browse++;catalogVersion.import++;catalogOffset=0;catalogEntry=null;novelStyle=null;novelCharacters.clear();
    catalogImport=null;$('novel-catalog-apply').hidden=true;$('novel-catalog-directory').value='';$('novel-catalog-import-status').textContent='';
    active=catalogLoaded=false;catalogList.replaceChildren();catalogMessage.textContent='';$('novel-catalog-content').value='';
    $('novel-catalog-query').value='';$('novel-catalog-group').replaceChildren();
    $('novel-catalog-preview').hidden=$('novel-catalog-pages').hidden=true;catalogChosen();
  }
  async function catalogAction(action,options,paint,status=catalogMessage){
    const {session,requests,view}=state();
    if(!session||!requests||view.inert||!active)return;
    const {signal}=requests;
    const lane=status===catalogMessage?'browse':'import',v=++catalogVersion[lane];
    const current=()=>!signal.aborted&&v===catalogVersion[lane]&&session===state().session;
    try{
      const result=await api('novel-art',{action,session,...options},signal);
      if(current())paint(result);
    }catch(e){if(current())status.textContent=e.message;}
  }
  const catalogKind=$('novel-catalog-kind'),catalogGroup=$('novel-catalog-group');
  const catalogFilter=()=>({kind:catalogKind.value,group:catalogGroup.value,query:$('novel-catalog-query').value});
  function readNovelCatalog(){
    if(!active)return;
    catalogAction('catalog',{},x=>{
      catalogLoaded=true;
      catalogGroup.replaceChildren(...x.groups.map(g=>new Option(g.name+' · '+g.count,g.id)));
      catalogMessage.textContent=x.available?
        '已带入 '+x.counts.codex+' 条法典、'+x.counts.tags+' 个单标签、'+x.counts.characters+' 个角色和 '+x.counts.styles+' 个画风。':
        '还没有导入法典和素材。往期图片可在「生活资产 → 作品与相册」查看。';
    });
  };
  function setActive(next){
    if(active===next)return;
    active=next;
    if(active&&!catalogLoaded)readNovelCatalog();
  }
  const importStatus=$('novel-catalog-import-status'),importButton=$('novel-catalog-apply'),importDirectory=$('novel-catalog-directory');
  importDirectory.oninput=()=>{catalogImport=null;importButton.hidden=true;importStatus.textContent='';};
  $('novel-catalog-import').onsubmit=e=>{
    e.preventDefault();
    const directory=importDirectory.value.trim();
    catalogImport=null;importButton.hidden=true;importStatus.textContent='正在核对本机资料…';
    catalogAction('catalogImportPreview',{directory},x=>{
      if(directory!==importDirectory.value.trim())return;
      catalogImport={directory,digest:x.digest};
      importStatus.textContent=x.counts.codex+' 条法典 · '+x.counts.characters+' 个角色 · '+x.counts.styles+' 个画风。尚未写入。';
      importButton.hidden=false;
    },importStatus);
  };
  importButton.onclick=()=>{
    if(!catalogImport)return;
    const spec=catalogImport;catalogImport=null;importButton.hidden=true;importStatus.textContent='正在保存并校验本机资料…';
    catalogAction('catalogImport',spec,x=>{
      importStatus.textContent=x.reused?'这份法典和素材已在千星，不重复复制。':'法典和素材已导入，现在可以在上方查找。';
      readNovelCatalog();
    },importStatus);
  };
  function showNovelItems(offset=0){
    catalogEntry=null;$('novel-catalog-preview').hidden=true;
    const filter=catalogFilter();
    catalogAction('catalogSearch',{...filter,offset},x=>{
      catalogOffset=x.offset;catalogMessage.textContent=x.total?x.total+' 项 · 当前第 '+(x.offset+1)+'–'+(x.offset+x.items.length)+' 项':'没找到。可以换关键词或分类。';
      catalogList.replaceChildren(...x.items.map(it=>{
        const row=document.createElement('li');
        row.append(control(it.title||'查看原文',()=>catalogAction('catalogItem',{...filter,item:it.id},y=>{
          catalogEntry=y;
          $('novel-catalog-title').textContent=y.title;
          $('novel-catalog-note').textContent=y.note;
          $('novel-catalog-content').value=y.text;
          $('novel-catalog-preview').hidden=false;$('novel-catalog-use').hidden=y.kind==='templates';
        })));
        if(it.hint)row.append(label('p',it.hint,'meta'));return row;
      }));
      $('novel-catalog-pages').hidden=x.total<=16;
      $('novel-catalog-prev').disabled=x.offset===0;
      $('novel-catalog-next').disabled=x.offset+16>=x.total;
    });
  }
  $('novel-catalog-form').onsubmit=e=>{e.preventDefault();showNovelItems()};
  catalogKind.onchange=()=>{$('novel-catalog-group-label').hidden=catalogKind.value!=='codex';showNovelItems()};
  catalogGroup.onchange=()=>showNovelItems();
  $('novel-catalog-prev').onclick=()=>showNovelItems(Math.max(0,catalogOffset-16));
  $('novel-catalog-next').onclick=()=>showNovelItems(catalogOffset+16);
  $('novel-catalog-use').onclick=()=>{
    const x=catalogEntry;if(!x)return;
    if(x.kind==='styles')novelStyle=x;
    else if(x.kind==='characters'){
      if(novelCharacters.size>=4&&!novelCharacters.has(x.title)){catalogMessage.textContent='一份草案最多使用 4 个独立角色。';return;}
      novelCharacters.set(x.title,x.text.replace(/\s+/gu,' ').trim());
    }else{
      const field=$('novel-prompt'),piece=x.text.replace(/\s+/gu,' ').trim();
      const text=[field.value.trim(),piece].filter(Boolean).join(', ');
      if(text.length>field.maxLength){catalogMessage.textContent='这段原文超过一份草案的容量。请复制需要的部分；原文没有截断。';return;}
      field.value=text;
    }
    catalogChosen();resetNovelDraft();catalogMessage.textContent='已加入草案，还没有向 NovelAI 发送。';
  };
  $('novel-catalog-reset').onclick=()=>{novelStyle=null;novelCharacters.clear();catalogChosen();resetNovelDraft()};
  const novelStatus=$('novel-status'),novelForm=$('novel-preview-form');
  const novelHandoff=$('novel-approved-draft'),novelText=$('novel-draft-json'),novelCopy=$('novel-draft-copy');
  const referenceOpen=$('novel-reference-open');
  referenceOpen.onclick=()=>{
    if(!novelText.value||novelHandoff.hidden||!state().session)return;
    window.chrome?.webview?.postMessage({type:'qx.novel.reference',job:JSON.parse(novelText.value)});
  };
  function resetNovelDraft(){
    novelDraftVersion++;
    novelSeed=novelRequestId=undefined;
    novelText.value='';novelHandoff.hidden=true;novelCopy.textContent='复制草案';
    novelStatus.textContent='';
  }
  novelForm.oninput=resetNovelDraft;
  $('novel-draft-reset').onclick=()=>{resetNovelDraft();novelForm.requestSubmit();};
  novelCopy.onclick=async()=>{
    const draft=novelText.value;
    if(!draft)return;
    try{
      await navigator.clipboard.writeText(draft);
      if(draft===novelText.value)novelCopy.textContent='已复制';
    }catch{
      if(draft!==novelText.value)return;
      novelText.focus();novelText.select();novelCopy.textContent='按 Ctrl+C 复制';
    }
  };
  novelForm.onsubmit=async e=>{
    e.preventDefault();if(novelBusy||!state().session||state().view.inert)return;
    novelBusy=true;e.submitter?.setAttribute('disabled','disabled');
    const rev=novelDraftVersion,session=state().session,{signal}=state().requests;
    novelHandoff.hidden=true;novelText.value='';
    novelStatus.textContent='正在核对草案…';
    try{
      const draft={model:$('novel-model').value,layout:$('novel-layout').value,prompt:$('novel-prompt').value,
        negativePrompt:$('novel-negative').value,seed:(novelSeed??=crypto.getRandomValues(new Uint32Array(1))[0])};
      if(novelCharacters.size)draft.characters=[...novelCharacters.values()];
      const x=await api('novel-art',{action:'preview',session,draft,...(novelStyle?.id?{styleId:novelStyle.id}:{})},signal);
      if(signal.aborted||rev!==novelDraftVersion)return;
      novelText.value=JSON.stringify({draft:x.draft??draft,requestHash:x.requestHash,requestId:(novelRequestId??=crypto.randomUUID())});
      $('novel-character-review').replaceChildren(...(x.characters??[]).map((text,i)=>label('li','角色 '+(i+1)+'：'+text)));
      referenceOpen.hidden=!window.chrome?.webview||!x.model.startsWith("nai-diffusion-5");
      novelHandoff.hidden=false;novelCopy.textContent='复制草案';
      novelStatus.textContent=`${x.model} · ${x.width} × ${x.height} · ${x.steps} 步 · 种子 ${x.seed} · 正面：${x.input} · 负面：${x.negative||'无'}。未启用实际出图，没有网络请求。`;
    }catch(e){if(!signal.aborted&&rev===novelDraftVersion)novelStatus.textContent=e.message;}
    finally{novelBusy=false;e.submitter?.removeAttribute('disabled');}
  };
  return {resetDraft:resetNovelDraft,resetCatalog:clearNovelCatalog,setActive};
}
