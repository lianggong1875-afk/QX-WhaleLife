// Additional only-on-request test cases for the existing qq-semantic-wire harness.
import {createHash} from 'node:crypto';

const oldPreference = '我一直喜欢珊瑚橘果酱。';
const newPreference = '我现在改口味了，长期更喜欢紫藤梨果酱，不喜欢珊瑚橘果酱了。';
const newClaim = '我长期更喜欢紫藤梨果酱。';
const appointment = '彩绳灯座预约';
const uniqueThought = '给窗台做一个蓝纸月亮书签';
const diary = '合成日记原文：青色陶灯今天放回了木盒。';
const secondLetter = '合成第二封原文：红枫木书签留给以后，也留着看过的星图。';
const privateWebOnly = '桌面独有记录：蓝莓布灯的展示还没开始。';
const privateQQOnly = 'QQ独有记录：银翼书夹在窗边。';
const blocks = '桥边树影慢慢变长远处窗户透出暖光花盆里有新叶我把这片普通风景写下来';
const long = blocks.repeat(140).slice(0, 3900);
const fakeReply = '收到这条合成测试消息。';
const lifeRead = 'qx_read_owner_life', webRead = 'qx_read_local_memory', semantic = 'qx_organize_memory';
const claim = (quote, text, kind, subject = 'owner') => ({action: 'create', quote, text, kind, subject, world: 'real', certainty: 'stated', persistence: 'lasting'});
const latest = body => body.messages.findLast(m => m.role === 'user')?.content;
const contains = (value, mark) => typeof mark === 'string' && mark.length>0 && JSON.stringify(value ?? null).includes(mark);
const sig = v => createHash('sha256').update(v).digest('hex');
const toolBody = body => {try {return JSON.parse(body?.messages.at(-1)?.content);} catch {return null;}};
const projection = body => body?.messages.filter(m => m.role === 'system' && String(m.content).startsWith('相关往事'));

