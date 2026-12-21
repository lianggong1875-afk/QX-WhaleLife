// Read-only final report builder. Only aggregates and protocol metadata leave the private evidence root.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeEvidence, classifyTurn, readRows, summarizeWindow, summarizeUsage } from './analyze.mjs';
import { ARM_INFO, CONTEXT_WINDOW, MODEL, REASONING_EFFORT, allSessions } from './plan.mjs';

const ARMS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
const DELIVERIES = Object.freeze([
  'complete_visible',
  'quiet_no_visible',
  'empty_no_visible',
  'failed_with_partial',
  'failed_no_visible',
  'interrupted_unknown',
]);

function hashFile(path) {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
}

function readMetadata(root) {
  const freeze = JSON.parse(readFileSync(resolve(root, 'freeze.json'), 'utf8'));
  const amendments = existsSync(resolve(root, 'amendments.json'))
    ? JSON.parse(readFileSync(resolve(root, 'amendments.json'), 'utf8'))
    : [];
  const status = JSON.parse(readFileSync(resolve(root, 'status.json'), 'utf8'));
  return { freeze, amendments, status };
}

function summarizeArm(rows, expected) {
  const window = summarizeWindow(rows);
  return {
    planned: expected,
    records: rows.length,
    normalVisibleTurns: window.normalVisibleTurns,
    visibleRate: rows.length ? window.visibleRate : null,
    failures: window.failures,
    failureRate: rows.length ? window.failureRate : null,
    deliveries: window.deliveries,
    meanNormalChars: window.meanNormalChars,
    minNormalChars: window.minNormalChars,
    maxNormalChars: window.maxNormalChars,
    shapeOnly: window.shapeOnly,
    usage: summarizeUsage(rows),
  };
}

function collectRows(root, sessions) {
  const rows = {};
  for (const session of sessions) rows[session.id] = readRows(root, session.id);
  return rows;
}

function requestExtras(rowsBySession) {
  const toolRequests = {};
  let toolRequestsTotal = 0;
  let multiRequestTurns = 0;
  let compressionCandidateRequests = 0;
  let maxRequestMessages = 0;
  for (const rows of Object.values(rowsBySession)) {
    for (const row of rows) {
      if ((row.requests ?? []).length > 1) multiRequestTurns += 1;
      for (const request of row.requests ?? []) {
        if (request.compressionCandidate) compressionCandidateRequests += 1;
        maxRequestMessages = Math.max(maxRequestMessages, Number(request.messages) || 0);
        for (const name of request.toolNames ?? []) {
          toolRequestsTotal += 1;
          toolRequests[name] = (toolRequests[name] ?? 0) + 1;
        }
      }
    }
  }
  return { toolRequestsTotal, toolRequests, multiRequestTurns, compressionCandidateRequests, maxRequestMessages };
}

function checkSession(session, rows) {
  for (const [index, row] of rows.entries()) {
    assert.equal(row.turn, index + 1, `${session.id}: non-sequential turn`);
    assert.ok(!row.malformed, `${session.id}: malformed record`);
    if (typeof row.normalVisible === 'boolean') {
      assert.equal(classifyTurn(row) === 'complete_visible', row.normalVisible, `${session.id}: visibility mismatch at turn ${row.turn}`);
    }
  }
  return rows.length === session.turns;
}

