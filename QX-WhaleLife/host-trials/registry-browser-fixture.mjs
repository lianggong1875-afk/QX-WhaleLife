// Runs the actual registry with an in-memory DB, exposed only via child stdin/stdout.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const directory = resolve(process.argv[2]);
const { openRegistry } = await import(pathToFileURL(resolve(directory, 'store.mjs')));
const source = JSON.parse(readFileSync(resolve(directory, 'example.json'), 'utf8'));
const manifest = {...source, name: '合成便签插件'};
const scope = 'qx-synthetic';
let store;
for await (const line of createInterface({input: process.stdin})) {
  try {
    const op = JSON.parse(line);
    if (op.action === 'reset') {
      store?.close();
      store = openRegistry(':memory:');
      const added = store.action(scope, {action: 'install', confirm: true, manifest}).modules[0];
      store.action(scope, {action: 'enable', confirm: true, module: added.id, rev: added.rev});
      console.log(JSON.stringify({ok: true, manifest}));
    } else if (op.action === 'locate') {
      console.log(JSON.stringify({session: scope}));
    } else if (op.session !== scope) {
      console.log(JSON.stringify({error: 'session-changed', status: 409}));
    } else {
      console.log(JSON.stringify(store.action(scope, op)));
    }
  } catch (error) {
    console.log(JSON.stringify({error: error.code || 'fixture-error', status: error.status || 500}));
  }
}
store?.close();
