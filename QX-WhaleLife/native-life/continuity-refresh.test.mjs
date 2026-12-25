import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {deployManagedLife} from '../native-runtime/plugin-deploy.mjs';

test('保存海马体自动整理设置后立即刷新已注册的语义工具',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'qx-continuity-refresh-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  await (await deployManagedLife(dir,fileURLToPath(new URL('../',import.meta.url)),'refresh')).commit();
  const {attachContinuityRoutes}=await import(pathToFileURL(join(dir,'plugins','qx-life','continuity-native.ts')));
  let route;
  let refreshes=0;
  const saved=[];
  const env={
    ctx:{web:{api:(path,handler)=>{assert.equal(path,'/plugins/qx-life/continuity');route=handler;}}},
    trusted:async()=> 'private:owner',
    hip:{configure:config=>{saved.push(config);return {enabled:true};}},
  };
  attachContinuityRoutes(env,{readMeaning:()=>[],refreshMeaningTool:()=>{refreshes++;}});
  const body=Buffer.from(JSON.stringify({action:'hipConfig',session:'private:owner',config:{enabled:true}}));
  const req={method:'POST',headers:{'content-type':'application/json',origin:'http://local',host:'local'},
    async *[Symbol.asyncIterator](){yield body;}};
  let status;
  let payload;
  const res={destroyed:false,writableEnded:false,writeHead(code){status=code;},
    end(text){payload=JSON.parse(text);this.writableEnded=true;}};
  await route(req,res,{signal:new AbortController().signal});
  assert.equal(status,200);
  assert.deepEqual(saved,[{enabled:true}]);
  assert.deepEqual(payload,{config:{enabled:true}});
  assert.equal(refreshes,1);
});
