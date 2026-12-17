import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {RELEASE,HOST_PIN} from './native-runtime/host-release.mjs';

test('release manifest is the single current host pin',async()=>{
  assert.match(HOST_PIN,/^[a-f0-9]{40}$/u);
  assert.equal(HOST_PIN,RELEASE.whaleLifeCommit);
  const start=await readFile(new URL('./native-runtime/start.mjs',import.meta.url),'utf8');
  assert.match(start,/import \{ HOST_PIN \} from '\.\/host-release\.mjs'/u);
  assert.ok(!start.includes('const PIN = '));
  for(const name of ['installer/Common.ps1','verify-v13/TrialCommon.ps1']){
    const script=await readFile(new URL('./'+name,import.meta.url),'utf8');
    assert.match(script,/desktop-release\.json/u,name);
    assert.ok(!/\$script:Pin\s*=\s*['"][a-f0-9]{40}['"]/u.test(script),name+' embeds a second pin');
  }
});