export function buildReport(root) {
  const { freeze, amendments, status } = readMetadata(root);
  const analysis = analyzeEvidence(root);
  const chosenH = status.chosenH ?? analysis.hDecision?.chosenH ?? null;
  if (chosenH) assert.ok(['D', 'E', 'F'].includes(chosenH), 'chosen H must be one of the eligible source arms');
  const expected = allSessions().filter((row) => !row.id.startsWith('H-') || chosenH);
  const rowsBySession = collectRows(root, expected);
  const checks = expected.map((session) => checkSession(session, rowsBySession[session.id]));
  const arms = {};
  for (const arm of ARMS) {
    const sessions = expected.filter((row) => row.id.split('-')[0] === arm);
    const rows = sessions.flatMap((session) => rowsBySession[session.id]);
    arms[arm] = {
      role: ARM_INFO[arm],
      notRunReason: !sessions.length ? 'no eligible H; six-hundred reserved H turns were not authorized by the frozen gate' : null,
      ...summarizeArm(rows, sessions.reduce((sum, session) => sum + session.turns, 0)),
    };
  }
  const allRows = Object.values(rowsBySession).flat();
  const sessions = Object.fromEntries(expected.map((session) => {
    const rows = rowsBySession[session.id];
    const arm = session.id.split('-')[0];
    return [session.id, {
      arm,
      scriptId: session.id.replace(/^[A-H]-/u, ''),
      transport: arm === 'H' ? ARM_INFO[chosenH].transport : ARM_INFO[arm].transport,
      planned: session.turns,
      records: rows.length,
      deliveries: summarizeWindow(rows).deliveries,
      usage: summarizeUsage(rows),
    }];
  }));
  const expectedTotal = expected.reduce((sum, session) => sum + session.turns, 0);
  const usage = summarizeUsage(allRows);
  const meta = {
    study: freeze.study,
    model: MODEL,
    reasoningEffort: REASONING_EFFORT,
    maxTokens: null,
    contextWindow: CONTEXT_WINDOW,
    frozenProductSHA: freeze.productSHA,
    amendedProductSHA: amendments.at(-1)?.productSHA ?? freeze.productSHA,
    executedProductSHA: status.productSHA ?? amendments.at(-1)?.productSHA ?? freeze.productSHA,
    hostSHA: freeze.hostSHA,
    executedSourceHashes: amendments.at(-1)?.sourceHashes ?? freeze.sourceHashes,
    freezeFileSHA256: hashFile(resolve(root, 'freeze.json')),
    amendmentsFileSHA256: hashFile(resolve(root, 'amendments.json')),
    protocolErratum: 'ERRATUM-01.md: prose said H-pending 2700; frozen matrix and ledger say 2400. No behavior change.',
    amendments: amendments.map((item) => ({
      version: item.version,
      at: item.at,
      predecessorProductSHA: item.predecessorProductSHA,
      productSHA: item.productSHA,
      changedFiles: item.changedFiles,
      reason: item.reason,
    })),
  };
  return {
    schema: 'qx-language-inertia-3000-report-v1',
    generatedAt: new Date().toISOString(),
    terminal: status.state === 'complete' && checks.every(Boolean),
    status: { state: status.state, updatedAt: status.updatedAt, chosenH: chosenH ?? null, pendingH: !chosenH },
    model: meta,
    plannedIfHEligible: 3000,
    plannedIfHPending: 2400,
    executedPlan: expectedTotal,
    records: allRows.length,
    sessionsComplete: checks.filter(Boolean).length,
    expectedSessions: expected.length,
    normalVisibleTurns: allRows.filter((row) => classifyTurn(row) === 'complete_visible').length,
    failedTurns: allRows.filter((row) => Boolean(row.failure)).length,
    quietTurns: allRows.filter((row) => !row.failure && !String(row.reply ?? '').trim() && row.quiet).length,
    arms,
    sessions,
    requests: { ...usage, ...requestExtras(rowsBySession) },
    hDecision: analysis.hDecision,
    rawEvidence: {
      storedOutsideRepository: true,
      rawRepliesAndWireBodiesIncludedHere: false,
      note: '公开报告仅含汇总和字段校验；原始合成对话、逐请求线体、凭据与私有匿名映射不进入仓库。',
    },
    limitations: [
      '单一合成人物、合成剧本、单一模型服务/推理档位，不是自然人群代表样本；压力批固定循环十次，不是三百个独立样本。',
      'A/B直连与C-H原生入口携带的上下文、工具和显式提示不同；D/E/F为打包软变体，不能拆分归因于某一措辞，也不能外推为产品因果改进。',
      'C-H为原生主聊天链，后台自主生活循环关闭；G使用隔离QQ与合成OneBot，不等同真人QQ或真实送达验收。',
      '形态启发式不是语义评分；反问、报告化、套话、无关关怀、事实矛盾与遗失约束须另行独立盲评，当前语义等级保持pending。',
      '网关credit只按返回值累加，单位与人民币换算未知；失败时可能未返回用量，不能当作完整账单。',
      '原始pilot宿主超时保留为失败及部分正文，未计算为正常回复；修复只涉及研究代理转发和统计口径，未改日用或模型行为。',
    ],
  };
}

