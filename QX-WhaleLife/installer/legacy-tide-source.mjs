import {execFileSync} from 'node:child_process';
import {fingerprintReviewedText} from '../native-runtime/program-integrity.mjs';
import {lstat,open,readFile,realpath,writeFile} from 'node:fs/promises';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';

const manifest=JSON.parse(await readFile(new URL('../native-runtime/qx-life-v01310-tide.json',import.meta.url),'utf8'));
const [commit,source,destination]=process.argv.slice(2);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const fail=()=>{throw Error('旧版潮汐源码不是固定 f1185b9 的已核对附件版；没有应用任何未知程序文件。');};
async function directory(path){
  if(!isAbsolute(path??'')||!same(await realpath(path),resolve(path)))fail();
  const stat=await lstat(path);
  if(!stat.isDirectory()||stat.isSymbolicLink())fail();
  return resolve(path);
}
async function file(path){
  const s=await lstat(path);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>2*1024*1024||
     !same(await realpath(path),path))fail();
  return readFile(path);
}
try{
  if(commit!==manifest.commit||process.argv.length<4||process.argv.length>5)fail();
  const old=await directory(source);
  const git=(args,encoding='utf8')=>execFileSync('git',['--no-optional-locks','-C',old,...args],{encoding,windowsHide:true,stdio:['ignore','pipe','pipe']});
  if(git(['rev-parse','HEAD']).trim()!==commit||!same(join(git(['rev-parse','--show-toplevel']).trim(),'QX-WhaleLife'),old))fail();
  const scope=[
    ...Object.entries(manifest.files).map(([name,hash])=>['native-life/'+name,hash,manifest.localEol[name]]),
    ...Object.entries(manifest.loader).map(([name,hash])=>['native-runtime/'+name,hash]),
  ];
  const added=new Set(['native-life/qq-tide.mjs','native-life/qq-tide-engine.mjs','native-runtime/qx-life-v01310-files.json']);
  const status=new Map(git(['status','--porcelain=v1','-z','--untracked-files=all']).split('\0').filter(Boolean)
    .map(row=>[row.slice(3),row.slice(0,2)]));
  if(status.size!==scope.length)fail();
  const files=[];
  for(const [name,hash,mixed]of scope){
    if(!(added.has(name)?['??','A ']:[' M','M ']).includes(status.get('QX-WhaleLife/'+name)))fail();
    const bytes=await file(join(old,name)),digest=fingerprintReviewedText(bytes);
    if(digest.raw!==hash&&digest.lf!==hash&&digest.raw!==mixed)fail();
    files.push([name,bytes]);
  }
  if(destination){
    const copy=await directory(destination);
    const location=relative(dirname(old),copy);
    if(!location||(!isAbsolute(location)&&location!=='..'&&!location.startsWith('..'+sep)))fail();
    // Only overlay a fresh snapshot of the fixed program. All inputs are checked before replacing any file.
    for(const [name] of files){
      const path=join(copy,name);
      await directory(dirname(path));
      if(added.has(name)){
        if(await lstat(path).catch(error=>{if(error.code!=='ENOENT')throw error;}))fail();
      }else{
        const original=git(['show',commit+':QX-WhaleLife/'+name],null);
        if(!original.equals(await file(path)))fail();
      }
    }
    for(const [name,bytes] of files){
      const path=join(copy,name);
      if(added.has(name))await writeFile(path,bytes,{flag:'wx'});
      else{
        const f=await open(path,'r+');
        try{await f.writeFile(bytes);await f.truncate(bytes.length);}finally{await f.close();}
      }
    }
  }
  console.log(JSON.stringify({variant:'f1185b9-tide',files:files.length}));
}catch{
  console.error('只支持从固定 f1185b9 与已核对附件版的独立源码检出恢复潮汐。请保留已有资料，不会选用其他修改。');
  process.exitCode=1;
}
