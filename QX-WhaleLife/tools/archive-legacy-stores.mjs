/** 离线归档空的历史扩展 SQLite 小库（默认 --dry-run，显式 --apply 才移动）；严禁触碰核心 4 库与非白名单文件，绝不删除数据。 */
import { existsSync, lstatSync, mkdirSync, renameSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const PROTECTED_CORE_STORES = Object.freeze([
  'qx-memory.sqlite',
  'qx-assets.sqlite',
  'qx-world-v06.sqlite',
  'qx-qq-receipts.sqlite',
]);

export const LEGACY_STORE_WHITELIST = Object.freeze([
  'qx-semantic-preferences-v07.sqlite',
  'qx-vectors-v07.sqlite',
  'qx-planner-models-v07.sqlite',
  'qx-planner-v07.sqlite',
  'qx-home-v10.sqlite',
  'qx-evidence-v06.sqlite',
  'qx-specialties-v06.sqlite',
  'qx-registry-v10.sqlite',
  'qx-task-exchange-v07.sqlite',
  'qx-reviewed-memory.sqlite',
]);

const PROTECTED_SET = new Set(PROTECTED_CORE_STORES);
const SIDECAR_SUFFIXES = ['', '-wal', '-shm'];

function formatTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function isRegularFile(filePath) {
  try {
    const stat = lstatSync(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function inspectBusinessRowCounts(filePath) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all();
    let totalRows = 0;
    const tableCounts = {};
    for (const row of tables) {
      const tableName = String(row.name);
      const quoted = '"' + tableName.replaceAll('"', '""') + '"';
      const count = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quoted}`).get()?.n ?? 0);
      tableCounts[tableName] = count;
      totalRows += count;
    }
    return { totalRows, tableCounts };
  } finally {
    db.close();
  }
}

export function archiveLegacyStores({ root, apply = false, now = () => new Date() } = {}) {
  if (typeof root !== 'string' || !root.trim()) {
    throw Error('Missing required --root <dataRoot>');
  }
  const rootDir = resolve(root);
  if (!existsSync(rootDir) || !lstatSync(rootDir).isDirectory()) {
    throw Error(`Data root is not an existing directory: ${rootDir}`);
  }

  const hostDir = join(rootDir, 'host');
  const timestamp = formatTimestamp(now());
  const archiveDir = join(hostDir, 'legacy-archive', timestamp);
  let archiveDirCreated = false;

  const entries = [];
  let archivedCount = 0;
  let candidateCount = 0;
  let skippedCount = 0;
  let missingCount = 0;

  for (const filename of LEGACY_STORE_WHITELIST) {
    if (PROTECTED_SET.has(filename)) {
      throw Error(`Refusing to touch protected core store: ${filename}`);
    }
    const mainPath = join(hostDir, filename);
    if (!existsSync(mainPath)) {
      missingCount += 1;
      entries.push({ file: filename, status: 'missing' });
      continue;
    }
    if (!isRegularFile(mainPath)) {
      skippedCount += 1;
      entries.push({ file: filename, status: 'skipped', reason: 'not-regular-file' });
      continue;
    }

    let inspection;
    try {
      inspection = inspectBusinessRowCounts(mainPath);
    } catch (error) {
      skippedCount += 1;
      entries.push({
        file: filename,
        status: 'skipped',
        reason: 'unreadable-or-corrupt',
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    if (inspection.totalRows > 0) {
      skippedCount += 1;
      entries.push({
        file: filename,
        status: 'skipped',
        reason: 'non-empty',
        totalRows: inspection.totalRows,
        tableCounts: inspection.tableCounts,
      });
      continue;
    }

    const filesToMove = SIDECAR_SUFFIXES
      .map((suffix) => mainPath + suffix)
      .filter((candidate) => existsSync(candidate) && isRegularFile(candidate));

    if (!apply) {
      candidateCount += 1;
      entries.push({
        file: filename,
        status: 'would-archive',
        totalRows: 0,
        tables: Object.keys(inspection.tableCounts),
        files: filesToMove.map((filePath) => basename(filePath)),
        targetDir: archiveDir,
      });
      continue;
    }

    if (!archiveDirCreated) {
      mkdirSync(archiveDir, { recursive: true });
      archiveDirCreated = true;
    }

    const movedFiles = [];
    for (const sourcePath of filesToMove) {
      const targetPath = join(archiveDir, basename(sourcePath));
      if (existsSync(targetPath)) {
        throw Error(`Archive destination already exists: ${targetPath}`);
      }
      renameSync(sourcePath, targetPath);
      movedFiles.push(basename(sourcePath));
    }

    archivedCount += 1;
    entries.push({
      file: filename,
      status: 'archived',
      totalRows: 0,
      tables: Object.keys(inspection.tableCounts),
      movedFiles,
      targetDir: archiveDir,
    });
  }

  return {
    mode: apply ? 'apply' : 'dry-run',
    root: rootDir,
    hostDir,
    archiveDir: apply && archiveDirCreated ? archiveDir : null,
    protectedCoreStores: [...PROTECTED_CORE_STORES],
    summary: {
      whitelisted: LEGACY_STORE_WHITELIST.length,
      archived: archivedCount,
      wouldArchive: candidateCount,
      skipped: skippedCount,
      missing: missingCount,
    },
    entries,
  };
}

function parseCliArgs(argv) {
  let root = '';
  let sawDryRun = false;
  let sawApply = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw Error('Expected path after --root');
      }
      root = next;
      i += 1;
    } else if (arg.startsWith('--root=')) {
      root = arg.slice('--root='.length);
    } else if (arg === '--dry-run') {
      sawDryRun = true;
    } else if (arg === '--apply') {
      sawApply = true;
    } else {
      throw Error(`Unknown argument: ${arg}`);
    }
  }

  if (sawDryRun && sawApply) {
    throw Error('Cannot pass both --dry-run and --apply');
  }
  if (!root) {
    throw Error('Usage: node archive-legacy-stores.mjs --root <dataRoot> [--dry-run | --apply]');
  }
  return { root, apply: sawApply };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    const report = archiveLegacyStores(options);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(JSON.stringify({ ok: false, error: message }, null, 2) + '\n');
    process.exitCode = 1;
  }
}
