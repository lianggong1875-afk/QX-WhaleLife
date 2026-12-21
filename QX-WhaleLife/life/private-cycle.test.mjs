import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openPrivateCycle} from './private-cycle.mjs';
import {admitOwnerTurn} from '../continuity/arbiter.mjs';
import {QX_OWNER} from '../continuity/settings.mjs';

const id='fixture-native';
const local=(text,change={})=>({type:'message',role:'user',channel:'web',account:'local',persona_id:'qx',
  id:'source-12345',ts:Date.parse('2026-12-15T01:00:00Z'),origin:{channel:'web',plugin:'core',platform:'控制台'},
  session:'web_'+'a'.repeat(32),external_message_id:'web_test_12345',text,...change});
const admit=row=>admitOwnerTurn(row,QX_OWNER,Date.parse('2026-12-15T02:00:00Z'));
test('来源检查收取真实主人原话，不依句式把提问或反话认作事实',()=>{
  const fact=admit(local('我平时喜欢橘红色手账。'));
  assert.equal(fact.actor,'owner');assert.ok(fact.lineId);
  assert.equal(fact.id,admit(local('我平时喜欢橘红色手账。')).id);
  for(const text of ['我是另一个人。','我平时喜欢橘红色手账？','我喜欢橘红色手账才怪。','我平时喜欢看工具日志的排版。',
    '我朋友完成了壁画。','我完成了壁画吗？']){
    const row=admit(local(text));
    assert.equal(row.text,text);
    assert.equal(row.kind,undefined,'source attribution is not semantic interpretation');
  }
  for(const row of [local('我平时喜欢橘红色手账。',{ts:null}),
    local('我平时喜欢 API key: 1234567。'),local('我平时喜欢橘红色手账。',{channel:'qq'}),
    local('我平时喜欢橘红色手账。',{origin:{channel:'web',plugin:'external',platform:'控制台'}}),
    local('我平时喜欢橘红色手账。',{metadata:{groupId:'other'}}),
    local('我平时喜欢橘红色手账。',{forwarded:true}),local('我平时喜欢橘红色手账。',{tool_calls:[{}]}),
    local('我平时喜欢橘红色手账。',{role:'assistant'}),local('我平时喜欢橘红色手账。',{context_scope:'task'})])
    assert.equal(admit(row),null);
});
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'qx-private-cycle-')),path=join(dir,'qx-memory.sqlite');
  writeFileSync(path,'',{mode:0o600});
  const v={time:Date.parse('2026-12-15T20:31:00+08:00'),active:true,calls:0,fail:false,
    base:'http://127.0.0.1:41111/v1',facts:[],events:[],activities:[],transcripts:[]};
  const handles=[];
  const open=()=>{
    const settings=openPrivateCycle(path,{
      now:()=>v.time,active:()=>v.active,models:()=>[{id,name:'合成模型',callable:true}],
      connection:()=>({id,type:'chat',base_url:v.base,provider_id:'synthetic',model:'fixture',protocol:'openai-compatible'}),
      chat:async req=>{
        v.calls++;assert.equal(req.model,id);assert.ok(!req.tools?.length);
        v.onChat?.(req);
        assert.deepEqual(req.messages.map(m=>m.role),['system','system']);
        const text=req.messages[1].content;
        assert.doesNotMatch(text,/RAW_CHAT|IMPORTANT_EVENT_TITLE|local-chat-id/);
        if(v.fail)throw Error('unconfirmed-paid-attempt');
        return v.reply??{text:'今天的合成回顾。'};
      },events:()=>v.events,memories:()=>v.facts,activities:()=>v.activities,transcripts:async()=>v.transcripts,
    });
    handles.push(settings);
    return settings;
  };
  t.after(async()=>{
    for(const settings of handles)await settings.close();
    rmSync(dir,{recursive:true,force:true});
  });
  const arm=(s,extra={})=>s.configure({revision:s.view().revision,enabled:true,autoMemory:true,recallPaused:false,modelId:id,dailyAt:'20:30',...extra});
  return {v,open,arm,path};
}
test('生活日记按总量取整句，不把句末否定切掉或把游戏当成现实',async t=>{
  const {v,open,arm}=fixture(t),cycle=open();arm(cycle);
  const text='我在游戏里修好了'+Array.from({length:48},(_,i)=>'第'+(i+1)+'座').join('、')+'灯塔，但还没完成。';
  v.facts=[{source:'主人私人聊天',text,id:'game-a',kind:'event',status:'current',observedAt:v.time-1000,
    claim:{subject:'owner',world:'virtual',certainty:'uncertain',evidenceIds:['line-fixture-game-a']}}];
  let messages;
  v.onChat=req=>{messages=req.messages;};
  assert.equal((await cycle.run()).status,'saved');
  assert.deepEqual(JSON.parse(messages[1].content).已记录的日常事实,[{类别:'event',状态:'截至这条记录仍保留',主体:'千夏',
    环境:'虚拟生活或游戏',依据:'有原话但未确定',日期:new Date(v.time-1000).toISOString().slice(0,10),记忆:text}]);
  assert.match(messages[0].content,/第一人称.*游戏/);
});
test('日记收到当天原话与真实生活活动，不把调度噪声或凭据塞进材料',async t=>{
  const {v,open,arm}=fixture(t),cycle=open();arm(cycle);
  v.events=[{id:'noise',type:'became-due',class:'observed',at:v.time-20,activityId:'mint'},
    {id:'done',type:'owner-completed',class:'owner-reported',source:'owner',at:v.time-10,activityId:'mint'}];
  v.activities=[{id:'mint',title:'傍晚和千夏在阳台给薄荷浇水'}];
  v.transcripts=[{role:'user',at:v.time-3600000,text:'今晚一起给薄荷浇水吧。'},
    {role:'assistant',at:v.time-3500000,text:'好，我去拿小水壶。'},
    {role:'user',at:v.time-3400000,text:'api_key 不该进入日记材料。'}];
  let captured;
  v.onChat=req=>{captured=JSON.parse(req.messages[1].content);};
  assert.equal((await cycle.run()).status,'saved');
  assert.deepEqual(captured.今天的生活安排与变化,[{时间:new Date(v.time-10).toISOString(),记录:'傍晚和千夏在阳台给薄荷浇水',变化:'owner-completed'}]);
  assert.deepEqual(captured.生活事件凭据.map(row=>row.凭据),['done']);
  assert.deepEqual(captured.今天的原话.map(row=>[row.发言者,row.原话]),[['千夏','今晚一起给薄荷浇水吧。'],['千星','好，我去拿小水壶。']]);
});
test('旧日记表结构不匹配时保留原始错误并释放文件',t=>{
  const {path,open}=fixture(t),db=new DatabaseSync(path);
  db.exec('CREATE TABLE qx_private_diary(legacy TEXT)');db.close();
  const prepare=t.mock.method(DatabaseSync.prototype,'prepare');
  assert.throws(open,/no such column: day/);
  const handle=prepare.mock.calls.at(-1).this;
  try{assert.equal(handle.isOpen,false);}finally{if(handle.isOpen)handle.close();}
});
test('旧窗口不能在另一窗口关闭日记后重新覆盖它的授权',async t=>{
  const {v,open,arm}=fixture(t),a=open(),b=open();
  const old=b.view();
  arm(a,{enabled:false});
  assert.throws(()=>arm(b,{revision:old.revision}),/stale-life-options/);
  assert.equal(b.view().enabled,false);assert.equal(v.calls,0);
});
test('自主日记只在启用、有凭据且非静默时执行，每日仅一次并保留重启状态',async t=>{
  const {v,open,arm}=fixture(t);let s=open();
  assert.equal((await s.run()).status,'disabled-or-not-due');
  arm(s);
  assert.equal((await s.run()).status,'no-evidence');
  v.events=[{id:'confirmed-fixture-completion',type:'owner-completed',class:'owner-reported',at:v.time-10,title:'IMPORTANT_EVENT_TITLE'}];
  v.onChat=req=>assert.deepEqual(JSON.parse(req.messages[1].content).生活事件凭据,[{
    类别:'owner-completed',时间:new Date(v.time-10).toISOString(),凭据:'confirmed-fixture-completion',事件归属:'owner-reported',
  }]);
  v.facts=[{source:'主人私人聊天',text:'我平时喜欢合成卡片。',id:'local-chat-id',observedAt:v.time-1000},
    {source:'原始私人聊天',text:'RAW_CHAT',observedAt:v.time-800}];
  v.active=false;
  assert.equal((await s.run({manual:true})).status,'paused');
  v.active=true;
  const [a,b]=await Promise.all([s.run(),s.run({manual:true})]);
  assert.equal(a.status,'saved');assert.deepEqual(a,b);assert.equal(v.calls,1);
  await s.close();s=open();
  assert.equal((await s.run({manual:true})).status,'daily-budget-used');
  assert.equal(s.view().latestDiary.text,'今天的合成回顾。');
  assert.equal(s.view().callsToday,1);assert.equal(v.calls,1);
});
test('模型目标变更须重设；瞬时失败有限自动重试，耗尽后仍可手动重试',async t=>{
  const {v,open,arm}=fixture(t);let s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time-10}];
  v.base='http://127.0.0.1:41112/v1';
  assert.equal((await s.run()).status,'reselect-model');
  assert.equal(v.calls,0);
  arm(s,{recallPaused:true});assert.ok(s.recallPaused());assert.ok(s.shouldCapture());
  v.fail=true;
  const first=await s.run();
  assert.equal(first.status,'uncertain');assert.equal(first.reason,'network_error');
  assert.equal(s.view().diaryFailure.code,'network_error');
  assert.equal(s.view().diaryFailure.retryable,1);
  assert.equal(s.view().diaryCanWrite,true);
  await s.close();s=open();
  assert.equal((await s.run()).status,'uncertain');assert.equal(v.calls,2);
  assert.equal((await s.run()).status,'uncertain');assert.equal(v.calls,3);
  assert.equal((await s.run()).status,'daily-budget-used');assert.equal(v.calls,3);
  assert.equal(s.view().diaryAttempt.status,'uncertain');
  assert.equal(s.view().diaryAttemptsToday,3);
  // 自动恢复有上限；用户主动重试不受自动上限影响，仍必须先经过同一日记存储。
  assert.equal((await s.run({manual:true})).status,'uncertain');assert.equal(v.calls,4);
  assert.equal(s.view().diaryFailure.automatic,0);
  assert.equal((await s.run()).status,'daily-budget-used');assert.equal(v.calls,4);
});

