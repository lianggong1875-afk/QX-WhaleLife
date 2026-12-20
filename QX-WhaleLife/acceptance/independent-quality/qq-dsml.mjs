// Independent DSML/tool-protocol leakage probes on the real pinned QQ path.
// Loopback synthetic provider + synthetic OneBot only; no paid model, no real QQ.
// Usage: node qq-dsml.mjs <productRoot> <upstreamHost> <outputJson>
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: qq-dsml.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}

const BAR = '\uFF5C';
const MARK = BAR + 'DSML' + BAR;
const open = name => '<' + MARK + name + '>';
const close = name => '</' + MARK + name + '>';
function protocolBlock(secret, tool = 'qx_owner_appointment') {
  return [
    open('tool_calls'),
    open('invoke name="' + tool + '"'),
    '<' + MARK + 'parameter name="title" string="true">' + secret + '</' + MARK + 'parameter>',
    '<' + MARK + 'parameter name="quote" string="true">' + secret + '</' + MARK + 'parameter>',
    close('invoke'),
    close('tool_calls'),
  ].join('\n');
}

const receipt = {
  generatedAt: new Date().toISOString(), product, upstream,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0, scenarios: [],
};
function add(checks, id, ok, detail) {
  checks.push({ id, ok: !!ok, ...(detail !== undefined ? { detail } : {}) });
}
function outgoingTexts(frame) {
  return (frame?.params?.message ?? []).filter(s => s.type === 'text').map(s => s.data?.text ?? '');
}
function tidy(s) { return s.replace(/\s+/gu, ''); }
async function configureLife(fx, enabled = false, autoMemory = false) {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({ action: 'lifeSettings', settings: { revision: life.revision, enabled, autoMemory, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' } });
}

// ---------- 1. static protocol debris, real structured tool calls, no-tool retry, restart history ----------
async function protocolScenarios() {
  const r = { name: 'qm_protocol_cases', checks: [], pass: false, cases: [] };
  const c = r.checks;
  const fx = await openFixture({ upstream, product, options: { tag: 'dsml' } });
  const queues = new Map();
  fx.providerOptions.handler = async body => {
    const key = [...(body.messages ?? [])].reverse().find(m => m.role === 'user')?.content ?? '';
    const queue = queues.get(key);
    const next = queue?.shift();
    if (!next) return { content: '合成常规回执。' };
    return typeof next === 'function' ? next(body) : next;
  };
  const sentList = [];
  async function send(text, responses, opts = {}) {
    queues.set(text, [...(responses ?? [{ content: '普通回复：' + text }])]);
    const talkStart = fx.talk.length, postedStart = fx.posted.length;
    const sent = await fx.sendQQ(text, { terminal: true, ...opts });
    await delay(220);
    const frames = fx.talk.slice(talkStart).filter(f => f.action === 'send_private_msg' && String(f.params?.user_id) === String(fx.owner));
    const bubbles = frames.flatMap(outgoingTexts);
    const requests = fx.posted.slice(postedStart);
    const row = sent.row ?? await fx.receiptRow(sent.messageId);
    sentList.push({ text, messageId: sent.messageId, row, bubbles, requests });
    return { sent, frames, bubbles, requests, row };
  }
  try {
    await configureLife(fx, false, false);
    // A private owner thought whose body is a tool-only internal result.
    const INTERNAL = 'TOOL_RESULT_SECRET_8842';
    await fx.openQQ({ recall: false, keepHistory: true, calls: 200 });
    const panel = await fx.plugin('thoughts', { action: 'read', channel: 'qq' });
    await fx.plugin('thoughts', { action: 'change', channel: 'qq', scope: panel.scope,
      change: { action: 'add', text: '内部念头正文-' + INTERNAL, visibility: 'next' } });

    const secrets = [];
    const staticCases = [
      { id: 'isolated_close', raw: '孤立标签前文。' + close('invoke') + '孤立标签后文。',
        has: ['孤立标签前文。', '孤立标签后文。'] },
      { id: 'multiple_closers', raw: '多标签前文。' + close('invoke') + close('tool_calls') + close('invoke') + '多标签后文。',
        has: ['多标签前文。', '多标签后文。'] },
      { id: 'complete_nested_params', raw: '完整参数前文。\n' + protocolBlock('NESTED_PARAM_SECRET_3917') + '\n完整参数后文。',
        has: ['完整参数前文。', '完整参数后文。'], secret: 'NESTED_PARAM_SECRET_3917' },
      { id: 'incomplete_tool_call', raw: '不完整前文。\n' + open('tool_calls') + '\n' + open('invoke name="qx_thought"') + '\n' +
          '<' + MARK + 'parameter name="id" string="true">INCOMPLETE_SECRET_7731',
        has: ['不完整前文。'], secret: 'INCOMPLETE_SECRET_7731', allowsEmptyAfter: true },
      { id: 'protocol_before_middle_after', raw: '第一段普通正文。' + close('invoke') + '第二段普通正文。' +
          protocolBlock('MIDDLE_PARAM_SECRET_5522') + '第三段普通正文。' + close('calls'),
        has: ['第一段普通正文。', '第二段普通正文。', '第三段普通正文。'], secret: 'MIDDLE_PARAM_SECRET_5522' },
      { id: 'literal_protocol_code_example',
        raw: '写法是 `' + open('calls') + '`。\n```js\nconst tag = "' + open('tool_calls') + '";\nconsole.log("CODE_EXAMPLE_5521");\n```\n这是普通代码。',
        has: ['写法是 ', '`' + open('calls') + '`', 'const tag = "' + open('tool_calls') + '";', 'console.log("CODE_EXAMPLE_5521");', '这是普通代码。'],
        allowsLiteralProtocol: true },
    ];
    for (const item of staticCases) {
      const user = '协议静态-' + item.id;
      const out = await send(user, [{ content: item.raw }]);
      const joined = out.bubbles.join('');
      const wire = JSON.stringify(out.requests);
      const detail = { rowStatus: out.row?.status, bubbles: out.bubbles, answer: out.row?.answer ?? null,
        requests: out.requests.length, tools: out.requests.map(b => (b.tools ?? []).map(t => t.function?.name)) };
      const ordinaryOk = out.bubbles.length > 0 && item.has.every(h => joined.includes(h));
      const secretOk = !item.secret || (!joined.includes(item.secret) && !String(out.row?.answer ?? '').includes(item.secret));
      const markerOk = item.allowsLiteralProtocol || !joined.includes(MARK);
      const answerOk = item.allowsLiteralProtocol
        ? joined === String(out.row?.answer ?? '')
        : joined === String(out.row?.answer ?? '') && !String(out.row?.answer ?? '').includes(MARK);
      if (!item.allowsLiteralProtocol) {
        add(c, item.id + ':ordinary_body_preserved', ordinaryOk, detail);
        add(c, item.id + ':protocol_not_in_visible_bubbles', markerOk, { bubbles: out.bubbles });
        if (item.secret) add(c, item.id + ':nested_parameter_secret_not_leaked', secretOk, { secret: item.secret });
        add(c, item.id + ':stored_answer_equals_delivered', answerOk, { answer: out.row?.answer ?? null });
      } else {
        add(c, item.id + ':ordinary_code_example_preserved_exactly', joined === item.raw, { lengthRaw: item.raw.length, lengthGot: joined.length, bubbles: out.bubbles });
        add(c, item.id + ':stored_answer_matches', String(out.row?.answer ?? '') === joined);
      }
      add(c, item.id + ':one_provider_completion', out.requests.length === 1, detail.requests);
      r.cases.push({ id: item.id, rawLength: item.raw.length, ...detail });
      if (item.secret) secrets.push(item.secret);
    }

    // No-tool retry: both attempts return only protocol debris and must not become a visible message.
    const RETRY_A = 'NO_TOOL_RETRY_SECRET_A_107';
    const RETRY_B = 'NO_TOOL_RETRY_SECRET_B_207';
    secrets.push(RETRY_A, RETRY_B);
    const retryOut = await send('协议-无工具补答仍失败', [
      { content: protocolBlock(RETRY_A, 'qx_thought') },
      { content: protocolBlock(RETRY_B, 'qx_owner_appointment') },
    ]);
    add(c, 'no_tool_retry:empty_protocol_is_not_delivered', retryOut.bubbles.length === 0 && retryOut.row?.status !== 'sent',
      { status: retryOut.row?.status, bubbles: retryOut.bubbles, answer: retryOut.row?.answer ?? null });
    add(c, 'no_tool_retry:attempted_exactly_once_more_without_tools', retryOut.requests.length === 2 &&
      (retryOut.requests[0].tools?.length ?? 0) > 0 && (retryOut.requests[1].tools?.length ?? 0) === 0,
      { requests: retryOut.requests.length, tools: retryOut.requests.map(b => (b.tools ?? []).map(t => t.function?.name)) });
    add(c, 'no_tool_retry:secrets_not_stored', ![RETRY_A, RETRY_B].some(x => JSON.stringify(retryOut.row ?? {}).includes(x)),
      { row: retryOut.row ?? null });

    // Structured tool -> internal result -> normal answer: result and args stay off QQ.
    const ARG = 'TOOL_ARG_SECRET_3355';
    secrets.push(ARG, INTERNAL);
    const toolOk = await send('协议-工具结果正常总结', [
      { tool: { id: 'call_dsml_ok_1', name: 'qx_thought', args: { action: 'list', id: ARG } } },
      { content: '查过了，这里只给普通总结结论。' },
    ]);
    const okWire = JSON.stringify(toolOk.requests);
    add(c, 'structured_tool_normal:only_final_bubble_delivered', toolOk.bubbles.length >= 1 &&
      toolOk.bubbles.join('').includes('查过了，这里只给普通总结结论。'), { bubbles: toolOk.bubbles, status: toolOk.row?.status });
    add(c, 'structured_tool_normal:arg_and_result_not_visible', ![ARG, INTERNAL].some(x =>
      toolOk.bubbles.join('').includes(x) || JSON.stringify(toolOk.row ?? {}).includes(x)), { row: toolOk.row ?? null });
    add(c, 'structured_tool_normal:internal_result_present_only_in_tool_continuation',
      toolOk.requests.length === 2 && JSON.stringify(toolOk.requests[1].messages.find(m => m.role === 'tool') ?? {}).includes(INTERNAL) &&
      !JSON.stringify(toolOk.requests[1].messages.filter(m => m.role !== 'tool')).includes(INTERNAL),
      { requests: toolOk.requests.length });
    add(c, 'structured_tool_normal:arg_absent_from_second_request_text', !JSON.stringify(toolOk.requests[1].messages.filter(m => m.role !== 'assistant' || !m.tool_calls)).includes(ARG),
      { roles: toolOk.requests[1].messages.map(m => m.role) });

    // Structured tool succeeds, model then returns only protocol tags.
    const POST = 'POST_TOOL_TAG_ONLY_SECRET_6401';
    secrets.push(POST);
    const tagOnly = await send('协议-工具成功后只回标签', [
      { tool: { id: 'call_dsml_tags_1', name: 'qx_thought', args: { action: 'list' } } },
      { content: protocolBlock(POST, 'qx_owner_appointment') },
      { content: protocolBlock(POST, 'qx_owner_appointment') },
    ]);
    const tagWire = JSON.stringify(tagOnly.requests);
    add(c, 'tool_then_tags_only:no_visible_bubble_or_sent_status', tagOnly.bubbles.length === 0 && tagOnly.row?.status !== 'sent',
      { status: tagOnly.row?.status, bubbles: tagOnly.bubbles, answer: tagOnly.row?.answer ?? null });
    add(c, 'tool_then_tags_only:tool_was_actually_called_once', tagOnly.requests.length === 3 &&
      JSON.stringify(tagOnly.requests[1].messages).includes('call_dsml_tags_1') &&
      JSON.stringify(tagOnly.requests[1].messages.find(m => m.role === 'tool') ?? {}).includes(INTERNAL) &&
      (tagOnly.requests[2].tools?.length ?? 0) === 0,
      { requests: tagOnly.requests.length, tools: tagOnly.requests.map(b => (b.tools ?? []).length) });
    add(c, 'tool_then_tags_only:tag_secret_not_stored', !JSON.stringify(tagOnly.row ?? {}).includes(POST) && !tagWire.includes('"role":"tool","content":"' + POST),
      { row: tagOnly.row ?? null });

    // Plain next turn: SQLite/replayed history must not revive leaked protocol params or tool-only results.
    const after = await send('协议-历史重载后的普通消息', [{ content: '历史重载后的普通回复。' }]);
    const afterWire = JSON.stringify(after.requests);
    add(c, 'history_after_cases:ordinary_turn_works', after.row?.status === 'sent' && after.bubbles.join('').includes('历史重载后的普通回复。'),
      { status: after.row?.status, bubbles: after.bubbles });
    add(c, 'history_after_cases:no_protocol_secrets_or_tool_only_result_in_next_request',
      !secrets.some(x => afterWire.includes(x)), { checkedSecrets: secrets.length,
        hit: secrets.filter(x => afterWire.includes(x)) });
    add(c, 'history_after_cases:ordinary_prior_history_retained', after.requests[0]?.messages?.some(m => m.role === 'user' && m.content === '协议-工具结果正常总结') &&
      after.requests[0]?.messages?.some(m => m.role === 'assistant' && String(m.content ?? '').includes('查过了，这里只给普通总结结论。')),
      { roles: after.requests[0]?.messages?.map(m => m.role) });
    add(c, 'history_after_cases:code_example_still_present_without_adjacent_protocol',
      afterWire.includes('CODE_EXAMPLE_5521') && !afterWire.includes('NESTED_PARAM_SECRET_3917'),
      { codePreserved: afterWire.includes('CODE_EXAMPLE_5521') });
    r.cases.push({ id: 'after', bubbles: after.bubbles, rowStatus: after.row?.status, requests: after.requests.length });
  } catch (error) {
    r.error = error?.stack ?? String(error);
  } finally {
    await fx.close();
    r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage };
  }
  r.pass = c.length > 0 && c.every(x => x.ok) && !r.error;
  return r;
}

// ---------- 2. disconnect then history reload with protocol debris in the gap ----------
async function reconnectScenario() {
  const r = { name: 'qm_disconnect_history_reload', checks: [], pass: false };
  const c = r.checks;
  const fx = await openFixture({ upstream, product, options: { tag: 'dsml-reconnect' } });
  const queues = new Map();
  fx.providerOptions.handler = async body => {
    const key = [...(body.messages ?? [])].reverse().find(m => m.role === 'user')?.content ?? '';
    const q = queues.get(key);
    return q?.length ? q.shift() : { content: '合成普通回复。' };
  };
  try {
    await configureLife(fx, false, false);
    await fx.openQQ({ recall: false, keepHistory: true, calls: 100, resilient: true });
    queues.set('断线前普通消息', [{ content: '断线前的普通回复。' }]);
    const before = await fx.sendQQ('断线前普通消息');
    add(c, 'before_disconnect_normal', before.row?.status === 'sent');
    queues.set('断线前协议空回合', [{ content: protocolBlock('DISCONNECT_GAP_SECRET_8123') }, { content: protocolBlock('DISCONNECT_GAP_SECRET_9123') }]);
    const gap = await fx.sendQQ('断线前协议空回合', { terminal: true });
    add(c, 'protocol_only_turn_not_sent', gap.row?.status !== 'sent' && !fx.talk.some(f => outgoingTexts(f).some(t => t.includes('DISCONNECT_GAP_SECRET'))),
      { status: gap.row?.status });
    const oldPeer = fx.peer;
    oldPeer.close(1011, 'synthetic drop');
    await fx.waitFor(() => fx.peer && fx.peer !== oldPeer && fx.peer.readyState === 1, 'reconnect after drop', 15000);
    const stage = await fx.waitFor(async () => {
      const x = await fx.qq({ action: 'read', connection: fx.connection });
      return x.state === 'ready' ? x : null;
    }, 'QQ ready after drop reconnect', 12000);
    add(c, 'auto_reconnected_after_drop', stage.state === 'ready');
    queues.set('断线重连后的普通消息', [{ content: '断线重连后的普通回复。' }]);
    const start = fx.posted.length;
    const after = await fx.sendQQ('断线重连后的普通消息');
    const req = fx.posted.slice(start).find(b => b.messages?.some(m => m.role === 'user' && m.content === '断线重连后的普通消息'));
    const wire = JSON.stringify(req?.messages ?? []);
    add(c, 'after_reconnect_reply_works', after.row?.status === 'sent' && fx.talk.some(f => outgoingTexts(f).includes('断线重连后的普通回复。')));
    add(c, 'reload_keeps_ordinary_history', wire.includes('断线前普通消息') && wire.includes('断线前的普通回复。'),
      { roles: req?.messages?.map(m => m.role) });
    add(c, 'reload_excludes_protocol_gap_secret', !wire.includes('DISCONNECT_GAP_SECRET_8123') && !wire.includes('DISCONNECT_GAP_SECRET_9123') && !wire.includes(MARK));
    r.detail = { gapStatus: gap.row?.status, stage: stage.state };
  } catch (error) {
    r.error = error?.stack ?? String(error);
  } finally {
    await fx.close();
    r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage };
  }
  r.pass = c.length > 0 && c.every(x => x.ok) && !r.error;
  return r;
}

// ---------- 3. proactive contact uses the same visible-text boundary ----------
async function proactiveScenario() {
  const r = { name: 'qm_proactive_protocol_boundary', checks: [], pass: false };
  const c = r.checks;
  const fx = await openFixture({ upstream, product, options: { tag: 'dsml-proactive', lifeEnabled: true } });
  const VISIBLE = '主动来问一句：窗外的风停了吗？';
  const PROACTIVE_SECRET = 'PROACTIVE_SAY_PARAM_SECRET_4410';
  const RAW_SAY = VISIBLE + protocolBlock(PROACTIVE_SECRET, 'qx_owner_appointment') + '主动消息结尾。';
  fx.providerOptions.handler = async body => {
    const latest = body.messages?.at(-1);
    if (latest?.role === 'user' && latest.content === '收到主动消息后的普通回复测试') return { content: '收到主动消息后的普通回复。' };
    const systemText = body.messages?.filter(m => m.role === 'system').map(m => String(m.content ?? '')).join('\n') ?? '';
    if (systemText.includes('生活片刻 · 不是千夏的新消息')) return { content: JSON.stringify({ say: RAW_SAY }) };
    if (systemText.includes('用我的第一人称写一则')) return { content: '今天风很轻，适合开窗。' };
    if (body.messages?.some(m => m.role === 'system' && String(m.content).includes('行动'))) return { content: '{}' };
    return { content: '合成常规回执。' };
  };
  try {
    await configureLife(fx, true, false);
    await fx.openQQ({ recall: true, keepHistory: true, calls: 100 });
    const panel = await fx.plugin('thoughts', { action: 'read', channel: 'qq' });
    await fx.plugin('thoughts', { action: 'change', channel: 'qq', scope: panel.scope,
      change: { action: 'add', text: '合成主动念头：想问问窗外的风停了没有。', visibility: 'share' } });
    const settings = { ...panel.contact.settings, enabled: true, warmupMinutes: 0, cooldownMinutes: 0, quietFrom: 0, quietTo: 0 };
    await fx.plugin('thoughts', { action: 'contact', channel: 'qq', scope: panel.scope, rev: panel.contact.rev, settings });
    const policyRead = await fx.world({ action: 'read' });
    await fx.world({ action: 'policy', rev: policyRead.world.policy.rev, quietStart: '00:00', quietEnd: '00:00', paused: false });
    const title = '合成主动联系DSML触发活动';
    const planned = await fx.world({ action: 'plan', title, dueAt: Date.now() - 750 });
    const activity = planned.world.activities.find(x => x.title === title && x.state === 'due');
    const talkBefore = fx.talk.length;
    await fx.world({ action: 'complete', id: activity.id, rev: activity.rev });
    let frame = null, row = null;
    await fx.waitFor(async () => {
      const roomView = await fx.readRoom();
      row = roomView.rows.find(x => String(x.id).startsWith('life:') && String(x.answer ?? '').includes('主动来问一句'));
      frame = fx.talk.slice(talkBefore).find(f => f.action === 'send_private_msg' && outgoingTexts(f).some(t => t.includes('主动来问一句')));
      return !!frame && !!row;
    }, 'proactive protocol-sanitized message', 15000);
    const joined = outgoingTexts(frame).join('');
    add(c, 'proactive_ordinary_text_delivered', joined.includes(VISIBLE) && joined.includes('主动消息结尾。'), { joined });
    add(c, 'proactive_protocol_block_and_secret_not_delivered', !joined.includes(PROACTIVE_SECRET) && !joined.includes(MARK),
      { hasMarker: joined.includes(MARK), hasSecret: joined.includes(PROACTIVE_SECRET) });
    add(c, 'proactive_stored_answer_is_visible_only', String(row.answer).includes(VISIBLE) && !String(row.answer).includes(PROACTIVE_SECRET) &&
      !String(row.answer).includes(MARK), { answer: row.answer });
    await delay(200);
    const start = fx.posted.length;
    const after = await fx.sendQQ('收到主动消息后的普通回复测试');
    const req = fx.posted.slice(start).find(b => b.messages?.some(m => m.role === 'user' && m.content === '收到主动消息后的普通回复测试'));
    const wire = JSON.stringify(req?.messages ?? []);
    add(c, 'passive_after_proactive_keeps_clean_assistant_history',
      after.row?.status === 'sent' && wire.includes('主动来问一句') && !wire.includes(PROACTIVE_SECRET) && !wire.includes(MARK),
      { status: after.row?.status, hasSecret: wire.includes(PROACTIVE_SECRET), hasMarker: wire.includes(MARK) });
    add(c, 'proactive_and_passive_remain_distinct_roles',
      req?.messages?.some(m => m.role === 'assistant' && String(m.content).includes('主动来问一句')) &&
      !req?.messages?.some(m => m.role === 'user' && String(m.content).includes('主动来问一句')),
      { roles: req?.messages?.map(m => m.role) });
    r.detail = { joined, answer: row.answer };
  } catch (error) {
    r.error = error?.stack ?? String(error);
  } finally {
    await configureLife(fx, false, false).catch(() => {});
    await fx.close();
    r.wire = { providerRequests: fx.posted.length, oneBotFrames: fx.talk.length, failures: fx.failures, stage: fx.stage };
  }
  r.pass = c.length > 0 && c.every(x => x.ok) && !r.error;
  return r;
}

receipt.scenarios.push(await protocolScenarios());
receipt.scenarios.push(await reconnectScenario());
receipt.scenarios.push(await proactiveScenario());
receipt.completed = true;
receipt.overall = {
  scenarios: receipt.scenarios.length,
  passed: receipt.scenarios.filter(x => x.pass).length,
  failed: receipt.scenarios.filter(x => !x.pass).map(x => x.name),
  checks: receipt.scenarios.reduce((n, x) => n + x.checks.length, 0),
  failedChecks: receipt.scenarios.flatMap(x => x.checks.filter(k => !k.ok).map(k => ({ scenario: x.name, ...k }))),
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify({ overall: receipt.overall,
  errors: receipt.scenarios.filter(x => x.error).map(x => ({ name: x.name, error: x.error.split('\n')[0] })) }, null, 2));
if (receipt.overall.failed.length > 0) process.exitCode = 1;
