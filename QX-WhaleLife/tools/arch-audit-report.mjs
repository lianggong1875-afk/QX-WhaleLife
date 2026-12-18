const runtime = new Set(['production', 'production-host', 'host-production', 'frontend']);
const location = f => `${f.path ?? f.file}:${f.line ?? 1}${f.endLine > f.line ? '–' + f.endLine : ''}`;
const bySize = (a, b) => b.lines - a.lines || a.file.localeCompare(b.file);
const missingLiteral = ref => ref.spec !== null;
const group = (all, key) => {
  const out = new Map();
  for (const item of all) {
    const k = key(item);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(item);
  }
  return out;
};

export function summarize({revision, categories, rows, graph, evidence, hygiene}) {
  const production = rows.filter(r => runtime.has(r.cat));
  const functions = rows.flatMap(r => r.functions.map(f => ({...f, cat: r.cat}))).sort(bySize);
  const prodFunctions = functions.filter(f => runtime.has(f.cat));
  const total = {
    productionFiles: [...runtime].reduce((n, key) => n + (categories[key]?.files ?? 0), 0),
    productionCode: production.reduce((n, r) => n + r.lines.code, 0),
    functions: prodFunctions.length,
    long: prodFunctions.filter(f => f.lines > 120).length,
    veryLong: prodFunctions.filter(f => f.lines > 240).length,
    complexity: prodFunctions.reduce((n, f) => n + f.complexity, 0),
    duplicates: evidence.filter(f => f.locations.length > 1 && /duplicate|regex/.test(f.kind)).length,
    staticCycles: graph.staticCycles.length,
    unreferenced: graph.unreferencedExports.length,
  };
  const files = rows.map(r => ({file: r.file, cat: r.cat, ...r.lines, functions: r.functions.length}))
    .sort((a, b) => b.code - a.code || a.file.localeCompare(b.file));
  const parseWarnings = rows.filter(row => row.parseErrors?.length).map(row => ({file: row.file, errors: row.parseErrors}));
  const exports = rows.flatMap(row => row.exports.map(item => ({file: row.file, ...item})));
  return {revision, categories, total, files, functions, exports, graph, evidence, hygiene, parseWarnings};
}

const movedKey = f => [f.name, f.kind, f.fingerprint].join('\0');

function functionDelta(before, after, renames) {
  const id = (f, path = f.file) => [path, f.name, f.kind].join('\0');
  const old = group(before, f => id(f, renames.get(f.file) ?? f.file));
  const next = group(after, f => id(f));
  const added = [], removed = [], changed = [], moved = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = [...(old.get(key) ?? [])], b = [...(next.get(key) ?? [])];
    // Remove identical bodies before pairing same-named occurrences.
    for (let i = a.length - 1; i >= 0; i--) {
      const j = b.findIndex(f => a[i].fingerprint && f.fingerprint === a[i].fingerprint &&
        f.lines === a[i].lines && f.complexity === a[i].complexity && f.depth === a[i].depth &&
        f.parameters === a[i].parameters);
      if (j === -1) continue;
      if (a[i].file !== b[j].file) moved.push({before: a[i], after: b[j], basis: 'git-rename'});
      a.splice(i, 1); b.splice(j, 1);
    }
    if (a.length === 1 && b.length === 1) {
      changed.push({before: a[0], after: b[0], lines: b[0].lines - a[0].lines, complexity: b[0].complexity - a[0].complexity});
    } else {
      removed.push(...a); added.push(...b);
    }
  }
  const source = group(removed, movedKey), target = group(added, movedKey);
  const consumed = new Set();
  for (const [key, a] of source) {
    const b = target.get(key);
    if (a.length !== 1 || b?.length !== 1 || !a[0].fingerprint || a[0].file === b[0].file) continue;
    moved.push({before: a[0], after: b[0], basis: 'unique-name-and-identical-body'});
    consumed.add(a[0]); consumed.add(b[0]);
  }
  return {added: added.filter(f => !consumed.has(f)), removed: removed.filter(f => !consumed.has(f)), changed, moved};
}

