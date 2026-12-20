// Independent QQ action-filter wire check. Explicit action tags are hidden when actions=false;
// ordinary parentheses, quotations, code, and unlabelled gestures remain visible. actions=true preserves all.
// Usage: node controlled-actions.mjs <productRoot> <upstreamHost> <outputJson>
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: controlled-actions.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}
const report = {
  generatedAt: new Date().toISOString(), product, upstream,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0, cases: [],
};
const fx = await openFixture({ upstream, product, options: { tag: 'controlled-actions' } });
const replies = new Map();
try {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({
    action: 'lifeSettings',
    settings: { revision: life.revision, enabled: false, autoMemory: false, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' },
  });
  fx.providerOptions.handler = async body => {
    const latest = body.messages?.at(-1);
    if (latest?.role === 'user' && replies.has(latest.content)) return { content: replies.get(latest.content) };
    return { content: '合成常规回执。' };
  };
  await fx.openQQ({ recall: false, keepHistory: false, calls: 80 });
  async function tide(value) {
    return fx.qq({ action: 'tide', option: 'actions', value, connection: fx.connection });
  }
  async function probe(id, actions, raw, expected, extra = {}) {
    const userText = `动作过滤独立样本-${id}`;
    replies.set(userText, raw);
    const talkStart = fx.talk.length;
    const sent = await fx.sendQQ(userText);
    const frames = fx.talk.slice(talkStart).filter(frame =>
      frame.action === 'send_private_msg' && String(frame.params?.user_id) === String(fx.owner));
    const delivered = frames.flatMap(frame => (frame.params?.message ?? [])
      .filter(segment => segment.type === 'text').map(segment => segment.data?.text ?? '')).join('');
    const row = {
      id, actions, raw, expected, delivered, storedAnswer: sent.row?.answer ?? null,
      qqRow: sent.row, frameCount: frames.length,
      pass: delivered.trim() === expected && sent.row?.answer === expected,
    };
    report.cases.push(row);
    console.log(JSON.stringify({ case: id, actions, pass: row.pass, delivered }));
  }

  await tide(false);
  await probe('explicit_tag_false', false,
    '（动作：点头）我听到了。', '我听到了。');
  await probe('ordinary_parenthesis_false', false,
    '（点头）我听到了。', '（点头）我听到了。');
  await probe('unlabelled_gesture_false', false,
    '（轻轻点头）我听到了。', '（轻轻点头）我听到了。');
  await probe('ordinary_note_and_literals_false', false,
    '我会说（这是普通说明），也会写 `（动作：示例）` 和「（动作：引用）」。',
    '我会说（这是普通说明），也会写 `（动作：示例）` 和「（动作：引用）」。');
  await probe('code_block_false', false,
    '```text\n（动作：不是实际动作）\n```\n外面晴。', '```text\n（动作：不是实际动作）\n```\n外面晴。');
  await probe('multi_explicit_tags_false', false,
    '（动作：起身）我点点头。\n（动作：坐下）好的。', '我点点头。\n好的。');
  await probe('asterisk_explicit_tag_false', false,
    '*动作：眨眼*好的。', '好的。');
  await probe('inline_after_word_false', false,
    '好(动作：点头)的。', '好的。');
  await probe('domain_like_parentheses_false', false,
    '（眼压 12）今天（12 月 18 日），金额 $(抬头)$。', '（眼压 12）今天（12 月 18 日），金额 $(抬头)$。');

  await tide(true);
  await probe('explicit_tag_true', true,
    '（动作：点头）我听到了。', '（动作：点头）我听到了。');
  await tide(false);
  report.completed = true;
} catch (error) {
  report.completed = false;
  report.error = error?.stack ?? String(error);
} finally {
  report.failures = fx.failures;
  report.providerRequests = fx.posted.length;
  report.oneBotFrames = fx.talk.length;
  await fx.close();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({
    completed: report.completed,
    passed: report.cases.filter(row => row.pass).length,
    total: report.cases.length,
    failed: report.cases.filter(row => !row.pass).map(row => ({ id: row.id, delivered: row.delivered })),
    error: report.error?.split('\n')[0] ?? null,
    output,
  }, null, 2));
  if (!report.completed) process.exitCode = 1;
}
