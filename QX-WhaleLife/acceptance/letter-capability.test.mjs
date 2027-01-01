import test from 'node:test';
import assert from 'node:assert/strict';
import {mentionsLetters, letterTurnAccess, parseLetterRef, parseOrdinal} from '../migration/workspace-notes.mjs';

test('letter mentions only surface metadata; explicit refusals and inventory-only turns gate tool reads', () => {
  for (const query of ['你能不能读取自己给自己留的信件', '能读信吗', '你还能读那两封信吗', '可不可以查阅旧信？', '还能读到那两封信吗', '读一下给未来的我']) {
    assert.equal(mentionsLetters(query), true, query);
    const acc = letterTurnAccess(query);
    assert.equal(acc.stop, false, query);
    assert.equal(acc.inventoryOnly, false, query);
  }
  assert.equal(letterTurnAccess('只告诉我有几封信，别打开').inventoryOnly, true);
  assert.equal(letterTurnAccess('先别打开，我只是问有没有').inventoryOnly, true);
  assert.equal(letterTurnAccess('不要读第一封信').blocked.has(1), true);
  assert.equal(letterTurnAccess('不要偷偷看信').stop, true);
  assert.equal(letterTurnAccess('你不要擅自读信').stop, true);
  assert.equal(mentionsLetters('我想写一封新的'), false);
  assert.equal(mentionsLetters('我说的是别人的信'), false);
});

test('Chinese ordinals and page refs parse cleanly for tool reads', () => {
  assert.equal(parseOrdinal('第一'.slice(1)), 1);
  assert.equal(parseOrdinal('十二'), 12);
  assert.deepEqual(parseLetterRef('第1封信第2页'), {number: 1, page: 2});
  assert.deepEqual(parseLetterRef('打开第二封信第3页'), {number: 2, page: 3});
  assert.equal(parseLetterRef('随口说说'), null);
});
