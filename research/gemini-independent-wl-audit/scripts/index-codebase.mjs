import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const WORKTREE = 'D:\\0QX-WhaleLife-Trial\\gemini-independent-wl-audit';
const QX_DIR = path.join(WORKTREE, 'QX-WhaleLife');
const HOST_DIR = 'D:\\0QX-WhaleLife-Trial\\whalelife-pinned';
const DATA_DIR = 'D:\\0QX-WhaleLife-Trial\\native-life';
const OUT_DIR = path.join(WORKTREE, 'research', 'gemini-independent-wl-audit', 'results');

const EXCLUDED_QX_DIRS = new Set([
  'node_modules', '.git', 'tests', 'dialogue-study', 'acceptance',
  'benchmarks', 'host-trials', 'performance-lab', 'docs'
]);

const EXCLUDED_HOST_DIRS = new Set([
  'node_modules', '.git', 'tests', 'pr-assets', 'examples', 'docker'
]);

function walkFiles(rootDir, excludedTopDirs) {
  const results = [];
  function walk(dir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!relPrefix && excludedTopDirs.has(e.name)) continue;
        if (e.name === 'node_modules' || e.name === '.git' || e.name === 'bin' || e.name === 'obj') continue;
        walk(full, rel);
      } else if (e.isFile()) {
        const stat = fs.statSync(full);
        let lines = null;
        if (/\.(ts|tsx|js|mjs|cjs|json|cs|csproj|ps1|css|html|md|sql)$/i.test(e.name) && stat.size < 2_000_000) {
          const content = fs.readFileSync(full, 'utf8');
          lines = content.split(/\r?\n/).length;
        }
        results.push({ rel, bytes: stat.size, lines });
      }
    }
  }
  walk(rootDir, '');
  results.sort((a, b) => a.rel.localeCompare(b.rel));
  return results;
}

function summarizeByDir(files) {
  const map = new Map();
  for (const f of files) {
    const top = f.rel.includes('/') ? f.rel.split('/')[0] : '(root)';
    const cur = map.get(top) || { files: 0, lines: 0, bytes: 0 };
    cur.files += 1;
    cur.lines += f.lines || 0;
    cur.bytes += f.bytes;
    map.set(top, cur);
  }
  return Object.fromEntries([...map.entries()].sort((a, b) => b[1].lines - a[1].lines));
}

function redactObj(val, keyName = '') {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    if (/(key|token|secret|password|auth|cookie|qq|uin|self_id|owner|master|phone|email|webhook)/i.test(keyName)) {
      return `<REDACTED len=${val.length}>`;
    }
    if (/^sk-[a-zA-Z0-9_-]{8,}/.test(val)) return `<REDACTED_KEY len=${val.length}>`;
    if (/^\d{7,12}$/.test(val)) return `<REDACTED_NUM len=${val.length}>`;
    return val;
  }
  if (typeof val === 'number') {
    if (/(qq|uin|self_id|owner|master|group)/i.test(keyName)) return `<REDACTED_NUM>`;
    return val;
  }
  if (Array.isArray(val)) return val.map((v) => redactObj(v, keyName));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = redactObj(v, k);
    }
    return out;
  }
  return val;
}

function readRedactedJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return redactObj(raw);
}

function inspectSqliteSchemas(baseDir) {
  const dbFiles = [];
  function scan(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'webview-profile' || e.name === 'backups' || e.name === 'plugins') continue;
        scan(full);
      } else if (e.isFile() && /\.sqlite$/i.test(e.name)) {
        dbFiles.push(full);
      }
    }
  }
  scan(baseDir);
  dbFiles.sort();

  const schemas = [];
  for (const dbPath of dbFiles) {
    const rel = path.relative(baseDir, dbPath).replace(/\\/g, '/');
    const stat = fs.statSync(dbPath);
    const entry = { rel, bytes: stat.size, mtime: stat.mtime.toISOString(), tables: [], error: null };
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','index','view','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY type, name`).all();
      const tableCounts = {};
      for (const r of rows) {
        if (r.type === 'table') {
          try {
            const c = db.prepare(`SELECT COUNT(*) AS c FROM "${r.name.replace(/"/g, '""')}"`).get();
            tableCounts[r.name] = c?.c ?? null;
          } catch (err) {
            tableCounts[r.name] = `ERR: ${err.message}`;
          }
        }
      }
      entry.tables = rows.map((r) => ({
        type: r.type,
        name: r.name,
        tbl_name: r.tbl_name,
        count: r.type === 'table' ? tableCounts[r.name] : undefined,
        sql: r.sql
      }));
      db.close();
    } catch (err) {
      entry.error = String(err.message || err);
    }
    schemas.push(entry);
  }
  return schemas;
}