export function compare(before, after, changes) {
  const renames = new Map(changes.filter(f => f.status === 'R').map(f => [f.before, f.after]));
  const mapPath = p => renames.get(p) ?? p;
  const edgeKey = (x, normalize) => JSON.stringify([normalize(x.from), normalize(x.to), x.dynamic]);
  const withOldPath = (a, b, key) => {
    const old = new Set(a.map(x => key(x, mapPath)));
    const current = new Set(b.map(x => key(x, p => p)));
    return {added: b.filter(x => !old.has(key(x, p => p))), removed: a.filter(x => !current.has(key(x, mapPath)))};
  };
  const functions = functionDelta(before.functions, after.functions, renames);
  return {
    files: changes,
    metrics: Object.fromEntries(Object.keys(after.total).map(k => [k, after.total[k] - before.total[k]])),
    functions,
    dependencies: withOldPath(before.graph.edges, after.graph.edges, edgeKey),
    unresolved: withOldPath(before.graph.unresolved, after.graph.unresolved,
      (x, norm) => JSON.stringify([norm(x.file), x.spec, x.dynamic, x.expressionKey])),
    staticCycles: withOldPath(before.graph.staticCycles, after.graph.staticCycles, (x, norm) => JSON.stringify(x.map(norm).sort())),
    exports: withOldPath(before.exports, after.exports, (x, norm) => JSON.stringify([norm(x.file), x.name])),
    unreferenced: withOldPath(before.graph.unreferencedExports, after.graph.unreferencedExports,
      (x, norm) => JSON.stringify([norm(x.file ?? x.path), x.name])),
    evidence: withOldPath(before.evidence, after.evidence, (x, norm) =>
      JSON.stringify([x.kind, x.key, x.locations.map(f => [norm(f.path ?? f.file), f.symbol]).sort()])),
    hygiene: withOldPath(before.hygiene, after.hygiene, (x, norm) => JSON.stringify([norm(x.path ?? x.file), x.kind, x.related?.map(norm).sort()])),
  };
}

const metrics = [
  ['生产 JS/TS 代码行', 'productionCode'], ['生产文件', 'productionFiles'], ['生产函数', 'functions'],
  ['超过 120 行', 'long'], ['超过 240 行', 'veryLong'], ['循环复杂度合计', 'complexity'],
  ['重复证据组', 'duplicates'], ['静态循环', 'staticCycles'], ['待核未引用导出', 'unreferenced'],
];
const named = f => `${location(f)} ${f.name}`;
const head = value => typeof value === 'string' ? value : value?.commit ?? '工作树';
const scope = path => path.includes('/') ? path.split('/')[0] : '.';

function priorities(candidate, delta) {
  const unresolved = delta?.unresolved.added ?? candidate.graph.unresolved;
  const edges = delta?.dependencies.added.filter(e => scope(e.from) !== scope(e.to) && runtime.has(candidate.files.find(f => f.file === e.from)?.cat)) ?? [];
  const functions = delta ? [
    ...delta.functions.changed.filter(f => f.complexity >= 3 || f.lines >= 25).map(f => [f.after, `Δ ${f.lines} 行 / 复杂度 ${f.complexity}`]),
    ...delta.functions.added.filter(f => f.complexity >= 10 || f.lines >= 80).map(f => [f, `新增 ${f.lines} 行 / 复杂度 ${f.complexity}`]),
  ].filter(([f]) => runtime.has(f.cat)).sort((a, b) => b[0].complexity - a[0].complexity) : candidate.functions.filter(f => runtime.has(f.cat)).slice(0, 3).map(f => [f, `${f.lines} 行 / 复杂度 ${f.complexity}`]);
  const evidence = delta?.evidence.added ?? candidate.evidence;
  const evidenceRank = e => (e.patternLength ?? (e.statementCount ?? 0) * 4) +
    Math.min(5, new Set(e.locations.map(f => f.path ?? f.file)).size);
  const pairs = evidence.filter(e => e.locations.length > 1).sort((a, b) => evidenceRank(b) - evidenceRank(a));
  const format = e => `${(e.reason ?? e.kind).replace(/。$/, '')}：${e.locations.slice(0, 3).map(location).join('、')}`;
  return [
    ...unresolved.filter(missingLiteral).slice(0, 4).map(ref => `本地字面量依赖缺失：${location(ref)} → ${JSON.stringify(ref.spec)}`),
    ...(delta?.staticCycles.added ?? candidate.graph.staticCycles).slice(0, 2).map(c => `静态循环：${c.join('、')}`),
    ...functions.slice(0, 3).map(([f, note]) => `${named(f)}（${note}）`),
    ...pairs.slice(0, 3).map(format),
    ...unresolved.filter(ref => !missingLiteral(ref)).slice(0, 1).map(ref => `动态表达式无法静态解析：${location(ref)}`),
    ...(delta?.functions.moved ?? []).filter(f => f.basis !== 'git-rename' && f.after.lines >= 30).slice(0, 2)
      .map(f => '同体函数搬移待核：' + named(f.before) + ' → ' + named(f.after)),
    ...edges.slice(0, 2).map(e => `跨目录依赖：${e.from} → ${e.to}`),
    ...evidence.filter(e => e.locations.length === 1).slice(0, 2).map(format),
    ...(delta?.hygiene.added ?? candidate.hygiene).slice(0, 2).map(h => `${h.reason ?? h.kind}：${location(h)}`),
  ].slice(0, delta ? 10 : 5);
}

