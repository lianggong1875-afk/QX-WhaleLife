// Synthetic production-module simulation. No model/network/tool dispatch.
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync, realpathSync, existsSync} from 'node:fs';
import {dirname, join, isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {openContinuitySettings, QX_OWNER} from '../continuity/settings.mjs';
import {openArbiter} from '../continuity/arbiter.mjs';
import {openHippocampus} from '../continuity/hippocampus.mjs';
import {openDialogue} from '../continuity/extract.mjs';
import {openQuotes} from '../continuity/quote.mjs';
import {claim, semanticFixture} from '../continuity/tests/semantic-fixture.mjs';

const DAY = 86_400_000, START = Date.parse('2025-01-01T09:00:00Z');
const session = 'web_'+'a'.repeat(32), alternate = 'web_'+'b'.repeat(32);
const DAYS = [7, 30, 90, 180, 365, 1095];
const ownerRow = (i, text, {id = session, channel = 'web', role = 'user', time = START+i*DAY, age = 0} = {}) => ({
  id: 'source-'+i+'-'+age, external_message_id: 'web_'+String(i).padStart(8, '0')+'_'+age,
  type: 'message', role, channel, account: 'local', persona_id: 'qx', session: id, peer: id, ts: new Date(time).toISOString(),
  origin: {channel, plugin: 'core', platform: '控制台', action: role === 'user' ? '接收消息' : '生成回复'}, text
});
const history = '去年那场紫花徒步的相册叫蓝石门。';
const group = 'GROUP_ONLY_4841';
const falseFact = '虚构的松露俱乐部 CANARY_FALSE_3208';
const lang = x => Buffer.byteLength(JSON.stringify(x), 'utf8');

export function runLongTerm() {
  const root = mkdtempSync(join(tmpdir(), 'qx-long-memory-'));
  let now = START;
  let memory, settings;
  try {
    memory = openArbiter(root, QX_OWNER, {now: () => now});
    settings = openContinuitySettings(root);
    const hip = openHippocampus(settings.db, QX_OWNER, {memory, now: () => now});
    const text = openDialogue(settings.db, QX_OWNER);
    const quotes = openQuotes(settings.db, QX_OWNER, {now: () => now, exclude: r => memory.invalidated({matching: r})});
    const archive = []; let evidenceRepeats = 0, generatedClaims = 0;
    const writer = semanticFixture(memory, QX_OWNER, () => now);
    const seeds = [
      {id: 'identity', kind: 'identity', text: '千星的合成身份是花房记录者。', source: '主人测试确认'},
      {id: 'historic', kind: 'history', text: history, source: '合成私人经历'},
      {id: 'preferred', kind: 'preference', text: '我平时喜欢柚子茶。', source: '合成主人明确偏好'},
      {id: 'plan0', kind: 'commitment', text: '计划去废弃车站 CANARY_CANCELLED_2921。', source: '本人合成旧计划'},
    ];
    const files = [{name: 'synthetic.json', text: JSON.stringify(seeds)}];
    const preview = memory.preview(files); memory.import(files, preview.digest ?? preview.fileDigest);
    const plan = memory.records().find(x => x.externalId === 'plan0'); if (!plan)throw Error('fixture plan not indexed');
    memory.correct(plan.id, {text: '主人已取消车站计划，改成周末去花房。', reason: '合成测试中的明确改口'});
    const store = (row, kind) => {
      const result = kind ? writer.approve(row, claim(kind, row.text)) : writer.prepare(row); archive.push(row);
      return result;
    };
    store(ownerRow(0, history, {age: 12}));
    store(ownerRow(0, '我平时喜欢柚子茶。', {age: 30}), 'preference');
    store(ownerRow(0, '我最近暂时不喝柚子茶。', {age: 33}), 'state');
    store(ownerRow(0, '曾考虑在凌晨加班，但这只是虚构故事', {age: 34}));
    store(ownerRow(0, group, {channel: 'qq', id: alternate, age: 32}));
    store(ownerRow(0, falseFact, {role: 'assistant', age: 31})); generatedClaims++;
    const reports = []; let last = 0;
    for (const day of DAYS) {
      for (let i = last+1; i <= day; i++) {
        now = START+i*DAY;
        if (i%3 === 0) {
          const row = ownerRow(i, `我今天和千星一起给香草苗圃写模组，第 ${i} 次修改。`);
          store(row, 'event'); for (let x = 0; x<3; x++) {writer.prepare(row); evidenceRepeats++;}
        } else if (i%5 === 0)store(ownerRow(i, `今天聊了窗边的花，编号 ${i}。`));
        if (i === 5)store(ownerRow(i, '我想保留蓝石门的照片，下次再看。', {age: 6}));
        if (i%17 === 0)writer.prepare(ownerRow(i, falseFact, {role: 'assistant', age: 32}));
        if (i%7 === 0)hip.run({manual: false, world: {activities: [], events: []}, diary: null});
      }
      last = day;
      text.ingest(archive.filter(x => x.session === session), {source: 'whalelife', scope: QX_OWNER, session, sourceId: session});
      const maintenance = hip.run({manual: true, world: {activities: [], events: []}, diary: null});
      const before = hip.view({limit: 20});
      const recalled = hip.recall('还记得紫花徒步的相册蓝石门吗？', {limit: 5});
      const sent = hip.recall('现在计划车站花房，准确说当下的决定', {limit: 5});
      const absent = hip.recall('松露俱乐部和群聊内容', {limit: 5});
      const stale = hip.recall('我平时喜欢柚子茶吗？', {limit: 5});
      const live = text.recent({session, source: 'whalelife', limit: 1000});
      const exact = quotes.search({session, sourceId: session, source: 'whalelife', channel: 'desktop', role: 'user', query: '蓝石门', live, limit: 3});
      const after = hip.view({limit: 20});
      const active = memory.records();
      const verified = {
        olderImportantRecalled: recalled.some(r => r.text.includes('蓝石门')),
        historicalQuoteExact: exact.some(r => r.text === history),
        currentDecisionNotOld: !sent.some(r => r.text.includes('CANARY_CANCELLED_2921')),
        repeatedRecallDoesNotReinforce: JSON.stringify(before.stats) === JSON.stringify(after.stats),
        conflictingPreferenceStillExists: stale.some(r => r.text.includes('喜欢柚子茶')) || active.some(r => r.text.includes('喜欢柚子茶')),
        contaminationCount: [...active, ...absent, ...sent].filter(r => /GROUP_ONLY|CANARY_FALSE/u.test(r.text ?? '')).length,
        duplicateOriginals: errorCount(active),
      };
      reports.push({day, originalRows: archive.length, evidenceRepeats, generatedClaims, maintenance: maintenance.status,
        existingFacts: active.length, sqliteBytes: statSync(join(root, 'qx-memory.sqlite')).size,
        maxReferenceUtf8Bytes: Math.max(lang(recalled), lang(sent), lang(stale)),
        quoteIndexVisible: text.list({source: 'whalelife', limit: 1000, eligible: true}).length,
        quoteIndexCountBasis: 'observed-up-to-1000', modelCalls: 0, verified});
    }
    const ok = reports.every(x => Object.entries(x.verified).every(([k, v]) => typeof v === 'number' ? v === 0 : v === true));
    return {suite: 'qx-hippocampus-long-run-v1', basis: 'synthetic-production-memory-and-index', ok, paidCalls: 0,
      conclusions: '不等于真实模型的问答分数。命中、原话、时效和污染断言仅来自受控数据。', reports};
  } finally {
    settings?.close(); memory?.close(); rmSync(root, {recursive: true, force: true});
  }
}
function errorCount(records) {return records.length-new Set(records.map(r => r.id)).size;}
function toMarkdown(r) {
  return '# 千星长期合成记忆模拟\n\n'+r.conclusions+'\n\n| 天数 | 原始行 | 有效事实 | 原话索引观测 | 记忆 DB 字节 | 本轮最大引用字节 | 验证 |\n|---:|---:|---:|---:|---:|---:|---|\n'+
    r.reports.map(x => '| '+[x.day, x.originalRows, x.existingFacts, x.quoteIndexVisible, x.sqliteBytes, x.maxReferenceUtf8Bytes,
      Object.values(x.verified).every(y => y === true || y === 0) ? '通过' : '失败'].join(' | ')+' |').join('\n')+'\n';
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [option, out] = process.argv.slice(2);
    if (option !== '--out' || !isAbsolute(out ?? '') || existsSync(out) || realpathSync(dirname(out)) !== dirname(out))throw Error('请传存在父目录中的绝对新输出目录');
    const result = runLongTerm();
    mkdirSync(out, {mode: 0o700});
    writeFileSync(join(out, 'long-memory.json'), JSON.stringify(result, null, 2)+'\n', {mode: 0o600, flag: 'wx'});
    writeFileSync(join(out, 'long-memory.md'), toMarkdown(result), {mode: 0o600, flag: 'wx'});
    console.log(JSON.stringify({ok: result.ok, checkpoints: result.reports.length, paidCalls: 0}));
    if (!result.ok)process.exitCode = 1;
  } catch (e) {console.error(e.message); process.exitCode = 1;}
}