const qxFiles = walkFiles(QX_DIR, EXCLUDED_QX_DIRS);
const hostFiles = walkFiles(HOST_DIR, EXCLUDED_HOST_DIRS);

const hostMemoryFiles = [];
const hostMemDir = path.join(DATA_DIR, 'host', 'memory');
if (fs.existsSync(hostMemDir)) {
  for (const e of fs.readdirSync(hostMemDir, { withFileTypes: true })) {
    const full = path.join(hostMemDir, e.name);
    const st = fs.statSync(full);
    hostMemoryFiles.push({ name: e.name, isDir: e.isDirectory(), bytes: st.size, mtime: st.mtime.toISOString() });
  }
}

const hostLogsFiles = [];
const hostLogsDir = path.join(DATA_DIR, 'host', 'logs');
if (fs.existsSync(hostLogsDir)) {
  for (const e of fs.readdirSync(hostLogsDir, { withFileTypes: true })) {
    const full = path.join(hostLogsDir, e.name);
    const st = fs.statSync(full);
    hostLogsFiles.push({ name: e.name, isDir: e.isDirectory(), bytes: st.size, mtime: st.mtime.toISOString() });
  }
}

const inventory = {
  generatedAt: new Date().toISOString(),
  qxSummary: summarizeByDir(qxFiles),
  qxTotal: { files: qxFiles.length, lines: qxFiles.reduce((s, f) => s + (f.lines || 0), 0) },
  hostSummary: summarizeByDir(hostFiles),
  hostTotal: { files: hostFiles.length, lines: hostFiles.reduce((s, f) => s + (f.lines || 0), 0) },
  qxFiles,
  hostFiles,
  redactedConfigs: {
    hostConfig: readRedactedJson(path.join(DATA_DIR, 'host', 'config', 'config.json')),
    toolOrder: readRedactedJson(path.join(DATA_DIR, 'host', 'config', 'tool-order.json')),
    qqSettings: readRedactedJson(path.join(DATA_DIR, 'qx-qq-settings.json')),
    workspaceNotes: readRedactedJson(path.join(DATA_DIR, 'qx-workspace-notes.json'))
  },
  hostMemoryFiles,
  hostLogsFiles,
  sqliteSchemas: inspectSqliteSchemas(DATA_DIR)
};

fs.writeFileSync(path.join(OUT_DIR, 'stage1-inventory.json'), JSON.stringify(inventory, null, 2), 'utf8');

console.log('=== QX-WhaleLife SOURCE SUMMARY (EXCL. TESTS/RESEARCH) ===');
console.table(inventory.qxSummary);
console.log('QX Total:', inventory.qxTotal);

console.log('\n=== WHALELIFE-PINNED SOURCE SUMMARY ===');
console.table(inventory.hostSummary);
console.log('Host Total:', inventory.hostTotal);

console.log('\n=== REDACTED HOST CONFIG ===');
console.log(JSON.stringify(inventory.redactedConfigs, null, 2));

console.log('\n=== HOST MEMORY DIR ===');
console.table(hostMemoryFiles);

console.log('\n=== SQLITE DATABASES & TABLE COUNTS ===');
for (const db of inventory.sqliteSchemas) {
  const tbls = db.tables.filter((t) => t.type === 'table').map((t) => `${t.name}(${t.count})`).join(', ');
  console.log(`${db.rel} [${(db.bytes / 1024).toFixed(1)} KB] -> ${db.error ? 'ERR: ' + db.error : tbls}`);
}
