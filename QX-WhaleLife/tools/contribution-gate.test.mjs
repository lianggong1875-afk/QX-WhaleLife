/** 回归测试：协作契约、Head SHA、新增源码文件头与治理文件声明必须按失败闭合。 */
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  CONTRACT_MARKER,
  REQUIRED_CHECKS,
  REQUIRED_FIELDS,
  isGovernancePath,
  parseNameStatus,
  sourceHeaderError,
  validateChangeSet,
  validatePullRequestBody,
} from './contribution-gate.mjs';

const HEAD = 'a'.repeat(40);
const SCRIPT = fileURLToPath(new URL('./contribution-gate.mjs', import.meta.url));
const TEMPLATE = fileURLToPath(new URL('../../.github/pull_request_template.md', import.meta.url));

function validBody(headSha = HEAD, {governanceChecked = true} = {}) {
  const governance = governanceChecked ? 'x' : ' ';
  return [
    CONTRACT_MARKER,
    '',
    '## 1. 问题与最小设计',
    '',
    '- 目标与验收：只验证门禁能挡住不合格 PR，不改变产品运行行为。',
    '- 当前实现与入口：现有 verify-pair 工作流与 PR 模板缺少机器可核对的协作契约。',
    '- 改动与删除：新增门禁脚本和测试，删除纯口头约定；未改运行时代码。',
    '- 边界与取舍：只检查可机读的流程与文件头，语义审查仍由独立审查者承担。',
    '- 测试改动：新增门禁单测与临时 Git 仓库端到端回归。',
    '',
    '## 2. AI 参与与授权',
    '',
    '- 主执行者：执行代理 A（模型 M1 / 会话 S1）。',
    '- AI 参与范围：起草规范、门禁脚本、测试与 PR 正文。',
    '- 授权任务来源：仓库主人要求完善规范并强制拦截不合规 PR。',
    '',
    '## 3. 独立审查',
    '',
    '- 审查者：独立审查代理 B（模型 M2 / 会话 S2）。',
    `- Head SHA：${headSha}`,
    '- 规范审查：PASS',
    '- 需求审查：PASS',
    '- 独立审查结论：PASS',
    '',
    '## 4. 强制自检',
    '',
    '- [x] <!-- qx:check:standards-read --> 已读规范。',
    '- [x] <!-- qx:check:design-first --> 已读现有实现并验证接口。',
    '- [x] <!-- qx:check:subtract --> 已说明删除项或无可删原因。',
    '- [x] <!-- qx:check:scope --> 改动只在任务范围内。',
    '- [x] <!-- qx:check:tests --> 行为改动有对应测试。',
    '- [x] <!-- qx:check:verify --> 已写真实命令与结果。',
    '- [x] <!-- qx:check:privacy --> 无私人资料、密钥或构建产物。',
    '- [x] <!-- qx:check:independent --> 独立审查覆盖当前 Head SHA。',
    '- [x] <!-- qx:check:conditional-gates --> 已检查按改动触发的条件门槛。',
    `- [${governance}] <!-- qx:check:governance-owner --> 改动规范或门禁已获仓库主人明确指示。`,
    '- 不适用说明：无。',
    '',
    '## 5. 验证证据',
    '',
    '### 验证命令与实际结果',
    '',
    '```text',
    'node --test QX-WhaleLife/tools/contribution-gate.test.mjs：PASS',
    '```',
    '',
    '- 未验证与剩余风险：无。',
  ].join('\n');
}

test('PR 模板保留契约标记、全部字段和自检 ID，空模板不会误过', () => {
  const template = readFileSync(TEMPLATE, 'utf8');
  assert.ok(template.includes(CONTRACT_MARKER));
  for (const label of REQUIRED_FIELDS) assert.match(template, new RegExp(`^- ${label}：`, 'mu'));
  for (const id of [...REQUIRED_CHECKS, 'governance-owner']) {
    assert.ok(template.includes(`qx:check:${id}`));
  }
  const result = validatePullRequestBody(template, {headSha: HEAD});
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.code === 'field-empty'));
  assert.ok(!result.errors.some(error => ['field-missing', 'check-missing'].includes(error.code)));
});

