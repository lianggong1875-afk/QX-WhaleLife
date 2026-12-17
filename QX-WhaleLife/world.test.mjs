import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorld } from './native-life/world.mjs';

const a = { kind:'private', partition:'qq:100:200' };
const b = { kind:'private', partition:'qq:100:201' };
const empty = { revision:0, status:null, rows:[] };
const add = (revision, time='08:00', label='新的一天') => ({ revision, action:'add', time, label });
const mood = (revision, status) => ({ revision, action:'status', status });

test('private room isolation, plan lifecycle, and explicit status', () => {
  const w = createWorld(':memory:');
  try {
    assert.deepEqual(w.get(a), empty);
    assert.throws(() => w.get({ ...a, kind:'group' }), { statusCode:403 });
    assert.throws(() => w.update({ ...a, kind:'group' }, add(0)), { statusCode:403 });
    assert.throws(() => w.get({ kind:'private' }), { statusCode:403 });
    const first = w.update(a, add(0)).rows[0];
    const second = w.update(a, add(1, '07:30')).rows[0];
    assert.notEqual(first.id, second.id);
    assert.deepEqual(w.get(a).rows.map(row => row.time), ['07:30','08:00']);
    assert.deepEqual(w.get(b), empty);
    assert.throws(() => w.update(b, { revision:0,action:'delete',id:first.id }), { statusCode:404 });
    assert.deepEqual(w.get(b), empty);
    w.update(a, { revision:2,action:'edit',id:first.id,time:'09:00',label:' 早餐 ' });
    assert.deepEqual(w.get(a).rows[1], { id:first.id,time:'09:00',label:'早餐' });
    assert.equal(w.update(a, mood(3,'开心')).status, '开心');
    assert.equal(w.update(a, { revision:4,action:'delete',id:second.id }).rows.length, 1);
    assert.equal(w.update(a, mood(5,null)).status, null);
    assert.deepEqual(w.get(b), empty);
  } finally { w.close(); }
});

test('restart persistence and separate-writer stale CAS', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wl-world-'));
  const path = join(dir, 'life.sqlite');
  try {
    let w = createWorld(path);
    let saved;
    try {
      w.update(a, add(0));
      saved = w.update(a, mood(1,'平静'));
    } finally { w.close(); }
    w = createWorld(path);
    const competing = createWorld(path);
    try {
      assert.deepEqual(w.get(a), saved);
      assert.deepEqual(competing.get(a), saved);
      w.update(a, add(2,'10:00'));
      assert.throws(() => competing.update(a, mood(2,'stale')), { statusCode:409 });
      assert.equal(competing.get(a).status, '平静');
      assert.equal(competing.get(a).revision, 3);
    } finally { competing.close(); w.close(); }
  } finally { rmSync(dir, {recursive:true, force:true}); }
});

test('invalid requests and full plan do not advance revision', () => {
  const w = createWorld(':memory:');
  try {
    for (const req of [null, {}, add(-1), add('0'), add(0,'24:00'), add(0,'7:00'),
      add(0,'08:00\n'), add(0,'08:00',' '), add(0,'08:00','x'.repeat(121)),
      { revision:0,action:'delete',id:'x' }, mood(0,{}), mood(0,'two\nlines'),
      { revision:0,action:'unknown' }]) {
      assert.throws(() => w.update(a, req), { statusCode:400 });
      assert.deepEqual(w.get(a), empty);
    }
    for (let i=0; i<32; i++) w.update(a, add(i));
    assert.throws(() => w.update(a, add(32)), { statusCode:400 });
    assert.equal(w.get(a).revision, 32);
    assert.equal(w.get(a).rows.length, 32);
  } finally { w.close(); }
});
