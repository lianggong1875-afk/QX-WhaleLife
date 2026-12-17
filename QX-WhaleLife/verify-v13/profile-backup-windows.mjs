import {createRequire} from 'node:module';
import {withNativeEdge} from './starmap-edge.mjs';
// Actual Windows maintenance entry and pinned native host, entirely synthetic.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {chmod,mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,basename} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {openAssetVault} from '../assets/vault.mjs';

const [upstreamRaw,pwsh='pwsh',mode,tideOption,tideInput,...extra]=process.argv.slice(2);
assert.ok(!mode||mode==='--activated');
const activated=mode==='--activated',oldSha='f1185b97c49a92789333bc72e0977942b2d551c4';
assert.ok(!extra.length&&(!tideOption||(activated&&tideOption==='--tide-patch'&&isAbsolute(tideInput??''))));
const tidePatch=tideOption?await realpath(tideInput):null;
assert.equal(process.platform,'win32');
assert.ok(isAbsolute(upstreamRaw??''));
const upstream=await realpath(upstreamRaw),project=fileURLToPath(new URL('..',import.meta.url));
const temp=await realpath(tmpdir()),stage=await mkdtemp(join(temp,'qx-profile-backup-'));
const root=join(stage,'千星 夹具'),native=join(root,'native-life'),managed=join(root,'.qx-desktop'),home=join(stage,'home');
const installed=activated?join(root,'qx-workspace','QX-WhaleLife'):project;
const tideProgram=tidePatch?join(root,'tide-program-source','QX-WhaleLife'):null;
const restored=join(stage,'恢复的千星'),config='host/config/config.json';
const P=(...entry)=>join(native,...entry);
await mkdir(managed,{recursive:true});await mkdir(home);
await writeFile(join(managed,'install.guard'),'');
const allowed=['PATH','Path','SYSTEMROOT','SystemRoot','WINDIR','TZ','LANG','USERPROFILE','LOCALAPPDATA','APPDATA','PATHEXT','PSModulePath','ProgramFiles','ProgramFiles(x86)','ProgramW6432','ProgramData','SystemDrive','ComSpec'];
const env={...Object.fromEntries(allowed.filter(k=>process.env[k]).map(k=>[k,process.env[k]])),
  HOME:home,USERPROFILE:home,TMP:stage,TEMP:stage,TMPDIR:stage};
