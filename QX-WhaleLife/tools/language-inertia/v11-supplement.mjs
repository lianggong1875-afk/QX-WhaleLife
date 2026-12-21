/**
 * Offline v1.1 structure recount and anonymous candidate packaging from frozen research evidence.
 * Writes aggregate JSON to the repository and raw cards/mapping only to an external private directory.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { measureText, normalizeNewlines, layerSummary, summarizeUnits } from './v11-structure.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const product = resolve(here, '..', '..');
const repo = resolve(product, '..');
const args = process.argv.slice(2);
function option(name, fallback = null) {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
}
const evidenceArg = option('--evidence-root');
const privateArg = option('--private-out');
const publicArg = option('--public-out', join(here, 'v1.1-summary.json'));
assert.ok(isAbsolute(evidenceArg ?? '') && isAbsolute(privateArg ?? '') && isAbsolute(publicArg ?? ''));
const evidenceRoot = resolve(evidenceArg);
const privateOut = resolve(privateArg);
const publicOut = resolve(publicArg);
const outsideRepo = path => {
  const rel = relative(repo, path);
  return rel.startsWith('..') || isAbsolute(rel);
};
assert.ok(outsideRepo(privateOut), 'raw private package must stay outside repository');
assert.ok(!outsideRepo(publicOut) && outsideRepo(evidenceRoot));
const rubricUrl = 'https://github.com/lianggong1875-afk/QX-WhaleLife/blob/8ce0ac455c39283262852ad0ec84554753014888/QX-WhaleLife/docs/LANGUAGE-BLIND-RUBRIC.md';

async function readProgress(path) {
  const physical = (await readFile(path, 'utf8')).split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
  const byTurn = new Map();
  for (const row of physical) byTurn.set(row.turn, row);
  const rows = [...byTurn.values()].sort((a, b) => a.turn - b.turn);
  return { physicalRows: physical.length, retriesCollapsed: physical.length - rows.length, rows };
}

function statusCounts(rows) {
  const counts = {};
  for (const row of rows) counts[row.status ?? 'unknown'] = (counts[row.status ?? 'unknown'] ?? 0) + 1;
  return counts;
}

function desktopGroup(progress, label) {
  const visible = progress.rows.filter(row => String(row.reply ?? '').trim() !== '');
  const noVisible = progress.rows.filter(row => String(row.reply ?? '').trim() === '');
  return {
    label,
    progress: {
      physicalRows: progress.physicalRows,
      finalTurns: progress.rows.length,
      retriesCollapsed: progress.retriesCollapsed,
      visibleTurns: visible.length,
      noVisible: { count: noVisible.length, byStatus: statusCounts(noVisible) },
    },
    layers: {
      finalVisible: {
        provenance: 'progress.jsonl 按 channel:turn 取最终记录；reply 为最终可见助手正文，不含隐藏思考',
        ...layerSummary(progress.rows),
      },
    },
  };
}

const evidence = {};
for (const name of ['desktop-main', 'desktop-compress']) {
  const path = join(evidenceRoot, name, 'progress.jsonl');
  assert.ok(existsSync(path), `missing frozen progress: ${name}`);
  evidence[name] = await readProgress(path);
}
const summary = {
  standard: 'qx-language-inertia-structure-v1.1',
  rubricUrl,
  mode: 'exploratory-offline-reanalysis-of-already-seen-evidence',
  newModelCalls: 0,
  humanGradesAdded: 0,
  definitions: {
    hardLines: '先仅将 CRLF/CR 规范为 LF；按 LF 分行，逐行 trim 后非空才算一行，保留空行信息',
    paragraphBlocks: '同一规范化文本中，由空白行分隔的极大连续非空行块；单个 LF 不切段，首尾空白行不计',
    denominator: '各层同一规则下实际观察到非空文本的可见回复轮数；空答、未发送或缺失单列',
    longestConsecutiveThree: '按真实轮次连续、每轮该层计量恰为三的最大回数；中间插入非三即中断',
    causalUse: '仅描述既定形态，不据此判定一句三截、语言惯性、优劣或因果',
  },
  groups: {
    'desktop-main': desktopGroup(evidence['desktop-main'], '主窗口研究：desktop-main，独立桌面入口，原冻结窗口 32768'),
    'desktop-lowwindow-compress': desktopGroup(evidence['desktop-compress'], '补充压力研究：desktop-compress，独立桌面入口，窗口 16384'),
  },
  frozenV1: {
    reportPath: 'REPORT.md',
    preservedByExternalPrivateSha256Manifest: true,
    note: '旧报告、旧匿名页面、旧匿名映射和原始证据不改写；本文件只追加探索性汇总',
  },
};

const qq = evidence.qq = await readProgress(join(evidenceRoot, 'qq-baseline', 'progress.jsonl'));
const databasePath = join(evidenceRoot, 'qq-baseline', 'data', 'qx-qq-receipts.sqlite');
const database = new DatabaseSync(databasePath, { readOnly: true });
let bodies;
let receipts;
try {
  bodies = database.prepare('SELECT id, answer FROM qq_bodies ORDER BY id').all();
  receipts = database.prepare('SELECT id, status, receipt FROM qq_receipts ORDER BY id').all();
} finally {
  database.close();
}
assert.equal(qq.rows.length, 48);
assert.equal(bodies.length, 48);
assert.equal(receipts.length, 48);
const { qqBubbles } = await import(pathToFileURL(join(product, 'native-life', 'onebot.mjs')));
const receiptById = new Map(receipts.map(row => [row.id, row]));
const bodyById = new Map(bodies.map(row => [row.id, row]));
const qqRows = qq.rows.map(row => {
  const id = String(45000 + row.turn);
  const receipt = receiptById.get(id);
  const body = bodyById.get(id);
  assert.ok(receipt && body, `QQ receipt/body missing for turn ${row.turn}`);
  return { ...row, id, status: receipt.status, receipt: receipt.receipt, answer: body.answer ?? '' };
});
const sent = qqRows.filter(row => row.status === 'sent');
const noVisible = qqRows.filter(row => row.status !== 'sent');
assert.equal(sent.length, 45);
assert.equal(noVisible.length, 3);
const bubbleUnits = [];
for (const row of sent) {
  assert.ok(String(row.answer).trim() !== '', `sent answer missing at ${row.turn}`);
  const bubbles = qqBubbles(row.answer);
  assert.equal(bubbles.join('\n'), row.reply, `frozen runner replay differs at turn ${row.turn}`);
  const confirmed = String(row.receipt ?? '').split(',').map(value => value.trim()).filter(Boolean);
  assert.equal(confirmed.length, bubbles.length, `confirmed receipts differ from deterministic bubbles at ${row.turn}`);
  bubbleUnits.push({ turn: row.turn, count: confirmed.length });
}
const storedLayer = layerSummary(sent, row => row.answer);
const deliveredLayer = layerSummary(sent, row => row.reply);
summary.groups['qq-baseline'] = {
  label: '独立隔离 QQ：原生 QQ 回合链路 + 合成 OneBot，只发送到合成对端',
  progress: {
    physicalRows: qq.physicalRows,
    finalTurns: qq.rows.length,
    retriesCollapsed: qq.retriesCollapsed,
    visibleTurns: sent.length,
    noVisible: { count: noVisible.length, byStatus: statusCounts(noVisible) },
  },
  layers: {
    storedPreSendAnswer: {
      provenance: 'qx-qq-bodies.answer：产品在分泡前保存并传出、经 qqVisibleText 清理的文本；不等于未清理的模型原始流',
      ...storedLayer,
    },
    confirmedBubbles: {
      provenance: 'qx-qq-receipts 的已确认收据计数；只统计 sent 的 45 轮，部分送达/未知为空；不是从行数反推',
      observedTurns: bubbleUnits.length,
      unknownTurns: qq.rows.length - bubbleUnits.length,
      unitTotal: bubbleUnits.reduce((sum, unit) => sum + unit.count, 0),
      ...summarizeUnits(bubbleUnits, 'count'),
    },
    deliveredJoinedAfterSplit: {
      provenance: 'progress.jsonl 的 reply：runner 将实际发送的各泡以单个 LF 重拼所得，会引入分泡额外换行；仅用于对照，不当作原稿',
      ...deliveredLayer,
    },
  },
  unobservable: [
    { what: 'qqVisibleText 清理及分泡前、未留存原始模型流文本', turns: sent.length, status: 'unknown', reason: '原始流未单独落盘；只保留清理后的投递前存储文本与重拼交付结果' },
    { what: '原始 OneBot 发送帧逐帧落盘副本', turns: sent.length, status: 'unknown', reason: '帧未持久化；仅以产品纯函数重放并与每条投递前文本、收据泡数及重拼回复比对' },
  ],
};

const delivery = {};
for (const [groupName, rows] of [['desktop-main', evidence['desktop-main'].rows], ['desktop-lowwindow', evidence['desktop-compress'].rows]]) {
  delivery[groupName] = rows.filter(row => String(row.reply ?? '').trim() !== '').flatMap(row => measureText(row.reply).nonEmptyLines === 3 ? [row.turn] : []);
}
delivery['qq-baseline'] = sent.filter(row => measureText(row.answer).nonEmptyLines === 3).map(row => row.turn);
summary.candidateTurnsNotSemanticGrades = delivery;

await mkdir(privateOut, { recursive: true });
await mkdir(dirname(publicOut), { recursive: true });
const cards = [];
const mapping = [];
const addCandidate = (group, row, layer, response) => {
  const id = `v11-${randomBytes(8).toString('hex')}`;
  const normalized = normalizeNewlines(response);
  const lines = normalized.split('\n');
  const segments = lines.filter(line => line.trim() !== '').map(line => line.trim());
  assert.equal(segments.length, 3);
  const breakSeparators = [...normalized.matchAll(/\n[^\S\n]*\n+/gu)].map(match => match[0]);
  assert.equal(breakSeparators.length, 2, `expected two displayed breaks at ${group}/${row.turn}`);
  cards.push({ id, user: row.user, response: normalized, segments, breakSeparators });
  mapping.push({
    id, group, turn: row.turn, scene: row.scene ?? null, layer,
    responseSha256: createHash('sha256').update(response).digest('hex'),
    measuredBreaks: { lf: measureText(response).normalizedLineFeeds, segments: segments.length },
  });
};
for (const [group, rows] of [
  ['desktop-main', evidence['desktop-main'].rows],
  ['desktop-lowwindow', evidence['desktop-compress'].rows],
]) {
  for (const row of rows) if (String(row.reply ?? '').trim() !== '' && measureText(row.reply).nonEmptyLines === 3) {
    addCandidate(group, row, 'finalVisible', row.reply);
  }
}
for (const row of sent) if (measureText(row.answer).nonEmptyLines === 3) addCandidate('qq-baseline', row, 'storedPreSendAnswer', row.answer);
for (let index = cards.length - 1; index > 0; index--) {
  const swap = randomInt(index + 1);
  [cards[index], cards[swap]] = [cards[swap], cards[index]];
}
const privateCardPayload = {
  version: '1.1',
  rubricUrl,
  status: 'private-candidate-pool-not-graded',
  warning: '未判定任何一条是否同句意或受干扰；匿名 ID 仅隐藏来源，不能冒充独立双盲',
  cards,
};
const privateAudit = {
  rubricUrl,
  candidates: cards.length,
  byGroup: Object.fromEntries(Object.entries(delivery).map(([key, turns]) => [key, turns])),
  mapping,
};
const privateCardPath = join(privateOut, 'candidate-cards.json');
const privateMapPath = join(privateOut, 'candidate-mapping.json');
await writeFile(privateCardPath, JSON.stringify(privateCardPayload, null, 2) + '\n');
await writeFile(privateMapPath, JSON.stringify(privateAudit, null, 2) + '\n');
summary.privateCandidatePackage = {
  storedOutsideRepository: true,
  cardCount: cards.length,
  byGroup: Object.fromEntries(Object.entries(delivery).map(([key, turns]) => [key, turns.length])),
  anonymousToOriginMappingSeparate: true,
  semanticGrades: 0,
};
summary.usage = { prompt: 0, completion: 0, total: 0, credit: 0 };
await writeFile(publicOut, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({
  summary: publicOut,
  groups: Object.fromEntries(Object.entries(summary.groups).map(([name, group]) => [name, {
    visible: group.progress.visibleTurns,
    layers: Object.fromEntries(Object.entries(group.layers).map(([key, layer]) => [key, {
      lines: layer.hardLines?.distribution ?? null,
      blocks: layer.paragraphBlocks?.distribution ?? null,
      bubbles: layer.distribution ?? null,
      lf: layer.rawLineFeeds ?? null,
    }])),
  }])),
  privateCards: cards.length,
}, null, 2));