test('已保存的日记不会被次日失败覆盖；重启后瞬时失败可恢复，撤回保留原档',async t=>{
  const {v,open,arm,path}=fixture(t);let s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time-10}];
  assert.equal((await s.run()).status,'saved');
  v.time+=86400000;v.events=[{type:'owner-completed',at:v.time-10}];v.fail=true;
  assert.equal((await s.run()).status,'uncertain');
  assert.equal(s.view().latestDiary?.day,'2026-12-15');
  assert.equal(s.view().diaryAttempt.status,'uncertain');
  assert.deepEqual(s.journal().entries.map(x=>x.day),['2026-12-15']);
  assert.equal(s.journal('2026-12-15').entries.length,0);
  assert.equal(s.lookupDiary('请读 2026-12-15 的日记').text,'今天的合成回顾。');
  const trigger=new DatabaseSync(path);
  try{
    trigger.exec("CREATE TRIGGER cannot_hide BEFORE UPDATE ON qx_private_diary WHEN NEW.state='withdrawn' BEGIN SELECT RAISE(ABORT,'fixture-write-failed'); END");
    assert.throws(()=>s.withdrawDiary('2026-12-15'),/fixture-write-failed/);
    assert.equal(s.journal().entries[0].text,'今天的合成回顾。');
    assert.equal(trigger.prepare('SELECT count(*) AS n FROM qx_withdrawn_diary').get().n,0);
    trigger.exec('DROP TRIGGER cannot_hide');
  }finally{trigger.close();}
  assert.equal(s.withdrawDiary('2026-12-15'),true);
  assert.equal(s.withdrawDiary('2026-12-15'),false);
  assert.equal(s.journal().entries.length,0);
  assert.equal(s.lookupDiary('请读昨天的日记'),null);
  assert.equal(s.lookupDiary('请读 2026-12-15 的日记'),null);
  const db=new DatabaseSync(path);
  try{
    assert.deepEqual({...db.prepare('SELECT state, body FROM qx_private_diary WHERE day=?').get('2026-12-15')},
      {state:'withdrawn',body:null});
    assert.equal(db.prepare('SELECT body FROM qx_withdrawn_diary WHERE day=?').get('2026-12-15').body,'今天的合成回顾。');
    // The previous Windows runtime prepared a four-column insert on startup.
    db.prepare("INSERT INTO qx_private_diary SELECT ?,'attempted',NULL,? FROM qx_private_options WHERE revision=?");
  }finally{db.close();}
  v.fail=false;
  await s.close();s=open();
  assert.equal(s.view().callsToday,1);
  assert.equal((await s.run()).status,'saved');
  assert.equal(v.calls,3);
  assert.equal(s.view().latestDiary.day,'2026-12-16');
  assert.equal(s.journal().entries[0].day,'2026-12-16');
  assert.equal((await s.run()).status,'daily-budget-used');
  assert.equal(v.calls,3);
});
test('生成期间生活暂停或切换模型，迟到正文不落入日记，恢复策略与失败原因准确',async t=>{
  const {v,open,arm}=fixture(t),s=open();
  for(const change of [()=>{v.active=false;},()=>{v.base='http://127.0.0.1:41112/v1';}]){
    arm(s);
    v.events=[{type:'owner-completed',at:v.time}];
    v.onChat=change;
    const first=await s.run();
    assert.equal(first.status,'uncertain');
    assert.equal(s.lookupDiary('今天的日记'),null);
    v.active=true;
    v.onChat=undefined;
    if(v.base.endsWith('41111/v1')){
      assert.equal(first.reason,'interrupted');
      assert.equal(s.view().diaryFailure.retryable,1);
      assert.equal((await s.run()).status,'saved');
    }else{
      assert.equal(first.reason,'configuration_changed');
      assert.equal(s.view().diaryFailure.retryable,0);
      assert.equal((await s.run()).status,'reselect-model');
      assert.equal((await s.run({manual:true})).status,'reselect-model');
      assert.equal(v.calls,3);
    }
    v.time+=86400000;
  }
  assert.equal(v.calls,3);
});
test('未来记忆不能写入今天；回拨到未使用过的旧日也不能再开一次额度',async t=>{
  const {v,open,arm}=fixture(t),s=open();arm(s);
  v.facts=[{source:'主人私人聊天',text:'我平时喜欢合成卡片。',id:'local-chat-id',observedAt:v.time+1000}];
  assert.equal((await s.run()).status,'no-evidence');
  v.time+=2000;
  assert.equal((await s.run()).status,'saved');
  v.time-=86400000;v.events=[{type:'owner-completed',at:v.time}];
  assert.equal((await s.run({manual:true})).status,'daily-budget-used');
  assert.equal(v.calls,1);
});
test('被供应商截断的文字不保存为日记，原因可定位，自动不重发但可手动重写',async t=>{
  const {v,open,arm}=fixture(t),s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time}];
  v.reply={text:'没有写完的合成日记，',finish_reason:'length'};
  const first=await s.run();
  assert.equal(first.status,'uncertain');assert.equal(first.reason,'truncated_reply');
  assert.equal(s.lookupDiary('今天的日记'),null);
  assert.equal((await s.run()).status,'daily-budget-used');
  assert.equal(v.calls,1);
  v.reply={text:'这次写完的合成日记。',finish_reason:'stop'};
  assert.equal((await s.run({manual:true})).status,'saved');
  assert.equal(s.lookupDiary('今天的日记').text,'这次写完的合成日记。');
});
test('日记只使用真实输出预算，不安装思考或正文的字符上限，长正文完整保存',async t=>{
  const {v,open,arm}=fixture(t),s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time}];
  const long='今天慢慢写完了一篇很长的合成回顾。'.repeat(220);
  v.onChat=req=>{
    assert.equal(req.max_tokens,8192);
    assert.equal(req.onChunk,undefined);assert.equal(req.onReasoning,undefined);
    assert.ok(req.signal instanceof AbortSignal);
  };
  v.reply={text:long,finish_reason:'stop',usage:{completion_tokens:3000,completion_tokens_details:{reasoning_tokens:1800}}};
  assert.equal((await s.run()).status,'saved');
  assert.equal(s.lookupDiary('今天的日记').text,long);
  assert.equal(s.view().diaryAttemptsToday,1);
});
test('模型忽略中止时仍能卸载，晚到正文不写库；重启生成新内容而不是落盘旧回复',async t=>{
  const {v,open,arm}=fixture(t),s=open();arm(s);
  const {promise,resolve}=Promise.withResolvers();
  v.reply=promise;
  v.events=[{type:'owner-completed',at:v.time}];
  const pending=s.run(),close=s.close();
  const stopped=await Promise.race([close.then(()=>true),new Promise(ok=>setImmediate(ok,false))]);
  resolve({text:'不应保存的迟到结果。'});
  await close;
  assert.equal((await pending).status,'uncertain');
  assert.equal(stopped,true);
  const next=open();
  assert.equal(next.view().diaryFailure.code,'cancelled');
  assert.equal(next.view().diaryFailure.retryable,1);
  assert.equal(next.lookupDiary('今天的日记'),null);
  v.reply={text:'重启后的新回复。',finish_reason:'stop'};
  assert.equal((await next.run()).status,'saved');
  assert.equal(next.lookupDiary('今天的日记').text,'重启后的新回复。');
  assert.equal(v.calls,2);
});
test('保存日记失败不能被吞为模型错误，重启不重发',async t=>{
  const {v,open,arm,path}=fixture(t),s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time}];
  const db=new DatabaseSync(path);
  try{db.exec("CREATE TRIGGER full BEFORE UPDATE ON qx_private_diary WHEN NEW.state='saved' BEGIN SELECT RAISE(ABORT,'disk-full'); END");}
  finally{db.close();}
  await assert.rejects(s.run(),/disk-full/);
  await s.close();
  const next=open();
  assert.equal(next.view().diaryFailure.code,'storage_failed');
  assert.equal(next.view().diaryFailure.retryable,0);
  assert.equal((await next.run()).status,'daily-budget-used');
  assert.equal(v.calls,1);
});
test('推理耗尽8192 Token 且正文为零时明确诊断，不自动重发，手动重新生成可完整保存',async t=>{
  const {v,open,arm,path}=fixture(t),s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time}];
  v.reply={text:'',finish_reason:'length',usage:{completion_tokens:8192,
    completion_tokens_details:{reasoning_tokens:8192}}};
  let request;
  v.onChat=req=>{request=req;};
  const first=await s.run();
  assert.equal(first.status,'uncertain');assert.equal(first.reason,'output_budget_exhausted');
  assert.equal(request.max_tokens,8192);assert.equal(request.onChunk,undefined);assert.equal(request.onReasoning,undefined);
  assert.equal(s.lookupDiary('今天的日记'),null);
  assert.equal((await s.run()).status,'daily-budget-used');assert.equal(v.calls,1);
  const failure=s.view().diaryFailure;
  assert.equal(failure.code,'output_budget_exhausted');assert.equal(failure.retryable,0);
  assert.equal(failure.max_tokens,8192);assert.equal(failure.model,id);assert.equal(failure.finish_reason,'length');
  assert.equal(failure.completion_tokens,8192);assert.equal(failure.reasoning_tokens,8192);assert.equal(failure.visible_chars,0);
  const answer='这一篇是用户主动重试后写完的合成记录。'.repeat(90);
  v.reply={text:answer,finish_reason:'stop',usage:{completion_tokens:2400,
    completion_tokens_details:{reasoning_tokens:1700}}};
  assert.equal((await s.run({manual:true})).status,'saved');
  assert.equal(s.lookupDiary('今天的日记').text,answer);
  assert.equal(s.view().diaryAttemptsToday,2);
  const db=new DatabaseSync(path);
  try{assert.equal(db.prepare('SELECT count(*) AS n FROM qx_private_diary_failures WHERE day=?').get('2026-12-15').n,1);}
  finally{db.close();}
});
test('宿主超时或限流只触发有限自动恢复，并在下一轮成功保存',async t=>{
  const {v,open,arm}=fixture(t),s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time}];
  let failures=0;
  v.onChat=req=>{
    assert.equal(req.max_tokens,8192);
    if(failures===0){failures++;throw Object.assign(Error('synthetic-timeout'),{status:504});}
    if(failures===1){failures++;throw Object.assign(Error('synthetic-rate-limit'),{status:429});}
  };
  const timeout=await s.run();
  assert.equal(timeout.reason,'timeout');assert.equal(s.view().diaryFailure.status,504);
  const limited=await s.run();
  assert.equal(limited.status,'uncertain');assert.equal(limited.reason,'rate_limited');
  assert.equal(s.view().diaryFailure.status,429);
  assert.equal((await s.run()).status,'saved');assert.equal(v.calls,3);
  assert.equal(s.view().latestDiary.text,'今天的合成回顾。');assert.equal(s.view().diaryAttemptsToday,3);
  assert.equal((await s.run()).status,'daily-budget-used');assert.equal(v.calls,3);
});
test('旧版本留下的 uncertain 不自动重放，但允许用户选择日期后手动补写并保存',async t=>{
  const {v,open,arm,path}=fixture(t),s=open();arm(s);
  v.events=[{type:'owner-completed',at:v.time}];
  const db=new DatabaseSync(path);
  try{db.prepare('INSERT INTO qx_private_diary(day,state,body,attempted_at) VALUES(?,?,?,?)')
    .run('2026-12-15','uncertain',null,v.time-1000);}finally{db.close();}
  assert.equal(s.view().diaryFailure,null, '旧失败没有分类数据，不伪造原因');
  assert.equal((await s.run()).status,'daily-budget-used');assert.equal(v.calls,0);
  const retry=await s.run({manual:true});
  assert.equal(retry.status,'saved');assert.equal(v.calls,1);
  assert.equal(s.lookupDiary('今天的日记').text,'今天的合成回顾。');
});
test('装入私人插件：慢日记不阻塞作息，写入失败有脱敏警告，卸载停止唤醒',async t=>{
  const {deployManagedLife}=await import('../native-runtime/plugin-deploy.mjs');
  const {fileURLToPath,pathToFileURL}=await import('node:url');
  const dir=mkdtempSync(join(tmpdir(),'qx-life-wake-')),controller=new AbortController();
  const warnings=[],effects=[];
  const {promise,resolve}=Promise.withResolvers();
  let calls=0,wakes=0;
  t.after(async()=>{
    controller.abort();resolve();
    for(const close of effects.reverse())await close();
    rmSync(dir,{recursive:true,force:true});
  });
  await (await deployManagedLife(dir,fileURLToPath(new URL('../',import.meta.url)),'private-tick')).commit();
  const {mountPrivate}=await import(pathToFileURL(join(dir,'plugins','qx-life','private-native.ts')));
  const ctx={signal:controller.signal,logger:{warn:message=>warnings.push(message)},
    tools:{registerTransient(){}},memory:{registerMeaning(fn){assert.equal(typeof fn,'function');return ()=>{};}},
    on:()=>{},web:{api:()=>{}},effect:fn=>effects.push(fn()),
    models:{list:()=>[],connection:()=>({id,type:'chat',protocol:'openai-compatible',base_url:'http://127.0.0.1:33991/v1'})},
    llm:{chat:async input=>{assert.equal(input.privateTaskData,true);calls++;await promise;return {text:'本地生成的日记。'};}}};
  t.mock.timers.enable({apis:['setInterval']});
  const events=[{id:'completion-test',at:Date.now(),type:'owner-completed',source:'owner',class:'owner-reported'}];
  const host=mountPrivate(ctx,dir,{state:()=>'available',recentEvents:()=>events,
    snapshot:()=>({state:'available',events})},{onIdleCycle:()=>wakes++});
  const file=join(dir,'qx-memory.sqlite'),db=new DatabaseSync(file);
  try{
    const other=openPrivateCycle(file,{models:ctx.models.list,connection:ctx.models.connection});
    try{other.configure({enabled:true,autoMemory:false,recallPaused:false,modelId:id,revision:0,dailyAt:'00:00'});}
    finally{await other.close();}
    db.exec("CREATE TRIGGER full BEFORE INSERT ON qx_source_links BEGIN SELECT RAISE(ABORT,'PRIVATE_DATA'); END");
    assert.throws(()=>host.registerWorldReceipt('world-1'),/PRIVATE_DATA/u);
    t.mock.timers.tick(60000);
    await new Promise(setImmediate);
    assert.equal(calls,1);
    assert.equal(wakes,1);
    resolve();
    await new Promise(setImmediate);
    assert.equal(db.prepare('SELECT state FROM qx_private_diary').get().state,'saved');
    assert.equal(warnings.length,1);
    assert.doesNotMatch(JSON.stringify(warnings),/PRIVATE_DATA|world-1/);
    controller.abort();
    for(const close of effects.splice(0).reverse())await close();
    t.mock.timers.tick(60000);
    assert.equal(wakes,1);
    assert.equal(calls,1);
  }finally{db.close();}
});
