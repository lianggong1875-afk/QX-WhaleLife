import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scenePresence } from './room.mjs';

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

test('the view presents recall status without using private text to choose an activity', () => {
  const scene = scenePresence({ ...idle, recallPaused: true, note: 'private-note', title: 'private-title' });
  assert.equal(scene.activityKind, 'living');
  assert.match(scene.summary, /记忆召回已暂停/u);
  assert.doesNotMatch(JSON.stringify(scene), /private-/u);
});
