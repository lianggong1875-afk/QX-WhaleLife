#!/usr/bin/env node
/**
 * 校验 PR 协作契约、当前 Head SHA 与新增源码文件头；只读本地 Git 数据，不替代语义审查。
 * 边界：不联网、不读个人资料、不证明审查者真实身份；CI 依据 GitHub 事件与受审提交运行。
 */
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {classify} from './arch-audit-structure.mjs';

export const CONTRACT_MARKER = '<!-- QX-CONTRIBUTION-CONTRACT v1 -->';

export const REQUIRED_FIELDS = Object.freeze([
  '目标与验收',
  '当前实现与入口',
  '改动与删除',
  '边界与取舍',
  '测试改动',
  '主执行者',
  'AI 参与范围',
  '授权任务来源',
  '审查者',
  'Head SHA',
  '规范审查',
  '需求审查',
  '独立审查结论',
  '不适用说明',
  '未验证与剩余风险',
]);

export const REQUIRED_CHECKS = Object.freeze([
  'standards-read',
  'design-first',
  'subtract',
  'scope',
  'tests',
  'verify',
  'privacy',
  'independent',
  'conditional-gates',
]);

const PLACEHOLDER_FIELDS = new Set([
  '目标与验收',
  '当前实现与入口',
  '改动与删除',
  '边界与取舍',
  '测试改动',
]);
const IDENTITY_FIELDS = new Set(['主执行者', '审查者']);
const IDENTITY_PLACEHOLDER_KEYS = new Set([
  'na', 'none', 'null', 'nil', 'unknown', '未知', '无', '未', '没有', '未填', '匿名', 'anonymous', 'notapplicable',
  'noneyet',
]);
const IDENTITY_PLACEHOLDER_PREFIXES = Object.freeze([
  '待审', '未审', '待定', '待填写', '待补充', '待补', '待填', '未填', '未指定', '未命名', '不适用', '未知', '无名',
  '匿名', 'anonymous', 'pending', 'placeholder', 'tbd', 'todo', 'unknown',
]);
const REVIEW_FIELDS = Object.freeze(['规范审查', '需求审查', '独立审查结论']);
const HEADER_STATUSES = new Set(['A', 'R', 'C', 'T']);
const FIELD_PATTERN = /^\s*[-*]\s+([^：:\n]+?)\s*[：:]\s*(.*?)\s*$/u;
const CHECKBOX_PATTERN = /^-\s+\[([ xX])\]\s+<!--\s*qx:check:([a-z0-9-]+)\s*-->/u;
const SOURCE_EXTENSION_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/iu;
const PLACEHOLDER_PATTERN = /^(?:待填写|待补充|待定|todo|tbd|fixme|x{3,}|\.{3,}|…+)$/iu;
const PLACEHOLDER_RESULT_PATTERN = /^(?:\.{3,}|…+)/u;
const NOT_RUN_RESULT_PATTERN = new RegExp([
  '未(?:曾|有)?(?:实际)?(?:运行|执行|测试|验证|进行|开展|完成|跑)',
  '没(?:有)?(?:实际)?(?:运行|执行|测试|验证|跑|进行|开展|完成)',
  '尚未', '暂未',
  '待(?:填写|补充|补全|补|执行|运行|测试|验证|定|完善|更新|确认|完成)',
  '稍后(?:补|补充|更新|填写|运行|执行|测试)',
  '仅(?:(?:文字)?说明|写(?:了)?说明)',
  '只(?:是|有|做|写(?:了)?)?说明',
  '\\b(?:tbd|todo|placeholder|pending|not\\s+yet\\s+(?:run|executed|tested|verified)|not\\s+(?:run|executed|tested|verified)|to\\s+be\\s+(?:filled|done|run|tested))\\b',
].join('|'), 'iu');
const VERIFICATION_HEADING = '### 验证命令与实际结果';
const COMMAND_LINE_PATTERN = /^(?:PS\s+[^>]*>\s*|[$>]\s*)?(?:node|npm|npx|git|dotnet|pwsh|bash|python3?)(?:\.exe)?\s+\S/iu;
const here = dirname(fileURLToPath(import.meta.url));

