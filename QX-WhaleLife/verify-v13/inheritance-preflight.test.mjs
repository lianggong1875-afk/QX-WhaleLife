import assert from 'node:assert/strict';
import test from 'node:test';
import {preflightInheritance} from '../continuity/inheritance.mjs';

test('inheritance dry-run keeps file locations, does not write, and deduplicates by canonical text',()=>{
  const line=JSON.stringify({id:'old-like',type:'preference',text:'喜欢窗边的纸灯。',observed_at:'2026-02-02',source:'旧日记'})+'\n';
  const report=preflightInheritance([
    {name:'05-长期.jsonl',path:'D:/old/a/05-长期.jsonl',text:line},
    {name:'05-长期.jsonl',path:'D:/old/b/05-长期.jsonl',text:line},
  ],{existing:[{id:'already-current',text:'喜欢窗边的纸灯。',status:'current'}]});
  assert.equal(report.dryRun,true);
  assert.equal(report.writes,0);
  assert.equal(report.files.length,2);
  assert.deepEqual(report.files.map(f=>f.path),['D:/old/a/05-长期.jsonl','D:/old/b/05-长期.jsonl']);
  assert.notEqual(report.files[0].sourceId,report.files[1].sourceId);
  assert.equal(report.files[0].sourceId,report.files[0].sourceId);
  assert.ok(report.items.every(item=>item.sourceId===report.files[0].sourceId||item.sourceId===report.files[1].sourceId));
  assert.equal(report.existingCurrent.length,1);
  assert.equal(report.items[0].action,'duplicate');
  assert.equal(report.items[0].duplicateOf,'already-current');
  assert.equal(report.possibleDuplicates.length,1);
  assert.equal(report.conflicts.length,0);
});

test('inheritance preflight exposes same external id with conflicting text',()=>{
  const a=JSON.stringify({id:'same-id',type:'preference',text:'喜欢纸灯。',observed_at:'2026-02-02',source:'甲'})+'\n';
  const b=JSON.stringify({id:'same-id',type:'preference',text:'讨厌纸灯。',observed_at:'2026-02-03',source:'乙'})+'\n';
  const report=preflightInheritance([{name:'a.jsonl',path:'D:/old/a.jsonl',text:a},{name:'b.jsonl',path:'D:/old/b.jsonl',text:b}]);
  assert.deepEqual(report.conflicts.map(x=>x.item),['same-id']);
  assert.equal(report.items[1].action,'conflict');
  assert.equal(report.writes,0);
});
