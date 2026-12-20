// Independent QQ user-experience probes against the real pinned host + actual native OneBot module.
// Synthetic loopback OneBot only; no real QQ account or vendor model is contacted.
// Usage: node qq-ux.mjs <productRoot> <upstreamHost> <outputJson>
import { writeFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: qq-ux.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}
const receipt = {
  generatedAt: new Date().toISOString(), product, upstream,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0, scenarios: [],
};
const results = receipt.scenarios;
function add(checks, id, ok, detail) {
  checks.push({ id, ok: !!ok, ...(detail !== undefined ? { detail } : {}) });
}
async function configureLife(fx, enabled = false, autoMemory = false) {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({ action: 'lifeSettings', settings: { revision: life.revision, enabled, autoMemory, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' } });
}
function replyHandler(replies, extra) {
  return async (body) => {
    if (extra) {
      const hit = await extra(body);
      if (hit) return hit;
    }
    const latest = body.messages?.at(-1);
    if (latest?.role === 'user' && replies.has(latest.content)) return { content: replies.get(latest.content) };
    return { content: '合成常规回执。' };
  };
}
async function withFx(tag, options, handler, fn) {
  const fx = await openFixture({ upstream, product, options: { tag, ...options } });
  fx.providerOptions.handler = handler;
  try {
    await configureLife(fx, options.lifeEnabled === true, options.autoMemory === true);
    return await fn(fx);
  } finally {
    await fx.close();
  }
}
async function scenario(name, fn) {
  const r = { name, checks: [], pass: false };
  try {
    await fn(r);
    r.pass = r.checks.length > 0 && r.checks.every(c => c.ok);
  } catch (error) {
    r.error = error?.stack ?? String(error);
    r.pass = false;
  }
  results.push(r);
  const failed = r.checks.filter(c => !c.ok);
  console.log(JSON.stringify({ scenario: name, pass: r.pass, checks: r.checks.length, failed: failed.map(c => c.id), error: r.error?.split('\n')[0] ?? null }));
  return r;
}
function wellFormed(text) {
  return typeof text === 'string' && !text.includes('\uFFFD') && text.isWellFormed();
}
function normalizeWs(text) {
  return text.replace(/\s+/gu, '');
}
function outgoingTexts(frame) {
  return (frame?.params?.message ?? []).filter(s => s.type === 'text').map(s => s.data?.text ?? '');
}
function outgoingQuoteIds(frame) {
  return (frame?.params?.message ?? []).filter(s => s.type === 'reply').map(s => String(s.data?.id));
}
function threePartReply(tag) {
  return [
    `【${tag}一】${'平静海面'.repeat(13)}。`,
    `【${tag}二】${'海风渐起'.repeat(13)}。`,
    `【${tag}三】${'鲸鱼浮出'.repeat(13)}。`,
  ];
}
async function findReceiptDb(fx) {
  const entries = await readdir(fx.stage, { recursive: true, withFileTypes: false });
  const rel = entries.find(x => String(x).endsWith('qx-qq-receipts.sqlite'));
  return rel ? join(fx.stage, String(rel)) : null;
}

// ---------- A. content lengths, segmentation, markup, emoji, quotes, history ----------
await scenario('A_content_lengths_markup_history', async r => {
  const replies = new Map();
  const c = r.checks;
  r.cases = [];
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-content' } });
  fx.providerOptions.handler = replyHandler(replies);
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 2000 });
    const cases = [];
    for (const len of [20, 50, 80, 120, 300, 600, 1200, 2000]) {
      cases.push({ id: `len${len}`, text: '甲'.repeat(len), exact: true });
    }
    cases.push({ id: 'no_punctuation', text: '明天早上记得把阳台上的薄荷搬进屋里因为下午可能会下大雨再顺便检查一下窗户有没有关好'.repeat(2), exact: true });
    cases.push({
      id: 'mixed_paragraphs',
      text: '第一段：今天风很轻，适合把窗打开。\n\n第二段：下午三点要去复查，别忘了带上报告！晚上回来记得给薄荷浇水。\n第三段：如果雨停了，再去楼下走两圈；要是还在下雨，就在家拉伸十分钟，然后早点休息。',
      exact: false,
    });
    cases.push({ id: 'emoji_combining', text: '鲸鱼🐳潜水🌊，家庭👨‍👩‍👧‍👦，旗🇨🇳，手势👍🏽，重音e\u0301。'.repeat(4), exact: true });
    const longUrl = 'https://example.invalid/' + 'a'.repeat(220);
    cases.push({ id: 'long_url', text: `详情见 ${longUrl}。后面还有一句话。`, exact: true, url: longUrl });
    const codeBlock = '```js\nconst 鲸 = 1 < 2;\nconsole.log("鲸");\n```';
    cases.push({ id: 'markdown_code', text: `**加粗**、[合成链接](https://example.invalid/doc)、\`inline\`。\n${codeBlock}\n结束。`, exact: false, keep: ['**加粗**', '[合成链接](https://example.invalid/doc)', '`inline`', codeBlock] });
    cases.push({ id: 'parentheses_action', text: '（走到窗边，掀开窗帘看了一眼）外面是晴的，远处有一艘合成的小船。', exact: true, keep: ['（走到窗边，掀开窗帘看了一眼）'] });
    let previous = null;
    for (const item of cases) {
      const userText = `体验样本-${item.id}`;
      replies.set(userText, item.text);
      const talkStart = fx.talk.length;
      const postedStart = fx.posted.length;
      const sent = await fx.sendQQ(userText);
      const frames = fx.talk.slice(talkStart).filter(f => f.action === 'send_private_msg' && String(f.params?.user_id) === String(fx.owner));
      const bubbles = frames.flatMap(outgoingTexts);
      const joined = bubbles.join('');
      const reconstructed = joined.replace(/^\s+|\s+$/u, '');
      const expected = item.exact ? item.text : normalizeWs(item.text);
      const got = item.exact ? reconstructed : normalizeWs(reconstructed);
      const info = {
        id: item.id, chars: item.text.length, bubbles: bubbles.length, lengths: bubbles.map(b => b.length),
        intervalsMs: frames.slice(1).map((f, i) => f.at - frames[i].at),
        firstHasReply: outgoingQuoteIds(frames[0] ?? {}).length === 1,
        othersHaveNoReply: frames.slice(1).every(f => outgoingQuoteIds(f).length === 0),
        storedAnswerMatches: sent.row?.answer === item.text,
      };
      const request = sent.requests.find(b => b.messages?.some(m => m.role === 'user' && m.content === userText));
      const historyOfPrevious = previous
        ? request?.messages?.some(m => m.role === 'assistant' && m.content === previous.text)
        : true;
      add(c, `${item.id}:delivered`, frames.length >= 1 && bubbles.length >= 1 && sent.row?.status === 'sent', info);
      add(c, `${item.id}:all_text_preserved`, got === expected, { expectedLength: expected.length, gotLength: got.length, exact: item.exact });
      add(c, `${item.id}:answer_store_full`, sent.row?.answer === item.text);
      add(c, `${item.id}:bubble_cap`, bubbles.length <= 6, { bubbles: bubbles.length });
      add(c, `${item.id}:well_formed`, bubbles.every(wellFormed));
      add(c, `${item.id}:first_bubble_quotes_incoming`, outgoingQuoteIds(frames[0] ?? {})[0] === String(sent.messageId) && frames.slice(1).every(f => outgoingQuoteIds(f).length === 0));
      add(c, `${item.id}:inter_bubble_pacing`, frames.length <= 1 || frames.slice(1).every((f, i) => f.at - frames[i].at >= 350), info.intervalsMs);
      if (item.exact && ["len20", "len50", "len80", "len120", "len300", "len600", "len1200", "len2000", "emoji_combining", "parentheses_action"].includes(item.id)) {
        add(c, `${item.id}:join_exact`, joined === item.text, { joinedLength: joined.length });
      }
      if (item.id === 'len300') add(c, `${item.id}:split_for_long_reply`, bubbles.length > 1, { bubbles: bubbles.length });
      if (item.id === 'len20') add(c, `${item.id}:short_single_bubble`, bubbles.length === 1);
      if (item.url) add(c, `${item.id}:url_intact`, bubbles.some(b => b.includes(item.url)));
      for (const token of item.keep ?? []) add(c, `${item.id}:kept:${token.slice(0, 12)}`, bubbles.some(b => b.includes(token)));
      if (item.id === 'emoji_combining') add(c, `${item.id}:no_replacement_or_broken_pair`, bubbles.every(wellFormed) && bubbles.join('') === item.text);
      add(c, `${item.id}:next_turn_full_history`, historyOfPrevious, { previous: previous?.id ?? null });
      info.historyOfPrevious = historyOfPrevious;
      r.cases.push(info);
      previous = item;
    }
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- B. second bubble receipt lost ----------
await scenario('B_second_bubble_receipt_lost', async r => {
  const c = r.checks;
  const replies = new Map();
  let unexpected = [];
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-loss' } });
  fx.providerOptions.handler = replyHandler(replies, async body => {
    const latest = body.messages?.at(-1);
    if (latest?.role === 'user' && latest.content === '丢失回执后的下一问') return { content: '下一问正常回复。' };
    return null;
  });
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100 });
    const parts = threePartReply('丢失');
    const userText = '请给我三段合成回复-丢失回执';
    replies.set(userText, parts.join('\n'));
    let sends = 0;
    fx.gatewayOptions.onSend = () => { sends += 1; return sends === 2 ? 'drop' : 'ok'; };
    const sent = await fx.sendQQ(userText, { status: 'uncertain' });
    await delay(300);
    const room = await fx.readRoom();
    const row = room.rows.find(x => x.id === String(sent.messageId));
    add(c, 'second_bubble_no_ack_ended_uncertain', sent.row?.status === 'uncertain', { status: sent.row?.status });
    add(c, 'only_two_send_attempts', sends === 2, { sends });
    add(c, 'no_third_bubble_sent', !fx.talk.some(f => outgoingTexts(f).some(t => t.includes('丢失三'))), { frames: fx.talk.length });
    add(c, 'unconfirmed_second_not_stored_as_answer', !String(row?.answer ?? '').includes('丢失二') && !String(row?.answer ?? '').includes('丢失三'), { answer: row?.answer ?? null });
    add(c, 'unconfirmed_not_labeled_sent', row?.status !== 'sent', { status: row?.status });
    const beforeNextTalk = fx.talk.length;
    const beforeNextPosted = fx.posted.length;
    replies.set('丢失回执后的下一问', '下一问正常回复。');
    const next = await fx.sendQQ('丢失回执后的下一问');
    const nextRequest = fx.posted.slice(beforeNextPosted).find(b => b.messages?.some(m => m.role === 'user' && m.content === '丢失回执后的下一问'));
    const nextWire = JSON.stringify(nextRequest?.messages ?? []);
    add(c, 'next_turn_does_not_treat_uncertain_text_as_said', !nextWire.includes('丢失一') && !nextWire.includes('丢失二') && !nextWire.includes('丢失三'));
    add(c, 'next_turn_still_works', next.row?.status === 'sent' && fx.talk.length > beforeNextTalk);
    r.detail = { rowStatus: sent.row?.status, storedAnswer: row?.answer ?? null, sends, parts, framesTexts: fx.talk.slice(-4).map(outgoingTexts) };
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- C. original message recalled before third bubble ----------
await scenario('C_recall_before_third_bubble', async r => {
  const c = r.checks;
  const replies = new Map();
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-recall' } });
  fx.providerOptions.handler = replyHandler(replies);
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100 });
    const parts = threePartReply('撤回');
    const userText = '请给我三段合成回复-中途撤回';
    replies.set(userText, parts.join('\n'));
    const userMessageId = 9311;
    let sends = 0;
    fx.gatewayOptions.onSend = () => {
      sends += 1;
      if (sends === 2) setTimeout(() => { fx.recall(userMessageId); }, 30);
      return 'ok';
    };
    const sent = await fx.sendQQ(userText, { messageId: userMessageId, status: 'recalled' });
    await delay(900);
    const room = await fx.readRoom();
    const row = room.rows.find(x => x.id === String(userMessageId));
    add(c, 'row_marked_recalled', row?.status === 'recalled' || row?.status === 'answer_recalled', { status: row?.status });
    add(c, 'stopped_after_two_bubbles', sends === 2, { sends });
    add(c, 'third_bubble_not_sent', !fx.talk.some(f => outgoingTexts(f).some(t => t.includes('撤回三'))));
    add(c, 'recalled_answer_not_retained_as_sent', String(row?.answer ?? '') === '', { answer: row?.answer ?? null });
    const nextUser = '撤回后重新聊天';
    replies.set(nextUser, '撤回后的正常回复。');
    const start = fx.posted.length;
    const next = await fx.sendQQ(nextUser);
    const nextReq = fx.posted.slice(start).find(b => b.messages?.some(m => m.role === 'user' && m.content === nextUser));
    add(c, 'recalled_turn_not_in_next_history', !JSON.stringify(nextReq?.messages ?? []).match(/撤回[一二三]/u));
    add(c, 'later_turn_works', next.row?.status === 'sent');
    r.detail = { rowStatus: row?.status, sends, storedAnswer: row?.answer ?? null };
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- D1. socket disconnect mid-bubbles + automatic reconnect ----------
await scenario('D1_disconnect_mid_bubbles_reconnect', async r => {
  const c = r.checks;
  const replies = new Map();
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-disconnect' } });
  fx.providerOptions.handler = replyHandler(replies);
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100, resilient: true });
    const parts = threePartReply('断线');
    const userText = '请给我三段合成回复-中途断线';
    replies.set(userText, parts.join('\n'));
    let sends = 0;
    fx.gatewayOptions.onSend = () => { sends += 1; return sends === 2 ? 'close' : 'ok'; };
    const oldConnection = fx.connection;
    const sent = await fx.sendQQ(userText, { status: 'uncertain' });
    add(c, 'disconnect_ended_uncertain', sent.row?.status === 'uncertain', { status: sent.row?.status });
    add(c, 'no_third_bubble_after_disconnect', sends === 2 && !fx.talk.some(f => outgoingTexts(f).some(t => t.includes('断线三'))), { sends });
    // Wait for the automatic reconnect to complete.
    await fx.waitFor(async () => {
      if (!fx.peer || fx.peer.readyState !== 1) return false;
      const info = await fx.qq({ action: 'read', connection: oldConnection });
      return info.state === 'ready';
    }, 'automatic reconnect', 12000);
    add(c, 'auto_reconnected_ready', true);
    replies.set('断线重连后的新消息', '已重连，回复正常。');
    const next = await fx.sendQQ('断线重连后的新消息');
    add(c, 'new_message_after_reconnect_delivered', next.row?.status === 'sent' && fx.talk.some(f => outgoingTexts(f).includes('已重连，回复正常。')));
    r.detail = { oldConnection, sends, status: sent.row?.status };
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- D2. account change mid-bubbles ----------
await scenario('D2_account_change_mid_bubbles', async r => {
  const c = r.checks;
  const replies = new Map();
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-account' } });
  fx.providerOptions.handler = replyHandler(replies);
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100 });
    const parts = threePartReply('换号');
    const userText = '请给我三段合成回复-中途换号';
    replies.set(userText, parts.join('\n'));
    let sends = 0;
    fx.gatewayOptions.onSend = () => {
      sends += 1;
      if (sends === 2) fx.gatewayOptions.accountOverride = 999;
      return 'ok';
    };
    const oldConnection = fx.connection;
    const sent = await fx.sendQQ(userText, { status: 'uncertain' });
    add(c, 'account_change_ended_uncertain', sent.row?.status === 'uncertain', { status: sent.row?.status });
    add(c, 'no_third_bubble_after_account_change', sends === 2 && !fx.talk.some(f => outgoingTexts(f).some(t => t.includes('换号三'))), { sends });
    const after = await fx.qq({ action: 'read', connection: oldConnection }).catch(e => ({ error: String(e) }));
    add(c, 'account_change_stopped_connection', after.state !== 'ready' && !after.connection, { state: after.state, connection: after.connection ?? null });
    const dbFile = await findReceiptDb(fx);
    let rowStatus = null;
    if (dbFile) {
      const db = new DatabaseSync(dbFile, { readOnly: true });
      try {
        rowStatus = db.prepare('SELECT status FROM qq_receipts WHERE account=? AND kind=? AND peer=? AND id=?').get(String(fx.account), 'private', String(fx.owner), String(sent.messageId))?.status ?? null;
      } finally { db.close(); }
    }
    add(c, 'sqlite_receipt_uncertain', rowStatus === 'uncertain', { rowStatus, dbFile });
    fx.gatewayOptions.accountOverride = 810;
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100 });
    replies.set('换号后重新连接的新消息', '重新连接后的正常回复。');
    const next = await fx.sendQQ('换号后重新连接的新消息');
    add(c, 'reconnect_after_account_restored_works', next.row?.status === 'sent');
    r.detail = { oldConnection, sends, rowStatus, status: sent.row?.status };
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- D3. pause during bubbles, resume ----------
await scenario('D3_pause_mid_bubbles_resume', async r => {
  const c = r.checks;
  const replies = new Map();
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-pause' } });
  fx.providerOptions.handler = replyHandler(replies);
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100 });
    const parts = threePartReply('暂停');
    const userText = '请给我三段合成回复-中途暂停';
    replies.set(userText, parts.join('\n'));
    let sends = 0;
    fx.gatewayOptions.onSend = () => {
      sends += 1;
      if (sends === 1) setTimeout(() => { fx.qq({ action: 'pause', connection: fx.connection }).catch(e => { r.pauseError = String(e); }); }, 40);
      return 'ok';
    };
    const sent = await fx.sendQQ(userText, { status: 'uncertain' });
    add(c, 'pause_ended_uncertain', sent.row?.status === 'uncertain', { status: sent.row?.status });
    add(c, 'only_first_bubble_before_pause', sends === 1 && !fx.talk.some(f => outgoingTexts(f).some(t => t.includes('暂停二') || t.includes('暂停三'))), { sends, pauseError: r.pauseError ?? null });
    await fx.qq({ action: 'resume', connection: fx.connection });
    await delay(120);
    const pausedText = '暂停状态下发来的消息';
    replies.set(pausedText, '暂停时不应被回复。');
    await fx.qq({ action: 'pause', connection: fx.connection });
    const observed = await fx.sendQQ(pausedText, { status: 'observed' });
    add(c, 'paused_incoming_is_observed_without_reply', observed.row?.status === 'observed' && !fx.talk.some(f => outgoingTexts(f).includes('暂停时不应被回复。')));
    await fx.qq({ action: 'resume', connection: fx.connection });
    await delay(120);
    replies.set('恢复后的新消息', '恢复后的正常回复。');
    const after = await fx.sendQQ('恢复后的新消息');
    add(c, 'resume_delivers_again', after.row?.status === 'sent' && fx.talk.some(f => outgoingTexts(f).includes('恢复后的正常回复。')));
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- D4. duplicate event, restart persistence, restart dedupe ----------
await scenario('D4_duplicate_and_restart_dedupe', async r => {
  const c = r.checks;
  const replies = new Map();
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-restart' } });
  fx.providerOptions.handler = replyHandler(replies);
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100 });
    const firstText = '重启前发送的去重消息';
    replies.set(firstText, '第一轮回复。');
    const first = await fx.sendQQ(firstText, { messageId: 9401 });
    add(c, 'first_delivery', first.row?.status === 'sent');
    const talkAfterFirst = fx.talk.length;
    const postedAfterFirst = fx.posted.length;
    // Exact duplicate event with the same message id.
    const dup = await fx.sendQQ(firstText, { messageId: 9401 });
    await delay(250);
    add(c, 'duplicate_in_same_process_deduped', fx.talk.length === talkAfterFirst && fx.posted.length === postedAfterFirst && dup.row?.status === 'sent', { talk: fx.talk.length, posted: fx.posted.length });
    // Stop gracefully (saved enabled intent stays on disk) and launch again using the same data root.
    await fx.restart();
    let info = null;
    await fx.waitFor(async () => {
      if (!fx.peer || fx.peer.readyState !== 1) return false;
      const x = await fx.qq({ action: 'locate' });
      info = x;
      return x.connection && x.state === 'ready';
    }, 'saved QQ auto-restored after restart', 15000);
    fx.connection = info.connection;
    add(c, 'connection_restored_after_restart', info.state === 'ready' && info.connection !== first.connection, { state: info.state, restored: info.connection !== first.connection, saved: info.saved ?? null });
    const roomAfter = await fx.readRoom();
    add(c, 'history_survives_restart', roomAfter.rows?.some(x => x.id === '9401' && x.status === 'sent' && x.answer === '第一轮回复。'), { rows: roomAfter.rows?.length ?? 0 });
    const talkBeforeDup2 = fx.talk.length;
    const postedBeforeDup2 = fx.posted.length;
    await fx.sendQQ(firstText, { messageId: 9401 });
    await delay(350);
    add(c, 'duplicate_after_restart_deduped', fx.talk.length === talkBeforeDup2 && fx.posted.length === postedBeforeDup2, { talk: fx.talk.length, posted: fx.posted.length });
    const secondText = '重启后的新消息';
    replies.set(secondText, '重启后的新回复。');
    const second = await fx.sendQQ(secondText, { messageId: 9402 });
    add(c, 'new_message_after_restart_works', second.row?.status === 'sent' && fx.talk.some(f => outgoingTexts(f).includes('重启后的新回复。')));
    r.detail = { saved: info.saved ?? null, rows: roomAfter.rows?.map(x => ({ id: x.id, status: x.status, answer: x.answer })) ?? [] };
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- E. group and private isolation ----------
await scenario('E_group_private_isolation', async r => {
  const c = r.checks;
  const replies = new Map();
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-isolation' } });
  fx.providerOptions.handler = replyHandler(replies);
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: true, keepHistory: true, calls: 100 });
    const secret = '私聊里的合成秘密是蓝鲸-7741。';
    replies.set(secret, '收到私聊秘密蓝鲸-7741。');
    const priv = await fx.sendQQ(secret);
    add(c, 'private_turn_delivered', priv.row?.status === 'sent' && priv.requests.some(b => JSON.stringify(b.messages).includes('蓝鲸-7741')));
    let talk = fx.talk.length;
    let posted = fx.posted.length;
    const listenRow = await fx.sendQQ('群里随便说一句', { room: 'group:821', user: 813, status: 'observed' });
    add(c, 'listen_group_observed_only', listenRow.row?.status === 'observed' && fx.talk.length === talk && fx.posted.length === posted);
    const plainRow = await fx.sendQQ('群里未提及机器人', { room: 'group:822', user: 813, status: 'observed' });
    add(c, 'mention_group_without_at_observed', plainRow.row?.status === 'observed' && fx.talk.length === talk && fx.posted.length === posted);
    const groupAsk = '群里问：刚才私聊聊了什么？';
    replies.set(groupAsk, '群里不能看到私聊记录。');
    const mentioned = await fx.sendQQ(groupAsk, { room: 'group:822', user: 813, mention: true, status: 'draft' });
    add(c, 'mentioned_group_produces_draft_not_wire_send', mentioned.row?.status === 'draft' && fx.talk.length === talk, { status: mentioned.row?.status, talk: fx.talk.length });
    const groupReq = fx.posted.slice(posted).find(b => b.messages?.some(m => m.role === 'user' && m.content === groupAsk));
    const groupWire = JSON.stringify(groupReq?.messages ?? []);
    add(c, 'group_wire_has_private_memory_leak', false === groupWire.includes('蓝鲸-7741') && false === groupWire.includes(secret) && false === groupWire.includes('收到私聊秘密'), { roles: groupReq?.messages?.map(m => m.role) });
    const groupTools = groupReq?.tools?.map(t => t.function?.name) ?? [];
    add(c, 'group_gets_no_owner_private_tools', !groupTools.includes('qx_owner_appointment') && !groupTools.includes('qx_read_owner_life') && !groupTools.includes('qx_read_shared_memory'), { groupTools });
    add(c, 'draft_kept_in_group_room_only', (await fx.readRoom('group:822')).rows.some(x => x.id === String(mentioned.messageId) && x.status === 'draft'));
    const privRoom = await fx.readRoom();
    add(c, 'private_room_unaffected_by_group', !privRoom.rows.some(x => x.id === String(mentioned.messageId)) && privRoom.rows.some(x => x.id === String(priv.messageId)));
    const privNext = '回到私聊再问一句';
    replies.set(privNext, '私聊继续。');
    const start = fx.posted.length;
    const p2 = await fx.sendQQ(privNext);
    const p2Req = fx.posted.slice(start).find(b => b.messages?.some(m => m.role === 'user' && m.content === privNext));
    const p2Wire = JSON.stringify(p2Req?.messages ?? []);
    add(c, 'private_next_wire_has_no_group_draft', !p2Wire.includes(groupAsk) && !p2Wire.includes('群里不能看到私聊记录') && p2.row?.status === 'sent');
    r.detail = { groupTools, groupRows: (await fx.readRoom('group:822')).rows.map(x => ({ id: x.id, status: x.status })) };
  } finally { await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

// ---------- F. proactive vs passive reply distinction ----------
await scenario('F_proactive_vs_passive', async r => {
  const c = r.checks;
  const replies = new Map();
  const PROACTIVE_THOUGHT = '合成主动念头：想问问窗外的风停了没有。';
  const PROACTIVE_SAY = '主动来问一句：窗外的风停了吗？';
  const fx = await openFixture({ upstream, product, options: { tag: 'ux-proactive', lifeEnabled: true } });
  fx.providerOptions.handler = replyHandler(replies, async body => {
    const systemText = body.messages?.filter(m => m.role === 'system').map(m => String(m.content ?? '')).join('\n') ?? '';
    if (systemText.includes('生活片刻 · 不是千夏的新消息')) return { content: JSON.stringify({ say: PROACTIVE_SAY }) };
    if (systemText.includes('用我的第一人称写一则')) return { content: '今天风很轻，适合开窗。' };
    if (body.messages?.some(m => m.role === 'system' && String(m.content).includes('行动'))) return { content: '{}' };
    return null;
  });
  try {
    await configureLife(fx, true, false);
    await fx.openQQ({ recall: true, keepHistory: true, calls: 100 });
    const panel = await fx.plugin('thoughts', { action: 'read', channel: 'qq' });
    add(c, 'thoughts_panel_bound_to_qq', !!panel.scope && panel.qq === true);
    const added = await fx.plugin('thoughts', { action: 'change', channel: 'qq', scope: panel.scope, change: { action: 'add', text: PROACTIVE_THOUGHT, visibility: 'share' } });
    add(c, 'thought_added', added.ok !== false);
    const settings = { ...panel.contact.settings, enabled: true, warmupMinutes: 0, cooldownMinutes: 0, quietFrom: 0, quietTo: 0 };
    await fx.plugin('thoughts', { action: 'contact', channel: 'qq', scope: panel.scope, rev: panel.contact.rev, settings });
    const policyRead = await fx.world({ action: 'read' });
    await fx.world({ action: 'policy', rev: policyRead.world.policy.rev, quietStart: '00:00', quietEnd: '00:00', paused: false });
    const title = '合成主动联系触发活动';
    const planned = await fx.world({ action: 'plan', title, dueAt: Date.now() - 750 });
    const activity = planned.world.activities.find(x => x.title === title && x.state === 'due');
    add(c, 'due_activity_planned', !!activity);
    const talkBefore = fx.talk.length;
    await fx.world({ action: 'complete', id: activity.id, rev: activity.rev });
    let proactiveFrame = null;
    let activeRow = null;
    try {
      await fx.waitFor(async () => {
        const roomView = await fx.readRoom();
        activeRow = roomView.rows.find(x => String(x.id).startsWith('life:') && x.answer === PROACTIVE_SAY);
        proactiveFrame = fx.talk.slice(talkBefore).find(f => f.action === 'send_private_msg' && outgoingTexts(f).some(t => t.includes('主动来问一句')));
        return !!proactiveFrame && !!activeRow;
      }, 'proactive QQ message', 10000);
    } catch (error) { r.proactiveTriggerError = error.message; }
    if (!proactiveFrame) {
      // Keep evidence about why the proactive trigger did not fire; do not fabricate product failure without trigger proof.
      const afterPanel = await fx.plugin('thoughts', { action: 'read', channel: 'qq' });
      r.detail = { panelAfter: afterPanel.contact, itemAfter: afterPanel.items, providerRequests: fx.posted.length };
      add(c, 'proactive_message_triggered', false, r.detail);
    } else {
      add(c, 'proactive_outbound_has_no_passive_reply_segment', outgoingQuoteIds(proactiveFrame).length === 0);
      add(c, 'proactive_row_uses_life_marker', String(activeRow.id).startsWith('life:'), { id: activeRow.id });
      add(c, 'proactive_row_sent', activeRow.status === 'sent');
      const passiveText = '刚才主动消息收到了吗？';
      replies.set(passiveText, '收到了。');
      const start = fx.posted.length;
      const sent = await fx.sendQQ(passiveText);
      const passiveFrame = fx.talk.slice().reverse().find(f => outgoingTexts(f).includes('收到了。'));
      add(c, 'passive_reply_quotes_incoming', outgoingQuoteIds(passiveFrame ?? {})[0] === String(sent.messageId));
      const req = fx.posted.slice(start).find(b => b.messages?.some(m => m.role === 'user' && m.content === passiveText));
      const wire = JSON.stringify(req?.messages ?? []);
      const hasProactiveAssistant = req?.messages?.some(m => m.role === 'assistant' && m.content === PROACTIVE_SAY);
      const proactiveAsUser = req?.messages?.some(m => m.role === 'user' && m.content === PROACTIVE_SAY);
      add(c, 'next_passive_turn_sees_proactive_as_assistant_not_user', hasProactiveAssistant && !proactiveAsUser);
      r.detail = { activeRowId: activeRow.id, proactiveOutbound: proactiveFrame.params.message, wireHasProactive: wire.includes(PROACTIVE_SAY) };
    }
  } finally { await configureLife(fx, false, false).catch(() => {}); await fx.close(); r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage }; }
});

receipt.completed = true;
receipt.overall = {
  scenarios: results.length,
  passed: results.filter(x => x.pass).length,
  failed: results.filter(x => !x.pass).map(x => x.name),
  checks: results.reduce((n, x) => n + x.checks.length, 0),
  failedChecks: results.flatMap(x => x.checks.filter(c => !c.ok).map(c => ({ scenario: x.name, ...c }))),
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt.overall, null, 2));
if (receipt.overall.failed > 0) process.exitCode = 1;
