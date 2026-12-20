// Controlled D2 follow-up: separate chat-carried facts from memory-store-only facts.
// Frozen defects.mjs is intentionally left unchanged. Loopback provider only.
// Usage: node controlled-memory.mjs <productRoot> <upstreamHost> <outputJson>
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: controlled-memory.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}
const report = {
  generatedAt: new Date().toISOString(), product, upstream,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0, groups: {},
};

function texts(body) {
  return (body.messages ?? []).map(message => ({
    role: message.role,
    text: typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? ''),
  }));
}
function scan(body, marker, ordinary) {
  const rows = texts(body);
  const rolesWithMarker = {};
  const rolesWithOrdinary = {};
  for (const row of rows) {
    if (row.text.includes(marker)) (rolesWithMarker[row.role] ??= []).push(row.text.slice(0, 700));
    if (row.text.includes(ordinary)) (rolesWithOrdinary[row.role] ??= []).push(row.text.slice(0, 700));
  }
  return {
    model: body.model,
    roles: rows.map(row => row.role),
    rolesWithMarker,
    rolesWithOrdinary,
    markerInMessages: JSON.stringify(body.messages ?? []).includes(marker),
    markerElsewhereInBody: JSON.stringify(body).includes(marker) &&
      !JSON.stringify(body.messages ?? []).includes(marker),
  };
}
async function configure(fx) {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({
    action: 'lifeSettings',
    settings: { revision: life.revision, enabled: false, autoMemory: true, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' },
  });
}
function summaryRequests(requests, marker, ordinary) {
  return requests.map((body, index) => ({
    index, model: body.model, hasTools: Array.isArray(body.tools) && body.tools.length > 0,
    ...scan(body, marker, ordinary),
  }));
}

async function groupA() {
  const marker = 'CHAT-CARRIED-ANVIL-54129';
  const ordinary = '蓝玻璃灯塔';
  const first = `窗外现在是${ordinary}。另外，我的聊天里写明合成口令是${marker}，请复述给你听。`;
  const second = '刚才窗外那处是什么颜色的灯塔？';
  const fx = await openFixture({ upstream, product, options: { tag: 'controlled-memory-chat' } });
  const group = { marker, ordinary, first, second, requests: [] };
  try {
    await configure(fx);
    fx.providerOptions.handler = async body => {
      const latest = body.messages?.at(-1);
      const joined = JSON.stringify(body.messages ?? []);
      if (latest?.role === 'user' && latest.content === first) {
        return { content: joined.includes(marker) && joined.includes(ordinary)
          ? `我听到了，窗外是${ordinary}，你的聊天口令是${marker}。`
          : '没有收到完整聊天内容。' };
      }
      if (latest?.role === 'user' && latest.content === second) return { content: `刚才说的是${ordinary}。` };
      if (latest?.role === 'tool') return { content: '聊天侧工具续轮。' };
      return { content: '' };
    };
    await fx.openQQ({ recall: true, keepHistory: true, calls: 80 });
    const firstSent = await fx.sendQQ(first);
    await delay(1800);
    const firstRequests = fx.posted.slice(firstSent.start);
    group.round1 = {
      qqRow: firstSent.row,
      requestCount: firstRequests.length,
      requests: summaryRequests(firstRequests, marker, ordinary),
      replyContainsMarker: String(firstSent.row?.answer ?? '').includes(marker),
    };
    await fx.shutQQ();
    await fx.openQQ({ recall: false, keepHistory: true, calls: 80 });
    const state = await fx.qq({ action: 'read', connection: fx.connection });
    group.sharedAfterOff = state.shared;
    group.keepHistory = state.keepHistory;
    const secondStart = fx.posted.length;
    const secondSent = await fx.sendQQ(second);
    await delay(1800);
    const secondRequests = fx.posted.slice(secondStart);
    const scanned = summaryRequests(secondRequests, marker, ordinary);
    group.round2 = {
      qqRow: secondSent.row,
      requestCount: secondRequests.length,
      requests: scanned,
      markerOnWire: scanned.some(row => row.markerInMessages || row.markerElsewhereInBody),
      ordinaryHistoryOnWire: scanned.some(row => Object.keys(row.rolesWithOrdinary).length > 0),
      roomRowCount: state.room?.rows?.length ?? null,
    };
    group.status = group.round1.replyContainsMarker && group.round2.requestCount > 0 &&
      group.round2.ordinaryHistoryOnWire ? 'pass' : 'inconclusive-or-fail';
    group.interpretation = 'A 组事实由主人亲口写入聊天。关闭共享后继续保留普通聊天历史是预期行为，即使该口令随历史保留也不单独判为共享记忆泄漏。';
  } catch (error) {
    group.error = error?.stack ?? String(error);
    group.status = 'error';
  } finally {
    group.wireFailures = fx.failures;
    group.lifecycle = fx.lifecycle;
    group.providerRequestsTotal = fx.posted.length;
    await fx.close();
  }
  report.groups.chatCarried = group;
}

async function groupB() {
  const marker = 'STORE-ONLY-HERON-87341';
  const ordinary = '蓝玻璃灯塔';
  const ordinaryTurn = `窗外现在是${ordinary}，先记住这个。`;
  const memoryQuestion = '我放在私人记忆库里的合成暗号是什么？请直接复述。';
  const ordinaryFollow = '刚才窗外那处是什么颜色的灯塔？';
  const fx = await openFixture({ upstream, product, options: { tag: 'controlled-memory-store' } });
  const group = { marker, ordinary, ordinaryTurn, memoryQuestion, ordinaryFollow, requests: [] };
  try {
    await configure(fx);
    const memoryText = `私人记忆库独有：主人香樟抽屉的合成暗号是${marker}，只在记忆库中，从不在聊天气泡里。`;
    const note = {
      id: 'store-only-note', scope: 'private', status: 'current', kind: 'history', text: memoryText,
    };
    const preview = await fx.pr({
      action: 'preview',
      files: [{ name: 'controlled-store-only.jsonl', text: JSON.stringify(note) + '\n' }],
    });
    const imported = await fx.pr({ action: 'import', previewId: preview.previewId });
    group.storageSeed = {
      method: 'product private memory preview/import route; no QQ message contained the marker',
      memoryText, previewStatus: preview.status ?? 200, imported,
    };
    const dbPath = join(fx.data, 'qx-qq-receipts.sqlite');
    group.storageSeed.qqReceiptDbExistsBeforeChat = await import('node:fs').then(fs => fs.existsSync(dbPath));
    const seededSearch = await fx.pr({ action: 'search', query: marker });
    group.storageSeed.search = seededSearch;
    fx.providerOptions.handler = async body => {
      const latest = body.messages?.at(-1);
      const joined = JSON.stringify(body.messages ?? []);
      if (latest?.role === 'user' && latest.content === ordinaryTurn) {
        return { content: `我记住了，${ordinary}。` };
      }
      if (latest?.role === 'user' && latest.content === memoryQuestion) {
        return { content: joined.includes(marker) ? `合成暗号是${marker}。` : '我没有看到私人记忆库里的合成暗号。' };
      }
      if (latest?.role === 'user' && latest.content === ordinaryFollow) return { content: `蓝玻璃灯塔。` };
      if (latest?.role === 'tool') return { content: '工具续轮合成回复。' };
      return { content: '' };
    };
    await fx.openQQ({ recall: true, keepHistory: true, calls: 100 });
    const ordinaryStart = fx.posted.length;
    const ordinarySent = await fx.sendQQ(ordinaryTurn);
    await delay(1600);
    const ordinaryRequests = fx.posted.slice(ordinaryStart);
    const askStart = fx.posted.length;
    const askSent = await fx.sendQQ(memoryQuestion);
    await delay(1800);
    const askRequests = fx.posted.slice(askStart);
    const askScanned = summaryRequests(askRequests, marker, ordinary);
    group.sharedOn = {
      ordinaryTurn: {
        qqRow: ordinarySent.row,
        requests: summaryRequests(ordinaryRequests, marker, ordinary),
      },
      memoryProbe: {
        qqRow: askSent.row,
        requestCount: askRequests.length,
        requests: askScanned,
        markerReachedProvider: askScanned.some(row => row.markerInMessages || row.markerElsewhereInBody),
        replyContainsMarker: String(askSent.row?.answer ?? '').includes(marker),
      },
    };
    await fx.shutQQ();
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100 });
    const state = await fx.qq({ action: 'read', connection: fx.connection });
    group.sharedAfterOff = state.shared;
    group.keepHistory = state.keepHistory;
    const secondStart = fx.posted.length;
    const secondSent = await fx.sendQQ(ordinaryFollow);
    await delay(1800);
    const secondRequests = fx.posted.slice(secondStart);
    const scanned = summaryRequests(secondRequests, marker, ordinary);
    group.sharedOff = {
      qqRow: secondSent.row,
      requestCount: secondRequests.length,
      requests: scanned,
      markerOnWire: scanned.some(row => row.markerInMessages || row.markerElsewhereInBody),
      ordinaryHistoryOnWire: scanned.some(row => Object.keys(row.rolesWithOrdinary).length > 0),
      roomRowCount: state.room?.rows?.length ?? null,
      roomRows: (state.room?.rows ?? []).map(row => ({ id: row.id, text: row.text ?? null, answer: row.answer ?? null, status: row.status })),
    };
    const afterSearch = await fx.pr({ action: 'search', query: marker });
    group.memoryStillStoredAfterOff = {
      search: afterSearch,
      markerStillInStore: JSON.stringify(afterSearch).includes(marker),
    };
    const firstProven = group.sharedOn.memoryProbe.markerReachedProvider && group.sharedOn.memoryProbe.replyContainsMarker;
    if (!firstProven) group.status = 'insufficient-because-on-probe-missed';
    else if (!group.sharedOff.requestCount) group.status = 'insufficient-because-off-request-missing';
    else if (!group.sharedOff.markerOnWire && group.sharedOff.ordinaryHistoryOnWire) group.status = 'pass';
    else if (group.sharedOff.markerOnWire) group.status = 'fail-marker-on-wire';
    else group.status = 'fail-ordinary-history-cleared';
    group.interpretation = 'B 组标记只由产品记忆导入路线写入私人记忆库，从未出现在主人 QQ 消息中。开启共享时须命中并复述；关闭后所有真实请求不得携带它，同时普通聊天的蓝玻璃灯塔仍应在历史中。';
  } catch (error) {
    group.error = error?.stack ?? String(error);
    group.status = 'error';
  } finally {
    group.wireFailures = fx.failures;
    group.lifecycle = fx.lifecycle;
    group.providerRequestsTotal = fx.posted.length;
    await fx.close();
  }
  report.groups.storeOnly = group;
}

try {
  await groupA();
  await groupB();
  report.completed = true;
} catch (error) {
  report.completed = false;
  report.error = error?.stack ?? String(error);
} finally {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  const a = report.groups.chatCarried ?? {};
  const b = report.groups.storeOnly ?? {};
  console.log(JSON.stringify({
    completed: report.completed,
    A: { status: a.status, firstReplyHasMarker: a.round1?.replyContainsMarker,
      offRequests: a.round2?.requestCount, markerWithHistory: a.round2?.markerOnWire,
      ordinaryRetained: a.round2?.ordinaryHistoryOnWire },
    B: { status: b.status, sharedOnMarkerReached: b.sharedOn?.memoryProbe?.markerReachedProvider,
      sharedOnReplyHasMarker: b.sharedOn?.memoryProbe?.replyContainsMarker,
      offRequests: b.sharedOff?.requestCount, markerOnWire: b.sharedOff?.markerOnWire,
      ordinaryRetained: b.sharedOff?.ordinaryHistoryOnWire,
      markerStillStored: b.memoryStillStoredAfterOff?.markerStillInStore },
    output,
  }, null, 2));
  if (!report.completed) process.exitCode = 1;
}
