// Explicit, read-only selection over a trusted WhaleLife snapshot. Reuse QX's normal candidate batches.
import {lstat, readFile, realpath} from 'node:fs/promises';
import {join, resolve} from 'node:path';

const privateId = /^web_[a-f0-9]{32}$/u;
const summaryId = /^[A-Za-z0-9_-]{1,100}$/u;
const rev = value => typeof value === 'string' && /^[a-f0-9-]{1,64}$/u.test(value) ? value : 'unknown';
const observed = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? {observedAt: value} : {};
function trustedSession(session) {
  if (typeof session !== 'string' || !privateId.test(session))throw Error('请选择已核对的本机私人会话');
}
function candidate(session, key, {text, location, evidence, time}) {
  return {name: 'WhaleLife/'+session+'/'+key+'.jsonl', text: JSON.stringify({
    id: 'whalelife:'+session+':'+key, kind: 'history', status: 'candidate', text,
    source: 'WhaleLife · '+location, evidence, ...observed(time)
  })};
}

// For the current desktop private session already verified by the host. Do not pass form-supplied facts.
export function whaleLifeLocalFactFile(session, snapshot) {
  trustedSession(session);
  if (typeof snapshot?.text !== 'string')throw Error('原生会话独立事实不可读');
  if (!snapshot.text.trim())return null;
  if ([...snapshot.text].length>100)throw Error('原生会话独立事实超过已支持的长度');
  const writer = ['user', 'assistant'].includes(snapshot.updated_by) ? snapshot.updated_by : 'unknown';
  return candidate(session, 'local-facts', {text: snapshot.text, time: snapshot.updated_at,
    location: 'sessions/'+session+'/knowledge/state.json#/facts/text', evidence: 'whalelife-facts:'+writer+':'+rev(snapshot.revision)});
}

async function ownedLegacySummary(memory, session, key) {
  const path = join(memory.sessionDir(session), 'summaries', key+'.md');
  if (await memory.summaryPath(key) !== path)return null;
  const info = await lstat(path).catch(error => {if (error.code !== 'ENOENT')throw error; return null;});
  if (!info)return null;
  const absolute = resolve(path), actual = await realpath(path);
  const equivalent = process.platform === 'win32' ? actual.toLowerCase() === absolute.toLowerCase() : actual === absolute;
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size>64*1024 || !equivalent)
    throw Error('所选原生摘要不是普通文件或过大');
  return new TextDecoder('utf8', {fatal: true}).decode(await readFile(path));
}

// Pass the fixed native host's own Memory and MemoryEngine services, not values from an import file.
// The caller verified the selected private session and persona; old rows do not attest their own persona.
export async function readWhaleLifeSelection({memory, engine, session, localFacts = false, summaryIds = [], signal}) {
  trustedSession(session);
  if (typeof localFacts !== 'boolean' || !Array.isArray(summaryIds) || summaryIds.length>23 ||
    new Set(summaryIds).size !== summaryIds.length || summaryIds.some(x => typeof x !== 'string' || !summaryId.test(x)) ||
    (!localFacts && !summaryIds.length))throw Error('请明确选择独立事实或本会话摘要');
  return memory.serial(async() => {
    signal?.throwIfAborted();
    const meta = await memory.sessionMeta(session);
    if (!meta || meta.deleted || Object.values(meta.channel_bindings ?? {}).some(link => link?.channel !== 'web' || link.account !== 'local'))
      throw Error('该会话不是可核对的本机私人来源');
    const files = [], skipped = [];
    if (localFacts) {
      const fact = whaleLifeLocalFactFile(session, await engine.localFacts(session));
      if (fact)files.push(fact);
      else skipped.push({source: 'local-facts', reason: 'empty'});
    }
    for (const id of [...summaryIds].sort()) {
      signal?.throwIfAborted();
      const checkpoint = await engine.summaryState(session, id);
      if ([checkpoint.origin, ...(checkpoint.origins ?? [])].some(origin => origin?.plugin || origin?.channel && origin.channel !== 'web')) {
        skipped.push({source: id, reason: 'non-private-origin'}); continue;
      }
      // An explicit empty checkpoint or an input revision decision never falls back to legacy Markdown.
      const legacy = checkpoint.text === undefined && !checkpoint.input_revision;
      const text = legacy ? await ownedLegacySummary(memory, session, id) : checkpoint.text;
      if (typeof text !== 'string' || !text.trim()) {
        skipped.push({source: id, reason: 'empty-or-not-owned'}); continue;
      }
      if (text.length>16000) {
        skipped.push({source: id, reason: 'too-long'}); continue;
      }
      const bucket = 'sessions/'+session+'/';
      files.push(candidate(session, 'summary-'+id, {text, time: legacy ? undefined : checkpoint.updated_at,
        location: bucket+(legacy ? 'summaries/'+id+'.md' : 'knowledge/state.json#/summaries/'+id+'/text'),
        evidence: legacy ? 'whalelife-summary:legacy-owned' : 'whalelife-summary:derived:'+rev(checkpoint.input_revision)}));
    }
    signal?.throwIfAborted();
    return {files, skipped};
  });
}
