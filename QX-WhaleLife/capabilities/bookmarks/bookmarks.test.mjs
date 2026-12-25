import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mountCapabilities} from '../catalog.mjs';
import {bookmarksCapability} from './index.mjs';
import {openBookmarks} from './store.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const hostRoot = [process.env.WHALELIFE_ROOT, process.env.QX_PINNED_WHALELIFE,
  resolve(here, '../../..', 'whalelife')].filter(Boolean).find(p => existsSync(join(p, 'core', 'tools.ts')));
const {Tools} = hostRoot ? await import(pathToFileURL(join(hostRoot, 'core', 'tools.ts')).href) : {};
const logger = {info() {}, warn() {}, error() {}};
const owner = {id: 'web_' + 'a'.repeat(32), channel: 'web', account: 'local', personaId: 'qx',
  origin: {channel: 'web'}, permission: 'full'};
const call = (tools, name, args = {}, session = owner) => tools.call(name, args, session, `call-${name}`, {transient: false});
const work = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'qx-bookmarks-'));
  try { return await fn(dir); } finally { rmSync(dir, {recursive: true, force: true}); }
};

if (!Tools) {
  test('bookmarks: real fixed-host Tools contract', {skip: 'set WHALELIFE_ROOT to the fixed WhaleLife checkout'}, () => {});
} else {
  test('real Tools: transient content/receipt contract, persistence, owner only, disable/re-enable', async () => {
    await work(async dir => {
      const tools = new Tools(logger);
      let host = mountCapabilities({tools}, {dataRoot: dir, entries: [bookmarksCapability]});
      assert.deepEqual([...tools.entries.keys()].sort(),
        ['bookmark_list', 'bookmark_remove', 'bookmark_save', 'capability_list']);
      const cap = await call(tools, 'capability_list');
      assert.equal(cap.ok, true);
      assert.deepEqual(cap.result.capabilities.map(c => c.id), ['bookmarks']);
      assert.deepEqual(cap.result.unavailable, []);
      assert.deepEqual(tools.stored(cap), {ok: true, result: null, transient: true}, 'null receipt is what reaches history');
      const saved = await call(tools, 'bookmark_save', {title: '窗台的薄荷', note: '两片新叶', url: 'https://example.test/a'});
      assert.equal(saved.ok, true);
      assert.equal(saved.result.ok, true);
      assert.match(saved.result.item.id, /^[0-9a-f-]{36}$/);
      assert.equal(Object.hasOwn(saved.result.item, 'scope'), false);
      assert.deepEqual(tools.stored(saved), {ok: true, result: null, transient: true});
      const disk = JSON.parse(readFileSync(join(dir, 'qx-capability-bookmarks.json'), 'utf8'));
      assert.equal(disk.length, 1);
      assert.equal(disk[0].title, '窗台的薄荷');
      assert.equal(disk[0].scope, 'native-desktop-owner');
      const listed = await call(tools, 'bookmark_list', {query: '薄荷'});
      assert.equal(listed.ok, true);
      assert.equal(listed.result.items.length, 1);
      assert.equal(listed.result.items[0].note, '两片新叶');
      assert.equal(listed.result.items.length, 1);
      assert.equal((await call(tools, 'bookmark_list', {query: '茉莉'})).result.items.length, 0);
      assert.equal(host.diagnostics()[0].detail.count, 1);

      // Wrong channel, wrong persona, sender-bound route and a route bound to QQ.
      for (const session of [
        {...owner, channel: 'qq'},
        {...owner, personaId: 'other'},
        {...owner, sender: {id: 'qq-user'}},
        {...owner, origin: {channel: 'qq'}}
      ]) {
        const denied = await call(tools, 'bookmark_save', {title: '不该写进去'}, session);
        assert.equal(denied.ok, true);
        assert.equal(denied.result.ok, false);
        assert.match(denied.result.error, /主人的桌面私聊/);
      }
      assert.equal((await call(tools, 'bookmark_list')).result.items.length, 1);

      // Missing title or empty id returns a structured error without throwing out of tool.run().
      const bad = await call(tools, 'bookmark_save', {note: '没有标题'});
      assert.equal(bad.ok, true);
      assert.equal(bad.result.ok, false);
      assert.match(bad.result.error, /书签需要标题/);
      const missingId = await call(tools, 'bookmark_remove', {id: ''});
      assert.equal(missingId.ok, true);
      assert.equal(missingId.result.ok, false);
      assert.match(missingId.result.error, /缺少书签 id/);
      assert.equal((await call(tools, 'bookmark_remove', {id: 'not-there'})).result.ok, false);
      // Permission: safe tools need ask/full; off and an explicit tool override deny before run.
      const blocked = await call(tools, 'bookmark_save', {title: '没权限'}, {...owner, permission: 'off'});
      assert.equal(blocked.ok, false);
      assert.match(blocked.result, /临时工具调用失败/);
      const overridden = new Tools(logger, {bookmark_save: 'off'});
      const other = mountCapabilities({tools: overridden}, {dataRoot: dir, entries: [bookmarksCapability]});
      const no = await call(overridden, 'bookmark_save', {title: '覆盖权限'});
      assert.equal(no.ok, false);
      other.dispose();

      // A cancelled turn never reaches the tool and never writes.
      const abort = new AbortController();
      abort.abort();
      const cancelled = await call(tools, 'bookmark_save', {title: '取消'}, {...owner, signal: abort.signal});
      assert.equal(cancelled.ok, false);
      assert.equal(JSON.parse(readFileSync(join(dir, 'qx-capability-bookmarks.json'), 'utf8')).length, 1);

      assert.equal((await call(tools, 'bookmark_remove', {id: saved.result.item.id})).result.ok, true);
      assert.equal((await call(tools, 'bookmark_remove', {id: saved.result.item.id})).result.ok, false);
      assert.deepEqual((await call(tools, 'bookmark_list')).result.items, []);
      const kept = (await call(tools, 'bookmark_save', {title: '重启后还在'})).result.item;

      // Duplicate mount fails at the native registry and leaves the first host intact.
      assert.throws(() => mountCapabilities({tools}, {dataRoot: dir, entries: [bookmarksCapability]}), /工具重名/);
      assert.equal(tools.entries.size, 4);
      host.dispose();
      host.dispose();
      assert.equal(tools.entries.size, 0, 'dispose removes every transient tool');
      assert.ok(existsSync(join(dir, 'qx-capability-bookmarks.json')));

      // A fresh host + store reads persisted data, then disables cleanly again.
      const restarted = new Tools(logger);
      host = mountCapabilities({tools: restarted}, {dataRoot: dir, entries: [bookmarksCapability]});
      assert.equal((await call(restarted, 'bookmark_list', {query: '重启'})).result.items[0].id, kept.id);
      host.dispose();
      assert.equal(restarted.entries.size, 0);
    });
  });

  test('real Tools: query searches the whole scope before the default 20-row page', async () => {
    await work(async dir => {
      const tools = new Tools(logger);
      const host = mountCapabilities({tools}, {dataRoot: dir, entries: [bookmarksCapability]});
      const old = (await call(tools, 'bookmark_save', {title: '旧收藏 独一无二的灯塔'})).result.item;
      for (let i = 0; i < 25; i++) await call(tools, 'bookmark_save', {title: `新收藏 ${i}`});
      const page = await call(tools, 'bookmark_list', {});
      assert.equal(page.result.items.length, 20);
      assert.ok(page.result.items.every(x => x.id !== old.id));
      const found = await call(tools, 'bookmark_list', {query: '灯塔'});
      assert.deepEqual(found.result.items.map(x => x.id), [old.id]);
      assert.equal((await call(tools, 'bookmark_list', {query: '灯塔', limit: 50})).result.items.length, 1);
      host.dispose();
    });
  });

  test('real Tools: a partially failed mount leaves no tools and is not listed as usable', async () => {
    await work(async dir => {
      const tools = new Tools(logger);
      tools.register({name: 'bookmark_list', danger: 'safe', run: () => ({})});
      const host = mountCapabilities({tools}, {dataRoot: dir, entries: [bookmarksCapability]});
      const cap = await call(tools, 'capability_list');
      assert.deepEqual(cap.result.capabilities, []);
      assert.equal(cap.result.unavailable[0].id, 'bookmarks');
      assert.match(cap.result.unavailable[0].error, /工具重名/);
      assert.deepEqual([...tools.entries.keys()].sort(), ['bookmark_list', 'capability_list']);
      assert.equal(host.list().length, 0);
      assert.equal(host.diagnostics()[0].status, 'failed');
      host.dispose();
      assert.deepEqual([...tools.entries.keys()], ['bookmark_list']);
    });
  });
}

test('store: failed save or delete leaves memory equal to disk', async () => {
  await work(dir => {
    const file = join(dir, 'bookmarks.json');
    const store = openBookmarks(file);
    const first = store.add('s', {title: '一'});
    // A directory squatting on the temp path forces writeFileSync to fail.
    mkdirSync(file + '.tmp');
    assert.throws(() => store.add('s', {title: '二'}));
    assert.deepEqual(store.list('s').map(x => x.title), ['一']);
    assert.throws(() => store.remove('s', first.id));
    assert.deepEqual(store.list('s').map(x => x.id), [first.id]);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).map(x => x.id), [first.id]);
    store.close();
    const reopened = openBookmarks(file);
    assert.deepEqual(reopened.list('s').map(x => x.id), [first.id]);
    reopened.close();
  });
});