const timeout=(p,ms)=>Promise.race([p,delay(ms,undefined,{ref:false}).then(()=>{throw Error('test timed out');})]);
const sha=b=>createHash('sha256').update(b).digest('hex').toUpperCase();
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
let host,closed,url,cookie,step='native-original-install';
const decode=b=>{try{return new TextDecoder('utf-8',{fatal:true}).decode(b);}catch{return new TextDecoder('gb18030').decode(b);}};
function command(action,params=[],expected=0,program=installed){
  const out=spawnSync(pwsh,['-NoProfile','-NonInteractive','-File',join(program,'installer','QianXing.ps1'),
    '-Root',root,'-Action',action,...params],{env,windowsHide:true,timeout:action==='RestorePrevious'?180000:45000});
  const text=decode(out.stdout);
  assert.equal(out.status,expected,action+': '+text+' '+decode(out.stderr)+(out.error?.message??''));
  return expected===0&&action!=='Recover'?JSON.parse(text):text;
}
async function api(path,input){
  const result=await fetch(url+path,{redirect:'error',signal:AbortSignal.timeout(4000),
    headers:{...(input?.action==='workspace'?{Origin:url}:{}),...(cookie?{Cookie:cookie}:{}),...(input?{'Content-Type':'application/json'}:{})},
    ...(input?{method:'POST',body:JSON.stringify(input)}:{})});
  assert.equal(result.status,200,path+' status '+result.status);
  if(path==='/api/login')cookie=result.headers.get('set-cookie').split(';')[0];
  return result;
}
async function start(data,program=installed){
  cookie=null;
  host=spawn(process.execPath,[join(program,'native-runtime','start.mjs'),'--upstream',upstream,'--data',data],
    {env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  host.stdin.on('error',()=>{});
  closed=once(host,'exit').then(([code])=>code);
  url=await timeout(new Promise((yes,no)=>{
    let s='';
    host.stdout.setEncoding('utf8').on('data',part=>{
      s+=part;
      for(let i;(i=s.indexOf('\n'))>=0;){
        const line=s.slice(0,i).trim();s=s.slice(i+1);
        if(line.startsWith('QX-NATIVE-READY '))yes(JSON.parse(line.slice(16)).url);
      }
    });
    closed.then(code=>no(Error('native closed before ready: '+code)),no);
  }),18000);
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/u);
  await api('/api/login',{password:''});
  return (await (await api('/api/session/current')).json()).id;
}
async function stop(){
  const current=host;host=null;if(!current)return;
  if(current.exitCode===null)current.stdin.end('stop\n');
  try{assert.equal(await timeout(closed,18000),0);}
  finally{if(current.exitCode===null){current.kill();await timeout(closed,3000).catch(()=>{});}}
}
const world=async(action='read',data={})=>(await (await api('/plugins/qx-life/world',{action,...data})).json()).world;
const note='/plugins/qx-life/assets-state';
const privatePath='/plugins/qx-life/private',reviewPath='/plugins/qx-life/memory';
const retireText='蔷薇折扇是墨蓝色 QX_ROLLBACK_REVOKED';
const keepText='琥珀风铃藏在纸盒 QX_ROLLBACK_KEEP';
async function reviewNote(session,text,action){
  const {notes}=await (await api(reviewPath,{action:'read',session})).json();
  const row=notes.find(note=>note.text===text);
  assert.ok(row,'missing fixture note');
  if(action)await api(reviewPath,{action,session,id:row.id,rev:row.rev});
  return row.state;
}
const sentinel='QX_BACKUP_TEST_RECORD';
const letter='QX_BACKUP_SYNTHETIC_LETTER';
const vendorSecret='SYNTHETIC_CONFIG_SECRET_DO_NOT_ARCHIVE_127';
const tideFile='qx-qq-tide-'+createHash('sha256').update('10001/20002').digest('hex').slice(0,24)+'.json';
const tideBytes=Buffer.from(JSON.stringify({value:38,baseline:12,updatedAt:'2026-12-17T04:00:00.000Z',events:[{at:'2026-12-17T04:00:00.000Z',delta:-9,note:'合成调整'}],samples:[{at:'2026-12-17T04:00:00.000Z',value:38}],enabled:true,actions:true,details:false}));
const tideOther='qx-qq-tide-other.json';

const notes=join(stage,'生活笔记'),baseline='合成旧版经历',query='紫色风铃',afterNote='升级之后的紫色风铃';
let oldSession,oldAsset,oldCopy,rollback,recalledNote,linkedReply,repeatReply,unprovenReply,ordinaryReply,otherSession,oldTideBytes;
let tideLifecycle;
const copiedReply='对应已撤回补记的合成回答';
const ordinaryText='没有引用补记的合成往来';
const otherText='独立旁支对话的合成回答';
function install(mode){
  const out=spawnSync(pwsh,['-NoProfile','-NonInteractive','-File',join(project,'verify-v13','activate-profile.ps1'),
    '-Root',root,'-Upstream',upstream,'-Mode',mode,...(mode==='Baseline'&&tidePatch?['-TidePatch',tidePatch]:[])],
    {env,windowsHide:true,timeout:180000});
  assert.equal(out.status,0,decode(out.stdout)+' '+decode(out.stderr)+(out.error?.message??''));
}
async function seedSession(session,text,id){
  const preview=await (await api(privatePath,{action:'preview',session,files:[{
    name:'合成经历.jsonl',text:JSON.stringify({id,kind:'event',text,scope:'private',status:'current'}),
  }]})).json();
  const imported=await (await api(privatePath,{action:'import',session,previewId:preview.previewId})).json();
  assert.equal(imported.inserted,1);
}
async function attach(session,text){
  const {Memory}=await import(pathToFileURL(join(upstream,'core','memory.ts')).href);
  const memory=new Memory(P('host','memory'),{info(){},warn(){},error(){}});
  const asset='memory/uploads/'+session+'/1786726315000-'+randomUUID().replaceAll('-','')+'-1.png';
  await mkdir(dirname(P('host',asset)),{recursive:true});await writeFile(P('host',asset),PNG);
  await memory.appendEvent({type:'message',id:randomUUID(),session,role:'user',channel:'web',account:'local',
    persona_id:'qx',text:text+' [[img:'+asset+']]',ts:new Date().toISOString()});
  return asset;
}
const mount=session=>api(privatePath,{action:'workspace',session,directory:notes,mode:'explicit'});
async function verifyWorkspace(session,text){
  const {workspace}=await (await api(privatePath,{action:'search',session,query})).json();
  assert.equal(workspace.items[0]?.text,text);
}
async function activate(){
  step='old-f1185b9-desktop-and-records';
  env.NUGET_PACKAGES=process.env.NUGET_PACKAGES||join(process.env.USERPROFILE,'.nuget','packages');
  env.GIT_ALLOW_PROTOCOL='file';
  install('Baseline');
  oldSession=await start(native,tideProgram??installed);
  for(const text of [retireText,keepText]){
    await api(reviewPath,{action:'candidate',session:oldSession,text,origin:'合成补记'});
    assert.equal(await reviewNote(oldSession,text,'approve'),'candidate');
  }
  await seedSession(oldSession,baseline,'before');
  await mkdir(notes);await writeFile(join(notes,'手记.md'),query);
  await mount(oldSession);await verifyWorkspace(oldSession,query);
  await stop();
  oldAsset=await attach(oldSession,'旧版附件');
  if(tideProgram){
    step='old-tide-prepare-and-interrupt';
    const {openTide}=await import(pathToFileURL(join(tideProgram,'native-life','qq-tide.mjs')));
    const tide=openTide(native,'10001','20002',()=>Date.parse('2026-12-17T04:00:00.000Z'));
    tide.set('value',47);tide.set('actions',true);
    oldTideBytes=await readFile(P(tideFile));
    const preflight=join(project,'native-runtime','preflight-plugin.mjs');
    const inspect=()=>spawnSync(process.execPath,[preflight,native,project],{env,windowsHide:true});
    assert.equal(JSON.parse(inspect().stdout).baseline,'f1185b9-tide');
    const oldCss=P('host','plugins','qx-life','qq.css'),original=await readFile(oldCss);
    await writeFile(oldCss,Buffer.concat([original,Buffer.from('\n/* unknown local edit */')]));
    assert.equal(inspect().status,1);
    assert.notDeepEqual(await readFile(oldCss),original);
    await writeFile(oldCss,original);
    oldCopy=command('Backup',['-BackupDirectory',join(stage,'升级之前')],0,project);
    const exe=join(managed,'app','QX.WhaleLife.Desktop.exe'),before=await readFile(exe);
    install('Interrupt');
    await assert.rejects(readFile(exe),{code:'ENOENT'});
    assert.match(command('Recover',[],0,project),/已撤销中断的版本更换/u);
    assert.deepEqual(await readFile(exe),before);
    assert.deepEqual(await readFile(oldCss),original);
    assert.deepEqual(await readFile(P(tideFile)),oldTideBytes);
    assert.equal(await start(native,tideProgram),oldSession);await stop();
  }else oldCopy=command('Backup',['-BackupDirectory',join(stage,'升级之前')]);
  step='local-fast-forward-and-committed-activation';
  install('Upgrade');
  if(tideProgram)assert.deepEqual(await readFile(P(tideFile)),oldTideBytes);
  const before=tideProgram??join(root,'baseline','QX-WhaleLife');
  const {deployManagedLife}=await import(pathToFileURL(join(before,'native-runtime','plugin-deploy.mjs')));
  await assert.rejects(deployManagedLife(P('host'),before,'old-preview',{preview:true}),/当前生活插件不是可识别/);
  step='recover-before-success-receipt';
  const reports=join(managed,'reports'),success=join(reports,'install.json'),existing=join(managed,'update-committed.json');
  const pending=join(managed,'update-cleanup.json');
  const commitProof=await readFile(pending);
  assert.equal(JSON.parse(commitProof).old,oldSha);
  await assert.rejects(readFile(success),{code:'ENOENT'});
  assert.match(command('Recover'),/新版本已经生效/u);
  await assert.rejects(readFile(pending),{code:'ENOENT'});
  await assert.rejects(readFile(success),{code:'ENOENT'});
  assert.deepEqual(await readFile(existing),commitProof);
  step='offline-update-attempt-after-success';
  const fake='1'.repeat(40);
  assert.match(command('Update',['-Channel','Candidate','-Commit',fake,'-NoShortcut'],10),/Failed at fetch fixed target/u);
  assert.deepEqual(await readFile(existing),commitProof);
  await assert.rejects(readFile(success),{code:'ENOENT'});
  const attempt=JSON.parse(await readFile(join(reports,'install-attempt.json'),'utf8'));
  assert.equal(attempt.exitCode,10);assert.equal(attempt.facts.target,fake);
  step='reinstall-same-sha-without-losing-previous-release';
  install('Reinstall');
  const rebuilt=JSON.parse(await readFile(pending,'utf8'));
  assert.equal(rebuilt.old,rebuilt.target);
  assert.match(command('Recover'),/新版本已经生效/u);
  const proof=JSON.parse(await readFile(existing,'utf8'));
  assert.equal(proof.old,oldSha);assert.equal(proof.target,rebuilt.target);
  assert.equal(proof.candidate,rebuilt.candidate);
}
try{
  if(activated)await activate();
  const session=await start(native);assert.match(session,/^web_[a-f0-9]{32}$/u);
  if(activated){
    assert.equal(session,oldSession);
    assert.equal(await reviewNote(session,retireText,'approve'),'archived');
    assert.equal(await reviewNote(session,retireText,'forget'),'approved');
    assert.equal(await reviewNote(session,retireText),'forgotten');
    const archive=(await (await api(reviewPath,{action:'read',session})).json()).notes;
    recalledNote=archive.find(item=>item.text===retireText).id;
    assert.equal(await reviewNote(session,keepText),'archived');
    await verifyWorkspace(session,query);
    await writeFile(join(notes,'手记.md'),afterNote);
    await verifyWorkspace(session,afterNote);
  }
  assert.match(command('Backup',[],28),/完全退出/u);
  await seedSession(session,'合成经历 '+sentinel,'backup-fixture');
  const added=await (await api(note,{action:'notebookWrite',session,change:{action:'create',kind:'letter',title:'合成信',body:letter}})).json();
  assert.equal(added.item.body,letter);
  const diaryBody='QX_BACKUP_JOURNAL_YESTERDAY';
  await api(note,{action:'notebookWrite',session,change:{action:'create',kind:'diary',title:'Yesterday',body:diaryBody}});
  const before=await world();
  const policy=(await world('policy',{paused:false,quietStart:'00:00',quietEnd:'00:00',rev:before.policy.rev})).policy;
  const completed=(await world('plan',{title:'QX completed review',dueAt:Date.now(),nextAction:'world-review'})).activities.find(row=>row.title==='QX completed review');
  assert.equal(completed.actionOutcome,'local-action-no-evidence');
  const pending=(await world('plan',{title:'QX pending review',dueAt:Date.now()+3600000,nextAction:'world-review'})).activities.find(row=>row.title==='QX pending review');
  assert.equal(pending.state,'scheduled');
  const completedEvents=(await world()).events.filter(event=>event.activityId===completed.id);
  assert.ok(completedEvents.length>0);
  await stop();
  const asset=await attach(session,'合成聊天旧事');
  if(activated){
    const {Memory}=await import(pathToFileURL(join(upstream,'core','memory.ts')).href);
    const memory=new Memory(P('host','memory'),{info(){},warn(){},error(){}});
    const nativeReply={type:'message',role:'assistant',channel:'web',account:'local',persona_id:'qx',
      origin:{plugin:'core',channel:'web'},ts:new Date().toISOString()};
    linkedReply=randomUUID();ordinaryReply=randomUUID();otherSession='web_'+randomUUID().replaceAll('-','');
    await memory.appendEvent({...nativeReply,id:linkedReply,session,text:copiedReply,qx_note_sources:[recalledNote]});
    const prompt=randomUUID(),unprovenPrompt=randomUUID();
    repeatReply=randomUUID();unprovenReply=randomUUID();
    await memory.appendEvent({...nativeReply,role:'user',id:prompt,session,text:'请重复上条合成回答'});
    await memory.appendEvent({...nativeReply,id:repeatReply,session,qx_turn:prompt,
      context_policy:{history_enabled:true},text:copiedReply});
    await memory.appendEvent({...nativeReply,role:'user',id:unprovenPrompt,session,text:'这是独立且未读历史的合成请求'});
    await memory.appendEvent({...nativeReply,id:unprovenReply,session,qx_turn:unprovenPrompt,
      context_policy:{history_enabled:false},text:copiedReply});
    await memory.appendEvent({...nativeReply,id:ordinaryReply,session,text:ordinaryText});
    await memory.appendEvent({...nativeReply,id:linkedReply,session:otherSession,text:otherText,qx_note_sources:[recalledNote]});
  }
  let picture;
  const vault=openAssetVault(native,'native-desktop-owner');
  try{const p=vault.previewFiles([{name:'备份作品.png',bytes:PNG}],'backup-fixture');picture=p.items[0];vault.confirm(p.batchId,p.digest);}finally{vault.close();}
  const cfgBytes=await readFile(P(config));
  const cfg=JSON.parse(cfgBytes);
  cfg.memory.history_enabled=false;
  cfg.memory.history_scope='session';
  cfg.providers=[{id:'fixture-inactive',api_key:vendorSecret}];cfg.web.password=vendorSecret;
  await writeFile(P(config),JSON.stringify(cfg));
  await writeFile(P('.env'),vendorSecret);await writeFile(P('host','logs','synthetic-private.log'),vendorSecret);
  await writeFile(P(tideFile),tideBytes);
  await writeFile(P(tideOther),vendorSecret);
  const baseSha=sha(await readFile(P('qx-memory.sqlite')));

  step='cold-archive-and-rotation';
  const menu=spawnSync(pwsh,['-NoProfile','-File',join(project,'installer','QianXing.ps1'),'-Root',root],
    {env,input:'8\n',windowsHide:true,timeout:45000});
  assert.equal(menu.status,0,decode(menu.stdout));
  assert.match(decode(menu.stdout),/恢复上次中断的更新.*|验包并恢复到新目录/u);
  assert.match(decode(menu.stdout),/已保存并校验/u);
  const first=command('Backup');assert.ok(first.files>=10&&first.archiveBytes>0&&first.keep===1);
  assert.equal(first.sha256,sha(await readFile(first.archive)));
  const explicit=join(stage,'显式会话历史范围');
  command('RestoreBackup',['-Archive',first.archive,'-RestoreTo',explicit,'-ArchiveSha256',first.sha256]);
  const sessionPolicy=JSON.parse(await readFile(join(explicit,config),'utf8')).memory;
  assert.equal(sessionPolicy.history_scope,'session');assert.equal(sessionPolicy.history_enabled,false);
  cfg.memory.history_scope='persona';
  await writeFile(P(config),JSON.stringify(cfg));
  const second=command('Backup',['-KeepCopies','2']);assert.equal(second.archive,first.archive);
  const previous=join(dirname(second.archive),'QX-Profile-previous.zip');
  assert.equal(sha(await readFile(previous)),first.sha256);
  const third=command('Backup',['-KeepCopies','2']);
  assert.equal(sha(await readFile(previous)),second.sha256);
  assert.ok(!(await readdir(dirname(third.archive))).some(name=>name.startsWith('pending-')));
  await chmod(previous,0o444);
  try{
    const pending=command('Backup');assert.equal(pending.retentionPending,true);
    assert.equal(pending.sha256,sha(await readFile(pending.archive)));
    assert.equal(sha(await readFile(previous)),second.sha256);
  }finally{await chmod(previous,0o666);}
  const stable=command('Backup');assert.equal(stable.retentionPending,false);
  assert.ok(!(await readdir(dirname(stable.archive))).includes(basename(previous)));
  await writeFile(P('qx-memory.sqlite-wal'),Buffer.alloc(0));
  assert.match(command('Backup',[],28),/SQLite 写入日志/u);
  assert.equal(sha(await readFile(stable.archive)),stable.sha256);
  await rm(P('qx-memory.sqlite-wal'));
  await writeFile(P(config),JSON.stringify({...cfg,memory:{...cfg.memory,history_scope:'unsupported'}}));
  assert.match(command('Backup',[],28),/本机历史范围无效/u);
  assert.equal(sha(await readFile(stable.archive)),stable.sha256);
  await writeFile(P(config),JSON.stringify(cfg));

  step='verify-and-reject-damage-without-writing';
  const view=command('InspectBackup',['-Archive',stable.archive]);
  assert.ok(view.compatible&&!view.restored&&view.sha256===stable.sha256);
  const damaged=join(stage,'合成损坏.zip');
  await writeFile(damaged,(await readFile(stable.archive)).subarray(0,97));
  command('InspectBackup',['-Archive',damaged],28);
  assert.match(command('RestoreBackup',['-Archive',stable.archive,'-RestoreTo',restored,'-ArchiveSha256','0'.repeat(64)],28),/SHA256/u);
  command('RestoreBackup',['-Archive',stable.archive,'-RestoreTo',native,'-ArchiveSha256',view.sha256],28);
  assert.equal(sha(await readFile(P('qx-memory.sqlite'))),baseSha);

  step='restore-fresh-root-and-boot-real-host';
  const restoreMenu=spawnSync(pwsh,['-NoProfile','-Command',
    '[Console]::InputEncoding=[Text.Encoding]::UTF8; & $env:QX_TEST_MENU -Root $env:QX_TEST_ROOT'],
    {env:{...env,QX_TEST_MENU:join(project,'installer','QianXing.ps1'),QX_TEST_ROOT:root},input:['9',stable.archive,restored,''].join('\n'),windowsHide:true,timeout:45000});
  assert.equal(restoreMenu.status,0,decode(restoreMenu.stdout)+' '+decode(restoreMenu.stderr));
  assert.deepEqual(await readFile(join(restored,tideFile)),tideBytes);
  await assert.rejects(readFile(join(restored,tideOther)),{code:'ENOENT'});
  const restoredConfig=JSON.parse(await readFile(join(restored,config),'utf8'));
  assert.equal(restoredConfig.memory.history_enabled,false);
  assert.equal(restoredConfig.memory.history_scope,'persona','restore must not broaden the source history scope');
  const {contextPolicy,matchingHistory}=await import(pathToFileURL(join(upstream,'core','session-context.ts')).href);
  const recent=[{type:'message',persona_revision:'previous'},{type:'message',persona_revision:'current'}];
  assert.deepEqual(matchingHistory(recent,'current',contextPolicy(sessionPolicy).history_scope),recent);
  assert.deepEqual(matchingHistory(recent,'current',contextPolicy(restoredConfig.memory).history_scope),recent.slice(1));
  assert.deepEqual(restoredConfig.providers,[]);assert.deepEqual(restoredConfig.models,[]);
  assert.notEqual(restoredConfig.web.password,vendorSecret);
  await assert.rejects(readFile(join(restored,'.env')),{code:'ENOENT'});
  await assert.rejects(readFile(join(restored,'host','logs','synthetic-private.log')),{code:'ENOENT'});
  assert.equal(sha(await readFile(join(restored,'qx-memory.sqlite'))),baseSha);
  assert.equal(await start(restored),session);
  const status=await (await api('/api/status')).json();
  assert.equal(status.persona,'qx');assert.deepEqual(status.models,[]);
  const history=await (await api('/api/session?id='+encodeURIComponent(session))).json();
  assert.ok(history.some(row=>row.text.includes('合成聊天旧事')&&row.text.includes(asset)));
  const restoredPng=await api('/api/media?path='+encodeURIComponent(asset));
  assert.deepEqual(Buffer.from(await restoredPng.arrayBuffer()),PNG);
  const privateRead=await (await api(privatePath,{action:'read',view:'memory'})).json();
  assert.ok(privateRead.records.items.some(row=>row.text.includes(sentinel)));
  const letters=await (await api(note,{action:'notebook',session,query:{kind:'letter'}})).json();
  assert.ok(letters.items.some(item=>item.body===letter));
  async function verifyRestoredWorld(previous=false){
    const w=await world();
    assert.equal(w.activities.find(row=>row.id===pending.id)?.state,'scheduled');
    const record=w.activities.find(row=>row.id===completed.id);
    assert.equal(record.state,completed.state);
    const events=w.events.filter(event=>event.activityId===completed.id);
    if(previous){
      // f1185b9 predates nextAction/actionOutcome; its event list still contains the authorization and result.
      assert.equal(record.actionOutcome,undefined);assert.equal(record.nextAction,undefined);
      assert.equal(events.filter(e=>e.type==='owner-authorized-review').length,1);
      assert.deepEqual(events.filter(e=>e.type!=='owner-authorized-review'),completedEvents);
      assert.ok(events.some(e=>e.type===completed.actionOutcome));
    }else{
      assert.equal(record.actionOutcome,completed.actionOutcome);
      assert.deepEqual(events,completedEvents);
    }
    assert.deepEqual(w.policy,policy);
    const diaries=await (await api(note,{action:'notebook',session,query:{kind:'diary'}})).json();
    assert.ok(diaries.items.some(item=>item.body===diaryBody));
  }
  await verifyRestoredWorld();
  const edge=process.env.QX_EDGE;
  if(edge){
    const {WebSocket}=createRequire(join(upstream,'package.json'))('ws');
    await withNativeEdge({edge,profile:join(stage,'edge-restored'),url,cookie,WebSocket,webGL:false},
      async({cdp,expect})=>{
        await cdp('Page.navigate',{url:url+'/plugins/qx-life/life.html'});
        await expect('document.querySelector("#agenda")?.textContent.includes("QX pending review")');
      });
  }
  const gallery=await api('/plugins/qx-life/gallery',{action:'media',session,id:picture.hash,ref:picture.id});
  assert.deepEqual(Buffer.from(await gallery.arrayBuffer()),PNG);
  await stop();
  const legacy=process.env.QX01310_CHECKOUT;
  let oldArchiveReadable=false;
  if(legacy && JSON.parse(await readFile(join(project,'desktop-release.json'),'utf8')).version==='0.13.10'){
    step='previous-v01310-format-archive';
    assert.equal(spawnSync('git',['-C',legacy,'rev-parse','HEAD'],{env,encoding:'utf8'}).stdout.trim(),
      'f1185b97c49a92789333bc72e0977942b2d551c4');
    const archiveDir=join(stage,'previous-program-archive');
    const oldBackup=spawnSync(pwsh,['-NoProfile','-NonInteractive','-File',join(legacy,'installer','QianXing.ps1'),
      '-Root',root,'-Action','Backup','-BackupDirectory',archiveDir],{env,windowsHide:true,timeout:45000});
    assert.equal(oldBackup.status,0,decode(oldBackup.stdout)+' '+decode(oldBackup.stderr));
    const old=JSON.parse(decode(oldBackup.stdout));
    const target=join(stage,'previous-archive-restored');
    const legacyRestore=command('RestoreBackup',['-Archive',old.archive,'-RestoreTo',target,'-ArchiveSha256',old.sha256]);
    assert.ok(legacyRestore.restored);
    const restoredLegacy=JSON.parse(await readFile(join(target,config),'utf8'));
    assert.equal(restoredLegacy.memory.history_enabled,true,'archives without the field keep the prior restore default');
    assert.equal(restoredLegacy.memory.history_scope,'session','legacy archives keep the original default scope');
    assert.deepEqual(restoredLegacy.providers,[]);
    assert.equal(sha(await readFile(join(target,'qx-memory.sqlite'))),baseSha);
    oldArchiveReadable=true;
  }
  assert.equal(sha(await readFile(P('qx-memory.sqlite'))),baseSha);
  assert.equal(await start(restored),session);
  await verifyRestoredWorld();
  await stop();
  if(activated){
    step='actual-pre-upgrade-profile';
    const saved=join(stage,'升级前冷备份核对');
    command('RestoreBackup',['-Archive',oldCopy.archive,'-RestoreTo',saved,'-ArchiveSha256',oldCopy.sha256]);
    assert.equal(JSON.parse(await readFile(join(saved,config),'utf8')).memory.history_scope,'session');
    if(tideProgram)assert.deepEqual(await readFile(join(saved,tideFile)),oldTideBytes);
    assert.equal(await start(saved),oldSession);
    const original=await (await api(privatePath,{action:'read',view:'memory'})).json();
    assert.ok(original.records.items.some(row=>row.text.includes(baseline)));
    assert.ok(!original.records.items.some(row=>row.text.includes(sentinel)));
    await stop();
    oldArchiveReadable=true;
    step='isolated-downgrade-after-activation';
    const target=join(stage,'上版副本'),parameters=['-Commit',oldSha,'-RestoreTo',target,
      ...(tideProgram?['-PreviousTideCheckout',tideProgram]:[])];
    const appChange=join(managed,'app','local-change.txt');
    await writeFile(appChange,'local-change',{flag:'wx'});
    assert.match(command('RestorePrevious',parameters,28),/成功更新记录与当前程序/u);
    assert.equal(await readFile(appChange,'utf8'),'local-change');await rm(appChange);
    const unknown=P('host','plugins','qx-life','local-only.txt');
    await writeFile(unknown,'local-change',{flag:'wx'});
    assert.match(command('RestorePrevious',parameters,28),/无法识别现有生活插件/u);
    assert.equal(await readFile(unknown,'utf8'),'local-change');await rm(unknown);
    command('RestorePrevious',['-Commit','1'.repeat(40),'-RestoreTo',target],28);
    command('RestorePrevious',['-Commit',oldSha,'-RestoreTo',root],28);
    const files=['qx-memory.sqlite','qx-assets.sqlite','host/qx-world-v06.sqlite','host/qx-reviewed-memory.sqlite','host/memory/index.json','host/'+oldAsset,'host/'+asset];
    const hashes=async(dir,items)=>Promise.all(items.map(async file=>sha(await readFile(join(dir,file)))));
    const primary=[...files,tideFile,'qx-workspace-notes.json',config,'host/plugins/qx-life/index.ts'];
    const before=await hashes(native,primary);
    const tideScripts=['native-life/qq-native.ts','native-life/qq-tide.mjs','native-life/qq-tide-engine.mjs','native-life/qq.html',
      'native-life/qq.css','native-life/qq.js','native-runtime/plugin-deploy.mjs','native-runtime/program-integrity.mjs',
      'native-runtime/qx-life-v01310-files.json'];
    let tideBefore;
    if(tideProgram){
      tideBefore=await hashes(tideProgram,tideScripts);
      const extra=join(tideProgram,'unrelated-local-code.js');
      await writeFile(extra,'// unrelated synthetic local code',{flag:'wx'});
      assert.match(command('RestorePrevious',parameters,28),/没有找到固定 f1185b9 的已核对潮汐源码/u);
      await assert.rejects(readdir(target),{code:'ENOENT'});
      assert.equal(await readFile(extra,'utf8'),'// unrelated synthetic local code');
      await rm(extra);
      const checked=join(tideProgram,tideScripts[1]),bytes=await readFile(checked);
      await writeFile(checked,Buffer.concat([bytes,Buffer.from('\n// different local program')]));
      assert.match(command('RestorePrevious',parameters,28),/没有找到固定 f1185b9 的已核对潮汐源码/u);
      await assert.rejects(readdir(target),{code:'ENOENT'});
      await writeFile(checked,bytes);
    }
    rollback=command('RestorePrevious',parameters);
    assert.equal(rollback.previousProgramVariant,tideProgram?'f1185b9-tide':'fixed-git');
    assert.equal(rollback.commit,oldSha);
    assert.equal(rollback.withdrawnSessionNotes,1);
    assert.equal(rollback.hiddenSessionReplies,2);
    assert.equal(sha(await readFile(oldCopy.archive)),oldCopy.sha256);
    assert.equal(sha(await readFile(rollback.archive)),rollback.sha256);
    const cold=join(stage,'即时备份核对');
    command('RestoreBackup',['-Archive',rollback.archive,'-RestoreTo',cold,'-ArchiveSha256',rollback.sha256]);
    assert.deepEqual(await hashes(cold,files),before.slice(0,files.length));
    const prior=join(target,'qx-workspace','QX-WhaleLife'),data=join(target,'native-life');
    if(tideProgram){
      assert.deepEqual(await hashes(prior,tideScripts),tideBefore);
      const {openTide}=await import(pathToFileURL(join(prior,'native-life','qq-tide.mjs')));
      const restored=openTide(data,'10001','20002',()=>Date.parse('2026-12-17T04:00:00.000Z')).snapshot();
      assert.equal(restored.current,JSON.parse(tideBytes).value);assert.equal(restored.actions,true);
    }
    const conflict=join(cold,'host','qx-reviewed-memory.sqlite');
    const db=new DatabaseSync(conflict);
    try{
      const result=db.prepare('UPDATE qx05_approved_memory SET updatedAt=updatedAt+1 WHERE kind=? AND scopeId=? AND text=?')
        .run('private',session,retireText);
      assert.equal(result.changes,1);
    }finally{db.close();}
    const conflictHash=sha(await readFile(conflict));
    const refused=spawnSync(process.execPath,[join(installed,'installer','restore-reviewed-notes.mjs'),cold,prior,upstream],
      {env,windowsHide:true,timeout:10000});
    assert.equal(refused.status,1,decode(refused.stderr));
    assert.equal(sha(await readFile(conflict)),conflictHash,'a mismatched archive revision must not be changed');
    assert.equal(rollback.destination,data);
    assert.deepEqual(await readFile(join(data,tideFile)),tideBytes);
    assert.deepEqual(await readFile(join(cold,tideFile)),tideBytes);
    await assert.rejects(readFile(join(data,tideOther)),{code:'ENOENT'});
    assert.equal(JSON.parse(await readFile(join(data,config),'utf8')).memory.history_scope,'persona');
    assert.equal(rollback.desktop,join(target,'.qx-desktop','app','QX.WhaleLife.Desktop.exe'));
    await assert.rejects(readFile(join(data,'qx-workspace-notes.json')),{code:'ENOENT'});
    assert.equal(await start(data,prior),session);
    step='old-app-honors-withdrawn-session-note';
    assert.equal(await reviewNote(session,retireText),'forgotten','the older runtime must not reactivate an explicitly withdrawn note');
    assert.equal(await reviewNote(session,keepText),'approved','the unrelated original note is not a withdrawal');
    if(edge){
      const {WebSocket}=createRequire(join(upstream,'package.json'))('ws');
      await withNativeEdge({edge,profile:join(stage,'edge-old-rollback'),url,cookie,WebSocket,webGL:false},
        async({cdp,evaluate,expect})=>{
          await cdp('Page.navigate',{url:url+'/plugins/qx-life/life.html'});
          await expect('document.querySelector("#agenda")?.textContent.includes("QX pending review")');
          await evaluate('document.querySelector("[data-view=memory]").click();document.querySelector("[data-qx-select=archive]").click();true');
          const note=(text,state)=>'Array.from(document.querySelectorAll("#memory-rows li")).some(e=>e.textContent.includes('+
            JSON.stringify(text)+')&&e.textContent.includes('+JSON.stringify(state)+'))';
          await expect(note(retireText,'已撤回'));
          await expect(note(keepText,'已批准'));
          if(tideProgram){
            await cdp('Page.navigate',{url:url+'/plugins/qx-life/qq.html'});
            await expect('Boolean(document.querySelector("#tide")?.textContent.includes("潮汐"))');
          }
        });
    }
    const records=await (await api(privatePath,{action:'read',view:'memory'})).json();
    assert.equal(records.workspace.status,'未挂载');
    for(const sample of [baseline,sentinel])assert.ok(records.records.items.some(row=>row.text.includes(sample)),sample);
    const messages=await (await api('/api/session?id='+encodeURIComponent(session))).json();
    for(const id of [linkedReply,repeatReply,unprovenReply])
      assert.equal(messages.find(row=>row.id===id)?.text,copiedReply,'saved assistant text is still visible');
    assert.equal(messages.find(row=>row.id===ordinaryReply)?.text,ordinaryText);
    const other=await (await api('/api/session?id='+encodeURIComponent(otherSession))).json();
    assert.ok(other.some(row=>row.text===otherText));
    const masks=new DatabaseSync(join(data,'qx-memory.sqlite'),{readOnly:true});
    try{
      const rows=masks.prepare("SELECT session,rowId,part FROM qx_dialogue_hidden WHERE owner='native-desktop-owner' AND source='whalelife'").all();
      assert.deepEqual(rows.map(row=>[row.session,row.rowId,row.part]).sort(),[[session,linkedReply,0],[session,repeatReply,0]].sort());
    }finally{masks.close();}
    for(const file of [oldAsset,asset]){
      assert.ok(messages.some(row=>row.text.includes(file)));
      const media=await api('/api/media?path='+encodeURIComponent(file));
      assert.deepEqual(Buffer.from(await media.arrayBuffer()),PNG);
    }
    await verifyRestoredWorld(true);
    const letters=await (await api(note,{action:'notebook',session,query:{kind:'letter'}})).json();
    assert.ok(letters.items.some(item=>item.body===letter));
    const image=await api('/plugins/qx-life/gallery',{action:'media',session,id:picture.hash,ref:picture.id});
    assert.deepEqual(Buffer.from(await image.arrayBuffer()),PNG);
    await mount(session);await verifyWorkspace(session,afterNote);
    await stop();
    assert.equal(await start(data,prior),session);
    await verifyWorkspace(session,afterNote);
    assert.equal(await reviewNote(session,retireText),'forgotten');
    await verifyRestoredWorld(true);
    await stop();
    if(tideProgram){
      step='re-upgrade-restored-tide-managed-profile';
      assert.equal(await start(data,installed),session);
      const renewed=await (await api(privatePath,{action:'read',view:'memory'})).json();
      for(const sample of [baseline,sentinel])assert.ok(renewed.records.items.some(row=>row.text.includes(sample)),sample);
      await verifyRestoredWorld();
      await stop();
      const preflight=join(installed,'native-runtime','preflight-plugin.mjs');
      const after=spawnSync(process.execPath,[preflight,data,installed],{env,windowsHide:true});
      assert.equal(after.status,0,decode(after.stderr));
      assert.equal(JSON.parse(after.stdout).status,'already-current');
      assert.deepEqual(await readFile(join(data,tideFile)),tideBytes);
      assert.deepEqual(await hashes(tideProgram,tideScripts),tideBefore);
      tideLifecycle={verifiedBaseline:true,unknownEditsRefused:true,interruptedAppRestored:true,wholeUpdateRetried:true,
        exactOlderProgramRestored:true,oldTideSettingsReadable:true,bothColdCopies:true,
        restoredProfileManagedReupgrade:true,oldCheckoutUnchanged:true};
    }
    assert.deepEqual(await hashes(native,primary),before);
  }
  await writeFile(P(config),cfgBytes);
  assert.equal(await start(native),session);
  await stop();
  console.log(JSON.stringify({ok:true,syntheticOnly:true,realWindowsHost:true,offlineOnly:true,interactiveMenu:true,tideLifecycle,
    activatedRecovery:activated?{from:oldSha,candidate:rollback.source,offlineFastForward:true,desktopSmoke:4,sameShaReinstall:true,
      oldRejectedInPlace:true,recoveredBeforeSuccessReceipt:true,failedAttemptPreservedCommittedProof:true,changedAppRefused:true,unknownPluginRefused:true,oldAndNewMemoryAndAttachments:true,reauthorizedNotes:true,
      bothArchivesVerified:true,samePrimary:true,oldRestart:true,withdrawnSessionNoteStayedHidden:true,onlyLinkedHistoryMasked:true,exactRepeatMasked:true,unprovenReplyPreserved:true,conflictingNoteRefused:true,worldReview:'event retained; f1185b9 lacks actionOutcome/nextAction'}:null,
    liveRefusal:true,keep1And2:true,retentionBlockedReported:true,corruptRefusal:true,sidecarRefusal:true,freshRestore:true,
    menuRestore:true,historyScopePreserved:true,oldArchiveReadable,restoredEdge:Boolean(process.env.QX_EDGE),diary:true,pendingActivity:true,completedNotReplayed:true,worldSettings:true,sameMemory:true,chat:true,chatMedia:true,letters:true,album:true,tideProfilePreserved:true,noCredentials:true,sourceUnchanged:true,sourceReopens:true}));
}catch(error){
  console.error(JSON.stringify({step,message:error.message,stack:error.stack.split('\n').slice(0,4)}));process.exitCode=1;
}finally{
  try{await stop();}finally{
    assert.equal(dirname(stage),temp);assert.ok(basename(stage).startsWith('qx-profile-backup-'));
    await rm(stage,{recursive:true,force:true,maxRetries:12,retryDelay:100});
  }
}
