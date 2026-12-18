const $=s=>document.querySelector(s);
const form=$('#connect'),fields=form.elements,feed=$('#feed'),nav=$('nav'),stop=$('#stop'),dialog=$('#confirm-clear');
const bound=new URLSearchParams(location.hash.slice(1)),single=bound.get('room');
const compact=matchMedia('(max-width:690px)');
const modes={listen:'只听',mention:'@ 拟稿',reply:'私聊回复'};
const states={off:'未连接',connecting:'正在验证',ready:'已连接',disconnected:'等待重连','account-mismatch':'账号不符，已断开',
  offline:'QQ 已离线','status-unverified':'未能确认在线','storage-error':'记录不可用，已断开',
  'local-config-changed':'本机 QQ 配置已变化，已断开'};
const receipts={recalled:'已撤回',noted:'念头已记下 · 未发送',actions_only:'回复只有动作描写，按设置未发送',accepted:'正在准备',draft:'千星的拟稿 · 未发送',generation_failed:'没有生成回复',interrupted:'连接已结束 · 未发送',
  not_sent:'未发送',submitting:'发送中',uncertain:'送达未确认 · 不重发',sent:'千星 · 已发送'};
let session,connection=null,status={state:'off',rooms:[]},view='messages',source='live',kindFilter='all';
let liveKey=single,savedKey=null,archives=[],savedDetail=null,shown='',revision=-1,menu='',checked=false,poll,serial=0,lastFailure;
let livePictures={},pictureTarget=null,pictureRevision=0,relocate=false,localChoice=null;
const pictureDialog=$('#edit-picture'),pictureFile=$('#picture-file'),pictureError=$('#picture-error');
const dateFormat=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'short'});
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'});
if(single)document.body.classList.add('solo');

