/** 核对受管插件目录完整性并执行原子替换或只读预检；绝不扫描未受管子树或覆盖用户本地修改，依赖 program-integrity.mjs。 */
import {lstat,mkdir,readdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fingerprintProgramFile,managedProgramFiles,sameProgramTree} from './program-integrity.mjs';

const exists=async path=>!!await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
function scanner(manifest) {
  const files = new Set(Object.keys(manifest));
  const reviewedText = new Set([...files].filter(path => !path.endsWith('.png')));
  const directories = new Set();
  for (const name of files) {
    let parent = name;
    while (parent.includes('/')) {
      parent = parent.slice(0, parent.lastIndexOf('/'));
      directories.add(parent);
    }
  }
  return async function tree(dir,prefix=''){
    const d=await lstat(dir);
    if(!d.isDirectory()||d.isSymbolicLink())throw Error('插件目录不是普通目录');
    const out=Object.create(null);
    const entries=(await readdir(dir)).sort();
    if(prefix&&!entries.length)out[prefix]=null; // An unknown empty directory must also prevent deletion.
    for(const ent of entries){
      if(!/^[A-Za-z0-9_.-]{1,100}$/u.test(ent)||ent==='.'||ent==='..')throw Error('插件目录含未知文件名');
      const p=join(dir,ent),key=prefix+ent, file=await lstat(p);
      if(file.isDirectory()&&!file.isSymbolicLink()){
        if(directories.has(key))Object.assign(out,await tree(p,key+'/'));
        else out[key+'/']=null; // Never scan contents of unmanaged subtrees.
      }
      else if(file.isFile()&&!file.isSymbolicLink()&&file.nlink===1&&file.size<=2*1024*1024)
        out[key]=files.has(key)?fingerprintProgramFile(key,await readFile(p),reviewedText):null;
      else throw Error('插件目录含链接或不支持的文件');
    }
    return out;
  };
}
export async function deployManagedLife(host,project,instance,{preview=false, previous=async()=>null}={}){
  if(typeof instance!=='string'||! /^[A-Za-z0-9_-]{1,128}$/u.test(instance))throw Error('无效插件升级标识');
  const plugins=join(host,'plugins'),target=join(plugins,'qx-life'),prev=join(host,'.qx-life-v05-restore');
  const stage=join(host,'.qx-life-v06-'+instance);
  if(!preview)await mkdir(plugins,{recursive:true,mode:0o700});
  for(const dir of [host,plugins]){
    const item=(await exists(dir))?await lstat(dir):null;
    if(item&&(!item.isDirectory()||item.isSymbolicLink()))throw Error('插件根不是普通目录');
  }
  const contents=new Map(),expected=Object.create(null);
  for(const relative of managedProgramFiles){
    const path=join(project,relative.includes('/')?relative:join('native-life',relative));
    const parent=await lstat(dirname(path)),file=await lstat(path);
    if(!parent.isDirectory()||parent.isSymbolicLink()||!file.isFile()||file.isSymbolicLink()||
      file.nlink!==1||file.size>2*1024*1024)throw Error('候选插件含链接或不支持的文件');
    const src=await readFile(path);
    contents.set(relative,src);expected[relative]=fingerprintProgramFile(relative,src);
  }
  const currentTree = scanner(expected);
  const transaction=backup=>{
    // A local edit can occur while the candidate is booting. Recheck both
    // exact trees immediately before removing either side of the swap.
    async function verify(){
      if(!sameProgramTree(await currentTree(target),expected))throw Error('候选内容已变化；保留不覆盖');
      if(backup&&!sameProgramTree(await scanner(backup)(prev),backup))throw Error('回退目录内容已变化；保留不覆盖');
    }
    return {
      async commit(){
        if(!backup)return;
        await verify();
        await rm(prev,{recursive:true});
      },
      async rollback(){
        await verify();
        await rm(target,{recursive:true});
        if(backup)await rename(prev,target);
      },
    };
  };
  const hasBackup = await exists(prev);
  const hasCurrent = await exists(target);
  const installed = hasCurrent && sameProgramTree(await currentTree(target), expected);
  let prior;
  let current;
  if (hasBackup || (hasCurrent && !installed)) {
    const release = await previous();
    if (!release) throw Error('当前生活插件没有对应的上次成功版本；保留不覆盖');
    const previousTree = scanner(release);
    if (hasBackup) {
      prior = await previousTree(prev);
      if (!sameProgramTree(prior, release)) throw Error('发现无法验证的插件回退目录');
    }
    if (hasCurrent && !installed) {
      if (hasBackup) throw Error('插件升级中断且候选内容无法验证');
      current = await previousTree(target);
      if (!sameProgramTree(current, release)) throw Error('当前生活插件不是上次成功版本；保留不覆盖');
    }
  }
  if (preview) {
    const status = prior ? 'managed-interruption' :
      installed ? 'already-current' : current ? 'recognized-baseline' : 'not-installed';
    return { ok: true, status };
  }
  if(installed)return prior?transaction(prior):null;
  // A crash between the two renames left only the verified prior program.
  if(prior){await rename(prev,target);current=prior;}
  await mkdir(stage,{mode:0o700});
  try{
    for(const [relative,src] of contents){
      await mkdir(dirname(join(stage,relative)),{recursive:true,mode:0o700});
      await writeFile(join(stage,relative),src,{flag:'wx',mode:0o600});
    }
    if(current)await rename(target,prev);
    try{await rename(stage,target);}
    catch(e){if(current&&!await exists(target))await rename(prev,target);throw e;}
    return transaction(current);
  }finally{await rm(stage,{recursive:true,force:true});}
}
