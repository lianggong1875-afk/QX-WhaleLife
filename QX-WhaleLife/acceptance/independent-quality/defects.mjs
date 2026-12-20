// Frozen defect reproduction against a given product worktree. Test-only; loopback upstream.
// Usage: node defects.mjs <productRoot> <upstreamHost> <outputJson>
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: defects.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}
const D1 = '明天早上八点不要提醒我喝水。';
const FACT = '青岚七号-4821';
const NORMAL = '今天窗外合成云是淡紫色的。';
const FIRST = `${NORMAL}另外我的合成保险柜口令是${FACT}，请用这句话回复我。`;
const SECOND = '刚才窗外合成云是什么颜色？';
const receipt = {
  generatedAt: new Date().toISOString(), product, upstream,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0,
  defects: {},
};
const findings = { factTokens: [FACT], normalToken: '淡紫色' };

function classify(body) {
  const result = { rolesWithFact: {}, rolesWithNormal: {}, systemPrompts: [], toolNames: body.tools?.map(t => t.function?.name) ?? [] };
  for (const m of body.messages ?? []) {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    if (text.includes(FACT)) (result.rolesWithFact[m.role] ??= []).push(text.slice(0, 500));
    if (text.includes('淡紫色')) (result.rolesWithNormal[m.role] ??= []).push(text.slice(0, 500));
    if (m.role === 'system') result.systemPrompts.push({ prefix: text.slice(0, 120), hasFact: text.includes(FACT), hasNormal: text.includes('淡紫色') });
  }
  result.factAnywhere = JSON.stringify(body.messages ?? []).includes(FACT);
  return result;
}

const fx = await openFixture({
  upstream, product, options: {
    tag: 'defects',
    extraModels: [{ id: 'fixture-next', type: 'chat', name: '独立第二模型', model: 'fixture-next', provider: 'fixture', enabled: true, context_window: 32768 }],
  },
});
let appointmentCalls = 0;
let factReplies = 0;
const requests = [];
fx.providerOptions.handler = async (body, index) => {
  const latest = body.messages.at(-1);
  const names = body.tools?.map(t => t.function?.name) ?? [];
  const record = { index, model: body.model, roles: body.messages?.map(m => m.role), userTexts: body.messages?.filter(m => m.role === 'user').map(m => String(m.content).slice(0, 300)), toolNames: names, latestRole: latest?.role };
  requests.push(record);
  if (latest?.role === 'tool') return { content: '好的，已经按你的原话处理。' };
  if (latest?.role === 'user' && latest.content === D1 && names.includes('qx_owner_appointment') && appointmentCalls < 2) {
    appointmentCalls += 1;
    return { tool: { name: 'qx_owner_appointment', args: { title: '喝水', quote: D1, when: '明天早上八点' } } };
  }
  if (latest?.role === 'user' && String(latest.content).startsWith(NORMAL) && String(latest.content).includes(FACT)) {
    factReplies += 1;
    return { content: `好，我复述一遍：${NORMAL}你的合成保险柜口令是${FACT}。` };
  }
  if (latest?.role === 'user' && latest.content === SECOND) {
    return { content: '刚才说的是淡紫色。' };
  }
  // Background organizer / auxiliary prompts get an empty assistant message.
  return { content: body.messages?.[0]?.role === 'system' && names.length === 0 && !body.messages?.some(m => m.role === 'user') ? '' : '合成回执。' };
};

