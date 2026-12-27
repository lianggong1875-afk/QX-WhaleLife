/** Windows 真宿主 + 无头 Edge 实机验收脚本：验证时间线入口、多视图、日期定位、搜索筛选、详情与跨模块联动、深色主题、窄屏与空数据态，并保存真实截图。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { openArbiter } from '../continuity/arbiter.mjs';
import { openAssetVault } from '../assets/vault.mjs';
import { openNotebook } from '../assets/notebook.mjs';
import { QX_OWNER } from '../continuity/settings.mjs';
import { openTimelineService } from '../timeline/service.mjs';
import { withNativeEdge } from './starmap-edge.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const upstreamRaw = process.argv[2] ?? process.env.WHALELIFE_ROOT;
const screenshotDir = process.argv[3] ?? null;

assert.ok(isAbsolute(upstreamRaw ?? ''), 'Usage: node acceptance/timeline-edge.mjs <abs-whalelife-root> [screenshot-dir]');
const upstream = await realpath(upstreamRaw);
const { WebSocket } = createRequire(join(upstream, 'package.json'))('ws');
const stock = JSON.parse(await readFile(join(upstream, 'config.example.json'), 'utf8'));

function findEdge() {
  const candidates = [
    process.env.QX_EDGE_BIN,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  throw Error('msedge.exe not found');
}

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082',
  'hex',
);

async function saveShot(cdp, name) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(screenshotDir, name), Buffer.from(data, 'base64'));
}

async function bootHost(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const child = spawn(
    process.execPath,
    [join(project, 'native-runtime', 'start.mjs'), '--upstream', upstream, '--data', dataDir],
    {
      cwd: project,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NO_PROXY: '127.0.0.1,localhost',
      },
    },
  );
  let tail = '';
  child.stderr.setEncoding('utf8').on('data', (c) => { tail = (tail + c).slice(-2000); });
  const exitPromise = once(child, 'exit');

  const info = await new Promise((resolve, reject) => {
    let buf = '';
    let done = false;
    const timer = setTimeout(() => reject(Error('host startup timeout: ' + tail)), 30_000);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trimEnd();
        buf = buf.slice(idx + 1);
        if (!done && line.startsWith('QX-NATIVE-READY ')) {
          done = true;
          clearTimeout(timer);
          resolve(JSON.parse(line.slice(16)));
        }
      }
    });
    exitPromise.then(() => {
      if (!done) {
        clearTimeout(timer);
        reject(Error('host exited before ready: ' + tail));
      }
    }, reject);
  });

  const login = await fetch(info.url + '/api/login', {
    method: 'POST',
    headers: { Origin: info.url, 'Content-Type': 'application/json' },
    body: '{"password":""}',
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];

  return {
    url: info.url,
    cookie,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.stdin.end('stop\n');
      await Promise.race([exitPromise, delay(15_000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await Promise.race([exitPromise, delay(3_000)]);
      }
    },
  };
}

function seedSyntheticData(dataDir) {
  const memory = openArbiter(dataDir, QX_OWNER);
  const vault = openAssetVault(dataDir, 'native-desktop-owner');
  const notebook = openNotebook({ db: vault.db, vault });
  try {
    const preview = vault.previewFiles([
      { name: '历史档案/日记/2026-12-01.md', bytes: Buffer.from('# 2026-12-01\n这是第一篇合成日记，记录搬家前的清晨。', 'utf8') },
      { name: '历史作品/novelai/2026-12-02_first_sky.png', bytes: TINY_PNG },
      { name: '精选画/初绘晴空.png', bytes: TINY_PNG },
      { name: '私人文字/信件/给未来的我.md', bytes: Buffer.from('写于 2026-12-03\n给未来的千星：愿你一直记得窗台的星光。', 'utf8') },
      { name: '历史档案/认识/无日期小记.md', bytes: Buffer.from('# 随手记\n这篇没有具体日期。', 'utf8') },
    ], 'synthetic-dsh-move');
    vault.confirm(preview.batchId, preview.digest);
    const letter = vault.list().find((x) => x.name.includes('给未来的我'));
    notebook.inherit({ id: letter.id, batchId: letter.batchId, kind: 'letter', confirm: true });

    const timeline = openTimelineService({ memory, owner: QX_OWNER, assets: { vault, db: vault.db, notebook }, dataRoot: dataDir });
    const oldBelief = timeline.add({
      title: '曾经偏爱清晨光线',
      text: '以前觉得自己只喜欢画清晨冷色调。',
      kind: 'preference',
      occurredAt: '2026-12-10',
      subject: 'persona',
      world: 'real',
      actor: 'persona',
    });
    timeline.revise({
      eventId: oldBelief.eventId,
      text: '现在也很喜欢黄昏的暖橘色调。',
      reason: '试画夕阳之后的新感受',
    });
    timeline.add({
      title: '楼下遇到橘猫',
      text: '千夏在楼下遇到了一只亲人的橘猫。',
      kind: 'event',
      occurredAt: '2026-12-24',
      subject: 'owner',
      world: 'real',
      actor: 'owner',
      importance: 'important',
    });
    timeline.add({
      title: '黄昏画作构想',
      text: '如果把楼下橘猫画在黄昏里会很温柔。',
      kind: 'event',
      occurredAt: '2026-12-24',
      subject: 'persona',
      world: 'creative',
      actor: 'persona',
    });
  } finally {
    vault.close();
    memory.close();
  }
}

const edge = findEdge();
const workDir = await mkdtemp(join(tmpdir(), 'qx-timeline-edge-'));
const dataDir = join(workDir, 'data');
const profileEmpty = join(workDir, 'edge-empty');
const profileSeeded = join(workDir, 'edge-seeded');

try {
  // Phase A: Empty state verification (clean new dataDir initialized by start.mjs)
  const emptyHost = await bootHost(dataDir);
  try {
    await withNativeEdge({ edge, profile: profileEmpty, url: emptyHost.url, cookie: emptyHost.cookie, WebSocket }, async ({ cdp, evaluate, expect }) => {
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: emptyHost.url + '/plugins/qx-life/timeline/timeline.html' });
      await expect("document.querySelector('.tl-empty')?.textContent.includes('还没有可展示的时间线记录')");
      await saveShot(cdp, 'timeline-empty.png');
    });
  } finally {
    await emptyHost.stop();
  }

  // Phase B: Seed synthetic data into the initialized dataDir, reboot host, and run full acceptance
  seedSyntheticData(dataDir);
  const host = await bootHost(dataDir);
  try {
    await withNativeEdge({ edge, profile: profileSeeded, url: host.url, cookie: host.cookie, WebSocket }, async ({ cdp, evaluate, expect }) => {
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

      // 1. Verify visible sidebar entry in main WhaleLife shell
      await cdp('Page.navigate', { url: host.url + '/#chat' });
      await expect("document.querySelector('#extension-nav a[href*=\"timeline.html\"]')?.textContent.includes('人生时间线')");

      // 2. Verify life.html and assets.html load cleanly with 0 exceptions and have Timeline links
      await cdp('Page.navigate', { url: host.url + '/plugins/qx-life/life.html' });
      await expect("document.querySelector('.quick-links a[href*=\"timeline.html\"]')?.textContent.includes('人生时间线')");
      await cdp('Page.navigate', { url: host.url + '/plugins/qx-life/assets.html' });
      await expect("document.querySelector('a[href*=\"timeline.html\"]')?.textContent.includes('人生时间线')");

      // 3. Open Timeline page directly
      await cdp('Page.navigate', { url: host.url + '/plugins/qx-life/timeline/timeline.html' });
      await expect("document.querySelectorAll('.tl-event').length >= 5 && document.querySelector('#tl-calendar .tl-month-btn')");
      // Wait briefly for lazy gallery thumbnail to load
      await delay(500);
      await saveShot(cdp, 'timeline-light.png');

      // 4. Verify earliest jump (DSH 2026-12-01 diary sorts before move!)
      await evaluate("document.querySelector('#tl-jump-earliest').click(); true");
      await expect("document.querySelector('.tl-day-group')?.dataset.day === '2026-12-01'");

      // 5. Verify day collapse / expand
      await evaluate("document.querySelector('.tl-day-toggle').click(); true");
      assert.equal(await evaluate("document.querySelector('.tl-day-events').hidden"), true);
      await evaluate("document.querySelector('.tl-day-toggle').click(); true");
      assert.equal(await evaluate("document.querySelector('.tl-day-events').hidden"), false);

      // 6. Verify keyword search
      await evaluate("document.querySelector('#tl-query').value='橘猫'; document.querySelector('#tl-search-form').requestSubmit(); true");
      await expect("document.querySelectorAll('.tl-event').length >= 1 && document.querySelector('#tl-stream').textContent.includes('橘猫')");
      await evaluate("document.querySelector('#tl-clear-search').click(); true");
      await expect("document.querySelectorAll('.tl-event').length >= 5");

      // 7. Verify letter detail drawer reads full original body
      await evaluate("document.querySelector('.tl-event[data-category=\"letter\"] .tl-event-title').click(); true");
      await expect("document.querySelector('#tl-detail-dialog').open && document.querySelector('.tl-detail-text')?.textContent.includes('窗台的星光')");
      await saveShot(cdp, 'timeline-detail.png');
      await evaluate("document.querySelector('#tl-detail-close').click(); true");

      // 8. Verify historical version toggle reveals superseded belief
      await evaluate("document.querySelector('#tl-history-toggle').click(); true");
      await expect("document.querySelector('#tl-stream').textContent.includes('清晨冷色调')");

      // 9. Verify manual add dialog creates and shows a new event
      await evaluate("document.querySelector('#tl-add-open').click(); true");
      await expect("document.querySelector('#tl-add-dialog').open");
      await evaluate("document.querySelector('#tl-add-heading').value='窗台彩虹'; document.querySelector('#tl-add-text').value='雨后在窗台看到了一道很淡的彩虹。'; document.querySelector('#tl-add-date').value='2026-12-25'; document.querySelector('#tl-add-form').requestSubmit(); true");
      await expect("!document.querySelector('#tl-add-dialog').open && document.querySelector('#tl-stream').textContent.includes('窗台彩虹')");

      // 10. Verify dark theme rendering
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
      await delay(200);
      await saveShot(cdp, 'timeline-dark.png');
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

      // 11. Verify narrow window zero horizontal overflow
      await cdp('Emulation.setDeviceMetricsOverride', { width: 430, height: 840, deviceScaleFactor: 1, mobile: false });
      await delay(250);
      const overflow = await evaluate("document.documentElement.scrollWidth - window.innerWidth");
      assert.ok(overflow <= 2, `narrow viewport overflowed by ${overflow}px`);
      await saveShot(cdp, 'timeline-narrow.png');

      // 12. Verify Starmap <-> Timeline cross-link and scroll/filter restoration
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await evaluate("document.querySelector('#tl-query').value='彩虹'; document.querySelector('#tl-search-form').requestSubmit(); true");
      await expect("document.querySelector('#tl-stream').textContent.includes('窗台彩虹')");
      // Navigate to Starmap and verify focus + back-link to Timeline
      await cdp('Page.navigate', { url: host.url + '/plugins/qx-life/starmap/starmap.html#focus=' + encodeURIComponent('橘猫') });
      await expect("window.StarMap && document.querySelector('#panel')?.textContent.includes('在时间线查看')");
      // Return to Timeline (without query params) and verify sessionStorage restored filter!
      await cdp('Page.navigate', { url: host.url + '/plugins/qx-life/timeline/timeline.html' });
      await expect("document.querySelector('#tl-query').value === '彩虹' && document.querySelector('#tl-stream').textContent.includes('窗台彩虹')");
    });
  } finally {
    await host.stop();
  }
  console.log('TIMELINE_EDGE_ACCEPTANCE_PASS', JSON.stringify({ screenshotDir }));
} finally {
  await rm(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
}
