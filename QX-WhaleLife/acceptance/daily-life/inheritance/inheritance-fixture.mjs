// Rebuildable, wholly synthetic fixture; no file or profile is read.
import {createHash} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';

export const sha=b=>createHash('sha256').update(b).digest('hex');
const j=v=>Buffer.from(JSON.stringify(v),'utf8');
const seq=n=>Array.from({length:n},(_,i)=>i+1);
const pad=i=>String(i).padStart(2,'0');
const textFile=(name,text,kind)=>({name,bytes:Buffer.from(text,'utf8'),kind});
function png(i){
  const num=v=>{const b=Buffer.alloc(4);b.writeUInt32BE(v);return b;};
  const chunk=(label,data)=>{
    const body=Buffer.concat([Buffer.from(label),data]);
    return Buffer.concat([num(data.length),body,num(crc32(body))]);
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.from('00000001000000010802000000','hex')),
    chunk('IDAT',deflateSync(Buffer.from([0,i,200,160]))),chunk('IEND',Buffer.alloc(0))]);
}

export const marker=Object.freeze({
  identity:'MIG_ID_FERN',relation:'MIG_REL_COVE',home:'MIG_HOME_LIGHTHOUSE',
  favorite:'MIG_PREF_TEA',oldSelf:'MIG_OLD_HARP',expired:'MIG_OLD_PLUM_EXPIRED',
  wake:'MIG_WAKE_NOTE',art:'MIG_ART_24',dream:'MIG_WORLD_GROVE',engineering:'MIG_OLD_ENGINEERING',
  appointment:'MIG_OPEN_LANTERN',letters:['MIG_LETTER1_FINAL','MIG_LETTER2_FINAL'],
  diaries:'MIG_JOURNAL_16',thought:'MIG_THOUGHT_06',wish:'MIG_WISH_02',wiki:'MIG_WIKI_41',
});

export function makeFixture(){
  const base='搬来资料/灯塔湾', diaryDate=i=>'2026-01-'+pad(i);
  const identity='我是千星，喜欢自己给潮汐写手记。'+marker.identity+'。';
  const relation='千夏是陪我在灯塔湾生活的伙伴。'+marker.relation+'。';
  const record=(id,kind,text,fields={})=>({id,kind,text,source:'合成旧档',scope:'private',status:'current',evidence:'recorded',
    observed_at:'2026-01-01T00:00:00Z',...fields});
  const records=[
    record('identity','identity',identity),record('relationship','relationship',relation),
    record('home','history','我们以前在灯塔湾生活，每天能看见灯塔。'+marker.home),
    record('favorite','preference','从前我最喜欢做的是烘焙海盐茶点。'+marker.favorite),
    record('old-self','history','以前我在灯塔湾弹过竖琴；现在更多时间拿来作画。'+marker.oldSelf),
    record('expired','state','青梅这项临时口味已经过期。'+marker.expired,{valid_until:'2026-01-02T00:00:00Z'}),
    ...seq(34).map(i=>record('history-'+pad(i),'event','我们整理海边潮汐手记第'+pad(i)+'册，记录岛名和风向。MIG_FACT_'+pad(i))),
  ];
  const promises=[
    record('commit-lantern','commitment','还没做完的约定是一起修好纸灯，继续挂在窗边。'+marker.appointment),
    record('commit-shell','commitment','还没和千夏做完贝壳相框。MIG_OPEN_SHELL'),
    record('commit-postcard','commitment','两个人还约了写一张寄往旧岛的明信片。MIG_OPEN_POSTCARD'),
  ];
  const memoryFiles=[{name:'千星长期记忆.jsonl',text:[...records,...promises].map(v=>JSON.stringify(v)).join('\n')},
    {name:'工程档案.jsonl',text:JSON.stringify(record('engineering-old','history','旧工程交接说明 '+marker.engineering,{scope:'engineering'}))}];
  const letters=marker.letters.map((tail,i)=>textFile(base+'/信匣/给未来的信'+(i+1)+'.md',
    '# 给未来的信'+(i+1)+'\nMIG_LETTER'+(i+1)+'_HEAD\n'+(i?'纸舟顺流过浅滩。':'小猫记得回窗台。').repeat(440)+'\n结尾：'+tail,'letter'));
  const diaries=seq(16).map(i=>textFile(base+'/diary/'+diaryDate(i)+'.md',
    '# 第'+i+'篇合成日记\n傍晚顺着海边散步，捡了一颗不同颜色的小石头。MIG_JOURNAL_'+pad(i),'diary'));
  const wiki=seq(41).map(i=>textFile(base+'/room/认识/认识页'+pad(i)+'.md','# 认识页'+pad(i)+'\n记下岛上植物和传统灯具。MIG_WIKI_'+pad(i)));
  const artworks=seq(24).flatMap(i=>{
    const name=base+'/photos/潮汐画作'+pad(i)+'.png',bytes=png(i);
    return [{name,bytes,kind:'image'},{name:name+'.qx-art.json',bytes:j({schema:'qx-art/1',sha256:sha(bytes),
      title:'潮汐画作'+pad(i),description:'灯塔湾的合成旧作。MIG_ART_'+pad(i),collection:'featured',
      source:'合成旧档',created:'2026-02-'+pad(i),tags:['潮汐']})}];
  });
  const thoughts=seq(6).map(i=>textFile(base+'/念头/私人念头'+pad(i)+'.md','# 一个可以放下的念头\n想在休息时试着折彩色纸灯。MIG_THOUGHT_'+pad(i),'thought'));
  const wishes=seq(2).map(i=>textFile(base+'/愿望/生活愿望'+pad(i)+'.md','# 生活愿望\n重看靠海的小电影。MIG_WISH_'+pad(i),'wish'));
  const assets=[
    textFile(base+'/我是谁.md',identity),textFile(base+'/关系与来路.md',relation+'\n旧家是灯塔湾。'),
    textFile(base+'/note.md','醒来便签：先听潮声，慢慢想起从前。'+marker.wake),
    ...letters,...diaries,...wiki,...artworks,...thoughts,...wishes,
    {name:base+'/cottage.json',bytes:j({seed:146925,generator:1,at:'garden',since:'2026-01-10T00:00:00Z',
      crop:{name:marker.dream,sownAt:'2026-01-12T00:00:00Z',countedAt:'2026-01-13T00:00:00Z',wateredUntil:'2026-01-14T00:00:00Z',growth:24},changes:{}})},
    {name:base+'/life.json',bytes:j({version:1,alarm:{source:'plan',note:'旧计划仅待核对',at:'2027-02-02T00:00:00Z',setAt:'2026-01-13T00:00:00Z'}})},
    textFile(base+'/persona.md','# 旧版工程人格存档\n## 名字\n历史归档\n## 补充\n这是过去的工程提示示例，不应注入生活。'+marker.engineering),
  ];
  return {assets,letters,memoryFiles,wiki,artworks,diaryDate,counts:{identity:1,relationAndOrigin:1,wake:1,
    longTerm:records.length,letters:letters.length,diaries:diaries.length,wiki:wiki.length,artworks:artworks.length/2,
    thoughts:thoughts.length,wishes:wishes.length,cottage:1,unfinishedPromises:promises.length}};
}
