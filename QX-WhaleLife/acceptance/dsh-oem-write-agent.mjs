// Isolated official DSH AgentLoop: only native read and edit in the synthetic workspace.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {basename, isAbsolute, join} from 'node:path';
import {readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline';

const [archive, adapter, workspace] = process.argv.slice(2);
assert([archive, adapter, workspace].every(isAbsolute));
assert.equal(basename(workspace), '样例工程');
const deps = createRequire(join(archive, 'package.json'));
const load = id => import(pathToFileURL(deps.resolve('@deepseek-ai/'+id)).href);
const version = deps('@deepseek-ai/dsh-agent-loop/package.json').version;
const {Context} = await load('cordis');
const {LlmAdapter} = await load('dsh-llm');
const ctx = new Context();
const input = createInterface({input: process.stdin, crlfDelay: Infinity}), controls = input[Symbol.asyncIterator]();
const tell = (phase, more = {}) => process.stdout.write(JSON.stringify({phase, ...more})+'\n');
const oldLine = "export const mode = 'draft';", newLine = "export const mode = 'verified';";
const hash = text => createHash('sha256').update(text).digest('hex');
const emitTool = async function*(id, name, args) {
  const encoded = JSON.stringify(args);
  yield {type: 'block-start', index: 0, blockType: 'tool-call'};
  yield {type: 'tool-call-delta', index: 0, id, name, argumentsDelta: encoded};
  yield {type: 'block-end', index: 0, block: {type: 'tool-call', id, name, arguments: encoded}};
  yield {type: 'finish', reason: {kind: 'tool-calls'}};
};
const emitText = async function*(text) {
  yield {type: 'block-start', index: 0, blockType: 'text'};
  yield {type: 'text-delta', index: 0, text};
  yield {type: 'block-end', index: 0, block: {type: 'text', text}};
  yield {type: 'finish', reason: {kind: 'stop'}};
};
let stage = 'admission', handle, plugin, calls = 0, seen, inspectionFailure;
try {
  const first = JSON.parse((await controls.next()).value);
  const file = join(workspace, 'build.mjs');
  const original = await readFile(file, 'utf8');
  const nonce = /QX_EDIT_NOTE_[a-f0-9]{32}/u.exec(original)?.[0];
  assert.ok(nonce);
  assert.equal(original, '// '+nonce+'\n'+oldLine+'\n');
  const expected = original.replace(oldLine, newLine);
  async function mount(name, settings = {}) {
    const p = await load('dsh-'+name);
    await ctx.plugin(p.default ?? p, settings);
  }
  stage = 'modules';
  for (const module of ['session-data-persisted', 'session-projection', 'session-store', 'llm', 'agent', 'commands', 'tools', 'tool-registry-native', 'agent-loop'])
    await mount(module);
  await mount('system-prompt', {includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: 'Edit and verify one synthetic workspace file.'});
  await mount('sandbox-policy', {mode: 'workspace-write', workspaceRoot: workspace});
  await mount('fs-sandbox', {cwd: workspace});
  await mount('working-directory', {defaultDirectory: workspace});
  await mount('user-approval');
  ctx.provide('shell', {sandboxMode: 'workspace-write'}); // Permission metadata; no shell execution service.
  await mount('permission-presets', {presets: {'qx-proof-write': {sandbox: 'workspace-write', approval: 'ask'}}, defaultPreset: 'qx-proof-write'});
  await mount('tool-fs', {read: true, readImage: false, write: false, edit: true, applyPatch: false,
    readLimit: 20, readMaxLineLength: 1024, readMaxBytes: 65536, readStreamMinSize: 8192});
  class Fixed extends LlmAdapter{
    async *stream(request) {
      calls++;
      const messages = request.messages, wire = JSON.stringify(messages), tail = JSON.stringify(messages.at(-1));
      assert(!wire.includes(first.token));
      try {
        if (calls === 1) {
          assert(wire.includes('使用原厂 DSH 修改 build.mjs'));
          assert(!wire.includes(nonce));
          yield*emitTool('read-before', 'read', {file_path: 'build.mjs'});
        } else if (calls === 2) {
          assert(tail.includes(nonce) && tail.includes(oldLine) && !tail.includes(newLine));
          yield*emitTool('edit-once', 'edit', {file_path: 'build.mjs', old_string: oldLine, new_string: newLine});
        } else if (calls === 3) {
          assert(tail.includes('build.mjs') && /replace|edit/i.test(tail) && !/SANDBOX_DENIED|FS_NOT_FOUND|is_error":true|isError":true/u.test(tail));
          yield*emitTool('read-verify', 'read', {file_path: 'build.mjs'});
        } else if (calls === 4) {
          assert(tail.includes(nonce) && tail.includes(newLine) && !tail.includes(oldLine));
          seen = 'OEM_EDIT_VERIFIED_SHA256_'+hash(expected);
          yield*emitText(seen);
        } else if (calls === 5) {
          assert(tail.includes('仅用 DSH 检查不存在的 absent.txt'));
          yield*emitTool('read-missing', 'read', {file_path: 'absent.txt'});
        } else {
          assert.equal(calls, 6);
          assert(tail.includes('absent.txt') && /FS_NOT_FOUND|not found|does not exist|no such file/iu.test(tail));
          inspectionFailure = 'OEM_CHECK_FAILED_FILE_MISSING';
          yield*emitText(inspectionFailure);
        }
      } catch (error) {
        tell('model-check-fault', {round: calls, message: error.message.slice(0, 350)});
        throw error;
      }
    }
  }
  ctx.llm.registerAdapter(['qx-fixed'], new Fixed());
  const sessionId = 'qx-dsh-oem-write-proof';
  handle = await ctx.agents.create({sessionId, meta: {cwd: workspace}, agentOptions: {provider: 'qx-fixed', model: 'fixture'}});
  const {agent} = handle;
  const module = await import(pathToFileURL(adapter).href);
  async function bind(connection) {
    assert.match(connection.url, /^http:\/\/127\.0\.0\.1:\d{1,5}$/u);
    assert.match(connection.token, /^[a-f0-9]{64}$/u);
    process.env.QX_DSH_HANDOFF_SESSION = sessionId;
    process.env.QX_DSH_HANDOFF_URL = connection.url;
    process.env.QX_DSH_HANDOFF_TOKEN = connection.token;
    plugin = await ctx.plugin(module, {enabled: true});
    assert.equal(process.env.QX_DSH_HANDOFF_TOKEN, undefined);
  }
  const issue = async(line, session = agent) => (await ctx.commands.execute(session, '/qx-handoff '+line, [], AbortSignal.timeout(65000))).result;
  const receive = async() => {
    const accepted = await issue('receive');
    assert.equal(accepted.kind, 'success');
    const matched = accepted.text.match(/\/qx-handoff complete ([A-Za-z0-9_-]+) ([A-Za-z0-9_-]+) /u);
    assert.ok(matched, accepted.text);
    return {claimId: matched[1], id: matched[2]};
  };
  await bind(first);
  stage = 'unbound-session';
  const other = await ctx.agents.create({sessionId: 'qx-unbound-window', meta: {cwd: workspace}, agentOptions: {provider: 'qx-fixed', model: 'fixture'}});
  try {assert.equal((await issue('receive', other.agent)).kind, 'error');} finally {await other.dispose();}
  assert.equal(calls, 0);
  stage = 'receive-first';
  tell('ready', {version, node: process.versions.node, sessionId, wrongSessionRejected: true});
  const job = await receive();
  tell('claimed', {id: job.id});
  stage = 'execute';
  await agent.whenIdle();
  assert.equal(calls, 4); assert.ok(seen);
  const events = JSON.stringify(agent.session.snapshotEvents());
  assert(events.includes(seen) && !events.includes(first.token));
  assert.deepEqual(await readdir(workspace), ['build.mjs']);
  assert.equal(await readFile(file, 'utf8'), expected);
  tell('observed', {id: job.id, result: seen, agentModelRounds: calls, oemEdit: true, oemReadBack: true});
  stage = 'manual-receipt';
  assert.equal(JSON.parse((await controls.next()).value).action, 'verify-and-complete');
  assert.equal((await issue('complete '+job.claimId+' wrong-id succeeded '+seen)).kind, 'error');
  const completed = 'complete '+job.claimId+' '+job.id+' succeeded '+seen;
  assert.equal((await issue(completed)).kind, 'success');
  assert.equal((await issue(completed)).kind, 'success');
  assert.equal((await issue('complete '+job.claimId+' '+job.id+' failed conflict')).kind, 'error');
  tell('completed', {id: job.id, wrongIdRejected: true, identicalReplayAccepted: true, conflictingReplayRejected: true});
  stage = 'receive-late';
  assert.equal(JSON.parse((await controls.next()).value).action, 'receive-late');
  const late = await receive();
  await agent.whenIdle();
  assert.equal(calls, 6); assert.ok(inspectionFailure);
  assert.deepEqual(await readdir(workspace), ['build.mjs']); assert.equal(await readFile(file, 'utf8'), expected);
  tell('on-hold', {id: late.id, oemCheckFailedWithoutEdit: true});
  stage = 'late-receipt';
  const renewal = JSON.parse((await controls.next()).value);
  assert.equal(renewal.action, 'check-rejected-late');
  const command = 'complete '+late.claimId+' '+late.id+' failed '+inspectionFailure;
  assert.equal((await issue(command)).kind, 'error'); // former transport stopped.
  assert.notEqual(first.token, renewal.token);
  await plugin.dispose();
  await bind(renewal);
  assert.equal((await issue(command)).kind, 'error'); // even same DSH session on new grant.
  assert.equal(calls, 6);
  tell('finished', {id: late.id, oldConnectionRejected: true, renewedConnectionRejected: true, agentModelRounds: calls});
} catch (error) {
  tell('fault', {stage, type: error?.name ?? 'Error', message: String(error?.message ?? '').slice(0, 350)});
  process.exitCode = 1;
} finally {
  await plugin?.dispose(); await handle?.dispose(); input.close();
}
