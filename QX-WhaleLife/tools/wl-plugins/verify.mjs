/** Offline smoke test on a disposable native profile. Never accepts a destination profile. */
import assert from 'node:assert/strict';
import { access, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { startNativeChatHost } from '../../acceptance/native-chat-host.mjs';
import { stage } from './stage.mjs';

async function verifyPlot(root) {
  const web = join(root, 'plugins', 'home', 'web');
  const T = await import(pathToFileURL(join(web, 'vendor', 'three.mjs')).href);
  const { createPlot } = await import(pathToFileURL(join(web, 'qx-plot.mjs')).href);
  const yard = new T.Group();
  const update = createPlot(T, yard, -.2);
  const bed = yard.getObjectByName('qx-vegetable-bed');
  const plants = bed.children.filter(child => child.isGroup);
  assert.equal(plants.length, 3);
  update({});
  assert(bed.visible && plants.every(item => !item.visible));
  update({ stage: 'sprout', growth: 0 });
  const height = plants[0].scale.y;
  update({ stage: 'growing', growth: 900 });
  assert(plants[0].scale.y > height);
  const leaf = plants[0].children[1].children[0];
  const pitch = leaf.rotation.z;
  update({ stage: 'growing', growth: 900, thirsty: true });
  assert(leaf.rotation.z < pitch);
  const ripe = { stage: 'ripe', growth: 2880 };
  update(ripe);
  assert.equal(update(ripe), false);
  assert(plants.every(item => item.children[3].children[1].visible));
  update(null);
  assert(!bed.visible);
}

async function addProbe(plugins) {
  const probe = join(plugins, 'qx-probe');
  await mkdir(probe);
  await writeFile(join(probe, 'plugin.yaml'),
    'id: qx-probe\nname: Probe\ndescription: Test only\nversion: 1.0.0\napiVersion: 1.0.0\ndepends: [tools, web]\n');
  await writeFile(join(probe, 'index.ts'), [
    'export function apply(ctx) {',
    '  ctx.web.page("/plugins/qx-probe/list", (_, res) => {',
    '    res.writeHead(200, {"Content-Type": "application/json"});',
    '    res.end(JSON.stringify(ctx.tools.list().map(tool => tool.function.name)));',
    '  });',
    '}',
  ].join('\n'));
}

async function verify(host) {
  const { plugins } = await host.api('/api/status');
  const active = ['home', 'whale-call', 'selfcare', 'agents', 'qx-life'];
  for (const id of active) assert.equal(plugins.find(p => p.id === id)?.status, 'active', id);
  const children = plugins.filter(p => p.id.startsWith('agents/'));
  assert.equal(children.length, 5);
  assert(children.every(p => p.status === 'stopped' && p.id !== 'agents/dsh'));
  assert.equal(plugins.find(p => p.id === 'qx-probe')?.status, 'active');
  const names = await host.api('/plugins/qx-probe/list');
  for (const name of ['qx_dsh_handoff', 'agents_status', 'agents_ack', 'selfcare_snapshot'])
    assert.equal(names.filter(n => n === name).length, 1, name);
  assert.deepEqual(names.filter(n => /^(life_|home_|selfcare_repair$|dsh_|(?:codex|opencode|marvis|antigravity|workbuddy)_run$)/u.test(n)), []);

  async function request(path, method = 'GET', body, status = 200) {
    const headers = { Cookie: host.cookie, Origin: host.url, 'x-whale-call': 'control' };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(host.url + '/plugins/' + path, { method, headers, body: JSON.stringify(body) });
    assert.equal(response.status, status, path);
    return response;
  }
  const agents = await (await request('agents/')).text();
  assert.match(agents, /qx_dsh_handoff/u);
  assert.doesNotMatch(agents, /dsh_run/u);
  await request('qx-life/life.html');
  await request('home/studio');
  assert.match(await (await request('home/qx-room.mjs')).text(), /room-snapshot/u);
  const settings = await host.api('/plugins/home/settings');
  assert.equal((await host.api('/plugins/home/settings', settings)).revision, settings.revision + 1);
  await request('home/settings', 'POST', settings, 409);
  assert((await host.api('/plugins/home/residents')).residents.length);
  const scene = await host.api('/plugins/qx-life/room-snapshot', { view: 'home' });
  assert.equal(scene.due, false);
  assert.equal(scene.completed, false);
  assert.equal(typeof scene.recallPaused, 'boolean');
  assert.deepEqual(Object.keys(scene).sort(),
    ['completed', 'due', 'garden', 'kitchen', 'plannedAt', 'plant', 'recallPaused', 'reviewed', 'rhythm', 'state', 'timeZone']);
  await request('home/life/agenda', 'POST', { op: 'edit' }, 403);

  await request('whale-call/settings');
  const voice = await (await request('whale-call/setup-view', 'POST')).json();
  assert(voice.available && !voice.hasVoiceKey && voice.personas.some(p => p.id === 'qx'));
  assert(voice.sessions.some(s => s.id === host.session));
  assert.equal(voice.direct.enabled, false);
  assert.equal(voice.direct.toolBridge, 'off');
  assert.equal(voice.direct.rememberCalls, false);
  assert.equal(voice.direct.shareWithChat, false);
  assert.equal(voice.direct.recentPairs, 0);
  assert.equal(voice.direct.allowChatInvite, false);

  await request('selfcare/');
  const result = await host.api('/plugins/selfcare/config', { repair_mode: 'auto', check_enabled: false });
  assert.equal(result.config.repair_mode, 'observe');
  await request('selfcare/repair', 'POST', {}, 403);
  const { snapshot } = await host.api('/plugins/selfcare/inspect', {});
  assert.equal(snapshot.plugins.total, plugins.length);
  assert.deepEqual(snapshot.plugins.unhealthy, []);
  assert.deepEqual((await host.api('/plugins/selfcare/tick', {})).repaired, []);
  assert.deepEqual(await host.history(), []);
  return { active, disabled: children.length, inspected: snapshot.plugins.total };
}

const upstream = resolve(process.env.WHALELIFE_ROOT);
const project = resolve(import.meta.dirname, '../..');
const root = await mkdtemp(join(tmpdir(), 'qx-four-'));
const dir = join(root, 'instance');
const boot = () => startNativeChatHost(project, upstream, dir);
try {
  await stage(upstream, resolve(process.argv[2]), root);
  await verifyPlot(root);
  const base = await boot();
  try {
    const legacy = await base.api('/plugins/qx-life/room-snapshot', {});
    assert('cottage' in legacy && !('recallPaused' in legacy));
  } finally { await base.stop(); }
  for (const folder of ['plugins', 'config'])
    await cp(join(root, folder), join(dir, 'host', folder), { recursive: true, force: false });
  await addProbe(join(dir, 'host', 'plugins'));
  const host = await boot();
  try {
    const report = await verify(host);
    if (process.env.QX_TEST_EDGE) {
      const { browser } = await import('./browser.mjs');
      await browser(host, upstream, join(root, 'profile'), process.env.QX_TEST_EDGE);
      report.edge = true;
    }
    const life = join(dir, 'host', 'plugins', 'home', 'data', 'life');
    for (const file of ['agenda-v1.json', 'state.json', 'diary.jsonl', 'prompt.txt'])
      await assert.rejects(access(join(life, file)), { code: 'ENOENT' });
    console.log(JSON.stringify(report));
  }
  finally { await host.stop(); }
  if (process.argv[3]) {
    const output = resolve(process.argv[3]);
    await mkdir(output);
    for (const folder of ['plugins', 'config'])
      await cp(join(root, folder), join(output, folder), { recursive: true, force: false, errorOnExist: true });
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
