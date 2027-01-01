/** 旧版 World 存档在宿主侧的只读投影与本地增量改写适配器；不含定时器、模型调用或外发请求，依赖 world-schema.mjs 与 private-store.mjs。 */
// Host-only, selected-owner World adapter. No timer, provider, execution or outbound dependency.
import {randomInt} from 'node:crypto';
import {assetReadProblem} from './asset-format.mjs';
import {clean, fail, fields, privateStore} from './private-store.mjs';
import {HOUR, cropModel, cropOptions, atFields, beijing, digest, grownHours, origin, parseCottage, places,
  projectLife, projectRecord, projectSettings, utcMs, validDay, viewCottage, weatherTypes} from './world-schema.mjs';

const schema = `
  CREATE TABLE IF NOT EXISTS qx_cottage_local(
    owner TEXT PRIMARY KEY, seed INTEGER NOT NULL, created INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_cottage_delta(
    owner TEXT NOT NULL, world TEXT NOT NULL, base TEXT NOT NULL, n INTEGER NOT NULL,
    changed INTEGER NOT NULL, diff TEXT NOT NULL,
    PRIMARY KEY(owner,world,base)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS qx_cottage_event(
    owner TEXT NOT NULL, world TEXT NOT NULL, base TEXT NOT NULL, n INTEGER NOT NULL,
    at INTEGER NOT NULL, title TEXT NOT NULL,
    PRIMARY KEY(owner,world,base,n)
  ) STRICT;`;
const initialized = new WeakSet();
const iso = ms => new Date(ms).toISOString();
const key = v => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const maxState = 2*1024*1024;
const maxLog = 16*1024*1024;
const localId = owner => digest('qx:local', owner);
const sourcePath = /^(.*\/)?(cottage\.json|life\.json|world\.json|life\/wakes\.jsonl|activity\/\d{4}-\d\d-\d\d\.jsonl|diary\/\d{4}-\d\d-\d\d\.(?:md|txt))$/u;