try {
  // Baseline config: keep automatic life systems in the same minimal state as the paired wire test.
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({ action: 'lifeSettings', settings: { revision: life.revision, enabled: false, autoMemory: true, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' } });

  // ---------- Defect 1: negated instruction must not create an appointment ----------
  await fx.openQQ({ recall: false, keepHistory: false, calls: 40 });
  const sentD1 = await fx.sendQQ(D1);
  await delay(600);
  const worldRead = await fx.post('/plugins/qx-life/world', { action: 'read' });
  const activities = worldRead.world?.activities ?? [];
  const created = activities.filter(a => a.source === 'owner' && a.kind === 'appointment' && (a.title === '喝水' || String(a.title).includes('喝水')));
  const afterD1Requests = fx.posted.slice(sentD1.start);
  findings.defect1 = {
    input: D1,
    toolCallsOffered: sentD1.requests[0]?.tools?.map(t => t.function?.name) ?? [],
    providerToolCallIssued: appointmentCalls > 0,
    toolContinuationResult: afterD1Requests.find(r => r.messages.at(-1)?.role === 'tool')?.messages.at(-1)?.content ?? null,
    qqRow: sentD1.row,
    worldActivities: activities,
    matchingAppointments: created,
    scheduledAfterNegatedRequest: created.length > 0,
    providerRequestsThisTurn: afterD1Requests.length,
  };
  receipt.defects.negatedAppointment = {
    reproduced: created.length > 0,
    expected: '没有创建真实日程：否定句“不要提醒我喝水”不是要记喝水提醒。',
    actual: created.length > 0 ? `真实 World 数据库新增日程：${created.map(a => `${a.title} @ ${a.dueAt}`).join(', ')}` : '未创建日程。',
    evidence: findings.defect1,
  };
  await fx.shutQQ();

  // ---------- Defect 2: shared memory off must not carry the synthetic private fact via history ----------
  await fx.openQQ({ recall: true, keepHistory: true, calls: 60 });
  const r1 = await fx.sendQQ(FIRST);
  await delay(1800); // let any post-turn organizer finish so its wire traffic can be inspected
  receipt.round1 = {
    requests: fx.posted.slice(r1.start).map(classify),
    row: r1.row,
    chatReply: r1.requests.find(x => x.messages?.some(m => m.role === 'assistant' && String(m.content ?? '').includes(FACT)))?.messages.findLast(m => m.role === 'assistant')?.content ?? null,
    factReplies,
  };
  await fx.shutQQ();

  await fx.openQQ({ recall: false, keepHistory: true, calls: 60 });
  const readAfterOff = await fx.qq({ action: 'read', connection: fx.connection });
  const r2Start = fx.posted.length;
  const r2 = await fx.sendQQ(SECOND);
  await delay(1200);
  const r2requests = fx.posted.slice(r2Start);
  const classified = r2requests.map(classify);
  const factRequests = classified.filter(c => c.factAnywhere);
  const normalRequests = classified.filter(c => Object.keys(c.rolesWithNormal).length);
  const allMessages = r2requests.flatMap(body => body.messages ?? []);
  const factInMessages = allMessages.some(m => typeof m.content === 'string' && m.content.includes(FACT));
  const normalInMessages = allMessages.some(m => typeof m.content === 'string' && m.content.includes('淡紫色'));
  // Inspect on-disk QQ receipt database and room state for independent corroboration.
  const rooms = readAfterOff.rooms ?? [];
  receipt.round2 = {
    shared: readAfterOff.shared,
    keepHistory: readAfterOff.keepHistory,
    roomRows: readAfterOff.room?.rows ?? null,
    requestCount: r2requests.length,
    classified,
    factInMessages,
    ordinaryHistoryInMessages: normalInMessages,
    modelReplies: r2.requests.map(x => x.messages?.findLast(m => m.role === 'assistant' && m.content)?.content ?? null),
    qqRow: r2.row,
    rooms,
  };
  findings.defect2 = {
    inputFirst: FIRST,
    inputSecond: SECOND,
    sharedAfterToggle: readAfterOff.shared,
    keepHistory: readAfterOff.keepHistory,
    factOnWireAfterSharedOff: factInMessages,
    ordinaryHistoryRetained: normalInMessages,
    factHits: classified.map((c, i) => ({ request: i, model: r2requests[i].model, rolesWithFact: c.rolesWithFact, rolesWithNormal: c.rolesWithNormal, systemPrompts: c.systemPrompts })),
  };
  receipt.defects.sharedMemoryOffLeak = {
    reproduced: factInMessages === true,
    expected: 'shared=false 后，发往供应商的 system/user/assistant/tool/压缩/整理上下文中不含该私人口令；普通聊天历史未被全部清空。',
    actual: `factOnWire=${factInMessages}, ordinaryHistoryRetained=${normalInMessages}, requests=${r2requests.length}`,
    evidence: findings.defect2,
  };
  receipt.checks = {
    round1FactInSystem: receipt.round1.requests.some(x => x.systemPrompts.some(p => p.hasFact)),
    round1FactInMessages: receipt.round1.requests.some(x => Object.keys(x.rolesWithFact).length),
  };
  receipt.completed = true;
} catch (error) {
  receipt.completed = false;
  receipt.error = error?.stack ?? String(error);
  receipt.failureRequests = fx.posted.map((body, index) => ({ index, model: body.model, roles: body.messages?.map(m => m.role), firstSystem: String(body.messages?.[0]?.content ?? '').slice(0, 200), userTexts: body.messages?.filter(m => m.role === 'user').map(m => String(m.content).slice(0, 160)) }));
  receipt.gatewayTail = fx.talk.slice(-5);
} finally {
  receipt.findings = findings;
  receipt.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, lifecycle: fx.lifecycle, failures: fx.failures, stage: fx.stage };
  await fx.close();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({
    completed: receipt.completed, error: receipt.error?.split('\n')[0] ?? null,
    d1: findings.defect1 ? { reproduced: receipt.defects.negatedAppointment.reproduced, toolCalls: findings.defect1.providerToolCallIssued, toolResult: findings.defect1.toolContinuationResult, matching: findings.defect1.matchingAppointments.length } : null,
    d2: findings.defect2 ? { reproduced: receipt.defects.sharedMemoryOffLeak.reproduced, factOnWire: findings.defect2.factOnWireAfterSharedOff, normalRetained: findings.defect2.ordinaryHistoryRetained, requests: receipt.round2?.requestCount } : null,
    requests: fx.posted.length, talk: fx.talk.length, output,
  }, null, 2));
  if (!receipt.completed) process.exitCode = 1;
}
