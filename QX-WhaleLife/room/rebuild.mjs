import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2), check = args.length === 3 && args[2] === '--check';
if (args.length !== 2 && !check || !args.slice(0, 2).every(isAbsolute))throw Error('Usage: node room/rebuild.mjs <absolute dsh-world git repository> <absolute esbuild 0.25.10 binary> [--check]');
const [upstream, build] = args;
const pin = '10ebf255394738bef485a566316c5a200e0de329';
const path = 'packages/dsh-world-room';
const show = name => execFileSync('git', ['-C', upstream, 'show', pin+':'+path+'/'+name], {maxBuffer: 8*1024*1024});
const codeFiles = ['kit', 'land', 'outdoor', 'places', 'props', 'room', 'routine', 'stage', 'state', 'world'];
const vendorFiles = ['build/three.core.js', 'build/three.module.js', 'examples/jsm/controls/OrbitControls.js', 'examples/jsm/utils/BufferGeometryUtils.js'];
if (execFileSync(build, ['--version'], {encoding: 'utf8'}).trim() !== '0.25.10')throw Error('Expected esbuild 0.25.10');
const stash = mkdtempSync(join(tmpdir(), 'qx-room-build-'));
try {
  for (const name of codeFiles)if (!readFileSync(join(root, 'src', 'upstream', name+'.js')).equals(show('js/'+name+'.js')))throw Error('Modified upstream room source: '+name);
  if (!readFileSync(join(root, 'LICENSE-WORLD-ROOM.txt')).equals(show('LICENSE')) || !readFileSync(join(root, 'LICENSE-THREE.txt')).equals(show('vendor/three/LICENSE')))throw Error('MIT license differs from the pinned source');
  for (const name of vendorFiles) {
    const target = join(stash, name);
    mkdirSync(dirname(target), {recursive: true}); writeFileSync(target, show('vendor/three/'+name));
  }
  const compiled = execFileSync(build, ['src/room.mjs', '--alias:three='+join(stash, 'build', 'three.module.js'),
    '--alias:three/addons='+join(stash, 'examples', 'jsm'), '--bundle', '--minify', '--format=esm', '--target=chrome120',
    '--legal-comments=inline', '--banner:js=/*! World Room Copyright (c) 2026 ckz (MIT); three.js contributors (MIT). See LICENSE-WORLD-ROOM.txt and LICENSE-THREE.txt. */'],
  {cwd: root, maxBuffer: 8*1024*1024});
  const out = join(root, 'room.bundle.js');
  if (check) {
    if (!readFileSync(out).equals(compiled))throw Error('Bundled room is not reproducible from the pinned inputs');
  } else {writeFileSync(out, compiled);}
  console.log(JSON.stringify({pin, bundleBytes: compiled.length, sha256: createHash('sha256').update(compiled).digest('hex'), verified: check}));
} finally {rmSync(stash, {recursive: true, force: true});}