function stripComments(text) {
  return String(text).replace(/<!--[\s\S]*?-->/gu, '').trim();
}

export function parseFields(body) {
  const fields = new Map();
  for (const line of String(body).split(/\r?\n/u)) {
    if (/^\s*[-*]\s+\[[ xX]\]/u.test(line)) continue;
    const match = line.match(FIELD_PATTERN);
    if (!match) continue;
    const label = match[1].trim();
    if (!fields.has(label)) fields.set(label, []);
    fields.get(label).push(stripComments(match[2]));
  }
  return fields;
}

function readField(fields, label, errors) {
  const values = fields.get(label) ?? [];
  if (values.length === 0) {
    errors.push({code: 'field-missing', message: `PR 正文缺少字段「- ${label}：」。`});
    return null;
  }
  if (values.length > 1) {
    errors.push({code: 'field-duplicate', message: `PR 正文字段「${label}」出现多次，无法确定以哪一条为准。`});
    return null;
  }
  const value = values[0].trim();
  if (!value || PLACEHOLDER_PATTERN.test(value)) {
    errors.push({code: 'field-empty', message: `PR 正文字段「${label}」未填写。`});
    return null;
  }
  if (IDENTITY_FIELDS.has(label) && isIdentityPlaceholder(value)) {
    errors.push({
      code: 'field-too-vague',
      message: `PR 正文字段「${label}」必须写实际的人或 AI 运行标识，不能填 N/A、none 或匿名占位。`,
    });
    return null;
  }
  if (PLACEHOLDER_FIELDS.has(label) && /^(?:无|none)$/iu.test(value)) {
    errors.push({code: 'field-too-vague', message: `PR 正文字段「${label}」只写“无”不够；请写明事实、范围或理由。`});
    return null;
  }
  return value;
}

