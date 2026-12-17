import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {createSet} from './upstream/kit.js';
import {createLand} from './upstream/land.js';
import {buildRoom, sunThroughWindow} from './upstream/room.js';
import {createStage, createMaterials, INSIDE_LAYER, addLights} from './upstream/stage.js';
import {clockText, daylight, localHour, yardChanges, weathered} from './upstream/state.js';
import {createWorld} from './upstream/world.js';
import {PLACES,route} from './upstream/places.js';
import {createRoutine} from './upstream/routine.js';
import {createQxSprite} from './qx-sprite.mjs';

const $=id=>document.getElementById(id),canvas=$('room'),stateText=$('state'),alarm=$('alarm'),reset=$('reset'),fault=$('fault');
const states={available:'小屋亮着',quiet:'安静时段',paused:'生活活动已暂停'};
const phases={sprout:'发芽期',growing:'成长期',ripe:'已成熟'};
const dataPath=new URL('../room-snapshot',location.href);
const params=new URLSearchParams(location.search),worldId=params.get('world');
const ownerControls=parent!==window&&params.get('controls')==='1'&&!!worldId;
const viewLifecycle=new AbortController();
let stage,controls,watch,sceneLight,portrait,routine,land,frame,poll,poseTick,closed=false,lastStatus=null,statusRead;
let cropKey,lightKey,pendingRefresh=false,terrain=createWorld({seed:20261118}),groups;
let drawnWidth=0,drawnHeight=0,drawnScale=0;
let autoFrame=true,preview='',focused='',shownSpot='',savedSpot='',wanderTimer,reportedControls;
const previewControl=$('avatar-pose'),turnControl=$('avatar-turn'),wander=$('avatar-wander');
const placesMenu=$('places-menu'),avatarMenu=$('avatar-menu'),activityState=$('activity-state');
const previewSpots={reading:['sofa','扶手椅读书'],sitting:['bench','长椅坐坐'],sleeping:['bed','床上小憩']};
const indoor=['room','table','sofa','desk','window','kitchen'];
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)'),unavailable=new Set();
const preference='qx-cottage-wander';
let wantsWander=false;
try{wantsWander=sessionStorage.getItem(preference)==='1';}catch{/* browser can restrict session storage */}
wander.checked=wantsWander;
const projected=new THREE.Vector3(),pan=new THREE.Vector3(),up=new THREE.Vector3();
function keepPersonaInFrame(){
  if(!(preview||autoFrame)||!lastStatus?.cottage||!portrait)return;
  const camera=stage.camera;
  camera.updateMatrixWorld();
  portrait.object.getWorldPosition(projected);
  projected.y+=.63;
  projected.project(camera);
  // Once outside the safety margin, bring her just inside it so walking does not drag the camera each frame.
  const dx=Math.abs(projected.x)>.78?projected.x-Math.sign(projected.x)*.58:0;
  const dy=Math.abs(projected.y)>.73?projected.y-Math.sign(projected.y)*.53:0;
  if(!dx&&!dy)return;
  pan.set(1,0,0).applyQuaternion(camera.quaternion).multiplyScalar(dx*(camera.right-camera.left)/(2*camera.zoom));
  up.set(0,1,0).applyQuaternion(camera.quaternion);
  pan.addScaledVector(up,dy*(camera.top-camera.bottom)/(2*camera.zoom));
  camera.position.add(pan);controls.target.add(pan);controls.update();
}
function errorText(text){fault.textContent=text;fault.hidden=!text;}
function reportControls(ready){
  if(reportedControls===ready)return;
  reportedControls=ready;
  $('cottage-dock').hidden=!ready;
  if(ownerControls)parent.postMessage({type:'qx-room-controls',ready},location.origin);
}
function walkStatus(){
  if(!stage)return '这台设备未启动三维小屋';
  if(!lastStatus)return '正在等待小屋存档';
  if(!lastStatus.cottage)return '读取小屋后可检测走动';
  const available=portrait?.available();
  if(!available?.still||!available.walk)return unavailable.has('cottage-persona.png')||unavailable.has('cottage-walk.png')
    ?'走动素材不可用':'正在检测走动素材';
  if(reduceMotion.matches)return '已跟随系统减少动态效果';
  if(PLACES[lastStatus.cottage.at]?.outside)return '回到屋内可开启自由走动';
  if(lastStatus.state!=='available')return '当前安静时段，走动已暂停';
  return '';
}
function syncInteractions(){
  const blocked=walkStatus();
  wander.disabled=!!blocked;
  const art=portrait?.available(),canPose=!!lastStatus?.cottage&&!!art?.poses&&!!art.still;
  previewControl.disabled=$('open-avatar').disabled=!canPose;
  $('leave-preview').hidden=!preview;
  const text=blocked||(preview?'动作预览 · 不记入存档':wantsWander?'只在本窗口走动 · 不改存档':'已检测可走动 · 当前跟随存档');
  if(activityState.textContent!==text)activityState.textContent=text;
  const cottage=lastStatus?.cottage,go=$('save-place');
  go.hidden=!ownerControls||!cottage;
  go.disabled=!focused||!cottage||cottage.clockBehind||cottage.at===focused||!!preview;
  const label=cottage?.at===focused?'已在这里':'前往并保存';
  if(go.textContent!==label)go.textContent=label;
  go.title=preview?'结束动作预览后可保存位置':cottage?.clockBehind?'本机时间早于存档，只可查看':'保存小屋站位';
  return !blocked;
}
function stopWander(snap=false){
  clearTimeout(wanderTimer);wanderTimer=undefined;
  if(shownSpot&&snap)routine?.go('away');
  shownSpot='';
}
function scheduleWander(){
  if(wanderTimer||!wantsWander||preview||closed||document.hidden)return;
  wanderTimer=setTimeout(()=>{
    wanderTimer=undefined;
    if(!wantsWander||preview||closed||document.hidden||walkStatus())return;
    const at=shownSpot||lastStatus.cottage.at;
    shownSpot=indoor[(indoor.indexOf(at)+1)%indoor.length];
    showPersona(lastStatus.cottage);render();
  },shownSpot?7400:3800);
}
function refocus(target,zoom){
  autoFrame=false;
  stage.camera.position.add(target.clone().sub(controls.target));
  controls.target.copy(target);stage.camera.zoom=zoom;stage.camera.updateProjectionMatrix();
  controls.update();render();
}
function clearPlace(){focused='';canvas.dataset.focusPlace='';$('place-card').hidden=true;}
function showPlace(id){
  const place=PLACES[id],zone=groups.get('zone_'+id);
  focused=id;canvas.dataset.focusPlace=id;
  $('place-name').textContent=place.name;$('place-near').textContent=place.near;
  $('place-card').hidden=false;
  if(zone){
    const bounds=new THREE.Box3().setFromObject(zone),size=bounds.getSize(new THREE.Vector3());
    refocus(bounds.getCenter(new THREE.Vector3()),Math.min(2.4,Math.max(1.4,6.5/Math.max(size.x,size.y*1.4,size.z))));
  }else{
    const anchor=stage.world.localToWorld(new THREE.Vector3(...place.at));anchor.y+=.48;refocus(anchor,1.65);
  }
  syncInteractions();
}
function setupInteractions(){
  $('open-places').disabled=false;
  for(const [name, outside] of [['屋里',false],['院子',true]]){
    const block=document.createElement('section'),title=document.createElement('h3'),list=document.createElement('div');
    block.className='place-group';title.textContent=name;list.className='places';
    for(const [id,place] of Object.entries(PLACES)){
      if(!!place.outside!==outside)continue;
      const b=document.createElement('button');b.type='button';b.dataset.place=id;b.textContent=place.name;
      b.addEventListener('click',()=>{placesMenu.close();showPlace(id);},{signal:viewLifecycle.signal});list.append(b);
    }
    block.append(title,list);$('place-options').append(block);
  }
  $('open-places').onclick=()=>placesMenu.showModal();
  $('open-avatar').onclick=()=>avatarMenu.showModal();
  $('leave-place').onclick=()=>{clearPlace();autoFrame=true;controls.reset();render();};
  $('save-place').onclick=()=>{
    if(!$('save-place').disabled&&ownerControls)parent.postMessage({type:'qx-room-go',place:focused},location.origin);
  };
  const ray=new THREE.Raycaster(),down=new THREE.Vector2(),point=new THREE.Vector2();let pointer;
  // Same click-versus-drag interaction as World Room 0.1.0 js/main.js.
  canvas.addEventListener('pointerdown',e=>{if(e.isPrimary&&e.button===0){pointer=e.pointerId;down.set(e.clientX,e.clientY);}},{signal:viewLifecycle.signal});
  canvas.addEventListener('pointercancel',()=>{pointer=undefined;},{signal:viewLifecycle.signal});
  canvas.addEventListener('pointerup',e=>{
    if(pointer!==e.pointerId)return;
    pointer=undefined;if(down.distanceTo(point.set(e.clientX,e.clientY))>5)return;
    const box=canvas.getBoundingClientRect();
    ray.layers.mask=stage.camera.layers.mask;
    ray.setFromCamera(point.set((e.clientX-box.left)/box.width*2-1,1-(e.clientY-box.top)/box.height*2),stage.camera);
    const zones=[...groups.values()].filter(g=>g.visible);if(portrait.object.visible)zones.push(portrait.object);
    const group=ray.intersectObjects(zones,true)[0]?.object.parent;
    if(group===portrait.object&&!$('open-avatar').disabled){avatarMenu.showModal();return;}
    const id=group?.name.startsWith('zone_')?group.name.slice(5):'';
    if(Object.hasOwn(PLACES,id)){showPlace(id);return;}
    if(focused){clearPlace();autoFrame=true;controls.reset();render();}
  },{signal:viewLifecycle.signal});
  wander.onchange=()=>{
    wantsWander=wander.checked;
    try{sessionStorage.setItem(preference,wantsWander?'1':'0');}catch{/* preference is still active in this view */}
    stopWander(true);showPersona(lastStatus?.cottage);syncInteractions();render();
  };
  reduceMotion.addEventListener('change',()=>{stopWander(true);showPersona(lastStatus?.cottage);syncInteractions();render();},{signal:viewLifecycle.signal});
}
function syncLocation(motion='idle'){
  const cottage=lastStatus?.cottage,node=$('location');
  let label;
  if(!cottage)label=lastStatus?'没有可读取的小屋存档':'';
  else if(preview)label='动作预览 · '+(previewSpots[preview]?.[1]??'看看千星的不同角度');
  else if(shownSpot)label='走动画面 · '+PLACES[shownSpot].name;
  else label=(motion==='idle'?'位置：':'前往：')+cottage.placeName;
  if(node.textContent!==label)node.textContent=label;
}
function render(){
  if(!closed&&!document.hidden&&stage&&!frame)frame=requestAnimationFrame(now=>{
    clearTimeout(poseTick);
    frame=undefined;
    const width=canvas.clientWidth,height=canvas.clientHeight,scale=Math.min(devicePixelRatio,1.35);
    if(!width||!height)return;
    try{
      if(width!==drawnWidth||height!==drawnHeight||scale!==drawnScale){
        stage.resize(width,height,scale);
        drawnWidth=width;drawnHeight=height;drawnScale=scale;
      }
      keepPersonaInFrame();
      portrait?.face(stage.camera);
      const pose=portrait?.paint(now);
      stage.render();canvas.dataset.drawn='true';reportControls(true);
      canvas.dataset.portrait=pose?.visible?'visible':'hidden';
      canvas.dataset.motion=pose?.motion??'';
      canvas.dataset.poseFrame=pose?.frame??'';
      canvas.dataset.facing=pose?.facing??'';
      canvas.dataset.avatarView=pose?.view??'';
      canvas.dataset.ambientPlace=shownSpot;
      syncLocation(pose?.motion);
      $('focus-persona').disabled=!pose?.visible;
      if(syncInteractions()&&pose?.motion==='idle'&&pose.visible)scheduleWander();
      if(pose?.visible&&(preview||pose.motion==='idle'))poseTick=setTimeout(render,90);
    }catch{reportControls(false);errorText('这台设备暂时无法绘制三维小屋。');}
  });
}
function setup(){
  stage=createStage(canvas);
  const materials=createMaterials(),set=createSet();
  buildRoom(set);
  groups=set.build(materials);
  for(const group of groups.values())stage.world.add(group);
  groups.get('enclosure')?.traverse(o=>o.layers.set(INSIDE_LAYER));
  sceneLight=addLights(stage.world,sunThroughWindow(),set.lamps);
  stage.world.traverse(o=>{if(o.shadow?.mapSize)o.shadow.mapSize.set(1024,1024);});
  land=createLand({world:terrain,materials,parent:stage.world,changed:render,fault:()=>{}});
  land.follow(0,0,12,true);
  portrait=createQxSprite({redraw:render,fault:file=>{
    unavailable.add(file);render();
    $('portrait-error').textContent={'cottage-walk.png':'步态贴图不可用','cottage-poses.png':'方向及动作贴图不可用'}[file]??'形象图片未能载入';
  }});
  stage.world.add(portrait.object);
  // Standing at a saved destination never implies reading, eating or sleeping.
  const locations=Object.fromEntries(Object.entries(PLACES).map(([id,{at}])=>[id,{at,clips:{idle:['idle']}}]));
  routine=createRoutine(portrait,{places:{},things:{},live:{places:locations,route}},{},render);
  const changePreview=()=>{
    if(!lastStatus?.cottage){previewControl.value='';return;}
    preview=previewControl.value;
    if(avatarMenu.open)avatarMenu.close();
    stopWander();clearPlace();turnControl.hidden=preview!=='turn';
    portrait.resetPreview();controls.reset();autoFrame=true;
    routine.go('away');showPersona(lastStatus.cottage);syncInteractions();render();
  };
  previewControl.addEventListener('change',changePreview,{signal:viewLifecycle.signal});
  $('leave-preview').onclick=()=>{previewControl.value='';changePreview();$('open-avatar').focus();};
  turnControl.addEventListener('click',()=>{if(preview==='turn')portrait.rotatePreview();},{signal:viewLifecycle.signal});
  controls=new OrbitControls(stage.camera,canvas);
  controls.target.copy(stage.target);
  controls.enablePan=false;
  controls.minZoom=.84;controls.maxZoom=2.8;
  controls.minPolarAngle=.75;controls.maxPolarAngle=1.15;
  controls.minAzimuthAngle=-.42;controls.maxAzimuthAngle=.42;
  controls.update();controls.saveState();controls.addEventListener('change',render);
  controls.addEventListener('start',()=>{autoFrame=false;});
  reset.addEventListener('click',()=>{clearPlace();autoFrame=true;controls.reset();render();},{signal:viewLifecycle.signal});
  $('focus-persona').addEventListener('click',()=>{
    if(!portrait.object.visible)return;
    clearPlace();
    const target=portrait.object.getWorldPosition(new THREE.Vector3());
    target.y+=.6;refocus(target,1.65);
  },{signal:viewLifecycle.signal});
  setupInteractions();
  watch=new ResizeObserver(()=>{
    if(canvas.clientWidth!==drawnWidth||canvas.clientHeight!==drawnHeight)render();
  });
  watch.observe(canvas);
  applyStatus(lastStatus);
}
function checkedStatus(payload){
  if(!payload||!Object.hasOwn(states,payload.state)||!Number.isSafeInteger(payload.now)||payload.now<0||payload.now>8.64e15
    ||typeof payload.timeZone!=='string'||payload.timeZone.length>80
    ||payload.nextAt!==null&&(!Number.isSafeInteger(payload.nextAt)||payload.nextAt<0||payload.nextAt>8.64e15)
    ||typeof payload.due!=='boolean')throw Error('invalid snapshot');
  return payload;
}
function showPersona(cottage){
  const action=previewSpots[preview];
  if(preview==='turn'){
    portrait.object.position.set(...PLACES.room.at);
    portrait.play(['idle']);
  }else if(action){
    const place=PLACES[action[0]];
    portrait.object.position.set(...place.seat??place.at);
    portrait.play([preview]);
  }else if(cottage){
    routine.live(shownSpot||cottage.at,false);
  }else{
    routine.go('away');portrait.play(null);
  }
}
function applyStatus(value){
  const cottage=value?.cottage??null;
  if(value){
    stateText.textContent=value.due&&value.state==='available'?'有本机约定到期':states[value.state];
    alarm.textContent=value.nextAt===null?'':'下一次检查 '+clockText(value.nextAt,value.timeZone);
    canvas.dataset.state=value.state;
  }
  if(!stage||!cottage)syncLocation();
  $('crop').textContent=cottage?.crop?cottage.crop.name+' · '+phases[cottage.crop.stage]:'';
  if(!stage)return;
  const hour=localHour(value?.now??Date.now(),value?.timeZone??'Asia/Shanghai');
  const light=hour+':'+(cottage?.weather??'sunny');
  let changed=false;
  if(light!==lightKey){
    const settings=weathered(daylight(hour),cottage?.weather??'sunny');
    sceneLight(settings);land.light(settings);stage.hazeColor(settings.sky[1]);lightKey=light;
    portrait.tint(settings.her);
    changed=true;
  }
  const plot=[cottage?.revision,cottage?.crop?.stage,cottage?.crop?.thirsty,cottage?.laundry?.dry].join(':');
  if(plot!==cropKey){
    if(cottage&&terrain.seed!==cottage.seed)terrain=createWorld({seed:cottage.seed,version:cottage.generator});
    land.show(terrain,yardChanges(cottage??{}));
    for(const [name,show] of [['thing_pot',Boolean(cottage?.pot)],['thing_steam',cottage?.pot?.ready===false]]){
      if(groups.has(name))groups.get(name).visible=show;
    }
    cropKey=plot;changed=true;
  }
  const at=cottage?.at??'';
  if(at!==savedSpot){savedSpot=at;stopWander();}
  if(!cottage&&preview){
    preview='';previewControl.value='';turnControl.hidden=true;portrait.resetPreview();
  }
  if(walkStatus())stopWander(true);
  showPersona(cottage);syncInteractions();
  canvas.dataset.place=at;
  canvas.dataset.plant=cottage?.crop?.stage??'empty';
  if(changed||shownSpot||wantsWander)render();
}
async function follow(){
  if(closed||document.hidden||statusRead)return;
  const controller=new AbortController();statusRead=controller;
  const signal=AbortSignal.any([viewLifecycle.signal,controller.signal,AbortSignal.timeout(6000)]);
  try{
    const result=await fetch(dataPath,{method:'POST',cache:'no-store',headers:{'content-type':'application/json'},
      body:JSON.stringify(worldId?{worldId}:{}),signal});
    if(!result.ok)throw Error('snapshot unavailable');
    const data=checkedStatus(await result.json());
    if(!closed&&!document.hidden){lastStatus=data;applyStatus(data);}
  }catch{
    if(!signal.aborted||!closed&&!document.hidden){
      stateText.textContent='状态未能同步';alarm.textContent='';lastStatus=null;applyStatus(null);
    }
  }finally{
    statusRead=undefined;
    if(!closed&&!document.hidden){clearTimeout(poll);poll=setTimeout(follow,pendingRefresh?0:15000);}
    pendingRefresh=false;
  }
}
function release(){
  if(closed)return;
  closed=true;viewLifecycle.abort();stopWander();clearTimeout(poll);clearTimeout(poseTick);cancelAnimationFrame(frame);
  routine?.go('away');portrait?.close();
  watch?.disconnect();controls?.dispose();
  if(stage){
    const materials=new Set(),geometries=new Set(),textures=new Set();
    stage.scene.traverse(o=>{
      if(o.geometry)geometries.add(o.geometry);
      for(const m of [o.material,o.userData.surface].flat().filter(Boolean))materials.add(m);
      o.shadow?.dispose();
    });
    for(const m of materials)for(const v of Object.values(m))if(v?.isTexture)textures.add(v);
    for(const g of geometries)g.dispose();
    for(const m of materials)m.dispose();
    for(const t of textures)t.dispose();
    stage.dispose();
  }
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    stopWander();clearTimeout(poll);clearTimeout(poseTick);statusRead?.abort();cancelAnimationFrame(frame);frame=undefined;
    routine?.go('away');
  }else if(!closed){follow();render();}
},{signal:viewLifecycle.signal});
addEventListener('message',e=>{
  if(e.data!=='qx-room-refresh'||e.origin!==location.origin||e.source!==parent)return;
  if(statusRead)pendingRefresh=true;else void follow();
},{signal:viewLifecycle.signal});
addEventListener('pagehide',release,{once:true});
try{setup();}catch{errorText('这台设备无法启用 WebGL2。小屋操作和已保存的记录不受影响。');reset.disabled=true;reportControls(false);}
follow();
