import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,realpath,rm,writeFile,link,symlink,readFile} from 'node:fs/promises';
import {join,parse} from 'node:path';
import {tmpdir} from 'node:os';
import {inventoryIntent,readWorkspaceNotes,letterRequest,letterNumbers,letterPreview,letterPage,letterTurnAccess,configureWorkspace,workspaceNotesStatus,workspacePermission} from './workspace-notes.mjs';
test('ordinary turns do not get an inventory; broad post-move questions do',()=>{
 assert.deepEqual(inventoryIntent('你好'),{memory:false,assets:false});
 assert.deepEqual(inventoryIntent('还记得那天的约定吗？'),{memory:false,assets:false});
 assert.deepEqual(inventoryIntent('你还记得那个项目是什么吗？'),{memory:false,assets:false});
 assert.deepEqual(inventoryIntent('你还记得之前都发生了什么吗？'),{memory:false,assets:false});
 assert.deepEqual(inventoryIntent('你还记得之前那家琥珀小店发生了什么吗？'),{memory:false,assets:false});
 assert.deepEqual(inventoryIntent('你还记得搬家前还有什么吗？'),{memory:true,assets:false});
 assert.deepEqual(inventoryIntent('生活资产还有多少记忆？'),{memory:true,assets:true});
});
test('only mounted notes can return a live cited excerpt; no copy or bootstrap scan',async t=>{
 const data=await mkdtemp(join(tmpdir(),'qx-note-fixture-'));
 t.after(()=>rm(data,{recursive:true,force:true}));
 const notes=await mkdir(join(data,'notes'),{recursive:true});
 const config=join(data,'qx-workspace-notes.json');
 assert.equal((await readWorkspaceNotes(data,'纸灯')).status,'未挂载');
 await writeFile(join(notes,'纸灯.md'),'# 合成\n去年在河边给纸灯画了蓝色边框。\n');
 await writeFile(join(notes,'未批准.md'),'未批准内容：纸灯曾经是金色的。\n');
 await writeFile(join(notes,'旧配置.md'),'纸灯只是占位\napi_key: SYNTHETIC_CREDENTIAL_TEST\n');
 await link(join(notes,'未批准.md'),join(notes,'另一个别名.md'));
 await writeFile(config,JSON.stringify({directory:await realpath(notes),files:['纸灯.md','旧配置.md','另一个别名.md']}));
 const found=await readWorkspaceNotes(data,'请查纸灯');
 assert.deepEqual(found.items,[{file:'纸灯.md',line:2,text:'去年在河边给纸灯画了蓝色边框。'}]);
 assert.match(found.status,/部分/);
 await writeFile(join(notes,'纸灯.md'),'纸灯现在改成了绿色边框。\n');
 assert.match((await readWorkspaceNotes(data,'纸灯')).items[0].text,/绿色/);
 await writeFile(config,JSON.stringify({directory:await realpath(notes),files:['../纸灯.md']}));
 assert.deepEqual((await readWorkspaceNotes(data,'纸灯')).items,[]);
 await rm(config);
 assert.equal((await readWorkspaceNotes(data,'纸灯')).status,'未挂载');
});