test('完整 PR 契约通过；SHA 过期、空字段、未勾选自检和假独立审查分别阻断', () => {
  assert.equal(validatePullRequestBody(validBody(), {headSha: HEAD}).ok, true);

  for (const label of ['规范审查', '需求审查', '独立审查结论']) {
    const qualified = validBody().replace(`- ${label}：PASS`, `- ${label}：PASS BLOCK（仍有未关闭阻断）`);
    assert.ok(validatePullRequestBody(qualified, {headSha: HEAD}).errors.some(
      error => error.code === 'review-not-pass',
    ), label);
    const lowercase = validBody().replace(`- ${label}：PASS`, `- ${label}：pass`);
    assert.ok(validatePullRequestBody(lowercase, {headSha: HEAD}).errors.some(
      error => error.code === 'review-not-pass',
    ), `${label} 小写`);
  }

  const stale = validatePullRequestBody(validBody('b'.repeat(40)), {headSha: HEAD});
  assert.ok(stale.errors.some(error => error.code === 'head-sha-mismatch'));

  const emptyReviewer = validBody().replace(
    '- 审查者：独立审查代理 B（模型 M2 / 会话 S2）。',
    '- 审查者：',
  );
  assert.ok(validatePullRequestBody(emptyReviewer, {headSha: HEAD}).errors.some(error => error.code === 'field-empty'));

  const unchecked = validBody().replace(
    '- [x] <!-- qx:check:independent -->',
    '- [ ] <!-- qx:check:independent -->',
  );
  assert.ok(validatePullRequestBody(unchecked, {headSha: HEAD}).errors.some(error => error.code === 'check-unchecked'));

  const sameRun = validBody().replace(
    '- 审查者：独立审查代理 B（模型 M2 / 会话 S2）。',
    '- 审查者：执行代理 A（模型 M1 / 会话 S1）。',
  );
  assert.ok(validatePullRequestBody(sameRun, {headSha: HEAD}).errors.some(
    error => error.code === 'reviewer-not-independent',
  ));
  const disguisedRuns = [
    `执行\u200B代理 A（模型 M1 / 会话 S1）`,
    `执行代理 A（模型 M1 / 会话 S1）\u200E`,
    `执行代理 A（模型 M1 / 会话 S1）\u00AD`,
    `执行代理 A（模型 M1 / 会话 S1）\u2061`,
    `执行代理 A\u0301（模型 M1 / 会话 S1）`,
  ];
  for (const disguised of disguisedRuns) {
    const body = validBody().replace(
      '- 审查者：独立审查代理 B（模型 M2 / 会话 S2）。',
      `- 审查者：${disguised}`,
    );
    assert.ok(validatePullRequestBody(body, {headSha: HEAD}).errors.some(
      error => error.code === 'reviewer-not-independent',
    ), disguised);
  }
  const placeholders = [
    'N/A', 'none', 'none yet', 'N/A（待审）', 'pending', 'pending review', '待审', '未审', '未审查', '待审查',
    '匿名审查者', '无',
  ];
  for (const placeholder of placeholders) {
    const unnamed = validBody().replace(
      '- 审查者：独立审查代理 B（模型 M2 / 会话 S2）。',
      `- 审查者：${placeholder}`,
    );
    assert.ok(validatePullRequestBody(unnamed, {headSha: HEAD}).errors.some(
      error => error.code === 'field-too-vague',
    ), placeholder);
  }
});

test('缺失或未通过的审查结论、草稿 PR、空验证与缺契约标记均阻断', () => {
  const blocked = validBody().replace('- 规范审查：PASS', '- 规范审查：BLOCK');
  assert.ok(validatePullRequestBody(blocked, {headSha: HEAD}).errors.some(error => error.code === 'review-not-pass'));

  const draft = validatePullRequestBody(validBody(), {headSha: HEAD, draft: true});
  assert.ok(draft.errors.some(error => error.code === 'draft-pr'));

  const weakVerification = validBody().replace(
    'node --test QX-WhaleLife/tools/contribution-gate.test.mjs：PASS',
    'node QX-WhaleLife/tools/contribution-gate.test.mjs：...',
  );
  assert.ok(validatePullRequestBody(weakVerification, {headSha: HEAD}).errors.some(
    error => error.code === 'verification-evidence',
  ));
  const proseInsteadOfEvidence = validBody().replace(
    'node --test QX-WhaleLife/tools/contribution-gate.test.mjs：PASS',
    '本次没有运行 git 或任何测试，只写了说明',
  );
  assert.ok(validatePullRequestBody(proseInsteadOfEvidence, {headSha: HEAD}).errors.some(
    error => error.code === 'verification-evidence',
  ));
  const invalidResults = [
    '未运行，只写了说明', '本次未运行任何测试', '尚未执行，仅说明', '没有实际运行测试', '待填写（稍后补）',
    '待补充（稍后）', 'TBD later', 'placeholder later', 'not yet run',
  ];
  for (const invalid of invalidResults) {
    const notRun = validBody().replace(
      'node --test QX-WhaleLife/tools/contribution-gate.test.mjs：PASS',
      `node --test synthetic.test.mjs：${invalid}`,
    );
    assert.ok(validatePullRequestBody(notRun, {headSha: HEAD}).errors.some(
      error => error.code === 'verification-evidence',
    ), invalid);
  }
  const asciiColon = validBody().replace(
    'node --test QX-WhaleLife/tools/contribution-gate.test.mjs：PASS',
    '- `node --test QX-WhaleLife/tools/contribution-gate.test.mjs: PASS`',
  );
  assert.equal(validatePullRequestBody(asciiColon, {headSha: HEAD}).ok, true);

  const noMarker = validBody().replace(CONTRACT_MARKER, '');
  assert.ok(validatePullRequestBody(noMarker, {headSha: HEAD}).errors.some(error => error.code === 'contract-marker'));
});

