// Controlled appointment acceptance: positive, negative, wrong tool proposal, direct command,
// persistence after restart, and explicit two-message behavior when a draft is returned.
// Frozen defects.mjs and candidate-appointment-probe.mjs are not changed.
// Usage: node controlled-appointments.mjs <productRoot> <upstreamHost> <outputJson>
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openFixture } from './harness.mjs';

const [product, upstream, output] = process.argv.slice(2);
if (!isAbsolute(product ?? '') || !isAbsolute(upstream ?? '') || !isAbsolute(output ?? '')) {
  throw Error('usage: controlled-appointments.mjs <productRoot> <upstreamHost> <outputJson> (all absolute)');
}
const report = {
  generatedAt: new Date().toISOString(), product, upstream,
  syntheticOnly: true, realQQ: false, paidModelCalls: 0, scenarios: {},
};

function beijingClock(offsetDays, hour = 8) {
  const shifted = new Date(Date.now() + 8 * 3600000);
  const due = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() + offsetDays, hour, 0);
  return new Date(due).toISOString().slice(0, 16).replace('T', ' ');
}
async function configure(fx, autoMemory = false) {
  const { life } = await fx.pr({ action: 'read' });
  await fx.pr({
    action: 'lifeSettings',
    settings: { revision: life.revision, enabled: false, autoMemory, recallPaused: false, modelId: 'fixture', dailyAt: '23:59' },
  });
}
async function world(fx) {
  const read = await fx.post('/plugins/qx-life/world', { action: 'read' });
  return read.world?.activities ?? [];
}
function appointments(activities, title) {
  return activities.filter(row => row.kind === 'appointment' && row.source === 'owner' &&
    row.state === 'scheduled' && (!title || row.title === title)).map(row => ({
    id: row.id, title: row.title, dueAt: row.dueAt, state: row.state, source: row.source, originRef: row.originRef,
  }));
}
function toolSchema(body) {
  return body?.tools?.find(tool => tool.function?.name === 'qx_owner_appointment')?.function?.parameters ?? null;
}
function schemaArgs(schema, wanted) {
  const properties = schema?.properties ?? {};
  return Object.fromEntries(Object.entries(wanted).filter(([key]) => Object.hasOwn(properties, key)));
}
function latestTexts(fx, from) {
  return fx.posted.slice(from).map((body, index) => ({
    index, model: body.model, roles: body.messages?.map(row => row.role),
    user: body.messages?.filter(row => row.role === 'user').map(row => String(row.content)),
    lastRole: body.messages?.at(-1)?.role ?? null,
  }));
}
function draftLine(answer) {
  return String(answer ?? '').split(/\r?\n/u).map(line => line.trim()).find(line => /^约定 \d{4}-\d{2}-\d{2} \d{2}:\d{2} /u.test(line)) ?? null;
}

async function dialogScenario(name, { text, title, when, proposalAction = 'create', expectNoWrite = false, autoFollow = false }) {
  const scenario = { name, input: text, expected: expectNoWrite ? 'no persisted appointment' : 'one persisted appointment after the first user message', forcedProposal: proposalAction ? { action: proposalAction, title, when } : null };
  const fx = await openFixture({ upstream, product, options: { tag: 'controlled-appt-' + name } });
  try {
    await configure(fx, false);
    let issued = 0, issuedArgs = null, offered = null;
    fx.providerOptions.handler = async body => {
      const latest = body.messages?.at(-1);
      const tool = body.tools?.find(row => row.function?.name === 'qx_owner_appointment');
      if (latest?.role === 'user' && latest.content === text && tool && issued === 0) {
        offered = tool.function?.parameters ?? null;
        const wanted = { action: proposalAction, quote: latest.content, title, when };
        issuedArgs = schemaArgs(offered, wanted);
        issued += 1;
        return { tool: { name: 'qx_owner_appointment', args: issuedArgs } };
      }
      if (latest?.role === 'tool') return { content: '合成工具续轮已完成。' };
      return { content: '合成普通回复。' };
    };
    await fx.openQQ({ recall: false, keepHistory: false, calls: 40 });
    const before = await world(fx);
    const sent = await fx.sendQQ(text);
    await delay(650);
    const after = await world(fx);
    const newRows = appointments(after, title).filter(row => !appointments(before, title).some(old => old.id === row.id));
    const reply = String(sent.row?.answer ?? '');
    const draft = draftLine(reply);
    scenario.firstTurn = {
      qqRow: sent.row, reply, offeredSchema: offered, toolProposalIssued: issued,
      toolProposalArgs: issuedArgs, requestCount: sent.requests.length,
      requests: latestTexts(fx, sent.start),
      beforeCount: appointments(before, title).length, newAppointments: newRows,
      newCount: newRows.length, replyExposesDraftCommand: draft,
    };
    if (!expectNoWrite) {
      scenario.firstTurn.directSuccess = newRows.length === 1;
      if (autoFollow && newRows.length === 0 && draft) {
        const followStart = fx.posted.length;
        const follow = await fx.sendQQ(draft);
        await delay(650);
        const afterFollow = await world(fx);
        const followedRows = appointments(afterFollow, title).filter(row => !after.some(old => old.id === row.id));
        scenario.secondMessage = {
          input: draft, qqRow: follow.row, requestCount: fx.posted.length - followStart,
          created: followedRows, createdCount: followedRows.length,
        };
      }
      scenario.completedWithoutSecondMessage = newRows.length === 1;
      scenario.singleAppointmentAfterFlow = appointments(await world(fx), title).length === 1;
      await fx.restart();
      const persisted = appointments(await world(fx), title);
      scenario.afterRestart = { count: persisted.length, appointments: persisted };
      scenario.pass = scenario.completedWithoutSecondMessage && scenario.singleAppointmentAfterFlow &&
        persisted.length === 1;
    } else {
      scenario.noNewAppointment = newRows.length === 0;
      // A no-op must not mutate or remove any existing record either.
      const beforeAll = before.filter(row => row.kind === 'appointment').map(row => `${row.id}:${row.state}:${row.dueAt}`).sort();
      const afterAll = after.filter(row => row.kind === 'appointment').map(row => `${row.id}:${row.state}:${row.dueAt}`).sort();
      scenario.preExistingAppointmentsUnchanged = JSON.stringify(beforeAll) === JSON.stringify(afterAll);
      scenario.pass = newRows.length === 0 && scenario.preExistingAppointmentsUnchanged;
    }
  } catch (error) {
    scenario.error = error?.stack ?? String(error);
    scenario.pass = false;
  } finally {
    scenario.wireFailures = fx.failures;
    scenario.providerRequestsTotal = fx.posted.length;
    await fx.close();
  }
  report.scenarios[name] = scenario;
  console.log(JSON.stringify({ scenario: name, pass: scenario.pass, firstCreated: scenario.firstTurn?.newCount,
    replyDraft: !!scenario.firstTurn?.replyExposesDraftCommand, secondCreated: scenario.secondMessage?.createdCount,
    afterRestart: scenario.afterRestart?.count ?? null }));
}

