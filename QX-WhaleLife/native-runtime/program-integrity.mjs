/** 定义受管插件文件白名单与归一化内容指纹比对函数；不执行磁盘部署，供 plugin-deploy 与完整性校验共享。 */
import {createHash} from 'node:crypto';
import {TextDecoder} from 'node:util';

// Only these reviewed files ship in the managed plugin. Bare names live
// in native-life; all other paths are relative to the project directory.
export const managedProgramFiles = Object.freeze([
  'data-files.mjs',
  'chat-appointments.mjs',
  'self-cognition.mjs',
  'continuity-native.ts',
  'continuity-ui.js',
  'continuity-tools-ui.js',
  'continuity/hippocampus.mjs',
  'continuity/hippocampus-model.mjs',
  'continuity/hippocampus-query.mjs',
  'continuity/hippocampus-run.mjs',
  'continuity/cache-dashboard.mjs',
  'continuity/cache-dashboard-metrics.mjs',
  'continuity/cache.mjs',
  'continuity/dialogue-model.mjs',
  'continuity/turn-scope.mjs',
  'continuity/quote.mjs',
  'continuity/world-home.mjs',
  'continuity/settings.mjs',
  'continuity/model-budgets.mjs',
  'continuity/lean.mjs',
  'continuity/arbiter.mjs',
  'continuity/arbiter-schema.mjs',
  'continuity/arbiter-views.mjs',
  'continuity/arbiter-ops.mjs',
  'continuity/arbiter-semantic.mjs',
  'continuity/semantic-memory.mjs',
  'continuity/inheritance.mjs',
  'continuity/extract.mjs',
  'continuity/extract-store.mjs',
  'continuity/samples.mjs',
  'continuity/handoff.mjs',
  'diagnostics/memory-evidence.mjs',
  'index.ts',
  'life-routes.ts',
  'insights.html',
  'insights.css',
  'insights.js',
  'pager-ui.js',
  'assets-native.ts',
  'native-runtime/program-integrity.mjs',
  'starmap/routes.ts',
  'starmap/starmap.html',
  'starmap/starmap.js',
  'starmap/memory-graph.js',
  'starmap/memory-pages.js',
  'starmap/background.js',
  'starmap/starmap.css',
  'starmap/LICENSE.txt',
  'timeline/time.mjs',
  'timeline/event.mjs',
  'timeline/store.mjs',
  'timeline/project-memory.mjs',
  'timeline/project-assets.mjs',
  'timeline/project-world.mjs',
  'timeline/projection.mjs',
  'timeline/reader.mjs',
  'timeline/service.mjs',
  'timeline/tool.mjs',
  'timeline/routes.ts',
  'timeline/timeline.html',
  'timeline/timeline.css',
  'timeline/timeline-modal.js',
  'timeline/timeline.js',
  'assets.html',
  'assets.js',
  'assets-dom.js',
  'personal-files-ui.js',
  'cottage-ui.js',
  'notebook-ui.js',
  'assets.css',
  'cottage-persona.png',
  'cottage-walk.png',
  'cottage-poses.png',
  'gallery-ui.js',
  'portrait-ui.js',
  'wallpaper-ui.js',
  'assets/wallpaper.mjs',
  'assets/vault.mjs',
  'assets/asset-format.mjs',
  'assets/sqlite-snapshot.mjs',
  'assets/notebook.mjs',
  'assets/rhythm.mjs',
  'assets/private-store.mjs',
  'assets/gallery.mjs',
  'assets/portrait.mjs',
  'assets/gallery-meta.mjs',
  'assets/gallery-media.mjs',
  'assets/gallery.css',
  'assets/world-import.mjs',
  'assets/world-schema.mjs',
  'capabilities/catalog.mjs',
  'capabilities/bookmarks/index.mjs',
  'capabilities/bookmarks/store.mjs',

  'private-native.ts',
  'private-tools.mjs',
  'agent-skills.mjs',
  'agent-tools.mjs',
  'private-api.mjs',
  'private-context.mjs',
  'migration/index.mjs',
  'migration/format.mjs',
  'migration/recall.mjs',
  'migration/letter-access.mjs',
  'migration/workspace-notes.mjs',
  'migration/whalelife-import.mjs',
  'life/private-cycle.mjs',
  'life/public-lookup.mjs',
  'memory/cloud.mjs',
  'memory/cloud-format.mjs',
  'move-native.ts',
  'move/reference.mjs',
  'move/trial-gate.mjs',
  'move/ledger.mjs',
  'move/format.mjs',
  'onebot.mjs', 'onebot-store.mjs', 'qq-native.ts', 'qq-turn.mjs', 'qq-api.mjs', 'qq-settings.mjs', 'qq-tide.mjs', 'qq-discovery.mjs', 'qq.html', 'qq.css', 'qq.js',
  'registry-ui.js',
  'registry-native.ts',
  'registry/sdk.mjs',
  'registry/store.mjs',
  'registry/package.mjs',
  'home/mount.mjs',
  'home/ledger.mjs',
  'home/native-api.mjs',
  'home/personal-files.mjs',
  'home/home.html',
  'home/home.js',
  'home/home.css',
  'life.css',
  'life.html',
  'life.js',
  'life-page-ui.js',
  'studio-ui.js',
  'dispatch-ui.js',
  'private-ui.js',
  'novel-ui.js',
  'memory/core/select.mjs',
  'memory/core/store.mjs',
  'memory/lifecycle/lifecycle.mjs',
  'memory/lifecycle/store.mjs',
  'memory/hybrid/hybrid.mjs',
  'memory/hybrid/index.mjs',
  'memory/hybrid/providers.mjs',
  'memory/auto-recall.mjs',
  'planner-native.ts',
  'connections.ts',
  'novel-native.ts',
  'planner/UPSTREAM-MIT.txt',
  'planner/alarm-timer.mjs',
  'planner/index.mjs',
  'planner/scheduler.mjs',
  'plugin.yaml',
  'room/LICENSE-THREE.txt',
  'room/LICENSE-WORLD-ROOM.txt',
  'room/room.bundle.js',
  'room/room.css',
  'room/room.html',
  'semantic-native.ts',
  'services/tasks/bili.mjs',
  'services/tasks/runner-http.mjs',
  'services/tasks/task-exchange.mjs',
  'services/novel/novel-protocol.mjs',
  'services/novel/novel-library.mjs',
  'runtime-tools/index.mjs',
  'world.mjs',
  'wake-runner.mjs',
  'thoughts.mjs', 'thought-native.ts', 'thought-ui.js', 'initiative.mjs', 'LICENSE-drop-by.txt',
]);
const EOL_REVIEWED_PATHS = new Set(managedProgramFiles.filter(path => !path.endsWith('.png')));
const decode = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export function fingerprintProgramFile(path, bytes, reviewedText = EOL_REVIEWED_PATHS) {
  return reviewedText.has(path) ? fingerprintReviewedText(bytes) : {raw: sha(bytes)};
}
export function fingerprintReviewedText(bytes) {
  const raw = sha(bytes);
  let text;
  try {text = decode.decode(bytes);} catch {return {raw};}
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(text))return {raw};
  if (!text.includes('\r'))return {raw, lf: raw};
  // Git autocrlf converts a uniformly LF file to uniformly CRLF.
  // Preserve BOM, UTF-8 bytes, final-newline presence and all other content.
  const normalized = text.replace(/\r\n/gu, '\n');
  if (normalized.includes('\r') || /((?:^|[^\r])\n)/u.test(text))return {raw};
  return {raw, lf: sha(Buffer.from(normalized, 'utf8'))};
}
export function sameProgramTree(actual, expected) {
  if (!actual || !expected)return false;
  const keys = Object.keys(expected);
  if (Object.keys(actual).length !== keys.length)return false;
  return keys.every(key => {
    if (!Object.hasOwn(actual, key))return false;
    const a = actual[key], b = expected[key];
    if (!a || !b)return false;
    if (a.raw === (typeof b === 'string' ? b : b.raw))return true;
    if (!a.lf)return false;
    return a.lf === (typeof b === 'string' ? b : b.lf);
  });
}
