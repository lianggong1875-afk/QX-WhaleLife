/** Checks every native-life TypeScript boundary with the paired host's compiler and public types. No QX runtime dependencies. */
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function resolveHostRoot(explicit) {
  const candidates = [
    explicit,
    process.env.WHALELIFE_ROOT,
    resolve(repoRoot, '..', '..', 'whalelife-pinned'),
    resolve(repoRoot, '..', 'whalelife-pinned'),
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(join(candidate, 'core', 'context.ts')));
  if (!found) throw Error('找不到配对宿主；请设置 WHALELIFE_ROOT 指向含 core/context.ts 的 WhaleLife 仓库。');
  return resolve(found);
}

function typescriptFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return typescriptFiles(path);
    return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
  });
}

export function typecheck({ hostRoot, overrides = {} } = {}) {
  const host = resolveHostRoot(hostRoot);
  const require = createRequire(join(host, 'package.json'));
  const ts = require('typescript');
  const rootNames = [...typescriptFiles(join(repoRoot, 'native-life')), ...Object.keys(overrides)];
  const options = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    allowJs: true,
    checkJs: false,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    erasableSyntaxOnly: true,
    types: ['node'],
    typeRoots: [join(host, 'node_modules', '@types')],
    rootDirs: [repoRoot, join(repoRoot, 'native-life')],
    baseUrl: repoRoot,
    paths: {
      whalelife: [join(host, 'core', 'context.ts')],
      'whalelife/*': [join(host, '*')],
    },
  };
  const compilerHost = ts.createCompilerHost(options, true);
  const read = compilerHost.readFile.bind(compilerHost);
  compilerHost.readFile = (file) => overrides[resolve(file)] ?? read(file);
  const program = ts.createProgram(rootNames, options, compilerHost);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  return {
    host,
    diagnostics: diagnostics.map((diagnostic) => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
      if (!diagnostic.file || diagnostic.start === undefined) return { text: message };
      const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
      return { text: message, file: diagnostic.file.fileName, line: line + 1, column: character + 1 };
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { host, diagnostics } = typecheck();
  for (const diagnostic of diagnostics) {
    const location = diagnostic.file ? `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} ` : '';
    console.error(`${location}TS ${diagnostic.text}`);
  }
  if (diagnostics.length) {
    console.error(`类型检查失败：${diagnostics.length} 项。范围：native-life/**/*.ts（含 starmap/routes.ts），宿主 ${host}。`);
    process.exitCode = 1;
  } else {
    console.log(`类型检查通过：native-life/**/*.ts（含 starmap/routes.ts），严格模式，宿主 ${host}。`);
  }
}
