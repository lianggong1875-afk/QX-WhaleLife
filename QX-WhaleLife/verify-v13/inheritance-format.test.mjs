import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyInheritance} from '../native-life/inheritance-format.mjs';

const names=['我是谁','我和千夏','我的来路与时间线','我拥有的东西','我希望长期记得的事情','曾经的我与已经变化的事情','我平时是怎么和千夏说话的','当我更换模型以后','醒来时先看看这个','我搬家以后想继续做的事','人格继承交接清单'];
test('eleven-file inheritance proposal is classified without flattening all into resident prompt',()=>{
  const files=names.map((name,i)=>({name:`${String(i+1).padStart(2,'0')}-${name}.md`,text:name==='我希望长期记得的事情'?'{"kind":"preference","text":"合成偏好"}\n':`合成 ${name}`}));
  const result=classifyInheritance(files);
  assert.equal(result.items.length,11);assert.deepEqual(result.missing,[]);assert.deepEqual(result.warnings,[]);
  const byRole=Object.fromEntries(result.items.map(x=>[x.role,x]));
  assert.equal(byRole.identity.load,'resident');assert.equal(byRole.relationship.load,'resident');
  assert.equal(byRole['long-term-facts'].importer,'memory-preview');
  assert.equal(byRole['voice-samples'].importer,'never-facts-or-instructions');
  assert.equal(byRole.wishes.importer,'not-plans-or-commitments');
  assert.equal(byRole.handoff.load,'once');assert.equal(byRole.handoff.importer,'migration-only');
  assert.equal(result.items.filter(x=>x.load==='resident').length,3);
  assert.equal(result.automaticImport,false);
});
test('bad JSONL and unknown or missing material stay visible as intake warnings',()=>{
  const result=classifyInheritance([{name:'05-我希望长期记得的事情.jsonl',text:'{"kind":"identity"}\nnot-json\n'},{name:'新附件.txt',text:'unclassified'}]);
  assert.equal(result.items.some(x=>x.role==='long-term-facts'),false);
  assert.ok(result.warnings.some(x=>x.issue==='invalid-jsonl-lines'&&x.lines[0]===2));
  assert.ok(result.warnings.some(x=>x.issue==='unclassified'));
  assert.equal(result.missing.length,11);
  assert.equal(result.automaticImport,false);
});