function node(tag,text,style=''){
  const e=document.createElement(tag);e.className=style;e.textContent=text;return e;
}
function roomLabel(kind,peer){return (kind==='group'?'群聊 ':'私聊 ')+peer;}
function liveRoom(r){const [kind,peer]=r.key.split(':');return {...r,kind,peer,picture:livePictures[r.key]};}
function visibleRooms(){return source==='saved'?archives:status.rooms.map(liveRoom);}
function current(){const key=source==='saved'?savedKey:liveKey;return visibleRooms().find(r=>r.key===key);}
function paintAvatar(icon,room){
  if(icon.dataset.kind===room.kind&&icon.dataset.picture===String(!!room.picture)&&
     (!room.picture||icon.querySelector('img')?.getAttribute('src')==='data:image/webp;base64,'+room.picture))return;
  icon.dataset.kind=room.kind;icon.dataset.picture=String(!!room.picture);
  if(room.picture){
    const img=document.createElement('img');
    img.alt='';
    img.src='data:image/webp;base64,'+room.picture;
    icon.replaceChildren(img);
  }else icon.replaceChildren($('#'+room.kind+'-mark').content.cloneNode(true));
}
function avatar(room){
  const icon=node('span','','avatar');icon.setAttribute('aria-hidden','true');paintAvatar(icon,room);return icon;
}
function roomMeta(room){
  const count=room.count+' 条';
  return source==='saved'?count+' · 账号 '+room.account+' · '+room.source:modes[room.mode]+' · '+count;
}
function layout(){
  $('#settings').hidden=view!=='settings'||!!single;
  $('#live').hidden=view!=='messages'&&!single;
  $('#show-messages').setAttribute('aria-pressed',String(view==='messages'));
  $('#show-settings').setAttribute('aria-pressed',String(view==='settings'));
  $('#active-settings').hidden=!connection;
  $('#setup-area').hidden=!!connection;
  stop.hidden=!connection;
}
function draw(room){
  if(!room||!Array.isArray(room.rows)||room.key!==current()?.key)return;
  const jump=shown!==source+room.key||feed.scrollHeight-feed.scrollTop-feed.clientHeight<32;
  shown=source+room.key;
  if(source==='live')revision=room.revision;
  const content=document.createDocumentFragment();
  let lastDay='';
  if(!room.rows.length)content.append(node('li',source==='saved'?'这段留存已不存在。':'还没有新消息，连接后的文字会显示在这里。','empty'));
  for(const row of room.rows){
    const at=new Date(row.at);
    const day=Number.isFinite(at.getTime())?dateFormat.format(at):'';
    if(day&&day!==lastDay){
      const divider=node('li','','day');divider.append(node('span',day));content.append(divider);lastDay=day;
    }
    const item=document.createElement('li');
    if(row.id?.startsWith('life:'))item.append(node('small','千星 · 主动联系'+(day?'　'+clock.format(at):'')));
    else item.append(node('small',row.sender+(day?'　'+clock.format(at):'')),node('p',row.status==='recalled'?'已撤回':row.text));
    if(row.status!=='observed'){
      item.append(node('small',receipts[row.status]??'未确认','receipt'));
      if(row.answer&&row.status!=='recalled')item.append(node('p',row.answer,row.status==='draft'?'answer draft':'answer'));
    }
    content.append(item);
  }
  feed.replaceChildren(content);
  if(jump)feed.scrollTop=feed.scrollHeight;
}
function browse(){
  const all=visibleRooms(),selected=current();
  const needle=$('#search').value.trim().toLowerCase();
  const rooms=all.filter(r=>(kindFilter==='all'||r.kind===kindFilter)&&
    (!needle||roomLabel(r.kind,r.peer).includes(needle)||r.account?.includes(needle)));
  $('#room-total').textContent=rooms.length+' 个';
  $('#source-live').setAttribute('aria-pressed',String(source==='live'));
  $('#source-saved').setAttribute('aria-pressed',String(source==='saved'));
  for(const b of document.querySelectorAll('.filters button'))b.setAttribute('aria-pressed',String(b.dataset.kind===kindFilter));
  const next=JSON.stringify([source,selected?.key,pictureRevision,rooms.map(r=>[r.key,r.count,r.mode])]);
  if(!single&&next!==menu){
    menu=next;
    const focus=nav.contains(document.activeElement)?document.activeElement.value:null;
    nav.replaceChildren(...rooms.map(r=>{
      const b=node('button','');b.type='button';b.value=r.key;
      b.setAttribute('aria-current',String(r.key===selected?.key));
      const info=node('span','');info.append(node('strong',roomLabel(r.kind,r.peer)),node('small',roomMeta(r)));
      b.append(avatar(r),info);
      b.onclick=()=>{
        if(source==='saved'){savedKey=r.key;savedDetail=null;}else{liveKey=r.key;revision=-1;}
        shown='';feed.replaceChildren();document.body.dataset.pane='detail';browse();
        if(compact.matches)$('#room').focus();
        if(source==='saved')void request('archives',{savedRoom:r.key});
        else void request('read');
      };
      return b;
    }));
    if(focus)[...nav.children].find(b=>b.value===focus)?.focus({preventScroll:true});
  }
  $('#room-empty').hidden=rooms.length!==0;
  $('#choose').hidden=!!connection||source==='saved';
  $('#list-note').textContent=all.length?'没有匹配的会话。':
    source==='saved'?'还没有在本机保存任何消息。':connection?'当前连接未选择会话。':'连接后，指定的私聊和群会显示在这里。';
  $('#left-foot').textContent=source==='saved'?'只读本机副本 · 不进入模型':
    status.keepHistory?'本次保留正文 · 每会话至多 100 条':'默认不保存聊天正文';
  $('#room').textContent=selected?roomLabel(selected.kind,selected.peer):'消息记录';
  $('#room-mode').textContent=selected?roomMeta(selected):'';
  const icon=$('#room-avatar');icon.hidden=!selected;
  if(!selected){delete icon.dataset.kind;delete icon.dataset.picture;}
  $('#avatar-settings').hidden=!selected||!!single;
  if(selected)paintAvatar(icon,selected);else icon.replaceChildren();
  $('#popup').hidden=!selected||source==='saved'||!!single||!connection;
  $('#feed').hidden=!selected;
  $('#conversation-empty').hidden=!!selected;
  if(!selected&&source==='saved'){
    $('#empty-title').textContent=archives.length?'查看本机留存':'本机没有留存';
    $('#empty-note').textContent=archives.length?'从左侧选择一段记录。无需登录 QQ。':'只有曾主动勾选保存的文字才会出现在这里。';
  }else if(!selected){
    $('#empty-title').textContent=connection?'请选择会话':'还没有连接 QQ';
    $('#empty-note').textContent=connection?'在左侧打开一个私聊或群。':'选本机接入点开始；也可以先看本机留存。';
  }
  $('#empty-action').hidden=!!connection||source==='saved';
  const mode=source==='saved'?'本机留存 · 不连接 QQ · 不调用模型':!connection?
    '未连接 · 不接收、不发送':status.ledgerFull?'去重回执已满，停止接收。':
    status.modelChanged?'模型已停用或接收方已变化。当前只听，断开后可重新选择。':
    status.talking?'余 '+status.remaining+' 次 · 群只拟稿 · '+(status.keepHistory?'本机保留':'不保存正文'):
    '仅监听 · 不调用模型 · '+(status.keepHistory?'本机保留':'不保存正文');
  $('#mode').textContent=mode;
  $('#connected-status').textContent=states[status.state]+'。'+mode+
    (status.groupChanged?'。群拟稿模型已变化，请断开后重新选择。':'');
  if(source==='saved'&&savedDetail&&shown!=='saved'+savedDetail.key)draw(savedDetail);
}
function show(which){
  view=which;layout();
  if(which==='settings'&&connection)void request('read');
  if(which==='settings'&&!connection&&!checked)void find();
  if(which==='messages')browse();
}
const eligible=item=>!item.ambiguous&&item.array&&item.tokenConfigured;
function useLocal(item){
  localChoice=item;
  $('#local-selection').hidden=!item;
  $('#manual-token').hidden=!!item;
  fields.url.readOnly=fields.account.readOnly=!!item;
  fields.accessToken.disabled=fields.mention.disabled=!!item;
  fields.accessToken.required=!item;
  fields.accessToken.value='';
  if(item){
    fields.url.value=item.url;fields.account.value=item.account;
    $('#selected-source').textContent=item.source+' · QQ '+item.account;
    fields.reply.checked=fields.keepHistory.checked=fields.recall.checked=true;
    fields.calls.value='';
    fields.owner.focus();
  }
  $('#scope-needed').hidden=true;
  fields.reply.onchange();
}
function choices(items){
  if(localChoice&&!items.some(item=>item.id===localChoice.id&&eligible(item)))useLocal(null);
  const guide=$('#local-help');
  guide.hidden=!items.some(item=>!eligible(item));
  $('#discover-note').textContent=items.length?'这些是本机配置，不会自动连接。':'没找到已知的本机配置。你仍可手动填写。';
  $('#choices').replaceChildren(...items.map(item=>{
    const entry=node('li',''),info=node('div','');
    info.append(node('strong',item.source),node('small',item.url+' · QQ '+item.account));
    const allowed=eligible(item);
    const reason=item.ambiguous?'本机有多份不同配置':!item.array?'消息格式不是分段数组':!item.tokenConfigured?'没有可用的独立令牌':'可用本机授权，无需手填令牌';
    info.append(node('p',reason,'help'));entry.append(info);
    const pick=node('button',allowed?'使用此入口':'查看设置方法');
    pick.type='button';
    pick.onclick=()=>{
      if(allowed)useLocal(item);
      else{guide.open=true;guide.querySelector('summary').focus();guide.scrollIntoView({block:'nearest'});}
    };
    entry.append(pick);
    return entry;
  }));
}
function refreshModels(models){
  const old=fields.model.value,version=fields.model.selectedOptions[0]?.dataset.version;
  fields.model.replaceChildren(new Option(models.length?'选择对话模型':'尚未配置可用对话模型',''),...models.map(m=>{
    const option=new Option(m.name+' · '+m.provider,m.id);option.dataset.version=m.version;return option;
  }));
  if(models.some(m=>m.id===old&&m.version===version))fields.model.value=old;
}
const privateModel=$('#private-model-select'),applyModel=$('#private-model-apply');
function paintPrivateModel(data){
  $('#private-model').hidden=!data;
  if(!data){
    privateModel.replaceChildren();
    delete privateModel.dataset.revision;
    for(const part of ['current','latest','note','badge'])$('#private-model-'+part).textContent='';
    return;
  }
  const {id,current,latest,previous,choices}=data;
  $('#private-model-badge').textContent={first:'尚无回复',pending:'待成功回复',active:'已用于回复',renamed:'仅改名'}[data.status];
  $('#private-model-current').textContent=(current.name??id)+' · 请求 '+(current.requested??'未知');
  const label=row=>row.reported??(row.requested??'未知')+'（未实报）';
  $('#private-model-latest').textContent=latest?'上次回复 '+label(latest)+(latest.at?' · '+clock.format(new Date(latest.at)):'')+
    (previous?'　此前 '+label(previous):''):'接入端回报会在回复送达后显示。';
  $('#private-model-note').textContent=!choices.length?'当前仅同模型续接。跨模型续接请断开后重新选择。':
    '仅限同一接收方，群拟稿仍用连接时的选择。更换接收方请断开后重选。';
  $('#private-model-actions').hidden=choices.length<2;
  // Do not reset the open menu on each connection status poll.
  const revision=JSON.stringify([id,choices]);
  if(privateModel.dataset.revision!==revision||!privateModel.children.length){
    privateModel.dataset.revision=revision;
    privateModel.replaceChildren(...choices.map(model=>{
      const item=new Option(model.name,model.id);item.dataset.version=model.version;return item;
    }));
    privateModel.value=id;
  }
  applyModel.disabled=privateModel.value===id;
}
privateModel.onchange=()=>{applyModel.disabled=privateModel.value===status.dialogue?.id;};
applyModel.onclick=async()=>{
  applyModel.disabled=true;
  await request('switch-model',{model:privateModel.value,modelVersion:privateModel.selectedOptions[0]?.dataset.version});
};
function resetReply(){
  for(const n of ['reply','fixed','recall','keepHistory'])fields[n].checked=false;
  fields.transfer.value=fields.accessToken.value='';fields.reply.onchange();
}
function paintTide(t){
  $('#tide').hidden=!t;
  const list=$('#tide-events');
  list.replaceChildren();
  if(!t)return;
  $('#tide-score').textContent=t.current;
  $('#tide-tier').textContent=t.tier;
  $('#tide-season').textContent=t.season.active?'周期第 '+t.season.day+' 天':'距下次周期 '+t.season.daysUntil+' 天';
  const points=t.history.flatMap((v,i)=>v===null?[]:[[6+i*708/72,102-v*.96]]);
  const line='M'+points.join(' L');
  $('#tide-line').setAttribute('d',line);
  $('#tide-area').setAttribute('d',line+' V108 H'+points[0][0]+' Z');
  $('#tide-latest').setAttribute('cy',points.at(-1)[1]);
  for(const box of document.querySelectorAll('input[data-tide]'))box.checked=t[box.dataset.tide];
  const wake=$('[data-tide=wake]');
  wake.disabled=t.wokeToday;
  wake.textContent=t.wokeToday?'今天已醒':'睡醒';
  $('#tide-status').textContent=!t.enabled?'已暂停，不再随私聊或时间变化。':
    (t.waking?'刚睡醒。':'')+(status.talking&&status.remaining?'只影响本次私聊语气，群聊不参与。':'只听时记录互动，不会自动回复。');
  list.hidden=!t.details;
  if(t.details){
    for(const {at,note,delta} of t.events){
      const item=node('li',clock.format(new Date(at))+' · '+note);
      item.append(node('b',(delta>0?'+':'')+delta,delta<0?'minus':''));
      list.append(item);
    }
    if(!list.children.length)list.append(node('li','还没有互动记录'));
  }
}
for(const control of document.querySelectorAll('[data-tide]')){
  control.addEventListener(control.type==='checkbox'?'change':'click',async()=>{
    const option=control.dataset.tide,input=$('#tide-value');
    if(option==='value'&&!input.reportValidity())return;
    const value=option==='value'?input.valueAsNumber:control.checked;
    const panel=$('#tide');
    panel.inert=true;
    try{
      if(!await request('tide',{option,value}))paintTide(status.tide);
      else if(option==='value')input.value='';
    }finally{panel.inert=false;}
  });
}
$('#tide-value').onkeydown=e=>{if(e.key==='Enter')$('[data-tide=value]').click();};

