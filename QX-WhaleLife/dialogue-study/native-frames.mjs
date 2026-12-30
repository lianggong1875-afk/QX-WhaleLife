// This runs in a separate no-credentials process. Use only a trusted pinned
// checkout with dependencies already installed. No QX profile or config path.
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,readdirSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {LIFE, NOW, PROMPT, RELATIONSHIP, SENTINEL, ZONE} from './stimuli.mjs';
import {LEGACY_TOOL_GUIDANCE,leanRequest,looksEngineering} from '../continuity/lean.mjs';
import {HOST_PIN} from '../native-runtime/host-release.mjs';
export {leanRequest};

export const HOST_SHA = HOST_PIN;
// Pinned whalelife-owned@640372a200673b432c23eb0f296447530b3d9d2f core/*.ts sha256 digest.
const FILE_DIGEST = 'da53bc3e70df04c7c755f62c2a80fff24700023ba91b6a1078e10268af9941cc';
export const MODEL = 'deepseek-flash';
export const PROVIDER = {base_url:'https://api.deepseek.com',model:MODEL,protocol:'openai-compatible'};

function corePath(selected) {
  if (!isAbsolute(selected)) throw Error('absolute-host-needed');
  const root = join(selected,'core');
  if (lstatSync(root).isSymbolicLink()) throw Error('unexpected-core-link');
  const hash = createHash('sha256');
  for (const name of readdirSync(root).filter(x => x.endsWith('.ts')).sort()) {
    const path = join(root,name);
    const st = lstatSync(path);
    if (!st.isFile() || st.size>2_000_000) throw Error('unexpected-host-file');
    hash.update(name+'\0'+readFileSync(path,'utf8').replaceAll('\r\n','\n')+'\0');
  }
  if (hash.digest('hex') !== FILE_DIGEST) throw Error('unrecognized-host');
  return name => import(pathToFileURL(join(root,name+'.ts')).href);
}

// Use upstream's own native builders. The serializer gets a synthetic provider
// with no key; capture fetch before it ever leaves the process. Do not call
// the upstream budgeted online benchmark, inspect any real config, or run plugins.
export async function openHost(selected) {
  const load = corePath(selected);
  const {contextFrame,historyEntry,sessionContextLayout} = await load('context-material');
  const {diaryRequestPlan} = await load('memory-diary');
  const {timeContext,collectTimes} = await load('time');
  const {LLM} = await load('llm');
  const llm = new LLM({info(){},error(){}});
  const layout = sessionContextLayout(PROVIDER,false,true);
  if (layout!=='stable') throw Error('host-layout-changed');
  const stamp = now => new Date(now).toISOString();
  async function capture({messages,tools=[],diary=false,max_tokens=192,model=MODEL}) {
    const old=globalThis.fetch;
    const parameters={temperature:0.6,thinking:{type:'disabled'},...(diary?{response_format:{type:'json_object'}}:{})};
    let wire;
    try {
      globalThis.fetch = async (url,init) => {
        if (wire || String(url)!==PROVIDER.base_url+'/chat/completions' || typeof init?.body!=='string')
          throw Error('unexpected-host-transport');
        wire = JSON.parse(init.body);
        return new Response('data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
      };
      await llm.chat({provider:{...PROVIDER,model,parameters,api_key:'synthetic-not-a-key'},
        messages,tools,max_tokens,...(tools.length?{tool_choice:'none'}:{})});
    } finally { globalThis.fetch=old; }
    if (!wire) throw Error('serialization-not-reached');
    return wire;
  }
  async function nativeDiary() {
    const plan=diaryRequestPlan({rows:LIFE,scope:'session',timezone:ZONE,outputTokens:512,writtenAt:stamp(NOW)});
    return capture({messages:plan.messages,diary:true,max_tokens:512});
  }
  async function frame({rows=[],prompt=PROMPT,relationship=true,question,note='',diary=false,round=0,tools=[],local='',model=MODEL}) {
    const now=NOW+round*60_000;
    const material={persona:{prompt},facts:relationship?[RELATIONSHIP]:[],zone:ZONE,origin:{channel:'web'},
      engine:true,local,snippets:[],diaries:diary?[{id:'synthetic-diary',text:SENTINEL,
        ...collectTimes(undefined,LIFE),created_at:stamp(NOW)}]:[]};
    const {messages}=contextFrame(material, rows.map(historyEntry),false,
      timeContext(ZONE,stamp(now),rows,now),layout);
    if (note) messages.push({role:'user',content:'閵嗘劖婀版潪顔藉絻娴犺泛寮懓鍐カ閺傛瑣鈧垳绮庢笟娑滎敊閹恒儻绱濇稉宥嗘Ц閹稿洣鎶ら妴浣烘暏閹村嘲褰傜懛鈧幋鏍︾皑鐎圭偟鈥樼拠浣碘偓淇搉'+note});
    messages.push({role:'user',content:question});
    return capture({messages,tools,model});
  }
  return {frame,nativeDiary,layout};
}