function identityKey(value) {
  return String(value).normalize('NFKD').toLowerCase()
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/[\p{C}\p{M}]+/gu, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function isIdentityPlaceholder(value) {
  const key = identityKey(value);
  if (IDENTITY_PLACEHOLDER_KEYS.has(key) || key.startsWith('none')) return true;
  const placeholderPrefix = candidate => IDENTITY_PLACEHOLDER_PREFIXES.some(prefix => candidate.startsWith(prefix));
  if (placeholderPrefix(key)) return true;
  return key.startsWith('na') && placeholderPrefix(key.slice(2));
}

function verificationSection(body) {
  const lines = String(body).split(/\r?\n/u);
  const start = lines.findIndex(line => line.trim() === VERIFICATION_HEADING);
  if (start < 0) return null;
  const collected = [];
  let inFence = false;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^```/u.test(lines[index].trim())) inFence = !inFence;
    if (!inFence && /^#{1,3}\s/u.test(lines[index])) break;
    collected.push(lines[index]);
  }
  return collected.join('\n').trim();
}

function hasVerificationEvidence(line) {
  let cleaned = line.trim().replace(/^[-*]\s+/u, '').trim();
  if (cleaned.startsWith('`') && cleaned.endsWith('`') && !cleaned.startsWith('```')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!COMMAND_LINE_PATTERN.test(cleaned)) return false;
  const parts = cleaned.match(/^(.*?)\s*(?:：|=>|->|:(?=\s))\s*(.*)$/u);
  if (!parts) return false;
  const command = parts[1].trim().replace(/^`+|`+$/gu, '').trim();
  const result = parts[2].trim().replace(/^`+|`+$/gu, '').trim();
  if (!COMMAND_LINE_PATTERN.test(command) || result.length < 2) return false;
  return !PLACEHOLDER_RESULT_PATTERN.test(result) && !NOT_RUN_RESULT_PATTERN.test(result);
}

export function validatePullRequestBody(body, {headSha, governanceTouched = false, draft = false}) {
  const errors = [];
  const text = String(body ?? '');
  if (!text.includes(CONTRACT_MARKER)) {
    errors.push({
      code: 'contract-marker',
      message: `PR 正文缺少协作契约标记 ${CONTRACT_MARKER}；请从 .github/pull_request_template.md 重新生成正文。`,
    });
  }
  if (draft) {
    errors.push({code: 'draft-pr', message: 'Draft PR 不得进入合并；转为 Ready 并完成当前 Head SHA 的契约与审查。'});
  }

  const fields = parseFields(text);
  const values = {};
  for (const label of REQUIRED_FIELDS) values[label] = readField(fields, label, errors);

  if (values['Head SHA']) {
    const candidate = values['Head SHA'].match(/^[0-9a-f]{40}$/iu)?.[0];
    if (!candidate) {
      errors.push({code: 'head-sha-format', message: '「Head SHA」必须是完整的 40 位提交 SHA。'});
    } else if (!headSha || candidate.toLowerCase() !== headSha.toLowerCase()) {
      errors.push({
        code: 'head-sha-mismatch',
        message: `「Head SHA」${candidate} 不是当前受审提交 ${headSha || '（事件未提供）'}；重新推送后必须重审并更新。`,
      });
    }
  }

  if (values['主执行者'] && values['审查者']) {
    const executor = identityKey(values['主执行者']);
    const reviewer = identityKey(values['审查者']);
    if (!executor || !reviewer || executor === reviewer) {
      errors.push({
        code: 'reviewer-not-independent',
        message: '「审查者」必须是与「主执行者」不同的人或不同 AI 运行；作者自审不能冒充独立审查。',
      });
    }
  }

  for (const label of REVIEW_FIELDS) {
    const value = values[label];
    if (value && value.trim() !== 'PASS') {
      errors.push({
        code: 'review-not-pass',
        message: `「${label}」必须只写大写 PASS；BLOCK、FAIL、附加条件、待定或空白都不得合并。`,
      });
    }
  }

  const checks = new Map();
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(CHECKBOX_PATTERN);
    if (!match) continue;
    const id = match[2];
    if (checks.has(id)) {
      errors.push({code: 'check-duplicate', message: `强制自检项 qx:check:${id} 出现多次。`});
      continue;
    }
    checks.set(id, match[1].toLowerCase() === 'x');
  }
  const requiredChecks = governanceTouched ? [...REQUIRED_CHECKS, 'governance-owner'] : REQUIRED_CHECKS;
  for (const id of requiredChecks) {
    if (!checks.has(id)) {
      errors.push({code: 'check-missing', message: `PR 正文缺少强制自检项 qx:check:${id}；请保留模板标记。`});
    } else if (!checks.get(id)) {
      errors.push({code: 'check-unchecked', message: `强制自检项 qx:check:${id} 未勾选，PR 不合格。`});
    }
  }

  const verification = verificationSection(text);
  if (!verification) {
    errors.push({code: 'verification-missing', message: `PR 正文缺少“${VERIFICATION_HEADING}”验证区。`});
  } else {
    const evidenceLines = stripComments(verification).split(/\r?\n/u)
      .filter(line => !line.trim().startsWith('```') && hasVerificationEvidence(line));
    if (evidenceLines.length === 0) {
      errors.push({
        code: 'verification-evidence',
        message: '验证区必须写出至少一条“命令：实际结果”格式的记录，不能用省略号、占位符或未运行说明代替。',
      });
    }
  }
  return {ok: errors.length === 0, errors};
}

