import {mountGalleryPanel} from './gallery-ui.js';
import {portraitChanged} from './portrait-ui.js';
const $=id=>document.getElementById(id);
const node=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=String(text);return el;};
const button=(label,fn)=>{const b=node('button',label);b.type='button';b.onclick=()=>run(fn);return b;};
const zone='Asia/Shanghai';
const fmt=new Intl.DateTimeFormat('zh-CN',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const nice=value=>{const d=new Date(value);return value!=null&&Number.isFinite(d.getTime())?fmt.format(d)+' 北京时间':'原始时间未知';};
const bytes=n=>!Number.isFinite(n)?'未知':n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
let noticeTimer;
const status=(text,brief=false)=>{
  clearTimeout(noticeTimer);
  $('status').textContent=text;
  if(brief)noticeTimer=setTimeout(()=>status(''),3500);
};
const run=fn=>{void Promise.resolve().then(fn).catch(e=>status(e?.message??'没有完成操作。'));};
let session=null,space=null,tab='today',book='thought',draft=null,next=null,epoch=0;
const room=document.querySelector('[data-panel=room]'),rhythm=$('rhythm-plan').closest('section');
let readNumber=0,batchReads=0,worldNumber=0,rhythmRevision=0;
async function api(route,payload={}){
  const query={session:session??undefined,...payload};
  const res=await fetch('./'+route,{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(query)});
  return response(res);
}
async function response(res){
  const reply=await res.json().catch(()=>null);
  if(!res.ok||!reply)throw Error(reply?.error??'本机服务暂时无法访问。',{cause:res.status===409?reply?.reason:undefined});
  return reply;
}
const op=(action,rest={})=>api('assets-state',{action,...rest});
const gallery=mountGalleryPanel(api);
function replaceList(target,items,empty,render=x=>node('li',x)){
  target.replaceChildren(...(items.length?items.map(render):[node('li',empty)]));
}
function artworkOf(code){
  const pair=code.match(/^art=([0-9a-f]{64})\.([0-9a-f]{64})$/u);
  return pair?{id:pair[1],ref:pair[2]}:null;
}
function openArtwork(artwork){
  const fragment='#art='+artwork.id+'.'+artwork.ref;
  if(location.hash===fragment)run(()=>activate('gallery',artwork));else location.hash=fragment;
}
const moveVal={go:'world-where',weather:'world-weather',sow:'world-species',cook:'world-dish',store:'world-item',use:'world-item',decorate:'world-item'};
const weatherNames={sunny:'晴',cloudy:'阴',rain:'雨'};
const lightNames={dawn:'清晨',day:'白天',dusk:'黄昏',night:'夜间'};
const growthPhases={sprout:'发芽期',growing:'成长期',ripe:'已成熟'};
let worldPage=0;
function mountRoomView(){
  const host=$('asset-room-frame');
  const worldId=tab==='room'&&space?.cottage?space.worldId:null;
  if(!worldId){host.replaceChildren();return;}
  if(host.firstElementChild?.dataset.world===worldId){
    host.firstElementChild.contentWindow.postMessage('qx-room-refresh',location.origin);
    return;
  }
  $('world-location-row').hidden=false;
  const frame=node('iframe');
  frame.title='千星的三维小屋';
  frame.dataset.world=worldId;
  frame.src='./room-v07/room.html?world='+encodeURIComponent(worldId)+'&controls=1';
  host.replaceChildren(frame);
}
function showWorld(view,offset=0){
  space=view;worldPage=offset;
  const c=view.cottage,crop=c?.crop,available=Boolean(c);
  $('world-empty').hidden=available;$('world-present').hidden=!available;
  const select=$('world-select');select.replaceChildren();
  if(view.selectionMissing&&view.worlds.length){
    const prompt=node('option','请选择小屋');prompt.value='';prompt.disabled=true;select.append(prompt);
  }
  for(const w of view.worlds??[]){
    const row=node('option',w.name+(w.needsReview?' · 有重名文件':''));row.value=w.id;select.append(row);
  }
  select.value=view.worldId??'';
  select.disabled=select.options.length<=1;
  document.querySelector('[data-world=create]').hidden=!view.canCreate;
  $('world-source').textContent=available?(view.mode==='imported'?'沿用已有小屋的存档':'本机建立的小屋'):'未打开小屋';
  const cottageIssue=!available&&view.issues?.find(i=>i.code!=='unmapped'&&/(?:^|\/)cottage\.json$/iu.test(i.source?.name??''));
  $('world-empty-reason').textContent=view.selectionMissing
    ?view.worlds.length?'原选小屋已不在当前资料中，请重新选择。':'原选小屋已不在当前资料中。'
    :view.issues?.some(i=>i.code==='ambiguous-world-file')
    ?'这个家的存档有重名文件，未自动选用。可在小屋活动中核对来源，原件没有改动。'
    :cottageIssue?.message??(view.canCreate?'可查看已有的本机资料，或创建一间新小屋。':'已保留现有原件，请先核对下方的存档提示。');
  $('today-crop').textContent=crop?crop.name+' · '+growthPhases[crop.stage]+(crop.thirsty?'，该浇水了。':'。'):c?'菜圃空着，想种点什么？':view.worldId?'这间小屋暂未打开。':'还没有选择小屋。';
  const scene=$('world-scene'),plant=$('plant-art');scene.hidden=!available;
  replaceList($('world-plans'),view.life?.plans??[],'没有从旧家继承的安排。',x=>node('li',x.title+' · '+(x.beijing??nice(x.at))+' · '+(x.wakeDelivered?'曾发送提醒，待核对':'待复核')));
  replaceList($('world-history'),view.history??[],'还没有活动凭证。',x=>node('li',[x.title,x.beijing??nice(x.utc??x.at),x.disposition==='review-only'?'待复核':x.status==='ok'?'':x.status??''].filter(Boolean).join(' · ')));
  replaceList($('world-issues'),view.issues??[],'没有需要显示的格式提示。',x=>node('li',typeof x==='string'?x:(x.message??x.reason??[x.code,x.source?.name].filter(Boolean).join(' · ')??'原值保留，待核对。')));
  $('world-history-prev').hidden=offset===0;
  $('world-history-next').hidden=view.nextOffset==null;
  plant.dataset.stage=crop?.stage??'empty';
  plant.dataset.thirsty=String(Boolean(crop?.thirsty));
  mountRoomView();
  if(!available){
    for(const id of ['room-spot','room-since','room-weather','crop-name','crop-start','plant-art','crop-growth','crop-help','world-pot','world-laundry','world-sky','world-inventory'])$(id).replaceChildren();
    $('crop-start').title='';
    $('crop-progress').value=0;
    delete scene.dataset.place;
    return;
  }
  $('crop-panel').dataset.stage=plant.dataset.stage;
  $('crop-panel').dataset.sky=c.weather.kind;
  scene.dataset.sky=c.weather.kind;
  scene.dataset.light=c.light;
  scene.dataset.place=c.at;
  const location=c.placeName;
  $('room-spot').textContent='位置：'+location;
  $('room-since').textContent='记录于 '+nice(c.since);
  $('room-weather').textContent=lightNames[c.light]+' · '+weatherNames[c.weather.kind];
  $('crop-name').textContent=crop?.name??'暂无植物';
  plant.textContent=crop?growthPhases[crop.stage]:'空地';
  $('crop-start').textContent=crop?'原种植时间 · '+nice(crop.sownAt):'';
  $('crop-start').title=crop?.sownAt??'';
  $('crop-progress').hidden=!crop;
  $('crop-progress').value=crop?.growth??0;
  $('crop-growth').textContent=crop?'累计生长 '+Math.floor(crop.growth*10)/10+' / 48 小时 · 株龄 '+crop.ageHours.toFixed(1)+' 小时':'';
  const atGarden=c.at==='garden',ripe=crop?.stage==='ripe',rain=c.weather.kind==='rain';
  $('crop-help').textContent=c.clockBehind?'本机时间早于存档，当前只读。':
    !crop?'空地可以播种。':ripe?'已经成熟，可以收获。':rain?'雨中持续补水。':
    crop.thirsty?'需要浇水才会继续生长。':'土壤湿润至 '+nice(crop.wateredUntil)+'。';
  for(const b of room.querySelectorAll('[data-world-destination]'))b.hidden=c.at===b.dataset.worldDestination||c.clockBehind;
  room.querySelector('[data-world=water]').hidden=!atGarden||!crop||ripe;
  room.querySelector('[data-world=harvest]').hidden=!atGarden||!ripe;
  $('crop-sow').hidden=Boolean(crop)||!atGarden;
  $('world-pot').textContent=c.pot?.dish?c.pot.dish+' · '+(c.pot.ready?'已烹好':'烹饪中'):'灶台空着';
  $('world-laundry').textContent=c.laundry?(c.laundry.dry?'衣物已晾干':c.laundry.dryAt?'衣物晾晒中':'雨天可收回湿衣'):'没有正在晾晒的衣服';
  $('cook-row').hidden=!!c.pot;
  room.querySelector('[data-world=eat]').hidden=!c.pot;
  $('pot-help').textContent=c.pot?(c.pot.ready?'在厨房或餐桌可以用餐。':nice(c.pot.readyAt)+' 出锅。'):c.at==='kitchen'?'做好一道菜需要 25 分钟。':'到厨房后就可以做菜。';
  room.querySelector('[data-world=hang]').hidden=!!c.laundry;
  room.querySelector('[data-world=collect]').hidden=!c.laundry;
  $('laundry-help').textContent=c.laundry?.dryAt&&!c.laundry.dry?nice(c.laundry.dryAt)+' 晾干。':
    c.laundry?'到晾衣绳旁收衣。':rain?'下雨了，等雨停了再晾。':'晴天或阴天，晾晒需要 3 小时。';
  $('world-sky').textContent=weatherNames[c.weather.kind];
  const spots=$('world-where');spots.replaceChildren(...Object.entries(view.places).map(([value,label])=>{const o=node('option',label);o.value=value;return o;}));
  spots.value=c.at;
  $('world-weather').value=c.weather.kind;
  const items=[...view.inventory,...view.furniture];
  $('inventory-count').textContent=view.inventory.length+' 种物品 · '+view.furniture.length+' 件家具';
  replaceList($('world-inventory'),items,'还没有物品。',entry=>{
    const li=node('li');
    li.append(button(entry.name+('count' in entry?' ×'+entry.count:'（'+(view.places[entry.at]??'已摆放')+'）'),()=>{
      $('world-item').value=entry.name;syncRoomControls();$('world-item').focus();
    }));
    return li;
  });
  syncRoomControls();
}
function syncRoomControls(){
  const c=space?.cottage;
  if(!c)return;
  const crop=c.crop,atGarden=c.at==='garden',ripe=crop?.stage==='ripe',rain=c.weather.kind==='rain';
  const options={
    go:$('world-where').value!==c.at,weather:$('world-weather').value!==c.weather.kind,
    sow:atGarden&&!crop&&Boolean($('world-species').value.trim()),water:atGarden&&crop&&!ripe&&!rain,harvest:atGarden&&ripe,
    cook:c.at==='kitchen'&&!c.pot&&Boolean($('world-dish').value.trim()),eat:['kitchen','table'].includes(c.at)&&c.pot?.ready,
    hang:c.at==='line'&&!c.laundry&&!rain,collect:c.at==='line'&&c.laundry&&(!c.laundry.dryAt||c.laundry.dry),
    store:Boolean($('world-item').value.trim()),use:space.inventory.some(item=>item.name===$('world-item').value.trim()),
    decorate:Boolean($('world-item').value.trim())&&!space.furniture.some(x=>x.at===c.at&&x.name===$('world-item').value.trim())
  };
  for(const [action,allowed] of Object.entries(options)){
    room.querySelector('[data-world='+action+']').disabled=c.clockBehind||!allowed;
  }
}
for(const id of Object.values(moveVal))$(id).addEventListener('input',syncRoomControls);

const rhythmLabels={configure:'调整了主要唤醒',cue:'更新了聊天简记',interest:'开始关注',retire:'停止关注',plan:'记下计划',
  suggested:'本机建议',due:'到时间了',expired:'建议已过期',start:'已开始',pause:'已暂停',continue:'已继续',
  'continue-offer':'可以继续了',cancel:'已放下',finish:'已确认完成',rest:'开始休息',resume:'结束休息'};
const activityLabels={planned:'已安排',due:'等你选择',active:'进行中',paused:'暂时搁下',completed:'已完成',expired:'建议已过期',cancelled:'已放下'};
const receiptLine=x=>[rhythmLabels[x.event]??'生活记录',x.title,x.note].filter(Boolean).join(' · ');
function showRhythm(r){
  rhythmRevision=r.rev;
  const a=r.activity,pending=['planned','due','active','paused'].includes(a?.status);
  $('rhythm-enabled').checked=r.enabled===true;
  $('rhythm-at').value=r.dailyAt??'09:00';
  $('rhythm-cue').value=r.lastChat??'';
  $('rhythm-last').textContent=r.lastActivity?'上次在做：'+r.lastActivity:'暂时没有已开始的活动。';
  $('rhythm-badge').textContent=r.resting?'休息到 '+nice(r.restUntil):r.enabled?'每日 '+r.dailyAt+' · 北京时间':'自主安排已关闭';
  $('today-thought').textContent=pending?a.title:'留点空白也可以';
  $('rhythm-caption').textContent=pending?[a.source==='local-policy'?'本机建议':'手动安排',a.title,activityLabels[a.status],
    a.status==='planned'?nice(a.at):'',a.status==='paused'&&a.at?'下次提醒 '+nice(a.at):'',a.bookmark].filter(Boolean).join(' · '):
    '暂时没有进行中的活动。可以安排下一件事，也可以让这段时间空着。';
  $('rhythm-plan').hidden=pending;
  $('rhythm-note-row').hidden=a?.status!=='active';
  const visible={
    start:a?.status==='planned'||(a?.status==='due'&&a.startedAt==null),
    continue:a?.status==='paused'||(a?.status==='due'&&a.startedAt!=null),
    pause:a?.status==='active',finish:a?.status==='active',cancel:pending,
    rest:!r.resting,resume:!!r.resting,
  };
  document.querySelectorAll('[data-rhythm]').forEach(b=>{b.hidden=!visible[b.dataset.rhythm];});
  $('rhythm-latest').textContent=r.latest?'最近：'+receiptLine(r.latest):'还没有新的生活回执。';
  replaceList($('rhythm-receipts'),r.receipts??[],'还没有记录。',x=>{
    const li=node('li',receiptLine(x)+' ');
    li.append(node('small',nice(x.at)+(x.evidence==='owner-reported'?' · 本人确认':x.evidence==='local-policy'?' · 本机规则':'')));
    return li;
  });
  replaceList($('rhythm-interests'),r.interests??[],'还没有关注的兴趣。',x=>{
    const li=node('li',x.title+' · 已完成 '+(x.finished??0)+' 次 ');
    if(x.unanswered>=2||Date.now()-x.updatedAt>30*86400000)li.append(button('重新关注',()=>sendRhythm({action:'interest',title:x.title})));
    li.append(button('停止关注',()=>sendRhythm({action:'retire',title:x.title})));
    return li;
  });
}
async function refresh(){
  const current=++readNumber,batchRead=++batchReads,at=worldNumber,rev=rhythmRevision;
  const worldId=space?.selectionMissing?null:space?.worldId??undefined;
  let offset=worldPage,s;
  try{s=await op('read',worldId===undefined?{}:{worldId,offset});}
  catch(error){
    if(worldId===undefined||error.cause!=='session-changed')throw error;
    if(current!==readNumber||at!==worldNumber)return;
    session=null;offset=0;
    showWorld({worlds:[],canCreate:false});
    status('');
    s=await op('read');
  }
  if(current!==readNumber)return;
  session=s.session;
  if(s.world&&at===worldNumber&&!room.inert)showWorld(s.world,s.world.worldId?offset:0);
  if(s.rhythm&&rev===rhythmRevision&&!rhythm.inert)showRhythm(s.rhythm);
  $('today-state').textContent=({available:'小屋开着',quiet:'现在是安静时间',paused:'休息中'}[s.life?.state]??'本机生活');
  $('memory-state').textContent=s.memory?(s.memory.paused?'召回已暂停':s.memory.active+' 条可用于对话'):'暂未读到记忆状态';
  $('memory-caption').textContent=s.memory?'共保存 '+s.memory.total+' 条 · '+s.memory.pending+' 条待确认。':'在记忆页刷新后再试。';
  $('assets-inventory').textContent=s.assets?s.assets.条目+' 项在家':'暂未读到资产状态';
  $('assets-caption').textContent=s.assets?'图片 '+s.assets.图片+' · 声音 '+s.assets.声音+' · 文字及结构化资料 '+s.assets.文本与结构化资料+'。':'刷新本页再试。';
  replaceList($('today-plans'),s.life?.pending??[],'没有到期待处理的约定。',r=>node('li',r.title+' · '+nice(r.dueAt)));
  replaceList($('today-ideas'),s.previousIdeas??[],'新的念头可以先留着，不用立刻做。',r=>node('li',r.title??r));
  if(batchRead===batchReads)showBatches(s.batches??[]);
}
async function refreshBatches(){
  const current=++batchReads;
  const s=await op('read',{view:'batches'});
  if(current!==batchReads)return;
  if(s.session!==session)throw Error('会话已切换，请刷新页面。');
  showBatches(s.batches);
}
async function sendRhythm(change){
  if(rhythm.inert)return;
  if(!session)throw Error('请先刷新生活状态。');
  rhythm.inert=true;
  try{
    const r=await op('rhythmWrite',{change:{...change,rev:rhythmRevision}});
    if(change.action==='plan')$('rhythm-plan').reset();
    if(change.action==='interest')$('rhythm-interest-form').reset();
    if(['pause','finish','cancel','rest'].includes(change.action)){
      $('rhythm-note').value='';$('rhythm-next').value='';
    }
    showRhythm(r.rhythm);status('生活安排已更新。',true);
  }finally{rhythm.inert=false;}
}
const beijingTime=s=>Date.parse(s+(s.length===16?':00':'')+'+08:00');
document.querySelectorAll('[data-rhythm]').forEach(b=>{b.onclick=()=>run(()=>{
  const action=b.dataset.rhythm,change={action};
  if(action==='cancel'&&!window.confirm('放下这项安排？这不代表活动已完成。'))return;
  if(['pause','finish'].includes(action)){
    change.note=$('rhythm-note').value.trim();
    if(!change.note){$('rhythm-note').focus();throw Error('请先记下实际进展。');}
    if(action==='pause'&&$('rhythm-next').value)change.at=beijingTime($('rhythm-next').value);
  }
  if(change.at!==undefined&&!(change.at>Date.now()-60000))throw Error('请选择稍后的提醒时间。');
  return sendRhythm(change);
});});
$('rhythm-plan').onsubmit=e=>{e.preventDefault();run(()=>{
  const at=beijingTime($('rhythm-when').value);
  if(!(at>Date.now()-60000))throw Error('请安排在当前或稍后的时间。');
  return sendRhythm({action:'plan',title:$('rhythm-title').value,at});
});};
const rhythmViews=[...document.querySelectorAll('[data-rhythm-view]')];
for(const tab of rhythmViews)tab.onclick=()=>{
  for(const item of rhythmViews){
    item.setAttribute('aria-pressed',String(item===tab));
    $(item.getAttribute('aria-controls')).hidden=item!==tab;
  }
};
$('rhythm-settings').onsubmit=e=>{e.preventDefault();run(()=>sendRhythm({action:'configure',enabled:$('rhythm-enabled').checked,dailyAt:$('rhythm-at').value}));};
$('rhythm-interest-form').onsubmit=e=>{e.preventDefault();run(()=>sendRhythm({action:'interest',title:$('rhythm-interest').value}));};
$('rhythm-cue-form').onsubmit=e=>{e.preventDefault();run(()=>sendRhythm({action:'cue',note:$('rhythm-cue').value}));};
async function updateWorld(request,offset=0){
  if(room.inert)return;
  if(!session)throw Error('请先刷新生活状态。');
  room.inert=true;worldNumber++;
  try{
    const saved=(await op(request.change?'worldWrite':'world',request)).world;
    const harvested=request.change?.action==='harvest'&&space?.cottage?.crop?.name;
    showWorld(saved,offset);
    if(request.change&&tab==='room'){
      if(request.change.action==='cook')$('world-dish').value='';
      status(harvested?'已保存，'+harvested+' 已收入物品柜。':'小屋状态已保存。',true);
    }
  }finally{
    $('world-select').value=space?.worldId??'';
    room.inert=false;
  }
}
$('world-select').onchange=e=>run(()=>updateWorld({worldId:e.target.value,offset:0}));
for(const direction of ['prev','next'])$('world-history-'+direction).onclick=()=>run(()=>{
  const offset=direction==='next'?space?.nextOffset:Math.max(0,worldPage-100);
  if(space?.worldId&&Number.isSafeInteger(offset))return updateWorld({worldId:space.worldId,offset},offset);
});

function changeWorld(action,value){
  return updateWorld({change:{action,revision:space?.revision??0,...(space?.worldId?{worldId:space.worldId}:{}),
    ...(value===undefined?{}:{value})}});
}
$('world-refresh').onclick=()=>run(refresh);
window.addEventListener('message',e=>{
  const frame=$('asset-room-frame').firstElementChild;
  if(tab!=='room'||e.origin!==location.origin||!frame||e.source!==frame.contentWindow||frame.dataset.world!==space?.worldId)return;
  if(e.data?.type==='qx-room-controls'&&typeof e.data.ready==='boolean'){
    $('world-location-row').hidden=e.data.ready;
    return;
  }
  if(e.data?.type!=='qx-room-go'||!space?.cottage||space.cottage.clockBehind)return;
  const place=e.data.place;
  if(typeof place==='string'&&Object.hasOwn(space.places,place)&&place!==space.cottage.at)run(()=>changeWorld('go',place));
});
room.querySelectorAll('[data-world-destination]').forEach(b=>{
  b.onclick=()=>run(()=>changeWorld('go',b.dataset.worldDestination));
});
document.querySelectorAll('[data-world]').forEach(el=>{el.onclick=()=>run(()=>{
  const action=el.dataset.world;
  return changeWorld(action,moveVal[action]?$(moveVal[action]).value.trim():undefined);
});});
const bookTitles={thought:'记一个念头',wish:'记一项愿望',letter:'写一封私人草稿',diary:'写一篇私人日记'};
const bookTips={
  thought:'想法可以先留着，三十天没碰会淡出，不会自动变成任务。',
  wish:'采纳只是记录一项决定，不会创建开发任务或发消息。',
  letter:'只保存你明确写下的作品。继续编辑归档信件后，会回到草稿。',
  diary:'只有本机的私人日记，不会自动提供给聊天或模型日记。',
};
const bookLabels={open:'留着',deferred:'暂缓',abandoned:'已放弃',completed:'已完成',faded:'已淡出',discussing:'讨论中',
  adopted:'已采纳',draft:'草稿',archived:'已归档',reference:'只读引用',unavailable:'原档暂不可读',saved:'已保存'};
let bookReads=0,sourceReads=0,bookPane='write';
function setBookPane(nextPane,{load=true}={}){
  bookPane=nextPane;
  sourceReads++;
  const archive=bookPane==='archive';
  $('book-form').hidden=archive;$('book-archive').hidden=!archive;
  for(const b of document.querySelectorAll('[data-book-pane]'))b.setAttribute('aria-pressed',String(b.dataset.bookPane===bookPane));
  $('inherit-submit').disabled=true;
  if(archive&&load)run(()=>readSources());
  else $('inherit-id').replaceChildren();
}
for(const b of document.querySelectorAll('[data-book-pane]'))b.onclick=()=>setBookPane(b.dataset.bookPane);

function resetBook(){
  draft=null;$('book-form').reset();$('book-reset').hidden=true;$('book-mode').textContent=bookTitles[book];
  $('book-tip').textContent=bookTips[book];$('book-source-row').hidden=book!=='wish';
  $('book-body').required=['letter','diary'].includes(book);$('book-body').maxLength=$('book-body').required?32768:12000;
  setBookPane('write',{load:false});$('inherit-submit').disabled=true;
  if($('book-dialog').open)$('book-dialog').close();
}
function showBookItem(item){
  const article=node('article'),header=node('div'),badge=node('small',bookLabels[item.status]??'私人记录');
  header.className='section-line';badge.className='badge';header.append(node('h3',item.title),badge);
  const stamps=[item.source??'本机',item.readOnly?'关联于 '+nice(item.linkedAt??item.createdAt):'创建于 '+nice(item.createdAt)];
  if(nice(item.updatedAt)!==nice(item.createdAt))stamps.push('更新于 '+nice(item.updatedAt));
  article.append(header,node('small',stamps.join(' · ')));
  if(item.issue)article.append(node('p',item.issue.message));
  if(item.readOnly)article.append(node('p','这里只关联原档，不能修改。取消引用不影响原文件。'));
  const body=item.body??'';
  if(body.length>600){
    const details=node('details');details.append(node('summary','展开正文'),node('pre',body));article.append(details);
  }else if(body)article.append(node('pre',body));
  if(item.discussion?.length){
    const notes=node('ol');
    for(const reply of item.discussion){
      const li=node('li');li.append(node('small',nice(reply.at)),node('pre',reply.note));notes.append(li);
    }
    article.append(node('strong','讨论记录'),notes);
  }
  const actions=node('div');actions.className='actions';article.append(actions);
  const allow=(action,label,options={},prompt)=>{
    actions.append(button(label,async()=>{
      if(prompt&&!window.confirm(prompt))return;
      const at=epoch;
      const result=await op('notebookWrite',{change:{action,id:item.id,rev:item.rev,...options}});
      if(tab!=='notebook'||at!==epoch)return;
      if(result.preview){
        $('book-preview').textContent=result.preview.title+'\n\n'+result.preview.body;
        $('book-dialog').showModal();
      }else{
        if(draft?.id===item.id)resetBook();
        await readBook();
        if(action==='diary')status('已移到私人日记，信匣中不保留副本。',true);
      }
    }));
  };
  if(!item.readOnly)actions.append(button('继续编辑',()=>{
    setBookPane('write',{load:false});
    draft=item;$('book-title').value=item.title;$('book-body').value=body;$('book-source-row').hidden=true;
    $('book-reset').hidden=false;$('book-mode').textContent='编辑当前记录';$('book-title').focus();
  }));
  if(item.kind==='thought'&&!item.readOnly){
    if(['deferred','faded','abandoned','completed'].includes(item.status))allow('recall','重新想起');
    if(item.status==='open')allow('defer','先搁置');
    if(['open','deferred','faded'].includes(item.status)){allow('complete','已完成');allow('abandon','放弃');}
  }
  if(item.kind==='wish'&&!item.readOnly){
    if(item.status!=='deferred')allow('defer','暂缓');
    if(item.status==='deferred')allow('recall','恢复讨论');
    actions.append(button('记一条讨论',async()=>{
      const note=window.prompt('简短的讨论记录');if(!note?.trim())return;
      if(Array.from(note).length>1000)throw Error('请将讨论记录控制在 1000 字以内。');
      const at=epoch;
      await op('notebookWrite',{change:{action:'discuss',id:item.id,rev:item.rev,note}});
      if(tab==='notebook'&&at===epoch)await readBook();
    }));
    if(item.status!=='adopted')allow('adopt','采纳（不创建任务）');
  }
  if(item.kind==='letter'&&item.status!=='unavailable'){
    if(!item.readOnly&&item.status==='draft')allow('archive','归档');
    if(!item.readOnly&&item.status==='archived')allow('recall','还原为草稿');
    allow('share','本机分享预览',{confirm:true},'打开一份本机预览，不会发送给任何人。');
    if(!item.readOnly)allow('diary','转为私人日记',{confirm:true},'移到私人日记？会从信匣移出，不会自动发送。');
  }
  allow('delete',item.readOnly?'取消档案引用':'删除私人记录',{confirm:true},item.readOnly?'取消这个引用，原档不受影响。':'删除这份本机记录？');
  return article;
}
async function readBook(offset=0){
  if(tab!=='notebook')return;
  const at=epoch,k=book,request=++bookReads;
  const v=await op('notebook',{query:{kind:k,offset,limit:20}});
  if(tab!=='notebook'||epoch!==at||book!==k||request!==bookReads)return;
  if(!offset)$('book-items').replaceChildren();
  $('book-items').append(...(v.items??[]).map(showBookItem));
  if(!offset&&!v.items?.length)$('book-items').append(node('p','这里还没有记录。'));
  next=v.nextOffset??null;$('book-more').hidden=next===null;
}
function chooseBook(kind){
  epoch++;book=kind;
  document.querySelectorAll('[data-book]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.book===kind)));
  resetBook();$('book-items').replaceChildren();$('book-more').hidden=true;
}
document.querySelectorAll('[data-book]').forEach(b=>{b.onclick=()=>{chooseBook(b.dataset.book);run(()=>readBook());};});
$('book-form').onsubmit=e=>{e.preventDefault();run(async()=>{
  if($('book-save').disabled)return;
  const at=epoch;
  const fields={title:$('book-title').value,body:$('book-body').value};
  if(!draft&&book==='wish')fields.source=$('book-source').value.trim();
  $('book-save').disabled=true;$('book-form').inert=$('book-items').inert=true;
  try{
    await op('notebookWrite',{change:draft?{action:'edit',id:draft.id,rev:draft.rev,...fields}:{action:'create',kind:book,...fields}});
    if(tab!=='notebook'||at!==epoch)return;
    resetBook();await readBook();status('已在本机保存。',true);
  }finally{$('book-save').disabled=false;$('book-form').inert=$('book-items').inert=false;}
});};
$('book-reset').onclick=resetBook;
$('book-more').onclick=()=>{if(next!==null)run(()=>readBook(next));};
$('book-dialog-close').onclick=()=>$('book-dialog').close();
$('book-dialog').addEventListener('close',()=>{$('book-preview').replaceChildren();});
$('book-select').onclick=()=>{
  const range=document.createRange(),selection=window.getSelection();
  range.selectNodeContents($('book-preview'));selection.removeAllRanges();selection.addRange(range);
};
async function readSources(offset=0){
  if(!session||tab!=='notebook'||bookPane!=='archive')return;
  const at=epoch,request=++sourceReads,select=$('inherit-id');
  select.replaceChildren();$('inherit-submit').disabled=true;
  const page=await op('notebookSources',{query:{offset,limit:40}});
  if(at!==epoch||request!==sourceReads||tab!=='notebook'||bookPane!=='archive')return;
  const blank=node('option',page.items.length?'选择一份原档':'尚未继承适用的文本');blank.value='';select.append(blank);
  for(const item of page.items){
    const option=node('option',item.sourceId+' · '+item.name+'（'+bytes(item.size)+'）');
    option.value=item.id;option.dataset.batchId=item.batchId;select.append(option);
  }
  $('inherit-prev').hidden=offset===0;
  $('inherit-prev').onclick=()=>run(()=>readSources(Math.max(0,offset-40)));
  $('inherit-next').hidden=page.nextOffset==null;
  $('inherit-next').onclick=()=>run(()=>readSources(page.nextOffset));
}
$('inherit-id').onchange=()=>{$('inherit-submit').disabled=!$('inherit-id').value;};
$('book-inherit').onsubmit=e=>{e.preventDefault();run(async()=>{
  const at=epoch,choice=$('inherit-id').selectedOptions[0];
  if(!choice?.value)return;
  await op('inherit',{change:{id:choice.value,batchId:choice.dataset.batchId,kind:book,confirm:true}});
  if(tab!=='notebook'||at!==epoch)return;
  $('inherit-id').value='';$('inherit-submit').disabled=true;await readBook();status('已保留本机档案引用。',true);
});};
let resumeId=null,upload=null,preview=null;
async function batchAction(work,read=refreshBatches){
  const controls=$('migration-batches');
  if(controls.inert)return;
  controls.inert=$('preview').inert=$('asset-choose').disabled=$('asset-source').disabled=true;
  try{
    const message=await work();
    if(!message)return;
    try{await read();status(message,true);}
    catch(e){status(message+' 列表刷新失败：'+e.message);}
  }finally{
    controls.inert=$('preview').inert=$('asset-choose').disabled=$('asset-source').disabled=false;
  }
}
function chooseFolder(batchId){
  resumeId=batchId;$('asset-files').click();
}
async function cancelBatch(batchId){
  await op('cancel',{batchId});
  if(preview?.batchId===batchId)clearPreview();
  return '已取消暂存。';
}
function showBatches(list){
  replaceList($('migration-batches'),list,'还没有迁移记录。',b=>{
    const li=node('li',[b.label??b.sourceId,b.state==='committed'?'已继承':b.state==='retracted'?'已撤回':b.state==='open'?'暂停/未传完':b.state==='preview'?'待确认':b.state,b.count+' 文件',bytes(b.bytes)].join(' · '));
    const batchId=b.batchId;
    if(b.state==='committed')li.append(button('撤回这一批',()=>batchAction(async()=>{
      if(!window.confirm('只撤回这一批的引用，保留原始文件。继续？'))return;
      await op('retract',{batchId,confirmed:true});portraitChanged();return '已撤回该批资源引用。';
    },refresh)));
    if(b.state==='preview')li.append(button('打开暂存预览',()=>batchAction(async()=>paintPreview(await op('seal',{batchId})))));
    if(b.state==='open'){
      li.append(button('继续这个批次',()=>chooseFolder(batchId)));
      li.append(button('预览已上传部分',()=>batchAction(async()=>{
        if(!window.confirm('只封存上次已上传的部分，不会重新核对原目录。此后不能续传这个批次，仍需确认才会继承。继续？'))return;
        paintPreview(await op('seal',{batchId,partial:true}));
        return '仅显示此前已上传的部分，未核对当前目录。';
      })));
    }
    if(['open','preview'].includes(b.state))li.append(button('取消暂存',()=>batchAction(()=>cancelBatch(batchId))));
    return li;
  });
}
let filePage=0, selection=new Set();
function clearPreview(){
  preview=null;selection.clear();filePage=0;$('preview').hidden=true;$('preview-files').replaceChildren();
  $('asset-artwork').hidden=true;$('asset-artwork').onclick=null;
  $('asset-copy-artwork').hidden=true;$('asset-copy-artwork').onclick=null;
  $('asset-artwork-receipt').hidden=true;$('asset-artwork-code').value='';
}
function paintPreview(v){
  clearPreview();preview=v;selection=new Set((v.items??[]).map(x=>x.id));filePage=0;$('preview').hidden=false;paintPage();
}
function paintPage(){
  const items=preview.items??[],start=filePage*20;
  replaceList($('preview-files'),items.slice(start,start+20),'没有可以安全继承的文件。',f=>{
    const li=node('li'),label=node('label'),check=node('input');check.type='checkbox';check.checked=selection.has(f.id);
    check.onchange=()=>{if(check.checked)selection.add(f.id);else selection.delete(f.id);$('asset-confirm').disabled=!selection.size;};
    label.append(check,node('span',f.name+' · '+bytes(f.size)+(f.warning==='recovered-jsonl'?' · 含损坏行，其他记录可继承':'')));li.append(label);return li;
  });
  $('preview-summary').textContent=items.length+' 个可继承文件 · '+bytes(preview.summary?.bytes)+' · 服务端跳过 '+(preview.summary?.skipped??preview.skipped?.length??0)+' 个'+
    (preview.skipped?.length?'（'+preview.skipped.slice(0,6).map(x=>x.reason??x.code).filter(Boolean).join('、')+'）':'');
  $('preview-prev').disabled=filePage===0;$('preview-next').disabled=start+20>=items.length;$('asset-confirm').disabled=!selection.size;
}
$('preview-prev').onclick=()=>{if(filePage>0){filePage--;paintPage();}};
$('preview-next').onclick=()=>{if(preview&&20*(filePage+1)<preview.items.length){filePage++;paintPage();}};
$('asset-stop').onclick=()=>upload?.abort();
$('asset-choose').onclick=()=>chooseFolder(null);
$('asset-files').onchange=e=>{
  const files=Array.from(e.target.files??[]);e.target.value='';
  if(files.length)run(()=>batchAction(()=>scan(files,resumeId)));
};
async function scan(files,batchId){
  clearPreview();
  upload=new AbortController();
  const {signal}=upload,ids=[];
  $('asset-stop').hidden=false;$('upload-progress').max=files.length;$('upload-progress').value=0;
  $('upload-note').textContent='正在核对目录…';status('');
  let checked=0,omitted=0,databases=0;
  try{
    if(!session)await refresh();
    signal.throwIfAborted();
    const scanSession=session;
    const batch=await op('begin',batchId?{batchId}:{sourceId:$('asset-source').value.trim()||'本机资料'});
    for(const f of files){
      signal.throwIfAborted();
      const rel=f.webkitRelativePath?.split('/').slice(1).join('/')||f.name;
      const database=/\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/iu.test(rel);
      const excluded=/(?:^|\/)(?:\.git|node_modules|cache|logs|temp|tmp)(?:\/|$)|(?:^|[\/._-])(?:sqlite3?|db(?:-wal|-shm)?|credentials?|cookies?|auth|token|secrets?|env)(?:[.\/_-]|$)/iu.test(rel);
      if(f.size<=64*1024*1024&&!database&&!excluded){
        const r=await fetch('./assets-file',{method:'POST',body:f,signal,credentials:'same-origin',redirect:'error',
          headers:{'Content-Type':'application/octet-stream','X-QX-Session':scanSession,'X-QX-Batch':batch.batchId,'X-QX-Name':encodeURIComponent(rel)}});
        const accepted=await response(r);
        if(accepted.ok)ids.push(accepted.item.id);
        else omitted++;
      }else if(database)databases++;
      else omitted++;
      checked++;$('upload-note').textContent='已检查 '+checked+' / '+files.length+'；未纳入预览 '+(omitted+databases)+' 个。'+
        (databases?' 其中 '+databases+' 个数据库文件或配套文件需要用本机 CLI 导入（assets/VAULT.md）。':'');
      $('upload-progress').value=checked;
    }
    signal.throwIfAborted();
    $('asset-stop').hidden=true;
    paintPreview(await op('seal',{session:scanSession,batchId:batch.batchId,ids}));
    return '预览已就绪，确认后才会导入。';
  }catch(e){
    return signal.aborted?'已暂停。已完整暂存的文件仍在批次中。':e.message;
  }finally{upload=null;$('asset-stop').hidden=true;}
}
$('asset-confirm').onclick=()=>run(()=>batchAction(async()=>{
  if(!preview||!selection.size)return;
  const chosen=preview.items.filter(x=>selection.has(x.id)),scope=session;
  const png=chosen.find(x=>x.kind==='image'&&x.name==='art-'+x.hash+'.png');
  const artwork=png&&chosen.length===2&&chosen.some(x=>x.kind==='json'&&x.name===png.name+'.qx-art.json')
    ?artworkOf('art='+png.hash+'.'+png.id):null;
  const {receipt}=await op('confirm',{batchId:preview.batchId,digest:preview.digest,ids:[...selection],confirmed:true});
  clearPreview();
  if(artwork&&receipt.verified&&receipt.count===2){
    const open=$('asset-artwork');open.hidden=false;
    open.onclick=()=>scope===session?openArtwork(artwork):status('当前会话已变化，请重新打开作品。');
    const code=$('asset-artwork-code'),copy=$('asset-copy-artwork');
    code.value='art='+artwork.id+'.'+artwork.ref;
    $('asset-artwork-receipt').hidden=copy.hidden=false;
    copy.onclick=()=>run(async()=>{
      if(scope!==session)return status('会话已切换，请重新打开这件作品。');
      code.select();
      if(navigator.clipboard)await navigator.clipboard.writeText(code.value);
      status(navigator.clipboard?'已复制作品回执。可回对话发送「NovelAI 看图：」加回执。':'已选中作品回执，可手动复制。',true);
    });
  }
  return '继承已核验：'+receipt.count+' 个文件，原始源目录保持不变。';
},refresh));
$('asset-cancel').onclick=()=>run(()=>batchAction(()=>preview&&cancelBatch(preview.batchId)));
async function activate(nextTab,artwork){
  const change=nextTab!==tab;tab=nextTab;
  document.body.dataset.tab=tab;
  if(change){status('');window.scrollTo({top:0,behavior:'instant'});if(tab!=='room')mountRoomView();}
  for(const panel of document.querySelectorAll('[data-panel]'))panel.hidden=panel.dataset.panel!==tab;
  for(const link of document.querySelectorAll('nav [data-tab]')){
    if(link.dataset.tab===tab)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
  }
  if(change){epoch++;if(tab!=='gallery')gallery.reset();if(tab!=='notebook'){resetBook();$('book-items').replaceChildren();$('book-preview').replaceChildren();}}
  if(artwork){await gallery.open(artwork);return;}
  if(!session)await refresh();
  else if(change&&tab==='room'&&space?.worldId)await updateWorld({worldId:space.worldId,offset:0});
  if(tab==='gallery')await gallery.open();
  if(tab==='notebook'){
    await readBook();
    if(bookPane==='archive')await readSources();
  }
}
document.querySelectorAll('[data-tab]').forEach(b=>{
  b.onclick=()=>{if(location.hash==='#'+b.dataset.tab)run(()=>activate(b.dataset.tab));else location.hash=b.dataset.tab;};
  b.disabled=false;
});
$('refresh').onclick=()=>run(refresh);
$('art-receipt').onsubmit=event=>{
  event.preventDefault();
  const artwork=artworkOf($('art-receipt-code').value.trim());
  if(artwork)openArtwork(artwork);else status('请粘贴入库时给出的完整 art=… 回执。');
};
const openHomeHash=()=>{
  const target=location.hash.slice(1)||'today';
  const ticket=/^chat-art=([0-9a-f]{32})$/u.exec(target)?.[1];
  if(ticket){
    gallery.reset();
    run(async()=>{
      try {
        const art=await response(await fetch('./local-art-result?ticket='+ticket,{credentials:'same-origin',redirect:'error',cache:'no-store'}));
        if(location.hash==='#'+target)await activate('gallery',art);
      } catch(error) {
        if(location.hash==='#'+target)throw error;
      }
    });
    return true;
  }
  const artwork=artworkOf(target);
  if(artwork){run(()=>activate('gallery',artwork));return true;}
  if(target==='letters'){chooseBook('letter');run(()=>activate('notebook'));return true;}
  if(!Array.from(document.querySelectorAll('nav [data-tab]')).some(b=>b.dataset.tab===target))return false;
  run(()=>activate(target));return true;
};
window.addEventListener('hashchange',openHomeHash);
if(!openHomeHash())run(refresh);