function section(title, {baseline, candidate, delta}) {
  const out = [
    `## ${title}`,
    baseline ? `\n基线 \`${head(baseline.revision)}\` → 候选 \`${head(candidate.revision)}\`\n` : `\n候选 \`${head(candidate.revision)}\`\n`,
    delta ? '| 指标 | 基线 | 候选 | 变化 |\n| --- | ---: | ---: | ---: |' : '| 指标 | 值 |\n| --- | ---: |',
    ...metrics.map(([label, key]) => delta ?
      `| ${label} | ${baseline.total[key]} | ${candidate.total[key]} | ${delta.metrics[key] > 0 ? '+' : ''}${delta.metrics[key]} |` :
      `| ${label} | ${candidate.total[key]} |`),
  ];
  if (delta) {
    const count = s => delta.files.filter(x => x.status === s).length;
    const carried = delta.functions.moved.filter(f => f.basis === 'git-rename').length;
    out.push(`\n文件：新增 ${count('A')}，删除 ${count('D')}，重命名 ${count('R')}，修改 ${count('M')}，类型变化 ${count('T')}。随 Git 重命名保留的函数 ${carried}，另有跨文件同体候选 ${delta.functions.moved.length - carried}。`);
    out.push(`显式运行时导出：新增 ${delta.exports.added.length}、删除 ${delta.exports.removed.length}。`);
    const {added, removed} = delta.unresolved;
    const missingAdded = added.filter(missingLiteral).length, missingRemoved = removed.filter(missingLiteral).length;
    out.push(`本地字面量缺失：新增 ${missingAdded}、消除 ${missingRemoved}；动态表达式不可静态判断：新增 ${added.length - missingAdded}、消除 ${removed.length - missingRemoved}。`);
    out.push(`已不再命中：相似/结构线索 ${delta.evidence.removed.length}，静态循环 ${delta.staticCycles.removed.length}，待核导出 ${delta.unreferenced.removed.length}。不等同于已确认修复。`);
  }
  if (candidate.parseWarnings.length) out.push('\n注意：' + candidate.parseWarnings.length + ' 个文件有解析诊断，部分统计可能不全。');
  const items = priorities(candidate, delta);
  if (items.length) out.push('\n### 优先人工审查\n', ...items.map((row, i) => `${i + 1}. ${row}`));
  else if (delta) out.push('\n未发现本次新增的优先审查线索。');
  return out.join('\n');
}

export function markdown({product, host, repositoryHygiene}) {
  return [
    product.delta ? '# QX 增量代码审计' : '# QX 全仓代码审计',
    section('产品', product),
    host ? section('自主宿主', host) : '未提供宿主检出；宿主源码不计入本次统计。',
    ...(repositoryHygiene.length ? ['产品目录之外有 ' + repositoryHygiene.length + ' 条仓库卫生线索，详见 JSON。'] : []),
    '未引用、相似块和复杂度仅供人工确认。动态注册、外部调用和无法解析的依赖可能漏报；完整位置与计数见 `--json`。',
  ].join('\n\n');
}