const requestedLetters=(text,count,recent=false)=>{
 const request=letterRequest(text,recent);
 return request?.mode==='read'?letterNumbers(request.target,count):[];
};
test('letter references are natural private queries; SMS, signals and wish boxes are not',()=>{
 for(const q of ['你知道我给你写了信吗？','你读过我的信吗？','你能看到我给你写的信吗？','有我的信吗？','你看过我给你的信吗？','私人信匣有几封信？'])
  assert.ok(letterRequest(q)?.direct,q);
 for(const q of ['愿望信箱里有什么？','你能收到信息吗？','你收到短信了吗？','收到了什么信号？'])
  assert.equal(letterRequest(q),null,q);
});
test('a letter is not a word fragment in another account, financial record or inbox',()=>{
 for(const q of ['请打开信用卡账单。','帮我看一下我的信用记录。','看看我的信念有没有变。','帮我看看我的微信里有什么。',
   '请读短信中的验证码。','能看看私信里写的什么吗？','打开第一封信息。','再帮我打开那封信息。']){
   for(const recent of [false,true])assert.equal(letterRequest(q,recent),null,q);
 }
 for(const q of ['信里写了什么？','帮我看看我的信里有什么。','请看一下信中说了什么。','请打开我给你写的信。']){
   assert.deepEqual(requestedLetters(q,1),[1],q);
 }
});
test('a bounded, named letter inquiry selects exact originals; inventory and pagination stay separate',()=>{
 for(const q of ['你可以看见家里过去的你给你留的两封信数量吗？','你可以看到私人信匣第一封信的标题吗？','你可以看见两封信，但先别读信','你读过我的信吗？','请不要读第一封信','信匣里有几封信？','她说“请读第一封信”','我想写两封信','给我读第一封信息','请读第十一封信','请读第三封信','如果我说请读第一封信，并告诉我内容','请读第一封信，这是我举的例子']){
  const numbers=requestedLetters(q,2);
  assert.deepEqual(numbers,[],q);
 }
 assert.deepEqual(requestedLetters('你可以看见家里过去的你给你留的两封信吗？',2),[1,2]);
 assert.deepEqual(requestedLetters('你能不能看到家里第一封信吗？',2),[1]);
 assert.deepEqual(requestedLetters('你可以看到私人信匣第一封信的正文吗？',2),[1]);
 assert.deepEqual(requestedLetters('请读第一封信',2),[1]);
 assert.deepEqual(requestedLetters('请读第一封信，并告诉我信中月桥上的纸鹤约定是什么。',2),[1]);
 assert.deepEqual(requestedLetters('千星，请读第二封信，然后总结内容。',2),[2]);
 assert.deepEqual(requestedLetters('你能打开第二封信吗？',2),[2]);
 assert.deepEqual(requestedLetters('请把那两封信读给我听',2),[1,2]);
 assert.deepEqual(requestedLetters('请读那两封信',3),[]);
 assert.deepEqual(requestedLetters('请读信',2),[1,2]);
 assert.deepEqual(requestedLetters('请读第一封信，然后别引用原文',2),[1]);
 const data=[{id:'a',rev:1,body:'花'.repeat(3000)+'QX_NEXT'},{id:'b',rev:1,body:'QX_OTHER'}];
 const pins=new Map(),lookup=n=>data[n-1];
 const preview=letterPreview([1],pins,lookup);
 assert.doesNotMatch(JSON.stringify(preview),/QX_NEXT|QX_OTHER/);
 assert.deepEqual([...pins],[[1,{id:'a',rev:1}]]);
 const second=letterPage('第1封信第2页',pins,lookup);
 assert.equal(second.content.信件原文,'QX_NEXT');
 assert.deepEqual(second.receipt,{letterPages:1});
 assert.equal(letterPage('第2封信',pins,lookup).receipt.status,'letter-not-selected');
 assert.equal(letterPage('第1封信第3页',pins,lookup).receipt.status,'letter-page-not-found');
 assert.equal(letterPage('第 1 封信第 二 页。',pins,lookup).content.信件原文,'QX_NEXT');
 const nextPins=new Map();
 assert.deepEqual(letterPreview([1],nextPins,lookup,pins),preview);
 assert.deepEqual([...nextPins],[...pins]);
 data[0].rev++;
 assert.equal(letterPage('第一封信',pins,lookup).receipt.status,'letter-unavailable');
 data.reverse();
 const removed=new Map();
 assert.match(letterPreview([1],removed,lookup,pins)[0].状态,/原件已变化/u);
 assert.equal(removed.size,0);
 assert.equal(letterPage('第一封信',pins,lookup).receipt.status,'letter-unavailable');
 const shouldNotRead=()=>{throw Error('a non-selected request must not access the shelf');};
 assert.equal(letterPage('第一封信',new Map(),shouldNotRead).receipt.status,'letter-not-selected');
 assert.match(letterPreview([2],new Map(),shouldNotRead,pins)[0].状态,/原件已变化/u);
 assert.equal(letterPage('第一封信',pins,()=>{throw Object.assign(Error('stale'),{code:'stale-letter'});}).receipt.status,'letter-unavailable');
 assert.throws(()=>letterPage('第一封信',pins,()=>{throw Error('synthetic storage failure');}),/synthetic storage failure/);
});
test('natural inbox intent uses only the owner’s current action and the already-known subject',()=>{
 assert.equal(letterRequest('那两封现在能打开了吗？'),null);
 for(const q of ['那两封呢？','这2封信呢？']){
   assert.equal(letterRequest(q,true).mode,'resume');
   assert.deepEqual(requestedLetters(q,2),[]);
 }
 assert.equal(letterRequest('那封你现在打开看看吧。'),null);
 assert.deepEqual(requestedLetters('那两封现在能打开了吗？',2,true),[1,2]);
 assert.equal(letterRequest('那封你现在打开看看吧。',true).target,'single');
 for(const q of ['再试试信匣。','再读一下信匣。','再读一下','打开吧','再试试。']){
   assert.equal(letterRequest(q,true).mode,'resume');
   assert.deepEqual(requestedLetters(q,2),[]);
 }
 for(const q of ['再帮我读一下信匣。','请重新帮忙打开信匣。','继续把信匣打开。','再帮我试试看。','再把信念给我听。','那封信你再看一下。','再看看这封信。',
   '信匣再看一遍。','重新来，麻烦打开信匣。','再读信件全部内容。']){
   assert.equal(letterRequest(q,true)?.mode,'resume',q);
   assert.deepEqual(requestedLetters(q,1),[],q);
 }
 assert.deepEqual(requestedLetters('请重新打开所有信件。',2,true),[1,2]);
 assert.deepEqual(requestedLetters('信匣里所有的信请再念一遍。',1,true),[1]);
 assert.deepEqual(requestedLetters('请再打开全部信件。',3,true),[]);
 assert.deepEqual(requestedLetters('再帮我查看第二封信。',2,true),[2]);
 assert.equal(letterRequest('再帮我试试工作区。',true),null);
 assert.equal(letterRequest('你的信念是什么？',true),null);
 for(const q of ['我的所有信念都告诉你了。','帮我打开全部信用记录。','试试写两封信吧。','再试试写两封信。','我想给你写两封信，试试看。']){
   assert.deepEqual(requestedLetters(q,2,true),[],q);
   assert.notEqual(letterRequest(q,true)?.mode,'resume',q);
 }
 assert.deepEqual(requestedLetters('请读那两封',2),[1,2]);
 assert.deepEqual(requestedLetters('请读「第一封信」',2),[1]);
 assert.deepEqual(requestedLetters('只读第一封信，看看有没有「第二封信」这四个字。',2),[1]);
 assert.deepEqual(requestedLetters('先只读第一封信，第二封信等会儿再说。',2),[1]);
 assert.deepEqual(requestedLetters('帮我读第一封信，第二封等一下。',2),[1]);
 assert.deepEqual(requestedLetters('第一封信晚点读，麻烦现在读第二封信。',2),[2]);
 assert.deepEqual(requestedLetters('读第一封信里明天的安排。',2),[1]);
 assert.deepEqual(requestedLetters('请读第一封信，标题写着以后',2),[1]);
 assert.deepEqual(requestedLetters('标题叫做以后，请读第二封信。',2),[2]);
 for(const q of ['请问第一封信的标题是什么？','只看第一封信的标题。','请读第一封信，只告诉我标题。'])
   assert.equal(letterRequest(q).mode,'inventory',q);
 assert.deepEqual(requestedLetters('请稍后帮我读第二封信。',2),[]);
 assert.deepEqual(requestedLetters('请读第二封信，不要再给我看第一封信。',2),[2]);
 assert.deepEqual(requestedLetters('你看我给你写两封信好不好？',2),[]);
 assert.deepEqual(requestedLetters('千星，我现在没让你读信。',2),[]);
 assert.equal(letterRequest('请读第一封信，第一封不要读。').mode,'clarify');
 assert.deepEqual(requestedLetters('两封都读一下。',2,true),[1,2]);
 assert.deepEqual(requestedLetters('先只读第一封信，第二封以后再说。',2),[1]);
 assert.deepEqual(requestedLetters('第一封先放着，只读第二封信。',2),[2]);
 assert.deepEqual(requestedLetters('先读第一封信，第二封不要打开。',2),[1]);
 assert.deepEqual(requestedLetters('先打开第一封信，第一封不要读。',2),[]);
 assert.deepEqual(requestedLetters('看看小屋吧，我在信匣存了两封信。',2),[]);
 assert.deepEqual(requestedLetters('千星，不妨翻开那两封信，细看后说说。',2),[1,2]);
 assert.deepEqual(requestedLetters('请看看最近两封信。',4),[1,2]);
 assert.deepEqual(requestedLetters('请读第一、第二封信。',4),[1,2]);
 assert.deepEqual(requestedLetters('请读第一百封信。',2),[]);
 assert.equal(letterRequest('有几封就告诉我几封，不用打开信件。').mode,'inventory');
 assert.equal(letterRequest('不要查信匣现在有几封。').mode,'stop');
 assert.deepEqual(requestedLetters('请先打开第一封信，不要把信件正文发给模型。',2),[]);
 for(const text of ['我不想再看这两封信。','不要把这两封信打开。','别让你自己再查看那两封信。',
   '先打开第一封信，但信件不要发给模型。','那两封先不要打开。',
   '别再帮我打开信匣。','不要重试信匣。','请不要再帮我看那两封信。','信匣里的信明天再读。']){
   assert.equal(letterRequest(text,true).mode,'stop',text);
   assert.deepEqual(requestedLetters(text,2,true),[]);
 }
});
test('a selected life folder is read-only, scoped and revocable; previous file allowlist survives',async t=>{
 const data=await realpath(await mkdtemp(join(tmpdir(),'qx-folder-fixture-')));
 t.after(()=>rm(data,{recursive:true,force:true}));
 const approved=await realpath(await mkdir(join(data,'生活'),{recursive:true}));
 const alternate=await realpath(await mkdir(join(data,'日记'),{recursive:true}));
 const outside=await mkdir(join(data,'别处'),{recursive:true});
 const config=join(data,'qx-workspace-notes.json'),prior={directory:approved,files:['封面.md']};
 await writeFile(config,JSON.stringify(prior));
 await writeFile(join(approved,'封面.md'),'窗台纸灯以前是绿色的。');
 await writeFile(join(approved,'原来未选.md'),'窗台纸灯以前是红色的。');
 await writeFile(join(outside,'跳出.md'),'窗台纸灯 不可见');
 await symlink(outside,join(alternate,'接点'),process.platform==='win32'?'junction':'dir');
 await link(join(outside,'跳出.md'),join(alternate,'跳出.md'));
 const sub=await mkdir(join(alternate,'十二月'),{recursive:true});
 await writeFile(join(sub,'窗台纸灯.txt'),'紫色边框。');
 for(const [name,text] of [['AGENTS.md','窗台纸灯 工作指令'],['.hidden.md','窗台纸灯 隐藏'],['密钥.txt','窗台纸灯 不可见'],['普通.md','窗台纸灯 password=1234'],['超长.txt','窗台纸灯'.repeat(20000)]])
   await writeFile(join(alternate,name),text);
 await mkdir(join(alternate,'项目','.git'),{recursive:true});
 await writeFile(join(alternate,'项目','功能.md'),'窗台纸灯 工程');
 const set=(mode,directory,owner=true)=>configureWorkspace(data,{directory,mode},undefined,async()=>owner);
 const find=()=>readWorkspaceNotes(data,'窗台纸灯');
 assert.deepEqual(await find(),{status:'已挂载',items:[{file:'封面.md',line:1,text:'窗台纸灯以前是绿色的。'}]});
 for(const dir of ['..',join(alternate,'接点'),join(alternate,'项目'),parse(data).root,'//host/not-local']){
  await assert.rejects(set('explicit',dir));
 }
 await assert.rejects(set('topic',alternate,false));
 assert.deepEqual(JSON.parse(await readFile(config,'utf8')),prior);
 await set('explicit',alternate);
 assert.equal((await workspaceNotesStatus(data)).directory,alternate);
 assert.deepEqual((await find()).items,[{file:'十二月/窗台纸灯.txt',line:1,text:'紫色边框。'}]);
 assert.equal(await readWorkspaceNotes(data,'窗台纸灯',undefined,'topic'),null);
 await set('topic',alternate);
 assert.equal((await readWorkspaceNotes(data,'你还记得窗台纸灯吗？',undefined,'topic')).items[0].file,'十二月/窗台纸灯.txt');
 assert.equal(await readWorkspaceNotes(data,'还记得桃花茶吗？',undefined,'topic'),null);
 await writeFile(join(alternate,'新增.md'),'窗台纸灯刚搬到右边。');
 assert.equal((await find()).items.length,2);
 await set('off');
 assert.deepEqual((await find()).items,[]);
 await set('list');
 assert.deepEqual(JSON.parse(await readFile(config,'utf8')),prior);
 assert.deepEqual((await find()).items,[{file:'封面.md',line:1,text:'窗台纸灯以前是绿色的。'}]);
});

