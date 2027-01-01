import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {importWorldHome, parseWorldHomeQuote, worldHomeAnswer} from '../world-home.mjs';
import {openQuotes} from '../quote.mjs';
import {openDialogue} from '../extract.mjs';
import {openSamples} from '../samples.mjs';

test('World home import reads committed WAL without adopting a group, another world or an interrupted reply', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'qx-world-home-'));
  const directory = join(dir, 'old'); mkdirSync(directory);
  const lifeFile = join(directory, 'life.json'), life = JSON.stringify({version: 1, homeSessionId: 'home'});
  writeFileSync(lifeFile, life);
  const path = join(directory, 'archive.sqlite');
  const source = new DatabaseSync(path);
  const db = new DatabaseSync(':memory:');
  t.after(() => {db.close(); source.close(); rmSync(dir, {recursive: true});});
  source.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE records(sequence INTEGER PRIMARY KEY,body TEXT NOT NULL); CREATE TABLE sourceAdmissions(sessionId TEXT PRIMARY KEY); CREATE TABLE channelSessions(conversationKey TEXT PRIMARY KEY,sessionId TEXT NOT NULL);');
  const put = source.prepare('INSERT INTO records(body) VALUES(?)');
  const row = (n, role, extra = {}) => ({schemaVersion: 1, recordId: 'r'+n, worldId: 'old', sourceSeq: n,
    sourceSessionId: 'home', sourceMessageId: 'm'+n, role, turnId: 'turn1', occurredAt: '2026-02-21T12:00:12Z',
    status: 'complete', content: 'a trusted memory '+n, ...extra});
  for (const value of [row(1, 'user'), row(2, 'assistant'), row(3, 'user', {sourceSessionId: 'other'}),
    row(4, 'user', {worldId: 'other'}), row(5, 'user', {channel: 'qq', conversationType: 'group', turnId: 'group1'}),
    row(6, 'assistant', {turnId: 'group1'}), row(7, 'assistant', {status: 'interrupted'})])put.run(JSON.stringify(value));
  const args = {directory, db, scope: 'owner', ownerConfirmed: true};
  assert.throws(() => importWorldHome({...args, ownerConfirmed: false}));
  assert.throws(() => importWorldHome({...args, dataRoot: dir}), {code: 'source-overlap'});
  assert.throws(() => importWorldHome(args), /未找到/u);
  source.prepare('INSERT INTO sourceAdmissions VALUES(?)').run('home');
  source.prepare('INSERT INTO channelSessions VALUES(?,?)').run('["qq","bot","group","synthetic"]', 'home');
  assert.throws(() => importWorldHome(args), /其他渠道/u);
  source.prepare('DELETE FROM channelSessions').run();
  writeFileSync(lifeFile, JSON.stringify({version: 1, homeSessionId: 'other'}));
  assert.throws(() => importWorldHome(args), /未找到/u);
  writeFileSync(lifeFile, life);
  const snapshots = ['archive.sqlite', 'archive.sqlite-wal', 'life.json'].map(f => readFileSync(join(directory, f)));
  const first = importWorldHome(args);
  assert.deepEqual(first, {sourceId: first.sourceId, read: 5, inserted: 5, eligible: 2});
  assert.equal(importWorldHome(args).inserted, 0);
  assert.equal(source.prepare('SELECT count(*) AS n FROM records').get().n, 7);
  assert.deepEqual(['archive.sqlite', 'archive.sqlite-wal', 'life.json'].map(f => readFileSync(join(directory, f))), snapshots);
  const q = openQuotes(db, 'owner', {exclude: () => []});
  const results = q.search({source: 'world', sourceId: first.sourceId, channel: 'world-private', session: 'home', role: 'assistant', query: 'trusted'});
  assert.equal(results.length, 1);
  assert.throws(() => openSamples(db, 'owner').select({ids: [results[0].id], scene: 'daily', preference: 'like'}));
  const d = openDialogue(db, 'owner');
  d.ingest([row(12, 'user', {sourceSessionId: 'sample'})], {scope: 'owner', source: 'world', sourceId: 'older-styled', session: 'sample', ownerConfirmed: true, purpose: 'life'});
  assert.deepEqual(d.list({eligible: true, imported: true, forSamples: true, limit: 1}).map(r => r.sourceId), ['older-styled']);
  assert.deepEqual(d.list({eligible: true, imported: true, forSamples: true, limit: 40}).map(r => r.sourceId), ['older-styled']);
  const ask = parseWorldHomeQuote('旧家：查你说过含「trusted」的原话');
  assert.equal(ask?.kind, 'world-home-quote');
  assert.equal(parseWorldHomeQuote('查你说过含「trusted」的原话'), null);
  assert.equal(worldHomeAnswer(ask, {dialogue: openDialogue(db, 'owner'), quotes: q}).status, 'found');
  openDialogue(db, 'owner').retract(first.sourceId);
  assert.deepEqual(q.search({source: 'world', sourceId: first.sourceId, channel: 'world-private', session: 'home', role: 'assistant', query: 'trusted'}), []);
});