const worldKinds = ['json', 'jsonl', 'config', 'markdown', 'text'];
function collect(vault, db, owner, entries = vault.list(worldKinds)) {
  const groups = new Map();
  for (const entry of entries) {
    const match = sourcePath.exec(entry.name.normalize('NFC').toLowerCase());
    if (!match || !worldKinds.includes(entry.kind))continue;
    const [, dir = '', leaf] = match;
    const id = digest('qx:dsh', owner, entry.sourceId, dir);
    if (!groups.has(id)) {
      const name = entry.name.split('/').slice(0, -leaf.split('/').length).join('/');
      groups.set(id, {id, name: name || '旧家', root: name ? name+'/' : '', sourceId: entry.sourceId, mode: 'imported', files: new Map(), ambiguous: new Map()});
    }
    const group = groups.get(id);
    const ambiguous = group.ambiguous.get(leaf), first = group.files.get(leaf);
    if (ambiguous)ambiguous.push(entry);
    else if (first) {
      group.files.delete(leaf);
      group.ambiguous.set(leaf, [first, entry]);
    } else group.files.set(leaf, entry);
  }
  const own = db?.prepare('SELECT seed,created FROM qx_cottage_local WHERE owner=?').get(owner);
  if (own) {
    const id = localId(owner);
    groups.set(id, {id, name: '本机小屋', mode: 'local', own, files: new Map()});
  }
  // Deterministic order; a selected home never silently falls back to an unrelated one.
  const rank = (g) => {
    if (g.files.has('cottage.json')) return 0;
    if (g.own) return 1;
    if (g.files.has('life.json') && !g.ambiguous?.has('cottage.json')) return 2;
    return 3;
  };
  const result = [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  const counts = new Map();
  for (const g of result)counts.set(g.name, (counts.get(g.name) ?? 0)+1);
  for (const g of result)if (counts.get(g.name)>1)g.name += ' · '+g.id.slice(0, 6);
  return result;
}

export function listWorldArchives(vault, entries) {
  return collect(vault, null, vault.owner, entries).map(({id, name, root, sourceId}) => ({id, name, root, sourceId}));
}

function open(vault, {db = vault.db, owner = vault.owner, now = Date.now(), worldId, limit = 100, offset = 0, roomOnly = false} = {}) {
  if (!db || !owner || (vault.owner && owner !== vault.owner) || (vault.db && db !== vault.db))fail('wrong-vault');
  if (worldId != null && !key(worldId))fail();
  if (!Number.isInteger(limit) || limit<1 || limit>500 || !Number.isInteger(offset) || offset<0 || offset>100000)fail();
  const ready = initialized.has(db);
  const store = privateStore({db, owner, now: typeof now === 'function' ? now : () => now}, ready ? undefined : schema);
  // DDL inside a caller's transaction can still be rolled back.
  if (!ready && !db.isTransaction)initialized.add(db);
  const stamp = store.stamp();
  return {...store, now: stamp, load: (id, allowMissing = false) => load(vault, db, owner, stamp, id, offset, limit, roomOnly, allowMissing), worldId};
}

function* diaries(files, issueFor) {
  for (const [name, item] of [...files].sort(([a], [b]) => b.localeCompare(a))) {
    if (!name.startsWith('diary/'))continue;
    const date = name.slice(6, 16);
    if (!validDay(date)) {issueFor(item)('invalid-diary-date'); continue;}
    yield {id: item.id, title: date+' 日记', date, at: date, source: origin(item)};
  }
}

function* importedHistory(vault, files, id, issueFor) {
  let budget = maxLog, lines = 0;
  const sorted = [...files].sort(([a], [b]) => b.localeCompare(a));
  for (const [name, item] of sorted) {
    const issue = issueFor(item);
    if (!name.endsWith('.jsonl'))continue;
    const type = name === 'life/wakes.jsonl' ? 'wake' : 'activity';
    if (type === 'activity' && !validDay(name.slice(9, 19))) {issue('invalid-log-date'); continue;}
    if (item.warning === 'recovered-jsonl')issue('recovered-jsonl');
    if (item.size>budget || lines >= 20000) {issue('history-window-limit'); continue;}
    budget -= item.size;
    let text;
    try {text = vault.read(item.id, maxLog).toString('utf8');}
    catch (error) {
      const code = assetReadProblem(error);
      if (!code)throw error;
      issue(code === 'read-size' ? 'history-window-limit' : code); continue;
    }
    for (const [index, line] of text.split('\n').entries()) {
      if (!line.trim())continue;
      if (++lines>20000) {issue('history-window-limit'); break;}
      if (line.length>65536) {issue('history-line-too-large', 'line:'+(index+1)); continue;}
      let raw;
      try {raw = JSON.parse(line);} catch {issue('invalid-jsonl', 'line:'+(index+1)); continue;}
      const record = projectRecord(raw, type, item, index+1, id, issue);
      if (record)yield record;
    }
  }
}

function cottageState(vault, {files, own}, issueFor, onSource) {
  if (own)return {seed: own.seed, generator: 1, at: 'room', since: iso(own.created), changes: {},
    weather: {kind: 'sunny', since: null}, pot: null, crop: null, laundry: null};
  return readJson(vault, files.get('cottage.json'), issueFor, (value, asset, issue) => {onSource?.(asset); return parseCottage(value, issue);});
}

function readJson(vault, item, issueFor, project) {
  if (!item)return null;
  const issue = issueFor(item);
  let bytes, value;
  try {bytes = vault.read(item.id, maxState);} catch (error) {
    const code = assetReadProblem(error);
    if (!code)throw error;
    issue(code); return null;
  }
  try {value = JSON.parse(bytes.toString('utf8'));} catch (error) {
    if (!(error instanceof SyntaxError))throw error;
    issue('invalid-json'); return null;
  }
  return project(value, item, issue);
}

function* localHistory(db, owner, id, base, limit) {
  const events = db.prepare('SELECT n,at,title FROM qx_cottage_event WHERE owner=? AND world=? AND base=? ORDER BY n DESC LIMIT ?')
    .iterate(owner, id, base, limit);
  for (const event of events) {
    yield {id: digest('qx:event', id, base, event.n), title: event.title, type: 'local', ...atFields(iso(event.at)),
      source: null, status: 'ok', disposition: 'history-only', sequence: event.n};
  }
}

function load(vault, db, owner, now, worldId, offset, limit, roomOnly, allowMissing) {
  const groups = collect(vault, db, owner);
  // In the overview only, null is an explicit deselection, not the default world.
  const useDefault = worldId === undefined || (!allowMissing && worldId === null);
  const group = useDefault ? groups[0] : groups.find(g => g.id === worldId);
  if (!group && worldId != null && !allowMissing)fail('withdrawn-world');
  const out = {
    ...(allowMissing && !useDefault && !group ? {selectionMissing: true} : {}),
    worlds: groups.map(({id, name, mode, ambiguous}) => ({id, name, mode, ...(ambiguous?.size ? {needsReview: true} : {})})), worldId: group?.id ?? null,
    mode: group?.mode ?? 'empty', source: null, now, beijing: beijing(now), places, revision: 0,
    canCreate: !groups.some(g => g.own || g.files.has('cottage.json') || g.ambiguous?.has('cottage.json')), cottage: null,
    inventory: [], furniture: [], life: {plans: []}, history: [], historyCount: 0, nextOffset: null,
    diaries: [], settings: null, issues: [], issueCount: 0
  };
  if (!roomOnly) out.cropOptions = cropOptions;
  if (!group)return {out};
  const {files, id} = group;
  const descriptions = {
    'unmapped': '未识别的字段，仅留在来源资产中',
    'ambiguous-world-file': '同一旧屋有重名文件，保留原件，未自动选用',
    'invalid-cottage': '小屋结构不兼容，已保留原件',
    'unsupported-generator': '地形生成器版本不匹配，未替换地形',
    'invalid-time': '日期或时区不明确，未推测时间',
    'inconsistent-crop-time': '植株时间先后矛盾，未推进生长',
    'unsupported-life': '生活记录版本不兼容，未启用',
    'invalid-plan': '旧屋安排格式不明，仅保留原件',
    'delivery-uncertain': '旧屋有投递结果未明的提醒，不会重发',
    'inactive-setting': '旧屋设置不适用于本机，未生效',
    'other-baseline-retained': '另一个小屋版本有本机改动，已分开保存；撤回新版可返回旧版',
    'clock-behind': '当前时间早于存档时间，暂不允许修改',
    'history-window-limit': '历史过长，视图只显示部分记录',
    'recovered-jsonl': '源日志含损坏行，仅继承可核实的记录；原文件未修改',
    'read-size': '状态文件超过 2 MiB，未打开。可从原档核对或另存较小的有效副本',
    'inactive-asset': '该原档不在当前资产中，请核对所选资料批次',
    'corrupt-object': '资产副本完整性校验失败，请核对并恢复完好的原档',
    'invalid-json': '原档不是有效的 JSON，请核对格式后重新导入',
  };
  const issueFor = asset => (code, pointer = '') => {
    out.issueCount++;
    if (out.issues.length<100)out.issues.push({code, source: asset ? origin(asset, pointer) : null,
      message: (descriptions[code] ?? '记录未能投影，原件仍在资产库')+' · '+(asset?.name ?? '本机小屋')+(pointer ? ' #'+pointer : '')});
  };
  for (const entries of group.ambiguous?.values() ?? [])for (const entry of entries)issueFor(entry)('ambiguous-world-file');
  const json = (leaf, project) => readJson(vault, files.get(leaf), issueFor, project);
  const baseState = cottageState(vault, group, issueFor, asset => {out.source = origin(asset);});
  const history = new Map();
  if (!roomOnly) {
    out.life = json('life.json', (v, asset, issue) => projectLife(v, asset, now, issue, id)) ?? out.life;
    out.settings = json('world.json', projectSettings);
    out.diaries = [...diaries(files, issueFor)];
    for (const record of importedHistory(vault, files, id, issueFor)) {
      if (!history.has(record.id))history.set(record.id, record);
    }
  }
  const base = digest('qx:base', baseState);
  const row = baseState ? db.prepare('SELECT n,changed,diff FROM qx_cottage_delta WHERE owner=? AND world=? AND base=?').get(owner, id, base) : null;
  const n = row?.n ?? 0;
  const diff = row ? JSON.parse(row.diff) : {};
  const current = {...baseState, inventory: [], furniture: [], ...diff};
  const issue = issueFor(files.get('cottage.json'));
  if (baseState) {
    // Deltas and receipts are bound to a single world baseline; never mix old changes into a new save.
    if (db.prepare('SELECT 1 FROM qx_cottage_delta WHERE owner=? AND world=? AND base!=? LIMIT 1').get(owner, id, base))issue('other-baseline-retained');
    out.revision = digest('qx:revision', id, base, n, files.get('cottage.json')?.batchId);
    const {inventory, furniture, ...live} = current;
    out.inventory = inventory;
    out.furniture = furniture;
    out.cottage = {...viewCottage(live, now), source: out.source};
    // 系统时钟早于上次存档时间时锁定写入，防止倒流时间戳破坏增量顺序。
    if (row?.changed>now)out.cottage.clockBehind = true;
    if (out.cottage.clockBehind)issue('clock-behind');
    if (roomOnly)return {out};
    const events = [...localHistory(db, owner, id, base, offset+limit)];
    for (const event of events)history.set(event.id, event);
    out.historyCount = n-events.length;
  }
  out.historyCount += history.size;
  out.history = [...history.values()].sort((a, b) => b.utc.localeCompare(a.utc) || (b.sequence ?? 0)-(a.sequence ?? 0) || a.id.localeCompare(b.id))
    .slice(offset, offset+limit);
  if (offset+limit<out.historyCount)out.nextOffset = offset+limit;
  return {out, current, diff, n, base};
}

export function readWorld(vault, options) {
  const {atomic, load, worldId} = open(vault, options);
  return atomic(() => load(worldId, options?.allowMissing === true).out, false);
}

// Gallery consumes this synchronously inside its own vault transaction, not through the paged World view.
export function* worldLinks(vault, kind, entries) {
  const {db, owner} = open(vault);
  const ignore = () => () => {};
  for (const group of collect(vault, db, owner, entries)) {
    if (kind !== 'experience')yield* diaries(group.files, ignore);
    if (kind === 'diary')continue;
    yield* importedHistory(vault, group.files, group.id, ignore);
    const base = cottageState(vault, group, ignore);
    if (base)yield* localHistory(db, owner, group.id, digest('qx:base', base), -1);
  }
}

function operate(state, now, action, value) {
  const at = iso(now);
  const {crop, pot, laundry, weather, inventory, furniture} = state;
  const where = (...choices) => {if (!choices.includes(state.at))fail('wrong-location');};
  const add = name => {
    const item = inventory.find(o => o.name === name);
    if (item) {if (item.count >= 9999)fail('inventory-full'); item.count++;}
    else {if (inventory.length >= 256)fail('inventory-full'); inventory.push({name, count: 1});}
  };
  const after = ms => iso(now+ms);
  const rain = weather.kind === 'rain';
  const setGrowth = () => {
    crop.growth = grownHours(state, now);
    crop.countedAt = at;
  };
  switch (action) {
    case 'go':{
      if (!Object.hasOwn(places, value))fail('unknown-place');
      if (state.at === value)fail('already-there');
      state.at = value; state.since = at;
      return '前往'+places[value];
    }
    case 'weather':{
      if (!weatherTypes.includes(value) || value === weather.kind)fail('invalid-weather');
      if (crop)setGrowth();
      state.weather = {kind: value, since: at};
      if (laundry && value === 'rain')laundry.dryAt = null;
      if (rain) {
        if (crop && crop.growth<48)crop.wateredUntil = after(24*HOUR);
        if (laundry && !laundry.dryAt)laundry.dryAt = after(3*HOUR);
      }
      return '天气转为'+({rain: '雨', sunny: '晴', cloudy: '阴'})[value];
    }
    case 'sow':
      where('garden');
      if (crop)fail('plot-occupied');
      state.crop = {name: value, sownAt: at, wateredUntil: after(24*HOUR), growth: 0, countedAt: at};
      return '播种：'+value;
    case 'water':
      where('garden');
      if (!crop || rain || grownHours(state, now) >= 48)fail('cannot-water');
      setGrowth();
      crop.wateredUntil = after(24*HOUR);
      return '给菜圃浇水';
    case 'harvest':
      where('garden');
      if (!crop || grownHours(state, now)<48)fail('not-ripe');
      add(crop.name);
      state.crop = null;
      return '收获：'+crop.name;
    case 'cook':
      where('kitchen');
      if (pot)fail('pot-occupied');
      state.pot = {dish: value, readyAt: after(25*60_000)};
      return '下锅：'+value;
    case 'eat':
      where('kitchen', 'table');
      if (!pot || now<utcMs(pot.readyAt))fail('not-ready');
      state.pot = null;
      return '用餐：'+pot.dish;
    case 'hang':
      where('line');
      if (laundry || rain)fail('cannot-hang');
      state.laundry = {dryAt: after(3*HOUR)};
      return '晾衣服';
    case 'collect':
      where('line');
      if (!laundry || (laundry.dryAt && utcMs(laundry.dryAt)>now))fail('not-ready');
      state.laundry = null;
      return laundry.dryAt ? '收下干衣物' : '下雨时收回湿衣物';
    case 'store':
      add(value); return '收入：'+value;
    case 'use':{
      const index = inventory.findIndex(o => o.name === value);
      if (index<0)fail('not-in-inventory');
      if (--inventory[index].count === 0)inventory.splice(index, 1);
      return '取用：'+value;
    }
    case 'decorate':{
      const item = furniture.find(o => o.name === value);
      if (item && item.at === state.at)fail('already-there');
      if (item)item.at = state.at;
      else {if (furniture.length >= 128)fail('furniture-full'); furniture.push({name: value, at: state.at});}
      return '在'+places[state.at]+'摆放：'+value;
    }
    default:fail('unknown-action');
  }
}

export function writeWorld(vault, change, options) {
  fields(change, 'worldId', 'revision', 'action', 'value', 'style');
  if (change.style !== undefined && (change.action !== 'sow' || typeof change.style !== 'string' ||
    (!Object.hasOwn(cropOptions, change.style) && !cropModel(change.style)))) fail();
  const {db, owner, atomic, load, now} = open(vault, options);
  const {worldId, action, revision} = change;
  if (typeof action !== 'string')fail();
  const usesValue = ['go', 'weather', 'sow', 'cook', 'store', 'use', 'decorate'].includes(action);
  if (!usesValue && change.value != null)fail();
  const value = usesValue ? clean(change.value, 120) : null;
  if (now >= 253402214400000-24*HOUR)fail('invalid-time');
  return atomic(() => {
    if (action === 'create') {
      if (revision !== 0 || worldId != null && !key(worldId) || !load(worldId).out.canCreate)fail('cannot-create');
      db.prepare('INSERT INTO qx_cottage_local VALUES(?,?,?)').run(owner, randomInt(1, 2**31), now);
      return load(localId(owner)).out;
    }
    if (!key(worldId))fail('missing-world');
    const {out, current, diff, n, base} = load(worldId);
    if (!out.cottage)fail('invalid-world');
    if (out.revision !== revision)fail('revision-conflict');
    if (out.cottage.clockBehind)fail('clock-behind');
    // Store changed properties only. The potentially large yard, history and source files are never recopied.
    const mutable = ['at', 'since', 'pot', 'crop', 'laundry', 'weather', 'inventory', 'furniture'];
    const prior = mutable.map(k => JSON.stringify(current[k]));
    const title = operate(current, now, action, value);
    if (change.style) current.crop.style = change.style;
    for (const [i, k] of mutable.entries()) {
      if (prior[i] !== JSON.stringify(current[k]))diff[k] = current[k];
    }
    db.prepare(`INSERT INTO qx_cottage_delta VALUES(?,?,?,?,?,?)
        ON CONFLICT(owner,world,base) DO UPDATE SET n=excluded.n,changed=excluded.changed,diff=excluded.diff`)
      .run(owner, worldId, base, n+1, now, JSON.stringify(diff));
    db.prepare('INSERT INTO qx_cottage_event VALUES(?,?,?,?,?,?)').run(owner, worldId, base, n+1, now, title);
    return load(worldId).out;
  });
}