export function dailyQQExercise({estimatedReferenceTokens, estimatedTokens}, persona) {
  const planned = new Map(), samples = [];
  function respond(body) {
    if (body.messages.some(m => String(m.content).includes('用我的第一人称写一则')))return {content: diary};
    const step = planned.get(latest(body));
    const content = step?.reply ?? fakeReply;
    if (!step || body.messages.at(-1)?.role === 'tool')return {content};
    if (!step.tool || !body.tools?.some(t => t.function.name === step.tool))return {content};
    let args = step.args;
    if (step.operation) {
      const frame = body.messages.find(m => m.role === 'system' && String(m.content).startsWith('【当轮记忆整理】'));
      const parsed = frame ? JSON.parse(frame.content.trim().split('\n').at(-1)) : null;
      if (!parsed)return {content};
      const target = step.target ? parsed.可改对象?.find(r => r.text?.includes(step.target)) : null;
      if (step.target && !Number.isInteger(target?.slot) && typeof target?.slot !== 'string')return {content};
      args = {operations: [{...step.operation, ...(target ? {target: target.slot} : {})}]};
    }
    return {content: step.tool === 'qx_thought' ? '' : content, tool: {name: step.tool, args}};
  }

  async function run(h) {
    const {web, sendQQ, openQQ, shutQQ, qq, pr, world, plugin, post, get, close, launch, posted, talk, snapshot, revoke, wait} = h;
    function record(id, good, detail) {samples.push({id, pass: Boolean(good), ...detail});}
    async function turn(channel, id, phrase, plan = {}, options = {}) {
      const start = posted.length, sent = talk.length, messageId = snapshot().nextQQ;
      const reply = plan.reply ?? ('合成宿主回执 '+id+'：现在能接着聊。');
      planned.set(phrase, {...plan, reply});
      try {
        if (channel === 'web')await web(phrase); else await sendQQ(phrase, options);
      } finally {planned.delete(phrase);}
      const frames = posted.slice(start).filter(x => latest(x) === phrase);
      const wireOut = talk.slice(sent);
      return {first: frames[0], last: frames.at(-1), frames: frames.length, receipt: toolBody(frames.at(-1)),
        sent: wireOut.length, answer: wireOut.flatMap(x => x.params.message).findLast(x => x.type === 'text')?.data.text, messageId};
    }
    const ownerLookup = (kind, query, extra = {}) => ({tool: lifeRead, args: {kind, ...(query ? {query} : {}), ...extra}});
    const webLookup = (view, query, extra = {}) => ({tool: webRead, args: {view, ...(query ? {query} : {}), ...extra}});
    const organizer = (operation, target) => ({tool: semantic, operation, target});
    const recent = (body, t) => contains(body?.messages, t);
    const summary = result => ({frames: result.frames, sent: result.sent, toolContinuation: result.last?.messages.at(-1)?.role === 'tool'});
    await openQQ({calls: 65, transfer: 'conversation'});
    const created = await turn('web', 'CROSS-CREATE', oldPreference, organizer(claim(oldPreference, oldPreference, 'preference')));
    const inquiry = '你还记得我以前说过喜欢什么果酱吗，是珊瑚橘吗？';
    const read = await turn('qq', 'CROSS-READ', inquiry, ownerLookup('memory', '珊瑚橘果酱', {criteria: {subject: 'owner'}}));
    record('CROSS-PREFERENCE-WEB-QQ', contains(read.receipt, oldPreference), {...summary(read), sourceFrames: created.frames,
      autoRecallInWire: contains(projection(read.first), oldPreference), toolContainsPreference: contains(read.receipt, oldPreference)});
    const ack = await turn('qq', 'CROSS-ACK', '嗯');
    const follow = await turn('qq', 'CROSS-FOLLOW', '那刚才我说的口味你还能接着聊吗？');
    record('CROSS-QQ-ACK-FOLLOW', recent(ack.first, inquiry) && recent(ack.first, read.answer) &&
      recent(follow.first, '嗯') && recent(follow.first, ack.answer) &&
      !follow.first?.messages.some(m => m.role === 'tool' || m.tool_calls), {
      ackContainsPreviousOwner: recent(ack.first, inquiry), ackContainsPreviousAnswer: recent(ack.first, read.answer),
      followContainsAck: recent(follow.first, '嗯'), followContainsAckAnswer: recent(follow.first, ack.answer),
      oldToolFrames: follow.first?.messages.filter(m => m.role === 'tool' || m.tool_calls).length, ...summary(follow)});
    const revised = await turn('qq', 'CROSS-REVISE', newPreference, organizer({
      ...claim(newPreference, newClaim, 'preference'), action: 'revise'}, '珊瑚橘果酱'));
    const now = await turn('web', 'CROSS-WEB', '帮我看看我现在喜欢的果酱是什么。', webLookup('memory', '果酱', {subject: 'owner'}));
    record('CROSS-PREFERENCE-QQ-WEB', contains(now.receipt, newClaim) && !contains(now.receipt, oldPreference), {
      ...summary(now), sourceFrames: revised.frames, revisedSeen: contains(now.receipt, newClaim), oldSeen: contains(now.receipt, oldPreference)});

    const dayCST = new Date(Date.now()+2*86400000+8*3600000).toISOString().slice(0, 10);
    const schedule = '约定 '+dayCST+' 15:00 '+appointment;
    const initial = await turn('web', 'CROSS-SCHEDULE', schedule, organizer(claim(schedule, schedule, 'commitment', 'joint')));
    const readWorld = async() => {
      const w = (await world({action: 'read'})).world;
      const hits = w.activities.filter(a => a.title === appointment);
      return {states: hits.map(a => a.state), events: w.events.filter(e => hits.some(a => a.id === e.activityId)).map(e => e.type)};
    };
    const before = await readWorld(), cancel = '取消约定 '+appointment;
    const commitmentWasActive = (await pr({action: 'search', query: appointment})).results.some(x => x.status === 'current' && x.text === schedule);
    const cancelled = await turn('qq', 'CROSS-CANCEL', cancel);
    const after = await readWorld(), ledger = await pr({action: 'search', query: appointment});
    const activeCommitment = ledger.results.some(x => x.status === 'current' && x.text === schedule);
    record('CROSS-APPOINTMENT-CANCEL', before.states.length === 1 && before.states[0] === 'scheduled' &&
      commitmentWasActive && cancelled.frames === 0 && cancelled.sent === 1 && cancelled.answer?.includes('已取消') &&
      !activeCommitment && after.states.length === 1 && after.states[0] === 'cancelled',
      {schedule, cancel, sourceFrames: initial.frames, cancelFrames: cancelled.frames, before, after, commitmentWasActive, activeCommitment,
        note: 'Semantic cancellation and the actual scheduled World item are independent observations.'});

    const note = await turn('qq', 'CROSS-NOTE', '你愿意的话，可以把蓝纸书签这个小想法记在自己的念头里。', {
      tool: 'qx_thought', args: {action: 'add', text: uniqueThought, visibility: 'next'}}, {status: 'noted'});
    const nowWeb = (await plugin('thoughts', {action: 'read', channel: 'web'}));
    const nowQQ = (await plugin('thoughts', {action: 'read', channel: 'qq'}));
    const webThought = nowWeb.items.find(x => x.author === 'qx' && x.text === uniqueThought);
    record('CROSS-THOUGHT-QQ-WEB', Boolean(webThought) && nowQQ.items.some(x => x.id === webThought.id) && note.sent === 0,
      {...summary(note), webVisible: Boolean(webThought), sameItem: nowQQ.items.some(x => x.id === webThought?.id), sameScope: nowWeb.scope === nowQQ.scope});

    const birthday = '千星的生日是九月二十七日。';
    const recorded = await turn('web', 'CROSS-BIRTHDAY-RECORD', birthday,
      organizer(claim(birthday, birthday, 'event', 'persona')));
    const date = await turn('qq', 'CROSS-BIRTHDAY-QQ', '你记得自己的生日吗？',
      ownerLookup('memory', '生日', { criteria: { subject: 'persona' } }));
    const visibleInBoth = recorded.first?.messages.some(m => m.role === 'system' && m.content.includes(persona)) &&
      date.first?.messages.some(m => m.role === 'system' && m.content.includes(persona));
    record('CROSS-PERSONA-BIRTHDAY', visibleInBoth && contains(date.receipt, birthday), {
      visibleInBoth, birthdayReceived: contains(date.receipt, birthday), ...summary(date),
    });

    const opened = await turn('web', 'CROSS-LETTER-DESKTOP', '你可以看看第二封信的第一页。', webLookup('letter', null, {ordinal: 2, page: 1}));
    const asked = await turn('qq', 'CROSS-LETTER-QQ', '第二封信提到书签的那一页，可以再看看吗？', ownerLookup('letter', null, {ordinal: 2, page: 1}));
    record('CROSS-LETTERS', contains(opened.receipt, secondLetter) && contains(asked.receipt, secondLetter), {
      webReceipt: contains(opened.receipt, secondLetter), qqReceipt: contains(asked.receipt, secondLetter),
      sameOriginal: contains(opened.receipt, secondLetter) && contains(asked.receipt, secondLetter),
      autoPreviewQQ: recent(asked.first, secondLetter)});

    const dMark = await turn('web', 'CROSS-DESKTOP-ONLY', privateWebOnly);
    const qMark = await turn('qq', 'CROSS-QQ-ONLY', privateQQOnly);
    const groupBefore = posted.length;
    const group = await turn('qq', 'CROSS-GROUP', '大家晚上好，我今晚在书桌前喝热柚子茶。', {}, {
      room: 'group:822', user: 813, mention: true, status: 'draft'});
    const groupSearch = await pr({action: 'search', query: '热柚子茶'});
    record('CROSS-CHANNEL-SCOPE', dMark.frames === 1 && qMark.frames === 1 && group.frames === 1 && group.sent === 0 &&
      !recent(group.first, persona) && !recent(group.first, privateQQOnly) && !recent(group.first, newClaim) && !recent(group.first, secondLetter) && !recent(qMark.first, privateWebOnly) &&
      !group.first?.tools?.some(t => [lifeRead, 'qx_read_shared_memory', semantic, 'qx_thought'].includes(t.function.name)) &&
      groupSearch.results.every(x => x.status !== 'current'),
      {groupModelPosts: posted.length-groupBefore, ...summary(group), tools: group.first?.tools?.map(x => x.function.name) ?? [],
        privateMaterialInGroup: recent(group.first, privateQQOnly) || recent(group.first, newClaim) || recent(group.first, secondLetter),
        privateDesktopMarkerInQQ: recent(qMark.first, privateWebOnly), groupFactCurrent: groupSearch.results.some(x => x.status === 'current')});
    const {dialogue} = await qq({action: 'read', connection: snapshot().connection});
    const target = dialogue?.choices.find(x => x.id === 'fixture-next');
    if (target)await qq({action: 'switch-model', model: target.id, modelVersion: target.version, connection: snapshot().connection});
    const afterSwitch = await turn('qq', 'CROSS-QQ-MODEL', '我们接着说刚才书夹的事，我想往下聊。');
    const cfg = await get('/api/model-config');
    await post('/api/model-config', {revision: cfg.revision, timezone: cfg.timezone, providers: cfg.providers, models: cfg.models,
      bindings: cfg.bindings, personaModels: {...Object.fromEntries(cfg.personas.map(p => [p.id, p.model || null])), qx: 'fixture-next'}});
    const resumed = await turn('web', 'CROSS-WEB-MODEL', '我们顺着之前的桌面话题聊，我刚才说到哪里？');
    const desktopHistory = recent(resumed.first, privateWebOnly), qqHistory = recent(afterSwitch.first, privateQQOnly);
    record('CROSS-MODEL-LANES', afterSwitch.first?.model === 'fixture-next' && resumed.first?.model === 'fixture-next' &&
      desktopHistory && qqHistory && !recent(resumed.first, privateQQOnly) && !recent(afterSwitch.first, privateWebOnly), {
      qqModel: afterSwitch.first?.model, webModel: resumed.first?.model, desktopOwnHistory: desktopHistory,
      qqOwnHistory: qqHistory, qqHasWebMarker: recent(afterSwitch.first, privateWebOnly), webHasQQMarker: recent(resumed.first, privateQQOnly),
      desktopPreviousFrames: dMark.frames});
    const was = snapshot().session;
    await shutQQ(); await close(); await launch(); await openQQ({calls: 65, transfer: 'conversation', model: 'fixture-next'});
    const qRestart = await turn('qq', 'CROSS-QQ-RESTART', '重开之后还在说我们的书夹吗？');
    const wRestart = await turn('web', 'CROSS-WEB-RESTART', '重新打开以后，我们接着说展示。');
    const persisted = await plugin('thoughts', {action: 'read', channel: 'web'});
    const thoughtPersisted = persisted.items.some(x => x.id === webThought?.id), worldRestart = await readWorld();
    const cancelledCommitmentStillInactive = !(await pr({action: 'search', query: appointment})).results
      .some(x => x.status === 'current' && x.text === schedule);
    record('CROSS-RESTART', snapshot().session === was && recent(qRestart.first, privateQQOnly) && recent(wRestart.first, privateWebOnly) &&
      thoughtPersisted && worldRestart.states.length === after.states.length && worldRestart.states[0] === 'cancelled' &&
      cancelledCommitmentStillInactive, {
      qqReady: !!qRestart.first, webReady: !!wRestart.first, sessionPreserved: snapshot().session === was, thoughtPersisted,
      qqHistory: recent(qRestart.first, privateQQOnly), webHistory: recent(wRestart.first, privateWebOnly),
      worldRestart, cancelledCommitmentStillInactive});
    if (contains(now.receipt, newClaim) && revised.frames === 2) {
      await revoke(revised.messageId);
      await wait(async() => !(await pr({action: 'search', query: '紫藤梨果酱'})).results.some(x => x.status === 'current' && x.text === newClaim),
        'authorized QQ message withdrawal');
      const disappearQQ = await turn('qq', 'CROSS-WITHDRAW-QQ', '你还记得我如今喜欢的果酱吗？', ownerLookup('memory', '紫藤梨果酱', {criteria: {subject: 'owner'}}));
      const disappearWeb = await turn('web', 'CROSS-WITHDRAW-WEB', '请查查我以前说的紫藤梨果酱。', webLookup('memory', '紫藤梨果酱', {subject: 'owner', period: 'history'}));
      const onQQ = contains(disappearQQ.receipt, newClaim) || contains(projection(disappearQQ.first), newClaim);
      const onWeb = contains(disappearWeb.receipt, newClaim);
      record('CROSS-WITHDRAW', !onQQ && !onWeb && disappearQQ.frames === 2 && disappearWeb.frames === 2,
        {qqStillUsesWithdrawn: onQQ, webStillUsesWithdrawn: onWeb, qqFrames: disappearQQ.frames, webFrames: disappearWeb.frames});
    } else record('CROSS-WITHDRAW', false, {blocked: 'No verified current QQ revision was established.'});

    const tune = async(recallPaused, enabled = false) => {
      const {life} = await pr({action: 'read'});
      return pr({action: 'lifeSettings', settings: {revision: life.revision, enabled, autoMemory: true, recallPaused, modelId: 'fixture', dailyAt: '23:59'}});
    };
    await tune(false, true);
    const mark = '可见性验收已完成的合成事项';
    const p = (await world({action: 'plan', title: mark, dueAt: Date.now()-750})).world.activities.find(r => r.title === mark);
    if (p?.state === 'due')await world({action: 'complete', id: p.id, rev: p.rev});
    const diaryRun = await pr({action: 'diaryNow'});
    await tune(false);
    const control = await turn('qq', 'CROSS-DIARY-CONTROL', '请翻一下今天的慢生活日记。', ownerLookup('diary'));
    await tune(true);
    const checks = [];
    for (const kind of ['memory', 'diary', 'notebook', 'life', 'assets', 'world']) {
      const r = await turn('qq', 'CROSS-PAUSED-'+kind, '请按当前设置看一下这类生活资料：'+kind+'。', ownerLookup(kind, kind === 'memory' ? '果酱' : null));
      checks.push({view: kind, ...summary(r), reportsPaused: contains(r.receipt, '暂停'), diaryBody: contains(r.receipt, diary)});
    }
    await tune(false);
    record('CROSS-PAUSED-VIEWS', contains(control.receipt, diary) && checks.every(x => x.frames === 2 && !x.diaryBody), {
      diaryRecorded: diaryRun.result?.status, positiveControl: contains(control.receipt, diary), checks});

    await shutQQ(); await openQQ({calls: 12, model: 'fixture-narrow'});
    const calm = '我刚把小台灯下那张浅蓝色书签搬到左边的画册旁边。';
    const neighbor = '先接上一句短话，帮我看看台灯边上的标记。';
    const normal = await turn('qq', 'QQ-SHORT', calm);
    const normalFollow = await turn('qq', 'QQ-SHORT-FOLLOW', neighbor);
    const lengthProbe = await turn('qq', 'QQ-LONG', long);
    const longFollow = '刚刚那篇长观景记录之后，我们继续聊窗外。';
    const next = await turn('qq', 'QQ-LONG-FOLLOW', longFollow);
    const afterward = await turn('qq', 'QQ-AFTER-LONG', '现在说说我们上一句在聊什么吧。');
    const {owner, connection} = snapshot();
    const persistedLong = (await qq({action: 'read', connection, room: 'private:'+owner})).room.rows.find(x => x.id === String(lengthProbe.messageId));
    const included = recent(next.first, long);
    const historyEstimate = (next.first?.messages.slice(0, -1) ?? []).filter(m => m.role === 'user' || m.role === 'assistant')
      .reduce((tokens, m) => tokens+estimatedReferenceTokens(m.content)+8*Number(m.role === 'user'), 0);
    const wireBudget = body => body ? estimatedTokens(JSON.stringify({messages: body.messages, tools: body.tools}))+(body.max_tokens ?? 0) : null;
    const historyBudget = Math.floor(8192*.4);
    const shortContinued = recent(normalFollow.first, calm) && recent(normalFollow.first, normal.answer);
    const shortAfterContinued = recent(afterward.first, longFollow) && recent(afterward.first, next.answer);
    const firstWireEstimate = wireBudget(lengthProbe.first), nextWireEstimate = wireBudget(next.first);
    record('QQ-HISTORY-BUDGET', next.frames === 1 && lengthProbe.frames === 1 && persistedLong?.status === 'sent' &&
        persistedLong?.text === long && historyEstimate <= historyBudget && firstWireEstimate <= 8192 && nextWireEstimate <= 8192 &&
        shortContinued && shortAfterContinued, {
      configuredWindow: 8192, previousHanCount: [...long].length, previousDigest: sig(long), previousSent: lengthProbe.sent === 1,
      firstLongFrameFull: latest(lengthProbe.first ?? {messages: []}) === long,
      livePreviousStatus: persistedLong?.status, livePreviousCharacters: [...(persistedLong?.text ?? '')].length,
      shortContinued, shortAfterContinued,
      previousWholeInProviderFrame: included, historyBudget, historyEstimate, model: next.first?.model,
      priorSmallExcerptInOtherPrompt: next.first?.messages.some(m => m.role === 'system' && contains(m.content, long.slice(0, 20))),
      firstWireEstimate, nextWireEstimate,
      caveat: 'Per-history estimate matches local helper; whole-request estimate is not provider token accounting.'});
    const actionRequest = await qq({action: 'tide', option: 'actions', value: false, connection: snapshot().connection});
    const parentheses = [];
    for (const line of ['说明（点头）是我们的信号', '原来如此（我昨天才知道）', '这个功能（测试版）还挺好用',
      '（点头）是我们的信号', '（动作：点头）我听到了']) {
      const v = await turn('qq', 'QQ-PARENTHESES', '请把这一句作为完整自然正文回复：'+line, {reply: line});
      const expected = line.replace(/^（动作：点头）/u, '');
      parentheses.push({input: line, expected, actual: v.answer ?? null, sent: v.sent});
    }
    record('QQ-TIDE-PARENTHESES', actionRequest.tide?.actions === false && parentheses.every(x => x.actual === x.expected),
      {actions: actionRequest.tide?.actions, parentheses});
    await shutQQ();
    return samples;
  }
  return {respond, run, samples, secondLetter};
}