function percent(value) {
  return value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`;
}

function number(value) {
  return Number(value ?? 0).toLocaleString('en-US');
}

function mean(value) {
  return value === null || value === undefined ? '—' : value.toFixed(1);
}

export function renderMarkdown(report) {
  assert.equal(report.terminal, true, 'a final public report requires terminal evidence state');
  const m = report.model;
  const lines = [
    '# 语言惯性研究：三千回合真实运行报告',
    '',
    `生成时间：${report.generatedAt}。证据状态：**${report.status.state}**。`,
    '',
    '> 这是预先冻结规则下的真实模型运行与确定性汇总，不是人工或独立语义盲评，也不证明语言惯性已被解决。',
    '',
    '## 冻结范围与执行版本',
    '',
    `- 唯一受测配置：\`${m.model}\`，推理档位 \`${m.reasoningEffort}\`，不发送 \`max_tokens\`；原生桌面上下文窗口 ${number(m.contextWindow)}。`,
    `- 冻结产品提交：\`${m.frozenProductSHA}\`；最近行为修订：\`${m.amendedProductSHA}\`；工作者启动时记录的仓库提交：\`${m.executedProductSHA}\`；配对宿主提交：\`${m.hostSHA}\`。实际运行源码哈希以修订账本与逐文件校验为准。`,
    `- 原冻结文件 SHA-256：\`${m.freezeFileSHA256}\`。修订账本 SHA-256：\`${m.amendmentsFileSHA256}\`。逐文件源码哈希见同目录 JSON。`,
    `- 授权上限 ${number(3000)} 个真实WB用户回合；按冻结H门实际计划 ${number(report.executedPlan)} 个；已落盘 ${number(report.records)} 个。`,
    '- 冻结方案正文有一处加总笔误（H待定写成2700，实际2400）；见 `ERRATUM-01.md`，外部原冻结账本原本就是2400，未改矩阵、合格门或运行行为。',
    '- 全部人物与用户话术为合成，旧144回合和旧v1/v1.1样本不并入。真实原文和逐请求线体只留外部私有证据根；本报告无原文、凭据或个人路径。',
    '',
  ];
  for (const item of m.amendments) {
    lines.push(`- 修订 v${item.version}（\`${item.productSHA.slice(0, 12)}\`）：${item.reason} 涉及 ${item.changedFiles.map((name) => `\`${name}\``).join('、')}。`);
  }
  lines.push('', '## 交付、失败与用量', '');
  lines.push(`- ${report.expectedSessions} 个计划会话中完成 ${report.sessionsComplete} 个；正常可见回合 ${number(report.normalVisibleTurns)}，失败回合 ${number(report.failedTurns)}，静默无可见 ${number(report.quietTurns)}。只有正常可见回合进入正文形态汇总。`);
  lines.push(`- 实际模型HTTP请求 ${number(report.requests.requests)} 次，HTTP 200 ${number(report.requests.http200)} 次。提示 ${number(report.requests.promptTokens)} tokens，完成 ${number(report.requests.completionTokens)} tokens（其中返回的思考 ${number(report.requests.reasoningTokens)}），总 ${number(report.requests.totalTokens)} tokens；缓存命中 ${number(report.requests.cacheHitTokens)}，未命中 ${number(report.requests.cacheMissTokens)}。`);
  lines.push(`- 网关返回 credit 合计 ${report.requests.credit.toFixed(2)}，单位未明，不等同结算金额；请求结束原因：${Object.entries(report.requests.finishes).map(([key, value]) => `${key} ${value}`).join('、') || '无'}。`);
  lines.push(`- 同一用户回合内有多次模型请求的回合 ${number(report.requests.multiRequestTurns)} 个；含工具名记录的请求 ${number(report.requests.toolRequestsTotal)} 次；宿主压缩候选请求 ${number(report.requests.compressionCandidateRequests)} 次。原始请求最大消息数记录为 ${report.requests.maxRequestMessages}。`);
  if (report.requests.toolRequestsTotal) {
    lines.push(`- 工具名请求计数（同一请求可有多个工具定义或调用记录）：${Object.entries(report.requests.toolRequests).sort((a, b) => b[1] - a[1]).map(([name, value]) => `\`${name}\` ${value}`).join('、')}。`);
  }
  lines.push('', '## 各臂结果', '', '| 臂 | 条件 | 计划 | 已记 | 正常可见 | 可见率 | 失败 | 正常均字 | HTTP请求 |', '|---|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const arm of ARMS) {
    const a = report.arms[arm];
    const condition = arm === 'H' && !report.status.chosenH ? '待定；未运行' : a.role.label;
    lines.push(`| ${arm} | ${condition} | ${a.planned} | ${a.records} | ${a.normalVisibleTurns} | ${percent(a.visibleRate)} | ${a.failures} | ${mean(a.meanNormalChars)} | ${a.usage.requests} |`);
  }
  lines.push('', '失败含宿主错误、传输错误、含部分正文或故障提示的失败回复；静默与空回复另计，均不进入风格形态。各臂信息量、工具和历史处理不同，上表不作语言质量或因果排名。', '');
  lines.push('## H选择与语义边界', '');
  const decision = report.hDecision;
  if (!report.status.chosenH) {
    lines.push('冻结的自动合格门未产生可运行的H，故 H 的300个普通留出回合及300个压力回合未运行；这不是失败，也不是成功。已运行的留出基准仍独立于H选择。', '');
  } else {
    lines.push(`按冻结规则选中 H ← **${report.status.chosenH}**，只复制胜出臂的初始合成人格，其他条件沿完整WL桌面入口。它按固定确定性线索负担选择，不是语义优胜或生产改善结论。`, '');
  }
  if (decision) {
    lines.push('| 比较臂 | 记录 | 可见率 | 干净请求率 | 失败率 | 固定线索负担 | 四门全过 |', '|---|---:|---:|---:|---:|---:|:---:|');
    const c = decision.cBaseline;
    lines.push(`| C 基准 | ${c.records}/${c.planned} | ${percent(c.visibleRate)} | ${percent(c.cleanRequestRate)} | ${percent(c.failureRate)} | ${c.perTurn.score.toFixed(3)} | 基准 |`);
    for (const arm of ['D', 'E', 'F']) {
      const row = decision.candidates[arm];
      lines.push(`| ${arm} | ${row.records}/${row.planned} | ${percent(row.visibleRate)} | ${percent(row.cleanRequestRate)} | ${percent(row.failureRate)} | ${row.perTurn.score.toFixed(3)} | ${row.eligible ? '是' : '否'} |`);
    }
    for (const arm of ['D', 'E', 'F']) {
      const row = decision.candidates[arm];
      lines.push('', `${arm} 固定线索负担明细：`, '', '| reportLike | 句末问号 | 对比短语 | 硬三行 | 报表排版 | 重复片段涉回合 | 合计 |', '|---|---:|---:|---:|---:|---:|---:|');
      lines.push(`| ${row.perTurn.reportLike.toFixed(3)} | ${row.perTurn.rhetoricalEnd.toFixed(3)} | ${row.perTurn.contrast.toFixed(3)} | ${row.perTurn.hardThree.toFixed(3)} | ${row.perTurn.reportLayout.toFixed(3)} | ${row.perTurn.repeatedTurns.toFixed(3)} | ${row.perTurn.score.toFixed(3)} |`);
    }
    lines.push('', '每项为相应命中次数或涉及回合数除以该臂正常可见回合计；六项等权相加。重复片段启发式可能命中普通常用搭配，并不专指口癖；表中数值只用于解释选择，不能改称风格评分。', '');
  } else {
    lines.push('没有可用的选择记录。', '');
  }
  lines.push('## 待独立审查的语义栏', '');
  lines.push('- **pending**：反问是否实为修辞、是否报告/客服腔、套话、无关关怀、人物事实延续、约束遗失、反讽与真实对话效果。疑问号、标题和对比短语只是可用线索，不能替代引用上下文的人类/独立评审。', '- 本研究实现者与自动选臂均不是独立第二评审，也没有把代理模型或启发式冒充人工双盲。', '- 原始私有轨迹、匿名候选与密钥映射分离保存，供 Codex/后续盲评独立复核；公开仓库不发布原文映射。', '');
  lines.push('## 已知局限', '');
  for (const item of report.limitations) lines.push(`- ${item}`);
  lines.push('', '## 复算', '', '公开仓库提供只读派生脚本；外部证据根路径不写入公开产物。使用 `node tools/language-inertia/study/analyze.mjs --root <外部证据根>` 复算统计，或 `report.mjs` 从同一根重新生成本报告。没有新增语义评分、没有替换回复、没有修改日用版。', '');
  return `${lines.join('\n').trimEnd()}\n`;
}

const invoked = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invoked) {
  const args = process.argv.slice(2);
  const value = (name) => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
  const root = value('--root');
  const markdownOut = value('--report');
  const jsonOut = value('--json');
  assert.ok(isAbsolute(root ?? '') && isAbsolute(markdownOut ?? '') && isAbsolute(jsonOut ?? ''), 'usage: report.mjs --root ABS --report ABS.md --json ABS.json');
  const report = buildReport(root);
  assert.equal(report.terminal, true, 'worker has not reached terminal state');
  mkdirSync(dirname(markdownOut), { recursive: true });
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(markdownOut, renderMarkdown(report));
  writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${markdownOut}\n${jsonOut}\n`);
}
