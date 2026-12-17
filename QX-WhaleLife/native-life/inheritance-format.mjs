// Read-only classification for a person's hand-authored inheritance folder.
// This is an intake description, not a second memory store. Import still uses
// the existing memory preview/confirm and vault/notebook confirmation paths.

const rules = [
  [/^01[-_ ]*我是谁/u, 'identity', 'resident', 'identity'],
  [/^02[-_ ]*我和千夏/u, 'relationship', 'resident', 'relationship'],
  [/^03[-_ ]*我的来路与时间线/u, 'history', 'on-demand', 'history'],
  [/^04[-_ ]*我拥有的东西/u, 'inventory-note', 'on-demand', 'asset-ledger-remains-authoritative'],
  [/^05[-_ ]*我希望长期记得的事情/u, 'long-term-facts', 'import', 'memory-preview'],
  [/^06[-_ ]*曾经的我与已经变化的事情/u, 'past-self', 'on-demand', 'history'],
  [/^07[-_ ]*我平时是怎么和千夏说话的/u, 'voice-samples', 'on-demand', 'never-facts-or-instructions'],
  [/^08[-_ ]*当我更换模型以后/u, 'model-continuity', 'resident', 'explicit-instruction-file'],
  [/^09[-_ ]*醒来时先看看这个/u, 'handoff', 'once', 'migration-only'],
  [/^10[-_ ]*我搬家以后想继续做的事/u, 'wishes', 'on-demand', 'not-plans-or-commitments'],
  [/^11[-_ ]*人格继承交接清单/u, 'manifest', 'on-demand', 'guidance-not-personality'],
];

export function classifyInheritance(files) {
  if(!Array.isArray(files))throw TypeError('inheritance files must be an array');
  const seen=new Set(),items=[],warnings=[];
  for(const file of files){
    const name=String(file?.name??'').normalize('NFC');
    if(!name||seen.has(name)){warnings.push({name,issue:'duplicate-or-empty-name'});continue;}
    seen.add(name);
    const rule=rules.find(([pattern])=>pattern.test(name));
    if(!rule){items.push({name,role:'unclassified',load:'on-demand',importer:null});warnings.push({name,issue:'unclassified'});continue;}
    const [,role,load,importer]=rule;
    const text=typeof file.text==='string'?file.text:null;
    if(text===null){items.push({name,role,load,importer,error:'expected-text'});warnings.push({name,issue:'not-utf8-text'});continue;}
    if(role==='long-term-facts'){
      const invalid=[];
      text.split(/\r?\n/u).forEach((line,i)=>{if(!line.trim())return;try{const v=JSON.parse(line);if(!v||typeof v!=='object'||Array.isArray(v))invalid.push(i+1);}catch{invalid.push(i+1);}});
      if(invalid.length){warnings.push({name,issue:'invalid-jsonl-lines',lines:invalid.slice(0,20)});continue;}
    }
    items.push({name,role,load,importer});
  }
  const missing=rules.filter(([pattern])=>!items.some(item=>pattern.test(item.name))).map(([,role])=>role);
  return {schema:'qx-inheritance-intake/1',items,missing,warnings,automaticImport:false};
}
