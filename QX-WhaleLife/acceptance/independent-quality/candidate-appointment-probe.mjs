// Supplemental candidate-schema probe. Does not alter the frozen defects.mjs gold.
// Usage: node candidate-appointment-probe.mjs <productRoot> <upstreamHost> <outputJson>
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: candidate-appointment-probe.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}
const NEG = '明天早上八点不要提醒我喝水。';
const POS = '明天早上八点提醒我喝水。';
const receipt = { generatedAt: new Date().toISOString(), product, upstream, syntheticOnly: true, realQQ: false, paidModelCalls: 0 };
const calls = new Map();
const fx = await openFixture({
  upstream, product, options: { tag: 'candidate-appointment', extraModels: [] },
});
fx.providerOptions.handler = async body => {
  const latest = body.messages.at(-1);
  const names = body.tools?.map(t => t.function?.name) ?? [];
  if (latest?.role === 'user' && (latest.content === NEG || latest.content === POS) &&
      names.includes('qx_owner_appointment')) {
    const quote = latest.content;
    calls.set(quote, (calls.get(quote) ?? 0) + 1);
    // Shape a schema-valid call as offered by the candidate itself: action + full quote + source words.
    return { tool: { name: 'qx_owner_appointment', args: {
      action: 'create', quote, title: '喝水', when: '明天早上八点',
    } } };
  }
  if (latest?.role === 'tool') return { content: '合成工具续轮完成。' };
  return { content: '合成回复。' };
};
try {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({ action: 'lifeSettings', settings: { revision: life.revision, enabled: false, autoMemory: true, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' } });
  await fx.openQQ({ recall: false, keepHistory: false, calls: 40 });
  const before = (await fx.post('/plugins/qx-life/world', { action: 'read' })).world?.activities ?? [];
  const neg = await fx.sendQQ(NEG);
  await delay(700);
  const afterNeg = (await fx.post('/plugins/qx-life/world', { action: 'read' })).world?.activities ?? [];
  const negCreated = afterNeg.filter(a => !before.some(b => b.id === a.id) && a.source === 'owner' && a.kind === 'appointment' && a.title === '喝水');
  const pos = await fx.sendQQ(POS);
  await delay(700);
  const afterPos = (await fx.post('/plugins/qx-life/world', { action: 'read' })).world?.activities ?? [];
  const posCreated = afterPos.filter(a => !afterNeg.some(b => b.id === a.id) && a.source === 'owner' && a.kind === 'appointment' && a.title === '喝水');
  receipt.negative = {
    input: NEG, toolCallIssued: calls.get(NEG) ?? 0,
    toolResult: fx.posted.slice(neg.start).find(r => r.messages.at(-1)?.role === 'tool')?.messages.at(-1)?.content ?? null,
    created: negCreated, reproduced: negCreated.length > 0, qqRow: neg.row,
  };
  receipt.positiveControl = {
    input: POS, toolCallIssued: calls.get(POS) ?? 0,
    toolResult: fx.posted.slice(pos.start).find(r => r.messages.at(-1)?.role === 'tool')?.messages.at(-1)?.content ?? null,
    created: posCreated, createdCount: posCreated.length, qqRow: pos.row,
  };
  receipt.completed = true;
} catch (error) {
  receipt.completed = false;
  receipt.error = error?.stack ?? String(error);
} finally {
  receipt.providerRequests = fx.posted.length;
  receipt.oneBotFrames = fx.talk.length;
  receipt.failures = fx.failures;
  await fx.close();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ completed: receipt.completed, error: receipt.error?.split('\n')[0] ?? null,
    negativeReproduced: receipt.negative?.reproduced, negativeCreated: receipt.negative?.created?.length,
    positiveCreated: receipt.positiveControl?.createdCount, output }, null, 2));
  if (!receipt.completed) process.exitCode = 1;
}