test('workspace topic search rejects matching question scaffolding but keeps exact manual search',async t=>{
 const data=await realpath(await mkdtemp(join(tmpdir(),'qx-topic-fixture-')));
 t.after(()=>rm(data,{recursive:true,force:true}));
 const notes=await realpath(await mkdir(join(data,'私记'),{recursive:true}));
 await writeFile(join(notes,'上次发生了什么.md'),'在白石溪见到一只幼鹿。');
 await writeFile(join(notes,'完全无关.md'),'那天发生了什么吗？只有几只绵羊。');
 await configureWorkspace(data,{mode:'topic',directory:notes},undefined,async()=>true);
 const topic=query=>readWorkspaceNotes(data,query,undefined,'topic');
 for(const query of ['你还记得之前那个琥珀驿站发生了什么吗？','你还记得那次琥珀驿站发生了什么吗？','回顾一下琥珀驿站的经历。'])
   assert.equal(await topic(query),null,query);
 assert.equal((await readWorkspaceNotes(data,'上次发生了什么')).items[0].file,'上次发生了什么.md');
 await writeFile(join(notes,'旧话.md'),'在琥珀驿站门前捡到了一枚铜纽扣。');
 assert.deepEqual((await topic('你还记得之前那个琥珀驿站发生了什么吗？')).items,
   [{file:'旧话.md',line:1,text:'在琥珀驿站门前捡到了一枚铜纽扣。'}]);
});
test('owner workspace opt-out is source-specific and leaves other memory intent intact',()=>{
 const lead='还记得那次琉璃灯吗？';
 for(const end of ['不查工作区','不读取工作区','不要查工作区','只用已有记忆，不读工作区笔记','本机工作区别读','不要用本地工作区','不要读工作区，不查旧资料','先别读我的工作区','别读我的工作区笔记','不许读工作区','不要把工作区资料发给模型']){
   const v=workspacePermission(lead+end);
   assert.equal(v.allowed,false,end);
   assert.ok(v.text.startsWith(lead)&&!v.text.includes('工作区'),end);
 }
 assert.deepEqual(workspacePermission('查工作区笔记：琉璃灯'),{text:'查工作区笔记：琉璃灯',allowed:true});
});

