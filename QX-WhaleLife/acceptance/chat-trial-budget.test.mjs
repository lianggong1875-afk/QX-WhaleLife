import assert from 'node:assert/strict';
import {createServer, request} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import test from 'node:test';
import {openChatAttemptLedger} from './chat-trial-budget.mjs';

test('a spent generation slot cannot be retried, refunded or transferred to another arm', async() => {
 const tmp = await realpath(tmpdir()), root = await mkdtemp(join(tmp, 'qx-chat-slots-test-'));
 const received = [];
 const server = createServer(async(req, res) => {
  const data = []; for await(const chunk of req)data.push(chunk);
  received.push(JSON.parse(Buffer.concat(data)));
  const count = received.length;
  if (count === 1)return res.writeHead(503).end();
  if (count === 2)return res.writeHead(307, {Location: '/must-not-follow'}).end();
  if (count === 3) {res.writeHead(200); res.write('data: partial'); res.destroy(); return;}
  res.writeHead(200).end('data: [DONE]\n\n');
 });
 try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const attempt = async(arm, requestId, turn, continuation = false) => {
   const ledger = openChatAttemptLedger(root); // re-opening cannot reset or borrow a slot
   const slot = ledger.reserve({arm, requestId, turn, continuation});
   return new Promise((ok, fail) => {
    const r = request('http://127.0.0.1:'+server.address().port+'/v1/chat/completions',
     {method: 'POST', agent: false, signal: AbortSignal.timeout(5000)}, res => {res.resume(); res.once('end', () => ok(res.statusCode)); res.once('error', fail);});
    r.once('error', fail); r.end(JSON.stringify(slot));
   });
  };
  assert.equal(await attempt('A', 'submit-a1', 1), 503);
  await assert.rejects(attempt('A', 'submit-a1', 1), /already-reserved/);
  await assert.rejects(attempt('A', 'native-retry-a1', 1), /slot-already-spent/);
  assert.equal(await attempt('A', 'continue-a1', 1, true), 307);
  await assert.rejects(attempt('A', 'submit-a2', 2));
  await assert.rejects(attempt('A', 'continue-a2', 2, true), /slot-already-spent/);
  assert.deepEqual(await Promise.all(['submit-b1', 'submit-b2', 'continue-b2'].map((id, i) => attempt('B', id, i === 0 ? 1 : 2, i === 2))), [200, 200, 200]);
  await assert.rejects(attempt('B', 'unexpected-b', 2), /slot-already-spent/);
  assert.deepEqual(received.map(r => r.arm), ['A', 'A', 'A', 'B', 'B', 'B']);
  assert.deepEqual(openChatAttemptLedger(root).status(), {reserved: {A: 3, B: 3}, total: 6, max: 6});
 } finally {
  server.closeAllConnections(); await new Promise(ok => server.close(ok));
  const exact = await realpath(root); assert.equal(dirname(exact), tmp); assert.match(basename(exact), /^qx-chat-slots-test-/u);
  await rm(exact, {recursive: true, force: true, maxRetries: 8, retryDelay: 120});
 }
});
