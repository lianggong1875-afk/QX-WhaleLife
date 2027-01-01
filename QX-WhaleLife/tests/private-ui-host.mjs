// Temporary single-user host for the actual private plugin and native browser assets.
// An ephemeral data directory, fake session, diary model and loopback embeddings;
// not the WhaleLife login, Windows WebView or provider. No external requests.
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {openPublicLookup} from '../life/public-lookup.mjs';
import {managedProgramFiles} from '../native-runtime/program-integrity.mjs';
import {deployManagedLife} from '../native-runtime/plugin-deploy.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'qx-private-ui-'));
const prefix = '/plugins/qx-life/';
const pages = {'life.html': 'text/html', 'life.js': 'text/javascript', 'life.css': 'text/css'};
for (const name of managedProgramFiles)if (/^[a-z-]+-ui\.js$/.test(name))pages[name] = 'text/javascript';
const session = 'web_'+'b'.repeat(32);
const world = {now: Date.now(), timeZone: 'Asia/Shanghai', state: 'available', activities: [], events: [{type: 'owner-completed', at: Date.now()}], diaries: [], nextAt: null, policy: {paused: false, quietStart: '23:00', quietEnd: '06:00'}};
const pending = new AbortController();
const grants = new DatabaseSync(':memory:');
const publicLookup = openPublicLookup(grants, {transport: async() => new Response(JSON.stringify({
  code: 0, data: {bvid: 'BV1xx411c7mD', title: '合成公开资料', desc: '本机替身'}
}), {headers: {'Content-Type': 'application/json'}})});
const routes = new Map(), cleanup = [];
let base, simulateLostResult = true;
const nativeFetch = globalThis.fetch;
globalThis.fetch = (url, ...args) => {
  if (!base || new URL(url).origin !== base)throw Error('External requests forbidden');
  return nativeFetch(url, ...args);
};
const host = createServer(async(req, res) => {
  const path = req.url.slice(prefix.length);
  const reply = (value, status = 200) => {res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(value));};
  if (req.method === 'GET' && req.url.startsWith(prefix) && Object.hasOwn(pages, path)) {
    res.writeHead(200, {'Content-Type': pages[path]+'; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"});
    res.end(await readFile(join(temp, 'plugins', 'qx-life', path)));
  } else if (req.method !== 'POST')reply({}, 404);
  else if (routes.has(req.url))await routes.get(req.url)(req, res, {signal: pending.signal});
  else if (req.url === '/v1/embeddings') {
    let body = '';
    for await(const part of req)body += part;
    // First provider reply cannot prove settlement. The screen must name the
    // duplicate-billing risk before a new attempt is authorized.
    if (simulateLostResult) {simulateLostResult = false; reply({error: 'synthetic'}, 503); return;}
    const q = JSON.parse(body);
    const items = Array.isArray(q.input) ? q.input : [q.input];
    reply({data: items.map((_, index) => ({index, embedding: [1, 0, 0, 0, 0, 0, 0, 0]}))});
  } else if (path === 'world')reply({world, session});
  else if (path === 'memory')reply({session, notes: []});
  else if (path === 'move-status')reply({trial: false});
  else if (path === 'specialties')reply({session, value: {readings: [], album: []}});
  else if (path === 'connections') {
    let body = ''; for await (const part of req)body += part;
    const input = JSON.parse(body);
    if (input.action === 'locate')reply({session});
    else if (input.session !== session)reply({}, 409);
    else if (input.action === 'biliGrant')reply({result: publicLookup.status()});
    else if (input.action === 'biliConfigure')reply({result: publicLookup.configure(input)});
    else reply({result: await publicLookup.lookup(input)});
  }
  else reply({}, 404);
});
try {
  await deployManagedLife(temp, root, 'private-ui');
  const plugin = await import(pathToFileURL(join(temp, 'plugins', 'qx-life', 'private-native.ts')));
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:'+host.address().port;
  const ctx = {
    web: {api: (url, handler) => routes.set(url, handler)},
    signal: pending.signal, sessions: {current: async() => session, currentPersona: async() => 'qx'},
    on: () => {}, effect: fn => {cleanup.push(fn());},
    models: {list: () => [{id: 'local', name: '合成日记模型', callable: true}],
      connection: () => ({type: 'chat', protocol: 'openai-compatible', id: 'local', provider_id: 'fixture', model: 'fixture', base_url: base+'/v1'})},
    llm: {chat: async() => ({text: '合成日记：今天确认了一项安排。'})},
  };
  plugin.mountPrivate(ctx, temp, {snapshot: () => world, state: () => world.state, recentEvents: () => world.events});
  console.log(base);
  process.stdin.resume();
  await new Promise(resolve => process.stdin.once('end', resolve));
} finally {
  pending.abort(); publicLookup.close(); grants.close();
  for (const close of cleanup.reverse())await close();
  host.closeAllConnections(); host.close();
  await rm(temp, {recursive: true, force: true});
}
