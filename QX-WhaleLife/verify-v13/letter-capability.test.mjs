import test from 'node:test';
import assert from 'node:assert/strict';
import {letterRequest,letterNumbers} from '../migration/workspace-notes.mjs';

test('letter ability questions reserve prose until an explicit reading turn',()=>{
  for(const query of ['你能不能读取自己给自己留的信件','能读信吗','你还能读那两封信吗','可不可以查阅旧信？','还能读到那两封信吗']){
    const request=letterRequest(query);
    assert.equal(request?.mode,'inventory',query);
  }
  for(const query of ['请读第一封信','读一下给未来的我','能读第一封信吗','那就看看吧']){
    const request=letterRequest(query,query==='那就看看吧');
    assert.equal(request?.mode,query==='那就看看吧'?'resume':'read',query);
  }
  assert.equal(letterRequest('先别打开，我只是问有没有')?.mode,'inventory');
  assert.equal(letterRequest('不要读第一封信')?.mode,'stop');
  assert.equal(letterRequest('我想写一封新的'),null);
  assert.equal(letterRequest('我说的是别人的信'),null);
});

test('another letter is a relative reference, not an invented ordinal',()=>{
  for(const query of ['另一封','还有另一封呢','另外那封信呢','剩下的那封呢'])
    assert.deepEqual(letterRequest(query,true),{mode:'read',direct:false,target:'other'});
  assert.equal(letterRequest('另一封',false),null);
  assert.equal(letterNumbers('pair',2).length,2);
});
