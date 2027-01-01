/** Offline fresh-install preview. Run with Node 24 and a trusted, prepared QX host. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [host, upstream] = process.argv.slice(2);
if (!host || !upstream) throw Error('Usage: node tools/plugin-compat.mjs <paired host> <upstream checkout>');
const load = name => import(pathToFileURL(resolve(host, 'core', name + '.ts')));
const { OfficialPlugins } = await load('official-plugins');
const { CommunityPackages } = await load('community-packages');
const { officialUpdateEntries } = await load('official-update-registry');
const { reviewedCommunityEntries } = await load('community-reviews');
const market = resolve(upstream, 'market');
const read = async file => JSON.parse(await readFile(join(market, file), 'utf8'));
const catalog = await read('catalog.json');
const reviews = reviewedCommunityEntries(catalog);
const registry = await read('official-releases.json');
const parents = officialUpdateEntries(registry).map(entry => ({
  ...entry,
  readInventory: async hash => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid inventory ID');
    return readFile(join(market, 'inventories', hash + '.json'));
  },
}));

const root = await mkdtemp(join(tmpdir(), 'qx-market-preview-'));
try {
  // No active instance, packages or user settings. Only the host planners run.
  const runtime = {
    root, records: new Map(), pluginState: { load: async () => undefined, enabled: () => true },
    managePackages: operation => operation(),
  };
  const official = await new OfficialPlugins(runtime).list();
  const community = await new CommunityPackages(runtime, reviews, parents).list();
  const plans = new Map([...official.plugins, ...community.plugins].map(plan => [plan.id, plan]));
  const result = [...catalog.official, ...catalog.community].map(({ id, name, version }) => {
    const plan = plans.get(id);
    return {
      id, name, version,
      install: plan?.action === 'install' ? plan.version : null,
      steps: (plan?.steps ?? []).map(step => step.id + '@' + step.version),
      reason: plan ? plan.reason : '没有自动安装计划',
    };
  });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
