import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installTrialBinding} from './trial-gate.mjs';
import {createTrialTransport} from './trial-transport.mjs';
test('only the bound local fixture sees model request data; default-deny, one request and no credential forwarding',async t=>{
 const root=mkdtempSync(join(tmpdir(),'qx-move-transport-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const data=join(root,'qx-move-native-transport'),target=join(root,'qx-move-trial-transport');
 mkdirSync(data);mkdirSync(target);writeFileSync(join(data,'native-runtime.format'),'test');
 writeFileSync(join(data,'native-runtime.lock'),JSON.stringify({pid:5,instance:'3'.repeat(32)}));
 const endpoint='http://127.0.0.1:33089/v1';
 installTrialBinding(data,{ownerId:'owner',sessionId:'session',seal:'1'.repeat(48),batches:['move-first-fixture'],endpoint});
 const seen=[];
 const agent={};
 const bridge=createTrialTransport({data,agent,fetcher:async(url,init)=>{
   seen.push({url,init});return {ok:true};
 }});
 const post={method:'POST',body:'fixture',headers:{Authorization:'never-transport',Cookie:'never-transport'}};
 assert.throws(()=>bridge.fetch(endpoint+'/chat/completions',post),/未授权/);
 assert.throws(()=>bridge.fetch('http://127.0.0.1:33088/v1/models'),/未授权/);
 assert.throws(()=>bridge.fetch(endpoint+'/models',{dispatcher:{}}),/未授权/);
 assert.throws(()=>bridge.fetch(endpoint+'/models?q=1'),/未授权/);
 assert.throws(()=>bridge.fetch(endpoint+'/embeddings',post),/未授权/);
 await bridge.fetch(endpoint+'/models');
 await bridge.run(async()=>{
   await bridge.fetch(endpoint+'/chat/completions',post);
   assert.throws(()=>bridge.fetch(endpoint+'/chat/completions',post),/未授权/);
 });
 assert.equal(seen.length,2);
 assert.equal(seen[1].init.dispatcher,agent);
 assert.equal(seen[1].init.headers.has('authorization'),false);
 assert.equal(seen[1].init.headers.has('cookie'),false);
 assert.equal(seen[1].init.redirect,'error');
});