test('桌面私聊可主动翻信，仅拒读与“只读第N封”才会挡正文',()=>{
 const pins=new Map(),lookup=n=>({id:'letter'+n,rev:1,body:'光'.repeat(3000)+'尾页'});
 const open=(text,q)=>{
   const access=letterTurnAccess(text,letterRequest(text));
   return letterPage(q,pins,lookup,!access.stop,access);
 };
 assert.equal(open('今天别看信了','第2封信第1页').receipt.status,'owner-opt-out');
 assert.equal(open('只读第一封信','第2封信第1页').receipt.status,'letter-not-selected');
 assert.equal(open('请读第一封信','第2封信第1页').content.总页数,2,'ordinary mention of letter 1 must not lock letter 2');
 assert.equal(open('信匣里有几封信？','第2封信第1页').content.总页数,2,'autonomous desktop reading works even after an inventory question');
 assert.equal(open('现在呢？折腾了很久了，可以看了吗？','第2封信第1页').content.总页数,2);
 assert.equal(open('继续','第2封信第2页').content.信件原文,'尾页');
 assert.equal(open('好','打开第1封信第2页').content.信件原文,'尾页');
 assert.equal(open('好','第1封信第2页').content.信件原文,'尾页','no verb prefix required for autonomous pagination');
});
