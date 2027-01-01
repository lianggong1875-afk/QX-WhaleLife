/** 经主人显式授权的离线静态 MemeWiki SQLite 只读查询器；禁止活动 WAL/journal、HTTP、钩子或整库导出。 */
// Offline operator only: look up a handful of entries in an owner-authorized,
// static MemeWiki database. No HTTP, hooks, model context or database export.
import {DatabaseSync} from "node:sqlite";
import {lstatSync, openSync, readSync, closeSync} from "node:fs";
import {dirname, isAbsolute, resolve} from "node:path";
import {pathToFileURL} from "node:url";

const check = (ok, code) => {if (!ok)throw Error(code);};
const normalize = text => text.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
const clean = (text, limit) => typeof text === "string" ? text.replace(/[\x00-\x08\x0B-\x1F\x7F\u202A-\u202E\u2066-\u2069]/gu, "").trim().slice(0, limit) : "";
function staticDatabase(path) {
  check(typeof path === "string" && isAbsolute(path) && !/^[/\\]{2}/u.test(path) && /\.(?:db|sqlite|sqlite3)$/iu.test(path), "local-absolute-database-required");
  check(process.platform !== "win32" || /^[a-z]:[\\/]/iu.test(path) && !path.slice(2).includes(":"), "local-path-required");
  const file = resolve(path);
  for (let p = dirname(file);; p = dirname(p)) {
    const d = lstatSync(p);
    check(!d.isSymbolicLink() && d.isDirectory(), "unsafe-parent");
    if (p === dirname(p))break;
  }
  const f = lstatSync(file);
  check(f.isFile() && !f.isSymbolicLink() && f.nlink === 1 && f.size>0 && f.size <= 96*1024*1024, "unsafe-database");
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    // 存在 WAL/SHM/journal 伴生文件时拒绝打开，确保仅查询离线静态快照而非活动数据库。
    check(!lstatSync(file+suffix, {throwIfNoEntry: false}), "static-database-required");
  }
  // SQLite may create -shm even on a read-only WAL connection. Never open
  // live/WAL databases in this static command; use an approved snapshot first.
  const fd = openSync(file, "r"), header = Buffer.alloc(20);
  try {
    check(readSync(fd, header) === 20 && header.toString("latin1", 0, 16) === "SQLite format 3\0" &&
      header[18] === 1 && header[19] === 1, "static-database-required");
  } finally {closeSync(fd);}
  const stamp = lstatSync(file, {bigint: true});
  return {file, fingerprint: [stamp.dev, stamp.ino, stamp.size, stamp.ctimeNs, stamp.mtimeNs].join(":")};
}
export function queryMemeWiki(path, {authorized = false, query, limit = 3} = {}) {
  check(authorized === true, "explicit-owner-permission-required");
  check(typeof query === "string" && query.trim() && query.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(query) &&
    Number.isInteger(limit) && limit >= 1 && limit <= 5, "invalid-query");
  const q = normalize(query);
  const {file, fingerprint} = staticDatabase(path);
  const db = new DatabaseSync(file, {readOnly: true, allowExtension: false, enableDoubleQuotedStringLiterals: false});
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=250; BEGIN");
    const table = db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name='memes'").get();
    check(table?.type === "table", "unsupported-memewiki-schema");
    const columns = new Set(db.prepare("PRAGMA main.table_xinfo(memes)").all().filter(row => !row.hidden).map(row => row.name));
    check(["title", "aliases", "summary", "origin"].every(name => columns.has(name)), "unsupported-memewiki-schema");
    // Compute alias matches after normalization instead of SQL LIKE; user text
    // is never interpreted as a pattern. Keep bounded data in process.
    const rows = db.prepare("SELECT substr(title,1,81) AS title, substr(aliases,1,1200) AS aliases, "+
      "substr(summary,1,1000) AS summary, substr(origin,1,1000) AS origin FROM main.memes LIMIT 50001");
    const matches = []; let visited = 0;
    for (const row of rows.iterate()) {
      check(++visited <= 50000, "dictionary-too-large");
      const term = clean(row.title, 81), definition = clean(row.summary, 1000) || clean(row.origin, 1000);
      if (!term || term.length>80 || !definition)continue;
      const aliases = [...new Set(clean(row.aliases, 1200).split(/[,，]/u).map(s => s.trim()).filter(s => s && s.length <= 80))];
      const name = normalize(term), other = aliases.map(normalize);
      let score = 0;
      if (name === q) score = 4;
      else if (other.includes(q)) score = 3;
      else if (name.startsWith(q)) score = 2;
      else if (name.includes(q) || other.some(x => x.includes(q))) score = 1;
      if (score) {
        const prev = matches.findIndex(m => normalize(m.term) === name);
        if (prev >= 0) {
          if (matches[prev].score >= score)continue;
          matches.splice(prev, 1);
        }
        matches.push({score, term, definition, aliases: aliases.slice(0, 12), source: "本机授权 MemeWiki（节选）"});
        matches.sort((a, b) => b.score-a.score || a.term.length-b.term.length || a.term.localeCompare(b.term, "zh-CN"));
        if (matches.length>limit)matches.pop();
      }
    }
    check(staticDatabase(file).fingerprint === fingerprint, "database-changed");
    const records = [];
    for (const {score, ...record} of matches) {
      const candidate = {schema: "qx-local-terms/1", records: [...records, record]};
      if (Buffer.byteLength(JSON.stringify(candidate))>10000)break;
      records.push(record);
    }
    return {schema: "qx-local-terms/1", records};
  } finally {db.close();}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [path, consent, ...extra] = process.argv.slice(2);
    check(consent === "--authorized-local-only" && !extra.length, "confirmation-required");
    let raw = "";
    process.stdin.setEncoding("utf8");
    for await(const data of process.stdin) {raw += data; check(raw.length <= 160, "input-too-large");}
    const pack = queryMemeWiki(path, {authorized: true, query: raw.trim()});
    process.stdout.write(JSON.stringify(pack)+"\n");
  } catch {
    process.stderr.write("请提供获准使用的静态 MemeWiki 数据库绝对路径和 --authorized-local-only，从标准输入读取查询。格式不兼容、目录链接或活动日志会阻止读取。\n");
    process.exitCode = 2;
  }
}