export function sourceHeaderError(path, text) {
  if (!SOURCE_EXTENSION_PATTERN.test(path)) return null;
  if (!['production', 'tool'].includes(classify(path))) return null;
  const normalized = String(text).replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n');
  const comment = /^(?:#![^\n]*\n)?\s*\/\*\*([\s\S]*?)\*\//u.exec(normalized);
  if (!comment) {
    return '新增的生产或工具源码必须以 /** ... */ 文件头开头，用 1–2 行写清职责与边界。';
  }
  const rows = comment[1].split('\n')
    .map(row => row.replace(/^\s*\*\s?/u, '').trim())
    .filter(Boolean);
  const content = rows.join(' ').replace(/\s+/gu, ' ').trim();
  if (rows.length < 1 || rows.length > 2 || content.length < 12 || !/[\p{L}\p{N}]/u.test(content)) {
    return '文件头必须是 1–2 行有实际职责与边界说明的 /** ... */ 注释，不能只是符号或空话。';
  }
  return null;
}

export function isGovernancePath(path) {
  const normalized = path.replace(/\\/gu, '/');
  const exact = new Set([
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
    'CONTRIBUTING.md',
    '.github/pull_request_template.md',
    '.github/copilot-instructions.md',
    'QX-WhaleLife/AGENTS.md',
    'QX-WhaleLife/MAINTENANCE.md',
    'QX-WhaleLife/docs/AI-COLLABORATION.md',
    'QX-WhaleLife/docs/CODING-STANDARDS.md',
    'QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md',
    'QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md',
    'QX-WhaleLife/tools/contribution-gate.mjs',
    'QX-WhaleLife/tools/contribution-gate.test.mjs',
    'QX-WhaleLife/tools/arch-audit-structure.mjs',
    'QX-WhaleLife/tools/check-docs.mjs',
    'QX-WhaleLife/tools/host-anchors.mjs',
    'QX-WhaleLife/package.json',
    'host/prepare.mjs',
  ]);
  return exact.has(normalized) ||
    normalized.startsWith('.github/workflows/') ||
    normalized.startsWith('.cursor/rules/');
}

export function validateChangeSet(changes, readSource) {
  const errors = [];
  const checkedSources = [];
  for (const change of changes) {
    if (!HEADER_STATUSES.has(change.status)) continue;
    if (!SOURCE_EXTENSION_PATTERN.test(change.path)) continue;
    if (!['production', 'tool'].includes(classify(change.path))) continue;
    checkedSources.push(change.path);
    const problem = sourceHeaderError(change.path, readSource(change.path));
    if (problem) {
      errors.push({code: 'source-file-header', path: change.path, message: problem});
    }
  }
  const governanceTouched = changes
    .flatMap(change => [change.path, change.oldPath].filter(Boolean))
    .filter(isGovernancePath);
  return {errors, checkedSources, governanceTouched: [...new Set(governanceTouched)]};
}

export function parseNameStatus(output) {
  const text = String(output);
  if (text.includes('\0')) {
    const tokens = text.split('\0');
    if (tokens.at(-1) === '') tokens.pop();
    const changes = [];
    for (let index = 0; index < tokens.length;) {
      const status = tokens[index++][0];
      if (status === 'R' || status === 'C') {
        changes.push({status, oldPath: tokens[index++], path: tokens[index++]});
      } else {
        changes.push({status, path: tokens[index++]});
      }
    }
    return changes;
  }
  return text.trim().split(/\r?\n/u).filter(Boolean).map(line => {
    const parts = line.split('\t');
    return {
      status: parts[0][0],
      oldPath: parts.length > 2 ? parts[1] : null,
      path: parts.at(-1),
    };
  });
}

function changedFiles(root, base, head, threeDots) {
  const range = threeDots ? `${base}...${head}` : `${base}..${head}`;
  const output = execFileSync('git', [
    '-C', root, '-c', 'core.quotepath=false',
    'diff', '--name-status', '-z', '--find-renames', range,
  ], {encoding: 'utf8'});
  return parseNameStatus(output);
}

function resolveCommit(root, ref) {
  return execFileSync('git', ['-C', root, 'rev-parse', '--verify', `${ref}^{commit}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function gitFile(root, head, path) {
  return execFileSync('git', ['-C', root, 'show', `${head}:${path}`], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function usage() {
  return [
    '用法：',
    '  node QX-WhaleLife/tools/contribution-gate.mjs --event <event.json> [--base REF] [--head REF]',
    '  node QX-WhaleLife/tools/contribution-gate.mjs --body-file <pr-body.md> [--base origin/main] [--head HEAD]',
    '',
    'CI 使用 GitHub 事件校验 PR 正文与当前 Head SHA；本地 --body-file 用于提交后预检。',
    '所有校验只读 Git；任何缺字段、SHA 过期、未过独立审查或新增源码缺文件头都会返回非零退出码。',
  ].join('\n');
}

function describeErrors(errors) {
  for (const error of errors) {
    const location = error.path ? `${error.path}: ` : '';
    console.error(`FAIL ${location}[${error.code}] ${error.message}`);
  }
  console.error(`Contribution gate: BLOCKED (${errors.length} 项未通过，禁止合并)。`);
}

function runCli() {
  const {values: args} = parseArgs({options: {
    'event': {type: 'string'},
    'body-file': {type: 'string'},
    'base': {type: 'string'},
    'head': {type: 'string'},
    'root': {type: 'string'},
    'help': {type: 'boolean'},
  }});
  if (args.help) {
    console.log(usage());
    return;
  }

  const root = resolve(args.root ?? resolve(here, '..', '..'));
  const errors = [];
  let body = null;
  let expectedHead = null;
  let base;
  let head;
  let threeDots;
  let draft = false;

  if (args['body-file']) {
    base = args.base ?? 'origin/main';
    head = args.head ?? 'HEAD';
    expectedHead = resolveCommit(root, head);
    body = readFileSync(resolve(args['body-file']), 'utf8');
    threeDots = true;
  } else {
    const eventPath = args.event ?? process.env.GITHUB_EVENT_PATH;
    if (!eventPath) {
      throw Error('缺少 GitHub 事件；使用 --event "$GITHUB_EVENT_PATH" 或本地 --body-file。');
    }
    const event = JSON.parse(readFileSync(eventPath, 'utf8'));
    if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
      console.log('Contribution gate: PASS（workflow_dispatch 手动触发无 PR 契约可校验；verify-pair 其余检查继续执行）。');
      return;
    }
    if (event.pull_request) {
      body = event.pull_request.body ?? '';
      expectedHead = event.pull_request.head?.sha ?? '';
      draft = Boolean(event.pull_request.draft);
      base = args.base ?? event.pull_request.base?.sha;
      head = args.head ?? 'HEAD';
      threeDots = true;
    } else if (event.before !== undefined) {
      if (!event.before || /^0+$/u.test(event.before)) {
        throw Error('推送事件没有可比较的 before 提交，无法核对新增源码文件头。');
      }
      base = args.base ?? event.before;
      head = args.head ?? event.after ?? 'HEAD';
      threeDots = false;
    } else {
      throw Error(`无法识别 GitHub 事件类型（GITHUB_EVENT_NAME=${process.env.GITHUB_EVENT_NAME || '未设置'}）；仅支持 pull_request、push 与 workflow_dispatch。`);
    }
  }
  if (!base) throw Error('缺少比较基线；请用 --base 指定基线提交。');

  const changes = changedFiles(root, base, head, threeDots);
  const result = validateChangeSet(changes, path => gitFile(root, head, path));
  errors.push(...result.errors);
  if (body !== null) {
    const bodyResult = validatePullRequestBody(body, {
      headSha: expectedHead,
      governanceTouched: result.governanceTouched.length > 0,
      draft,
    });
    errors.push(...bodyResult.errors);
  }

  if (errors.length) {
    describeErrors(errors);
    process.exitCode = 1;
    return;
  }
  const scope = body === null ? '变更文件规则' : 'PR 协作契约与变更文件规则';
  const governance = result.governanceTouched.length ? `；规范/门禁文件 ${result.governanceTouched.length} 个` : '';
  console.log(`Contribution gate: PASS（${scope}；核对新增或改名源码 ${result.checkedSources.length} 个${governance}）。`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === resolve(fileURLToPath(import.meta.url))) {
  try {
    runCli();
  } catch (error) {
    console.error(`Contribution gate: ERROR ${error.message}`);
    process.exitCode = 1;
  }
}
