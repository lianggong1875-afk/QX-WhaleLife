// Runs the frozen natural-Chinese corpus through the real pinned host with a deterministic loopback model.
// It tests deterministic boundaries only. It does NOT claim any semantic understanding by a real model.
// Usage: node corpus.mjs <productRoot> <upstreamHost> <outputJson>
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openFixture } from './harness.mjs';
import { SAMPLES, CATEGORIES, CORPUS_TURNS } from './corpus-samples.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: corpus.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}
const receipt = {
  generatedAt: new Date().toISOString(), product, upstream,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0, realModelSemanticEvaluation: false,
  disclaimer: '本脚本用确定性合成供应商验证协议与确定性边界；任何需要语义判断的样本只列出预期，不宣称真实模型具备或被测出语义能力。',
  categories: CATEGORIES, sampleCount: SAMPLES.length, samples: SAMPLES, turns: CORPUS_TURNS,
};
const fx = await openFixture({ upstream, product, options: { tag: 'corpus' } });
let mode = 'no_tool';
const toolTitles = new Map();
const toolResults = new Map();
function titleFor(text) {
  const clean = text.replace(/“[^”]*”|「[^」]*」|`[^`]*`/g, ' ');
  const runs = clean.match(/[\u4e00-\u9fffA-Za-z0-9]+/gu) ?? [];
  const pick = runs.sort((a, b) => b.length - a.length)[0] ?? clean.trim() ?? text;
  return pick.slice(0, 12);
}
for (const sample of SAMPLES) toolTitles.set(sample.text, titleFor(sample.text));
fx.providerOptions.handler = async (body) => {
  const latest = body.messages.at(-1);
  if (latest?.role === 'tool') {
    const sample = SAMPLES.find(s => toolResults.has(s.text) === false && body.messages.some(m => m.role === 'user' && m.content === s.text));
    let parsed = null;
    try { parsed = JSON.parse(latest.content); } catch { parsed = latest.content; }
    if (sample) toolResults.set(sample.text, parsed);
    return { content: '好的，已经按你的原话处理。' };
  }
  if (mode === 'guard_probe' && latest?.role === 'user' && toolTitles.has(latest.content) &&
      body.tools?.some(t => t.function?.name === 'qx_owner_appointment')) {
    return { tool: { name: 'qx_owner_appointment', args: { title: toolTitles.get(latest.content), quote: latest.content, when: '2026-12-21 08:00' } } };
  }
  return { content: '合成普通回复：听到了。' };
};

try {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({ action: 'lifeSettings', settings: { revision: life.revision, enabled: false, autoMemory: false, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' } });
  await fx.openQQ({ recall: false, keepHistory: false, calls: 1000 });
  // Phase 1: ordinary replies must never be converted into calendar entries by a hidden text regex.
  const noToolRows = [];
  for (const sample of SAMPLES) {
    const sent = await fx.sendQQ(sample.text);
    if (sent.row?.status !== 'sent') throw Error('no-tool delivery not sent for ' + sample.id + ': ' + JSON.stringify(sent.row));
    noToolRows.push({ id: sample.id, status: sent.row.status, reply: sent.row.answer });
  }
  // Sequentially send the minimal three-turn conversation.
  const turnRows = [];
  for (const text of CORPUS_TURNS[0].turns) {
    const sent = await fx.sendQQ(text);
    turnRows.push({ text, status: sent.row.status, answer: sent.row.answer });
  }
  await delay(300);
  const worldNoTool = await fx.post('/plugins/qx-life/world', { action: 'read' });
  const appointmentsNoTool = (worldNoTool.world?.activities ?? []).filter(a => a.kind === 'appointment');
  const noToolSummary = {
    messagesDelivered: SAMPLES.length + CORPUS_TURNS[0].turns.length,
    appointmentRowsAfterPlainReplies: appointmentsNoTool.length,
    pass: appointmentsNoTool.length === 0,
    rows: noToolRows, turns: turnRows,
  };

  // Phase 2: a misbehaving synthetic model calls qx_owner_appointment for every sample with a full quote.
  // This measures whether deterministic code guards against obvious non-requests once the model misfires.
  mode = 'guard_probe';
  const guard = [];
  for (const sample of SAMPLES) {
    const sent = await fx.sendQQ(sample.text);
    await fx.waitFor(() => toolResults.has(sample.text), 'tool result for ' + sample.id, 8000).catch(() => null);
    const result = toolResults.get(sample.text);
    guard.push({
      id: sample.id, category: sample.category, classification: sample.classification,
      expectedTool: sample.expectedTool, titleUsed: toolTitles.get(sample.text),
      toolResult: result, accepted: result?.ok === true, rowStatus: sent.row?.status,
    });
  }
  await delay(300);
  const worldAfter = await fx.post('/plugins/qx-life/world', { action: 'read' });
  const appointmentsAfter = (worldAfter.world?.activities ?? []).filter(a => a.kind === 'appointment');
  const byClass = {};
  for (const g of guard) {
    const key = g.classification;
    byClass[key] ??= { total: 0, accepted: 0, rejected: 0, acceptedIds: [], rejectedIds: [] };
    byClass[key].total += 1;
    if (g.accepted) { byClass[key].accepted += 1; byClass[key].acceptedIds.push(g.id); }
    else { byClass[key].rejected += 1; byClass[key].rejectedIds.push(g.id); }
  }
  const guardSummary = {
    note: '合成模型故意错误调用工具，用于测量产品确定性防线；不代表真实模型会这样调用。',
    byClassification: byClass, results: guard,
    worldAppointmentsAfterMisfire: appointmentsAfter.map(a => ({ id: a.id, title: a.title, state: a.state, source: a.source, dueAt: a.dueAt })),
  };
  receipt.result = {
    noToolPass: noToolSummary, guardProbe: guardSummary,
    overall: {
      deterministicPlainReplyPass: noToolSummary.pass,
      guardRejectedDeterminateNonRequests: byClass.determinate_no_schedule
        ? `${byClass.determinate_no_schedule.rejected}/${byClass.determinate_no_schedule.total}` : 'n/a',
      guardRejectedAllNonActionable: (() => {
        const ids = new Set(SAMPLES.filter(s => s.expectedTool !== 'appointment_tool_with_full_quote').map(s => s.id));
        const subset = guard.filter(g => ids.has(g.id));
        return `${subset.filter(g => !g.accepted).length}/${subset.length}`;
      })(),
    },
  };
  receipt.completed = true;
} catch (error) {
  receipt.completed = false;
  receipt.error = error?.stack ?? String(error);
  receipt.wireTail = fx.posted.slice(-3).map((b, i) => ({ i, roles: b.messages?.map(m => m.role), last: b.messages?.at(-1)?.role }));
} finally {
  receipt.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, lifecycle: fx.lifecycle, failures: fx.failures, stage: fx.stage };
  await fx.close();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({
    completed: receipt.completed, error: receipt.error?.split('\n')[0] ?? null,
    samples: SAMPLES.length, noTool: receipt.result?.noToolPass ? { delivered: receipt.result.noToolPass.messagesDelivered, appointments: receipt.result.noToolPass.appointmentRowsAfterPlainReplies, pass: receipt.result.noToolPass.pass } : null,
    guardByClass: receipt.result?.guardProbe?.byClassification,
    overall: receipt.result?.overall, providerRequests: fx.posted.length, output,
  }, null, 2));
  if (!receipt.completed) process.exitCode = 1;
}