test('新增生产或工具源码必须有 1–2 行文件头；测试文件不误伤', () => {
  assert.equal(sourceHeaderError('QX-WhaleLife/example.test.mjs', 'import test from "node:test";\n'), null);
  assert.match(sourceHeaderError('QX-WhaleLife/example.mjs', 'export const value = 1;\n'), /文件头/u);
  const good = '/**\n * 示例模块：只负责解析合成输入，不写数据库。\n */\nexport const value = 1;\n';
  assert.equal(sourceHeaderError('QX-WhaleLife/example.mjs', good), null);
  const tooLong = '/**\n * 第一行职责。\n * 第二行边界。\n * 第三行多余。\n */\n';
  assert.match(sourceHeaderError('QX-WhaleLife/example.mjs', tooLong), /1–2 行/u);
  assert.equal(sourceHeaderError('QX-WhaleLife/tools/example.mjs', good), null);

  for (const status of ['A', 'R', 'C', 'T']) {
    const promoted = validateChangeSet([{
      status,
      oldPath: status === 'M' ? null : 'QX-WhaleLife/example.test.mjs',
      path: 'QX-WhaleLife/example.mjs',
    }], () => 'export const value = 1;\n');
    assert.ok(promoted.errors.some(error => error.code === 'source-file-header'), status);
  }
});

test('改动规范/门禁文件时额外要求 governance-owner；普通源码改动不要求', () => {
  const change = validateChangeSet([{status: 'M', path: 'AGENTS.md'}], () => '');
  assert.deepEqual(change.governanceTouched, ['AGENTS.md']);
  assert.equal(isGovernancePath('docs/CODING-STANDARDS.md'), false);
  assert.equal(isGovernancePath('QX-WhaleLife/docs/CODING-STANDARDS.md'), true);
  assert.equal(isGovernancePath('.github/workflows/ci.yml'), true);
  for (const path of [
    'host/prepare.mjs',
    'QX-WhaleLife/package.json',
    'QX-WhaleLife/tools/check-docs.mjs',
    'QX-WhaleLife/tools/host-anchors.mjs',
  ]) {
    assert.equal(isGovernancePath(path), true, path);
  }

  const missingAttestation = validatePullRequestBody(validBody(HEAD, {governanceChecked: false}), {
    headSha: HEAD,
    governanceTouched: true,
  });
  assert.ok(missingAttestation.errors.some(error => error.code === 'check-unchecked'));
  assert.equal(validatePullRequestBody(validBody(HEAD, {governanceChecked: false}), {
    headSha: HEAD,
    governanceTouched: false,
  }).ok, true);
});

test('git name-status 解析保留新增状态、重命名旧路径与目标路径', () => {
  assert.deepEqual(parseNameStatus('A\tQX-WhaleLife/new.mjs\nM\tAGENTS.md\nR100\told.mjs\tnew.mjs\n'), [
    {status: 'A', oldPath: null, path: 'QX-WhaleLife/new.mjs'},
    {status: 'M', oldPath: null, path: 'AGENTS.md'},
    {status: 'R', oldPath: 'old.mjs', path: 'new.mjs'},
  ]);
  assert.deepEqual(parseNameStatus('R100\0old.mjs\0new\nline.mjs\0A\0tab\tname.mjs\0'), [
    {status: 'R', oldPath: 'old.mjs', path: 'new\nline.mjs'},
    {status: 'A', path: 'tab\tname.mjs'},
  ]);
});