function adopt(data,action){
  if(single&&(bound.get('session')!==data.session||bound.get('connection')!==data.connection||!data.rooms.some(r=>r.key===single)))
    throw Error('这个分窗的连接已结束。');
  const previous=connection;
  session=data.session;connection=data.connection;status=data;
  if(!single)paintTide(view==='settings'?status.tide:null);
  paintPrivateModel(!single&&view==='settings'?data.dialogue:null);
  if(data.models)refreshModels(data.models);
  if(data.choices)choices(data.choices);
  if(data.pictures){livePictures=data.pictures;pictureRevision++;}
  if(data.archives){
    pictureRevision++;
    archives=data.archives;
    if(!archives.some(r=>r.key===savedKey)){savedKey=null;savedDetail=null;}
  }
  if(data.savedRoom&&data.savedRoom.key===savedKey)savedDetail=data.savedRoom;
  if(action==='clear'){archives=[];savedKey=null;savedDetail=null;shown='';feed.replaceChildren();}
  if(!connection&&previous){
    liveKey=null;revision=-1;livePictures={};pictureRevision++;$('#windows').replaceChildren();resetReply();
    if(source==='live'){shown='';feed.replaceChildren();document.body.dataset.pane='list';}
  }
  if(connection&&!status.rooms.some(r=>r.key===liveKey)){liveKey=single??status.rooms[0]?.key??null;revision=-1;}
  if(action==='connect'||action==='connect-local'){source='live';view='messages';}
  $('#state').textContent=action==='clear'?'已清除留存':states[data.state]??data.state;
  $('#state').dataset.state=data.state;
  const pause=$('#pause'),reconnect=$('#reconnect');
  pause.hidden=reconnect.hidden=!connection;
  if(connection){
    pause.textContent=data.paused?'继续回复':'暂停回复';
    pause.setAttribute('aria-pressed',String(!!data.paused));
    reconnect.hidden=!data.retrying&&!['connecting','disconnected','offline','status-unverified'].includes(data.state);
  }
  layout();browse();
  if(source==='live')draw(data.room);
}
function schedule(){
  if(!connection||document.hidden)return;
  poll=setTimeout(()=>void request('read'),view==='messages'&&source==='live'&&revision<0?80:1550);
}
async function request(action,more={}){
  if(action!=='locate'&&(relocate||(!session&&!await request('locate'))))return false;
  const ticket=++serial;
  clearTimeout(poll);
  let scopeChanged=false;
  try{
    const res=await fetch('qq',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,session,connection,
        room:view==='messages'&&source==='live'?liveKey??undefined:undefined,revision,singleRoom:single??undefined,...more})});
    const data=await res.json();
    if(ticket!==serial)return false;
    if(!res.ok){scopeChanged=res.status===409;throw Error(data.error||'没有读到，请重试。');}
    adopt(data,action);
    if(action==='locate')relocate=false;
    $('#notice').hidden=true;lastFailure=undefined;schedule();
    return true;
  }catch(error){
    if(ticket!==serial)return false;
    if(scopeChanged){
      relocate=true;
      status={...status,rooms:[],tide:undefined,dialogue:undefined};paintTide();paintPrivateModel();livePictures={};archives=[];pictureRevision++;
      liveKey=savedKey=savedDetail=null;
      if(pictureDialog.open)pictureDialog.close();
      browse();
      $('#state').textContent='会话已切换';
    }
    $('#error').textContent=error.message;$('#notice').hidden=false;
    const retry=$('#retry');
    retry.textContent=relocate?'更新会话':'重新读取';
    retry.hidden=!!single||(!relocate&&!['locate','read','discover','archives'].includes(action));
    lastFailure=retry.hidden?undefined:relocate?()=>void request('locate'):()=>void request(action,more);
    if(scopeChanged||action==='read'||single){
      $('#windows').replaceChildren();feed.replaceChildren();shown='';revision=-1;
      if(single)$('#live').hidden=true;
    }
    return false;
  }
}
async function find(){
  checked=true;$('#discover').disabled=true;$('#discover-note').textContent='正在查看本机配置…';
  if(!await request('discover')){$('#discover-note').textContent='未能看清本机配置，请重试或手动填写。';checked=false;}
  $('#discover').disabled=false;
}
function useSource(value){
  source=value;shown='';feed.replaceChildren();document.body.dataset.pane='list';
  if(value==='saved'){savedKey=null;savedDetail=null;}
  else revision=-1;
  browse();void request(value==='saved'?'archives':'read');
}
$('#show-messages').onclick=()=>{
  show('messages');
  if(source==='live'&&connection)void request('read');
  if(source==='saved'&&savedKey&&!savedDetail)void request('archives',{savedRoom:savedKey});
};
for(const id of ['show-settings','choose','empty-action'])$('#'+id).onclick=()=>show('settings');
$('#discover').onclick=()=>void find();
$('#manual-mode').onclick=()=>{useLocal(null);fields.accessToken.focus();};
$('#source-live').onclick=()=>useSource('live');
$('#source-saved').onclick=()=>useSource('saved');
$('#search').oninput=browse;
for(const b of document.querySelectorAll('.filters button'))b.onclick=()=>{kindFilter=b.dataset.kind;browse();};
$('#back').onclick=()=>{document.body.dataset.pane='list';nav.querySelector('[aria-current=true]')?.focus();};
$('#popup').onclick=()=>{
  const r=current();if(!r||source!=='live'||!connection)return;
  const id='win-'+r.key;
  let pane=document.getElementById(id);
  if(!pane){
    pane=document.createElement('article');pane.id=id;
    const close=node('button','关闭分窗');close.onclick=()=>pane.remove();
    const frame=document.createElement('iframe');frame.title=roomLabel(r.kind,r.peer);
    frame.src='qq.html#'+new URLSearchParams({room:r.key,connection,session});
    pane.append(close,frame);$('#windows').append(pane);
  }
  pane.scrollIntoView({block:'nearest'});
};
$('#retry').onclick=()=>lastFailure?.();
$('#avatar-settings').onclick=()=>{
  const room=current();if(!room)return;
  pictureTarget=source==='saved'?{savedRoom:room.key}:{liveRoom:room.key};
  paintAvatar($('#picture-preview'),room);
  $('#picture-title').textContent=roomLabel(room.kind,room.peer)+' · 头像';
  $('#remove-picture').hidden=!room.picture;
  pictureError.textContent='';
  pictureFile.value='';$('#apply-picture').disabled=true;
  pictureDialog.showModal();
};
pictureFile.onchange=()=>{$('#apply-picture').disabled=!pictureFile.files.length;pictureError.textContent='';};
$('#cancel-picture').onclick=()=>pictureDialog.close();
async function pickPicture(file){
  if(!file||file.size>8*1024*1024||!['image/png','image/jpeg','image/webp'].includes(file.type))
    throw Error('请选择不超过 8 MB 的 PNG、JPEG 或 WebP。');
  const bitmap=await createImageBitmap(file);
  try{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=96;
    const ctx=canvas.getContext('2d',{alpha:false}),side=Math.min(bitmap.width,bitmap.height);
    ctx.fillStyle='#eef4fd';ctx.fillRect(0,0,96,96);
    ctx.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,96,96);
    const url=canvas.toDataURL('image/webp',.8);
    if(!url.startsWith('data:image/webp;base64,')||url.length>12023)throw Error('这张图没能转换成头像，请换一张。');
    return url.slice(23);
  }finally{bitmap.close();}
}
async function updatePicture(remove){
  const target=pictureTarget,save=$('#apply-picture'),reset=$('#remove-picture'),cancel=$('#cancel-picture');
  save.disabled=reset.disabled=cancel.disabled=pictureFile.disabled=true;
  try{
    const image=remove?null:await pickPicture(pictureFile.files[0]);
    if(!pictureDialog.open||target!==pictureTarget)return;
    if(!await request('set-picture',{...target,image}))throw Error('没有保存头像。请确认会话还在，再试一次。');
    pictureDialog.close();
  }catch(error){pictureError.textContent=error.message;}
  finally{save.disabled=!pictureFile.files.length;reset.disabled=cancel.disabled=pictureFile.disabled=false;}
}
$('#apply-picture').onclick=()=>void updatePicture(false);
$('#remove-picture').onclick=()=>void updatePicture(true);
pictureDialog.addEventListener('cancel',event=>{if(pictureFile.disabled)event.preventDefault();});
pictureDialog.addEventListener('close',()=>{pictureFile.value='';pictureTarget=null;});
fields.reply.onchange=()=>{
  const replying=fields.reply.checked;
  $('#reply-setup').hidden=$('#reply-setup').disabled=!replying;
  form.querySelector('button.primary').textContent=localChoice?(replying?'保存并启用本机 QQ':'保存并只听'):replying?'连接并启用自动回复':'开始监听';
};
fields.reply.onchange();
function groupRules(input,mode){return input.value.split(/[\s,，、]+/).filter(Boolean).map(id=>({id,mode}));}
form.onsubmit=async event=>{
  event.preventDefault();const go=form.querySelector('button.primary');go.disabled=true;
  const config=Object.fromEntries(new FormData(form));
  config.mode=fields.reply.checked?'reply':'observe';
  if(fields.reply.checked){
    config.modelVersion=fields.model.selectedOptions[0]?.dataset.version;
    config.transfer=fields.transfer.value==='conversation'?'conversation':fields.transfer.value==='model';
  }
  config.groups=[...groupRules(fields.listen,'listen'),...groupRules(fields.mention,'mention')];
  for(const field of ['fixed','recall','keepHistory'])config[field]=fields[field].checked;
  const calls=fields.calls.value.trim();
  if(calls==='')delete config.calls;else config.calls=Number(calls);
  fields.accessToken.value='';
  if(localChoice){
    const owner=fields.owner.value.trim();
    if(config.mode==='reply'&&(!owner||!config.modelVersion)){
      $('#scope-needed').hidden=false;(owner?fields.model:fields.owner).focus();go.disabled=false;return;
    }
    if(!owner&&!config.groups.length){
      $('#scope-needed').hidden=false;fields.owner.focus();go.disabled=false;return;
    }
    $('#scope-needed').hidden=true;
    await request('connect-local',{...config,choice:localChoice.id,owner,resilient:true});
    go.disabled=false;return;
  }
  await request('connect',config);go.disabled=false;
};
stop.onclick=async()=>{stop.disabled=true;await request('stop');stop.disabled=false;};
$('#pause').onclick=async()=>{const button=$('#pause');button.disabled=true;await request(status.paused?'resume':'pause');button.disabled=false;};
$('#reconnect').onclick=async()=>{const button=$('#reconnect');button.disabled=true;await request('reconnect');button.disabled=false;};
$('#clear').onclick=()=>dialog.showModal();
$('#cancel-clear').onclick=()=>dialog.close();
$('#apply-clear').onclick=async()=>{dialog.close();await request('clear',{confirmed:true});};
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&connection)void request('read');});
browse();void request('locate');
