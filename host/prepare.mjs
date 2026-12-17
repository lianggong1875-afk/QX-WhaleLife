// Prepare the reviewed host from public upstream source. No credentials or data root.
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

const {whaleLifeCommit,whaleLifeBase,whaleLifeTree}=JSON.parse(
  readFileSync(new URL('../QX-WhaleLife/desktop-release.json',import.meta.url),'utf8'));
const [destination]=process.argv.slice(2);
if(!destination || !isAbsolute(destination) || process.argv.length!==3)
  throw Error('Usage: node host/prepare.mjs <new absolute host directory>');
mkdirSync(destination); // Refuse to touch an existing host.
const git=(...args)=>execFileSync('git',['-C',destination,...args],{
  encoding:'utf8',stdio:['ignore','pipe','inherit'],
  env:{...process.env,GIT_AUTHOR_NAME:'QX-WhaleLife',GIT_AUTHOR_EMAIL:'host@qx.invalid',
    GIT_COMMITTER_NAME:'QX-WhaleLife',GIT_COMMITTER_EMAIL:'host@qx.invalid',
    GIT_AUTHOR_DATE:'2026-12-17T18:00:00Z',GIT_COMMITTER_DATE:'2026-12-17T18:00:00Z'},
}).trim();

git('init','--quiet');
git('config','--local','core.autocrlf','false');
git('fetch','--no-tags','https://github.com/iinukami/whalelife.git',whaleLifeBase);
if(git('rev-parse','FETCH_HEAD')!==whaleLifeBase)throw Error('Unexpected upstream base');
git('switch','--detach',whaleLifeBase);
git('apply','--index','--binary',fileURLToPath(new URL('./whalelife.patch',import.meta.url)));
const tree=git('write-tree');
if(tree!==whaleLifeTree)throw Error('Host source patch does not match the reviewed tree');
const commit=git('-c','commit.gpgsign=false','commit-tree',tree,'-p',whaleLifeBase,'-m','Assemble the QX-owned WhaleLife host');
if(commit!==whaleLifeCommit)throw Error('Unexpected host pin');
git('switch','--detach',commit);
console.log(commit);
