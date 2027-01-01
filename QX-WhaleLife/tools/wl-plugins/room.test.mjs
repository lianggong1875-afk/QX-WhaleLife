import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scenePresence, furnitureAction } from './room.mjs';

const idle = { state: 'available', plannedAt: null, timeZone: 'Asia/Shanghai' };

test('World state and due confirmations take priority over scheduled or reviewed activities', () => {
  const waiting = { ...idle, plannedAt: Date.UTC(2026, 0, 1, 12, 30) };
  assert.equal(scenePresence(idle).activityKind, 'living');
  assert.equal(scenePresence(waiting).activityKind, 'window');
  assert.match(scenePresence(waiting).summary, /20:30/u);
  const completed = { ...waiting, completed: true };
  assert.equal(scenePresence(completed).activityKind, 'sofa');
  const reviewed = { ...completed, reviewed: true };
  assert.equal(scenePresence(reviewed).activityKind, 'window');
  const due = { ...reviewed, due: true };
  assert.equal(scenePresence(due).activityKind, 'desk');
  assert.equal(scenePresence({ ...due, state: 'quiet' }).activityKind, 'sofa');
  assert.equal(scenePresence({ ...due, state: 'paused' }).activityKind, 'living');
  assert.throws(() => scenePresence({ ...idle, state: 'unknown' }));
});

test('rhythm follows existing activity state and preserves due notices during rest', () => {
  const room = (rhythm, extra) => scenePresence({ ...idle, rhythm, ...extra });
  assert.equal(room('planned').activityKind, 'window');
  assert.equal(room('due').activityKind, 'desk');
  assert.equal(room('active', { reviewed: true }).activityKind, 'desk');
  assert.equal(room('paused').activityKind, 'sofa');
  assert.equal(room('paused', { due: true }).activityKind, 'desk');
  assert.equal(room('active', { state: 'quiet' }).activityKind, 'sofa');
  const rest = room('resting', { due: true });
  assert.equal(rest.activityKind, 'sofa');
  assert.match(rest.summary, /休息中 · 有约定待确认/u);
});

test('garden uses World growth stages without displacing rest or appointments', () => {
  const ripe = { ...idle, garden: 'ripe' };
  assert.equal(scenePresence(ripe).activityKind, 'garden');
  assert.match(scenePresence({ ...idle, garden: 'thirsty' }).summary, /浇水/u);
  assert.equal(scenePresence({ ...ripe, due: true }).activityKind, 'desk');
  assert.equal(scenePresence({ ...ripe, rhythm: 'resting' }).activityKind, 'sofa');
  assert.equal(scenePresence({ ...idle, garden: 'growing' }).activityKind, 'living');
});

test('furniture bindings are explicit and a ready dish still waits for confirmation', () => {
  assert.equal(furnitureAction('cook')[0], 'kitchen');
  assert.equal(furnitureAction('meal')[0], 'kitchen');
  assert.equal(furnitureAction('desk')[0], 'reading');
  assert.equal(furnitureAction('sofa')[0], 'rest');
  assert.equal(furnitureAction('none'), null);
  assert.equal(furnitureAction('tv'), null);
  assert.equal(furnitureAction('custom'), null);
  const meal = scenePresence({ ...idle, kitchen: 'ready' });
  assert.equal(meal.activityKind, 'meal');
  assert.equal(meal.waitMeal, true);
  assert.equal(scenePresence({ ...idle, kitchen: 'cooking' }).activityKind, 'cook');
  const book = scenePresence({ ...idle, kitchen: 'ready', rhythm: 'reading' });
  assert.equal(book.activityKind, 'desk');
  assert.match(book.summary, /饭菜已好/u);
  assert.equal(scenePresence({ ...idle, kitchen: 'cooking', rhythm: 'resting' }).activityKind, 'sofa');
});

test('the view presents recall status without using private text to choose an activity', () => {
  const scene = scenePresence({ ...idle, recallPaused: true, note: 'private-note', title: 'private-title' });
  assert.equal(scene.activityKind, 'living');
  assert.match(scene.summary, /记忆召回已暂停/u);
  assert.doesNotMatch(JSON.stringify(scene), /private-/u);
});
