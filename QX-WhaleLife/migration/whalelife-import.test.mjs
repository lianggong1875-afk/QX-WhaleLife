import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openMemory} from './index.mjs';
import {readWhaleLifeSelection,whaleLifeLocalFactFile} from './whalelife-import.mjs';
import {HOST_PIN as pin} from '../native-runtime/host-release.mjs';

const id='web_'+'2'.repeat(32);
const stamp='2026-09-14T17:12:00.000Z';
const targetText='私人原生事实：玻璃花灯收藏于渡口';
const legitimate={text:targetText,revision:'ae34903e-4e21-4c3f-ba46-c18f7e5fb07d',updated_by:'user',updated_at:stamp};
const isolated=(t,close=()=>{})=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'qx-native-selected-'));
  t.after(()=>{try{close();}finally{rmSync(root,{recursive:true,force:true});}});
  return root;
};

test('an explicit native fact becomes one reversible candidate, keeping upstream revision and original locator',t=>{
  let qx,other;
  const root=isolated(t,()=>{other?.close();qx?.close();});
  qx=openMemory(root,'owner-fixture');
  other=openMemory(root,'other-owner');
  const stable=qx.write({id:'existing',kind:'history',status:'current',text:'先前已确认的本机历史'});
  const files=[whaleLifeLocalFactFile(id,legitimate)];
  const plan=qx.preview(files);
  assert.equal(plan.total,1);
  assert.equal(plan.counts.candidate,1);
  const item=plan.items[0];
  assert.match(item.source,/knowledge\/state\.json#\/facts\/text/u);
  assert.equal(item.text,targetText);
  assert.equal(item.evidence,'whalelife-facts:user:'+legitimate.revision);
  assert.equal(item.originalObservedAt,stamp);
  assert.equal(whaleLifeLocalFactFile(id,{text:''}),null);
  assert.throws(()=>whaleLifeLocalFactFile('qq-group-fixture',legitimate),/私人会话/u);
  const edited=[whaleLifeLocalFactFile(id,{...legitimate,text:targetText+'，后来补充'})];
  assert.throws(()=>qx.import(edited,plan.digest),/重新预览/u);
  const accepted=qx.import(files,plan.digest);
  assert.equal(accepted.inserted,1);
  assert.equal(qx.import(files,plan.digest).replayed,true);
  assert.equal(qx.search('玻璃花灯')[0].status,'candidate');
  assert.deepEqual(qx.records().map(r=>r.id),[stable.id]);
  assert.equal(other.status().total,0);
  assert.equal(qx.recall('玻璃花灯').length,0);
  qx.review(item.id,true);
  assert.deepEqual(qx.recall('玻璃花灯').map(r=>r.id),[item.id]);
  assert.equal(qx.withdraw(accepted.batchId).withdrawn,true);
  assert.equal(qx.recall('玻璃花灯').length,0);
  assert.equal(qx.import(files,plan.digest).withdrawn,true);
  assert.deepEqual(qx.records().map(r=>r.id),[stable.id]);
});

test('selection does not discover global or other channels; revoked checkpoints cannot fall back',async()=>{
  const observed=[];
  const memory={
    serial:fn=>fn(),
    sessionMeta:session=>{observed.push('meta:'+session);return {};},
    readFacts:()=>assert.fail('global facts MUST NOT be read'),
    sessionDir:session=>join('memory','sessions',session),
    summaryPath:key=>{observed.push('owned-path:'+key);return join('memory','summaries',key+'.md');},
  };
  const engine={
    localFacts:session=>{observed.push('facts:'+session);return legitimate;},
    summaryState:(session,key)=>{
      observed.push('summary:'+session+':'+key);
      return {
        foreign:{text:'MUST_NOT_INCLUDE',origins:[{channel:'qq'}]},
        revoked:{input_revision:'a'.repeat(64)},
        blank:{text:''},
        local:{text:'近处私人摘要',origins:[{channel:'web'}]}
      }[key]??{};
    }
  };
  const take=(choice={})=>readWhaleLifeSelection({memory,engine,session:id,...choice});
  await assert.rejects(take({session:'qq-group-fixture',localFacts:true}),/私人会话/u);
  await assert.rejects(take({summaryIds:['../global']}),/明确选择/u);
  assert.deepEqual(observed,[]);
  const result=await take({localFacts:true,summaryIds:['not-owned','foreign','revoked','blank','local']});
  const text=result.files.map(x=>JSON.parse(x.text).text);
  assert.deepEqual(text,[targetText,'近处私人摘要']);
  assert.deepEqual(result.skipped,[
    {source:'blank',reason:'empty-or-not-owned'},{source:'foreign',reason:'non-private-origin'},
    {source:'not-owned',reason:'empty-or-not-owned'},{source:'revoked',reason:'empty-or-not-owned'},
  ]);
  assert.deepEqual(observed.filter(x=>x.startsWith('owned-path:')),['owned-path:not-owned']);
  memory.sessionMeta=()=>({channel_bindings:{foreign:{channel:'qq',account:'synthetic'}}});
  await assert.rejects(take({localFacts:true}),/本机私人来源/u);
});

const upstream=process.env.WHALELIFE_ROOT??process.env.QX_PINNED_WHALELIFE;
test('fixed WhaleLife stores: select private facts and scoped summaries, without touching original bytes or global facts',{skip:!upstream},async t=>{
  const base=resolve(upstream);
  assert.equal(execFileSync('git',['--no-optional-locks','-C',base,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),pin);
  const {Memory}=await import(pathToFileURL(join(base,'core','memory.ts')));
  const {MemoryEngine}=await import(pathToFileURL(join(base,'core','memory-engine.ts')));
  const root=isolated(t),native=join(root,'upstream-memory');
  const store=new Memory(native,{info(){},warn(){}});
  await store.init();
  const primary=await store.currentSession({create:true}),another=await store.currentSession({create:true});
  assert.notEqual(primary,another);
  const engine=new MemoryEngine(store);
  const facts=await engine.saveLocalFacts(primary,targetText);
  await engine.saveLocalFacts(another,'别的本机会话中的合成事实，不能带入');
  await store.writeFacts(['GLOBAL_FACT_FIXTURE 不得读入千星']);
  await engine.summaryState(primary,'checkpoint',{covered:1,text:'同一私聊的合成摘要',origins:[{channel:'web'}],updated_at:stamp});
  await engine.summaryState(primary,'foreign-provenance',{covered:1,text:'外部来源合成摘要',origins:[{channel:'qq'}]});
  await store.writeSummary('legacy-local','旧版同会话合成 Markdown',primary);
  await store.writeSummary('legacy-other','别的会话合成摘要',another);
  await store.writeSummary('legacy-global','全局合成摘要');
  await engine.summaryState(primary,'empty-shadow',{covered:0,text:''});
  await store.writeSummary('empty-shadow','不使用已失效原生摘要的旧 Markdown',primary);
  const ownedPath=await store.summaryPath('legacy-local');
  const checked=[join(native,'facts.md'),ownedPath,join(store.sessionDir(primary),'knowledge','state.json')];
  const before=await Promise.all(checked.map(p=>readFile(p)));
  const result=await readWhaleLifeSelection({memory:store,engine,session:primary,localFacts:true,
    summaryIds:['legacy-local','legacy-other','legacy-global','foreign-provenance','empty-shadow','checkpoint']});
  assert.deepEqual(result.files.map(x=>JSON.parse(x.text).text),[targetText,'同一私聊的合成摘要','旧版同会话合成 Markdown']);
  assert.deepEqual(JSON.parse(result.files[0].text).evidence,'whalelife-facts:user:'+facts.revision);
  assert.deepEqual(result.skipped.map(x=>x.source),['empty-shadow','foreign-provenance','legacy-global','legacy-other']);
  const qx=openMemory(join(root,'qx-ledger'),'trusted-fixture');
  try{
    const inspected=qx.preview(result.files);
    assert.equal(inspected.counts.candidate,3);
    assert.equal(qx.import(result.files,inspected.digest).inserted,3);
    assert.equal(qx.records().length,0);
    assert.equal(qx.search('GLOBAL_FACT_FIXTURE').length,0);
    qx.withdraw(inspected.batchId);
    assert.equal(qx.status().total,0);
  }finally{qx.close();}
  assert.deepEqual(await Promise.all(checked.map(p=>readFile(p))),before);
});
