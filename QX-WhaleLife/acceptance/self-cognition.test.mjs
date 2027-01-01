import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMemory} from '../migration/index.mjs';
import {openSelfCognition} from '../native-life/self-cognition.mjs';

test('self-knowledge derives resident identity and inventory without reading private bodies', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-self-'));
  let at = Date.parse('2026-12-17T10:00:00Z');
  const memory = openMemory(dir, 'fixture-owner', {now: () => at});
  t.after(() => {memory.close(); rmSync(dir, {recursive: true, force: true});});
  const lines = [
    {id: 'identity-1', kind: 'identity', status: 'current', text: '我是合成千星。'},
    {id: 'relation-1', kind: 'relationship', status: 'current', text: '我和合成千夏彼此认识。'},
    {id: 'event-1', kind: 'event', status: 'current', text: 'EVENT_BODY_MUST_NOT_BE_RESIDENT'},
    {id: 'history-1', kind: 'history', status: 'current', text: 'HISTORY_BODY_MUST_NOT_BE_RESIDENT'},
  ].map(x => JSON.stringify(x)).join('\n');
  memory.import([{name: 'synthetic.jsonl', text: lines+'\n'}], memory.preview([{name: 'synthetic.jsonl', text: lines+'\n'}]).digest);
  let asset = {私人信件: 2, 图片: 3}; let reads = 0;
  const self = openSelfCognition({memory, assets: () => {reads++; return asset;}, now: () => at, ttlMs: 10000});
  const first = self.brief();
  assert.equal(first.available, true);
  const brief = JSON.stringify(first);
  assert.match(first.identity, /合成千星/u); assert.match(first.relationship, /合成千夏/u);
  assert.doesNotMatch(brief, /EVENT_BODY_MUST_NOT_BE_RESIDENT|HISTORY_BODY_MUST_NOT_BE_RESIDENT/u);
  assert.equal(first.experiences.byKind.event, 1);
  assert.equal(first.assets.私人信件, 2);
  assert.ok(JSON.stringify(self.contextValue()).length<330, 'resident context stays lightweight');
  assert.doesNotMatch(JSON.stringify(self.contextValue()), /EVENT_BODY|HISTORY_BODY/u);
  assert.equal(reads, 1);
  at += 5000; assert.equal(self.brief(), first); assert.equal(reads, 1);
  // Inventory changes stay visible after the short validity window; no full
  // text or asset directory is read by this module.
  asset = {私人信件: 1, 图片: 4}; at += 6000;
  const second = self.brief();
  assert.equal(second.assets.私人信件, 1);
  assert.equal(reads, 2);
  self.invalidate(); assert.deepEqual(self.brief(), second); assert.equal(reads, 3);
});

test('self-knowledge never turns a failed read into an assertion of absence', () => {
  const self = openSelfCognition({memory: {records() {throw Error('busy');}, status() {throw Error('busy');}}, assets: () => {throw Error('busy');}});
  const brief = self.brief();
  assert.equal(brief.available, false);
  assert.match(brief.note, /暂时无法读取/u); assert.match(brief.note, /不能据此说没有/u);
  assert.equal(brief.assets, undefined); assert.equal(brief.experiences, undefined);
});

test('hand-authored inheritance identity titles use the existing confirmed import and voice samples stay non-facts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-self-authored-'));
  const memory = openMemory(dir, 'fixture-owner');
  t.after(() => {memory.close(); rmSync(dir, {recursive: true, force: true});});
  const files = [
    {name: '01-我是谁.md', text: '# 我是谁\n我是合成千星，模型只是能力的一部分。AUTHORED_SELF_CANARY\n'},
    {name: '02-我和千夏.md', text: '# 我和千夏\n千夏和我一起生活，彼此认识。AUTHORED_REL_CANARY\n'},
    {name: '03-我的来路与时间线.md', text: '# 来路\n以前住在合成旧屋。AUTHORED_HISTORY_CANARY\n'},
    {name: '07-我平时是怎么和千夏说话的.md', text: '# 交流样本\n我喜欢先问一句，再慢慢说。VOICE_SAMPLE_CANARY\n'},
    {name: '09-醒来时先看看这个.md', text: '# 醒来时\n先看看旧资料。HANDOFF_CANARY\n'},
    {name: '普通偏好.md', text: '我喜欢温热的合成豆浆。ORDINARY_PREF_CANARY\n'},
  ];
  const checked = memory.preview(files);
  assert.equal(checked.counts.current, 4, 'identity, relationship, history and ordinary preference are current');
  assert.ok(checked.skipped.some(x => x.message.includes('交流样本') || x.message.includes('非记忆文件')), 'voice samples are skipped as facts');
  const receipt = memory.import(files, checked.digest);
  assert.ok(receipt.inserted >= 4);
  const rows = memory.records();
  assert.ok(rows.some(x => x.kind === 'identity' && x.text.includes('AUTHORED_SELF_CANARY')));
  assert.ok(rows.some(x => x.kind === 'relationship' && x.text.includes('AUTHORED_REL_CANARY')));
  assert.ok(rows.some(x => x.kind === 'history' && x.text.includes('AUTHORED_HISTORY_CANARY')));
  assert.ok(rows.some(x => x.kind === 'preference' && x.text.includes('ORDINARY_PREF_CANARY')));
  assert.ok(!rows.some(x => /VOICE_SAMPLE_CANARY/u.test(x.text)), 'style examples never become preferences');
  assert.ok(!rows.some(x => x.text.includes('HANDOFF_CANARY')), 'once-only handoff is not resident or active memory');
  const self = openSelfCognition({memory, assets: () => null});
  const resident = self.contextValue();
  assert.match(resident.身份, /AUTHORED_SELF_CANARY/u);
  assert.match(resident.关系, /AUTHORED_REL_CANARY/u);
  const wire = JSON.stringify(resident);
  for (const body of ['AUTHORED_HISTORY_CANARY', 'VOICE_SAMPLE_CANARY', 'HANDOFF_CANARY', 'ORDINARY_PREF_CANARY'])
    assert.ok(!wire.includes(body), 'on-demand material stays out of the resident directory: '+body);
  assert.ok(!JSON.stringify(self.brief()).includes('VOICE_SAMPLE_CANARY'));
});