test('CLI 在临时 Git 仓库按 PR 事件与本地正文两种入口均拦截缺文件头，修正并匹配当前 SHA 后放行', () => {
  const directory = mkdtempSync(join(tmpdir(), 'qx-contribution-gate-'));
  try {
    const git = (...args) => execFileSync('git', [
      '-C', directory,
      '-c', 'user.name=Gate Fixture',
      '-c', 'user.email=gate-fixture@example.invalid',
      ...args,
    ], {encoding: 'utf8'}).trim();
    git('init', '-q');
    git('checkout', '-q', '-b', 'main');
    writeFileSync(join(directory, 'README.md'), '# Fixture\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');

    mkdirSync(join(directory, 'QX-WhaleLife'), {recursive: true});
    const source = join(directory, 'QX-WhaleLife', 'example.mjs');
    writeFileSync(source, 'export const value = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'add source without header');
    const firstHead = git('rev-parse', 'HEAD');
    const bodyFile = join(directory, 'pr-body.txt');
    writeFileSync(bodyFile, validBody(firstHead));

    const reject = spawnSync(process.execPath, [
      SCRIPT, '--root', directory, '--body-file', bodyFile, '--base', base, '--head', 'HEAD',
    ], {encoding: 'utf8'});
    assert.equal(reject.status, 1);
    assert.match(reject.stderr, /source-file-header/u);

    const eventFile = join(directory, 'pr-event.json');
    const eventFor = head => JSON.stringify({
      pull_request: {
        body: validBody(head),
        head: {sha: head},
        base: {sha: base},
        draft: false,
      },
    });
    writeFileSync(eventFile, eventFor(firstHead));
    const rejectEvent = spawnSync(process.execPath, [
      SCRIPT, '--root', directory, '--event', eventFile,
    ], {encoding: 'utf8'});
    assert.equal(rejectEvent.status, 1);
    assert.match(rejectEvent.stderr, /source-file-header/u);

    writeFileSync(source, '/**\n * 示例模块：只解析合成输入，不写数据库。\n */\nexport const value = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'add required source header');
    const secondHead = git('rev-parse', 'HEAD');
    writeFileSync(bodyFile, validBody(secondHead));

    const accept = spawnSync(process.execPath, [
      SCRIPT, '--root', directory, '--body-file', bodyFile, '--base', base, '--head', 'HEAD',
    ], {encoding: 'utf8'});
    assert.equal(accept.status, 0, accept.stderr);
    assert.match(accept.stdout, /Contribution gate: PASS/u);

    writeFileSync(eventFile, eventFor(secondHead));
    const acceptEvent = spawnSync(process.execPath, [
      SCRIPT, '--root', directory, '--event', eventFile,
    ], {encoding: 'utf8'});
    assert.equal(acceptEvent.status, 0, acceptEvent.stderr);
    assert.match(acceptEvent.stdout, /Contribution gate: PASS/u);

    writeFileSync(eventFile, '{}');
    const dispatch = spawnSync(process.execPath, [
      SCRIPT, '--root', directory, '--event', eventFile,
    ], {encoding: 'utf8', env: {...process.env, GITHUB_EVENT_NAME: 'workflow_dispatch'}});
    assert.equal(dispatch.status, 0, dispatch.stderr);
    assert.match(dispatch.stdout, /workflow_dispatch/u);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('CLI 拦截将测试文件重命名为生产源码来跳过文件头检查', () => {
  const directory = mkdtempSync(join(tmpdir(), 'qx-contribution-rename-'));
  try {
    const git = (...args) => execFileSync('git', [
      '-C', directory,
      '-c', 'user.name=Gate Fixture',
      '-c', 'user.email=gate-fixture@example.invalid',
      ...args,
    ], {encoding: 'utf8'}).trim();
    git('init', '-q');
    git('checkout', '-q', '-b', 'main');
    mkdirSync(join(directory, 'QX-WhaleLife'), {recursive: true});
    const oldPath = join(directory, 'QX-WhaleLife', 'example.test.mjs');
    writeFileSync(oldPath, 'export const value = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base test file');
    const base = git('rev-parse', 'HEAD');

    git('mv', 'QX-WhaleLife/example.test.mjs', 'QX-WhaleLife/example.mjs');
    git('add', '-A');
    git('commit', '-q', '-m', 'promote test file without required header');
    const head = git('rev-parse', 'HEAD');
    const bodyFile = join(directory, 'pr-body.txt');
    writeFileSync(bodyFile, validBody(head));

    const result = spawnSync(process.execPath, [
      SCRIPT, '--root', directory, '--body-file', bodyFile, '--base', base, '--head', 'HEAD',
    ], {encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /source-file-header/u);
    assert.match(result.stderr, /QX-WhaleLife\/example\.mjs/u);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});