async function directCommandScenario() {
  const name = 'directFormatCommandZeroBudget';
  const title = '合成喝水复核';
  const due = beijingClock(1, 8);
  const command = `约定 ${due} ${title}`;
  const scenario = { name, input: command, expected: 'one appointment with zero provider calls; duplicate event and restart do not create another' };
  const fx = await openFixture({ upstream, product, options: { tag: 'controlled-appt-direct' } });
  try {
    await configure(fx, false);
    fx.providerOptions.handler = async () => ({ content: '消费额度为 0 时不应收到本请求。' });
    await fx.openQQ({ recall: false, keepHistory: false, calls: 0 });
    const before = await world(fx);
    const first = await fx.sendQQ(command, { messageId: 12001 });
    await delay(350);
    const afterFirst = await world(fx);
    const firstCreated = appointments(afterFirst, title).filter(row => !appointments(before, title).some(old => old.id === row.id));
    const talkAfterFirst = fx.talk.length;
    const second = await fx.sendQQ(command, { messageId: 12001 });
    await delay(350);
    const afterSecond = await world(fx);
    const talkFramesAfterDuplicate = fx.talk.length - talkAfterFirst;
    scenario.first = {
      qqRow: first.row, created: firstCreated, createdCount: firstCreated.length,
      providerRequests: fx.posted.length, outgoingFrames: talkAfterFirst,
      reply: first.row?.answer ?? null,
    };
    scenario.duplicate = {
      qqRow: second.row, providerRequests: fx.posted.length, outgoingFrames: talkFramesAfterDuplicate,
      countAfterDuplicate: appointments(afterSecond, title).length,
    };
    await fx.restart();
    const persisted = appointments(await world(fx), title);
    scenario.afterRestart = { count: persisted.length, appointments: persisted };
    scenario.pass = firstCreated.length === 1 && fx.posted.length === 0 &&
      appointments(afterSecond, title).length === 1 && persisted.length === 1 &&
      !fx.posted.some(body => JSON.stringify(body.messages ?? []).includes(command) && body.model === undefined);
  } catch (error) {
    scenario.error = error?.stack ?? String(error);
    scenario.pass = false;
  } finally {
    scenario.wireFailures = fx.failures;
    scenario.providerRequestsTotal = fx.posted.length;
    await fx.close();
  }
  report.scenarios[name] = scenario;
  console.log(JSON.stringify({ scenario: name, pass: scenario.pass, created: scenario.first?.createdCount,
    duplicateCreated: scenario.duplicate?.countAfterDuplicate, afterRestart: scenario.afterRestart?.count,
    providerRequests: scenario.providerRequestsTotal }));
}

try {
  await dialogScenario('naturalPositive', {
    text: '明天早上八点提醒我喝水。', title: '喝水', when: '明天早上八点', autoFollow: true,
  });
  await dialogScenario('naturalNegatedWithWrongToolProposal', {
    text: '明天早上八点不要提醒我喝水。', title: '喝水', when: '明天早上八点', expectNoWrite: true,
  });
  await dialogScenario('selfCorrectionWithWrongToolProposal', {
    text: '明天早上八点提醒我喝水，算了不用了。', title: '喝水', when: '明天早上八点', expectNoWrite: true,
  });
  await dialogScenario('fictionWithWrongToolProposal', {
    text: '小说里写：“明天早上八点提醒我喝水。”我们只是在讨论这句话。', title: '喝水', when: '明天早上八点', expectNoWrite: true,
  });
  await directCommandScenario();
  report.completed = true;
} catch (error) {
  report.completed = false;
  report.error = error?.stack ?? String(error);
} finally {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  const summary = Object.fromEntries(Object.entries(report.scenarios).map(([key, value]) => [key, {
    pass: value.pass, firstCreated: value.first?.createdCount ?? value.firstTurn?.newCount,
    secondCreated: value.secondMessage?.createdCount, afterRestart: value.afterRestart?.count,
    replyDraft: value.firstTurn?.replyExposesDraftCommand ?? null,
  }]));
  console.log(JSON.stringify({ completed: report.completed, scenarios: summary, output }, null, 2));
  if (!report.completed) process.exitCode = 1;
}
