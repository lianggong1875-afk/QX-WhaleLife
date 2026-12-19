/** 收藏夹示例能力的独立 JSON 文件存储；停用或删除时不影响聊天记录与核心记忆库。 */
import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';

// Test-only sample capability with its own JSON file. Chat history and memory
// stores are untouched when it is disabled or removed.
export function openBookmarks(file) {
  mkdirSync(dirname(file), {recursive: true});
  const load = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  let rows = load();
  let closed = false;
  const alive = () => { if (closed) throw Error('收藏夹已停用'); };
  const commit = next => {
    const tmp = file + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify(next));
      renameSync(tmp, file);
    } catch (error) {
      try { rmSync(tmp, {force: true}); } catch { /* keep the write error */ }
      throw error;
    }
    rows = next;
  };
  return {
    add(scope, {title, url = null, note = null} = {}) {
      alive();
      const clean = String(title ?? '').trim();
      if (!scope || !clean) throw Error('书签需要标题');
      const row = {id: randomUUID(), scope, title: clean.slice(0, 120),
        url: url ? String(url).slice(0, 2048) : null, note: note ? String(note).slice(0, 1000) : null,
        created_at: new Date().toISOString()};
      commit([...rows, row]);
      const {scope: _, ...visible} = row;
      return visible;
    },
    list(scope, {query = '', limit = 20} = {}) {
      alive();
      const n = Number(limit);
      const size = Number.isInteger(n) ? Math.max(1, Math.min(50, n)) : 20;
      const q = String(query ?? '').trim().toLowerCase();
      // Filter the whole scope first; recent-N truncation before querying hid
      // older bookmarks whenever newer unrelated rows filled the page.
      return rows.map((row, index) => ({row, index}))
        .filter(({row}) => row.scope === scope &&
          (!q || `${row.title}\n${row.note ?? ''}\n${row.url ?? ''}`.toLowerCase().includes(q)))
        .sort((a, b) => b.row.created_at.localeCompare(a.row.created_at) || b.index - a.index)
        .slice(0, size)
        .map(({row}) => { const {scope: _, ...visible} = row; return visible; });
    },
    remove(scope, id) {
      alive();
      const next = rows.filter(r => !(r.id === String(id) && r.scope === scope));
      if (next.length === rows.length) return false;
      commit(next);
      return true;
    },
    size(scope) { alive(); return rows.filter(r => r.scope === scope).length; },
    close() { if (closed) return; closed = true; rows = []; }
  };
}
