import {createHash} from 'node:crypto';

const reasons = {
  'duplicate-regex': '正则字面量模式与标志相同；不能据此判定两个调用点职责相同。',
  'duplicate-block': '完整语句块的语法树相同（忽略注释和格式）；需人工确认能否共用。',
  'repeated-guards': '连续至少两个提前返回的条件判断相同；可能是不同边界各自所需。',
  'empty-catch': '捕获分支没有语句或说明；检查是否为有意的可选探测、取消或资源清理。',
  'catch-default': '捕获后只返回简单默认值；检查调用者能否区分失败与真实空结果。',
  'forwarder': '形参原顺序传给单个调用并返回；可能是有意保留的协议或公开接口。'
};

function digest(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

// Preserve nesting, operators and literal contents, not indentation or comments.
function syntax(ts, sf, node) {
  function tokens(n) {
    const parts = [n.kind];
    for (const child of n.getChildren(sf)) {
      if (!ts.isJSDoc(child)) parts.push(tokens(child));
    }
    if (parts.length === 1 && typeof n.text === 'string') parts.push(n.getText(sf));
    return parts;
  }
  return JSON.stringify(tokens(node));
}

function isForwarder(ts, fn) {
  if (!fn.body || fn.asteriskToken || fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return false;
  const body = fn.body;
  const call = ts.isBlock(body)
    ? body.statements.length === 1 && ts.isReturnStatement(body.statements[0]) && body.statements[0].expression
    : body;
  if (!call || !ts.isCallExpression(call) || call.questionDotToken ||
      !(ts.isIdentifier(call.expression) || ts.isPropertyAccessExpression(call.expression))) return false;
  // A getter on a computed receiver, default or rest arguments perform extra work.
  let receiver = call.expression;
  while (ts.isPropertyAccessExpression(receiver) && !receiver.questionDotToken) receiver = receiver.expression;
  if (!(ts.isIdentifier(receiver) || receiver.kind === ts.SyntaxKind.ThisKeyword)) return false;
  return fn.parameters.length === call.arguments.length && fn.parameters.every((p, i) =>
    !p.initializer && !p.dotDotDotToken && ts.isIdentifier(p.name) &&
    ts.isIdentifier(call.arguments[i]) && call.arguments[i].text === p.name.text);
}

function returnsEarly(ts, st) {
  if (!ts.isIfStatement(st) || st.elseStatement) return false;
  const then = st.thenStatement;
  return ts.isReturnStatement(then) ||
    (ts.isBlock(then) && then.statements.length === 1 && ts.isReturnStatement(then.statements[0]));
}

function fallback(ts, st) {
  if (!ts.isReturnStatement(st)) return false;
  const value = st.expression;
  return !value || value.kind === ts.SyntaxKind.NullKeyword || value.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isStringLiteral(value) && !value.text) || (ts.isObjectLiteralExpression(value) && !value.properties.length) ||
    (ts.isArrayLiteralExpression(value) && !value.elements.length);
}

export function collectEvidence(ts, sf, path) {
  const records = [];
  const lineAt = pos => sf.getLineAndCharacterOfPosition(pos).line + 1;
  function add(kind, node, end, symbol, identity, measure = {}) {
    records.push({kind, key: kind + ':' + digest(identity), ...measure,
      location: {path, symbol, line: lineAt(node.getStart(sf)), endLine: lineAt(end.getEnd() - 1)}});
  }
  function visit(node, owner) {
    const named = ts.isFunctionLike(node) || ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node);
    const symbol = named && node.name && ts.isIdentifier(node.name) ? node.name.text : owner;
    if (ts.isRegularExpressionLiteral(node)) {
      const raw = node.text;
      const slash = raw.lastIndexOf('/');
      const pattern = raw.slice(1, slash), flags = [...raw.slice(slash + 1)].sort().join('');
      add('duplicate-regex', node, node, symbol, JSON.stringify([pattern, flags]), {patternLength: [...pattern].length});
    }
    if (ts.isBlock(node)) {
      const stmts = node.statements;
      if (stmts.length >= 3)
        add('duplicate-block', stmts[0], stmts.at(-1), symbol, syntax(ts, sf, node), {statementCount: stmts.length});
      for (let i = 0; i < stmts.length;) {
        const first = i;
        while (i < stmts.length && returnsEarly(ts, stmts[i])) i++;
        if (i - first >= 2)
          add('repeated-guards', stmts[first], stmts[i - 1], symbol,
            JSON.stringify(stmts.slice(first, i).map(s => syntax(ts, sf, s))), {statementCount: i - first});
        if (first === i) i++;
      }
    }
    if (ts.isCatchClause(node)) {
      const stmts = node.block.statements;
      const empty = !stmts.length && node.block.getText(sf).slice(1, -1).trim() === '';
      if (empty || (stmts.length === 1 && fallback(ts, stmts[0])))
        add(empty ? 'empty-catch' : 'catch-default', node, node, symbol, syntax(ts, sf, node.parent));
    }
    if (ts.isFunctionLike(node) && isForwarder(ts, node))
      add('forwarder', node, node, symbol, symbol + ':' + syntax(ts, sf, node.body));
    ts.forEachChild(node, child => visit(child, symbol));
  }
  visit(sf, '<module>');
  return records;
}

export function groupEvidence(records) {
  const groups = new Map();
  for (const {key, kind, location, ...measure} of records) {
    if (!groups.has(key)) groups.set(key, {kind, key, ...measure, reason: reasons[kind], locations: []});
    groups.get(key).locations.push(location);
  }
  return [...groups.values()].filter(g => g.locations.length > 1 ||
    !['duplicate-regex', 'duplicate-block', 'repeated-guards'].includes(g.kind));
}
