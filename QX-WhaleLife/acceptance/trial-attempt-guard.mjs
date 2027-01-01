// Six attempted sends per isolated arm, including maintenance and retries.
// DRY fixtures only. The caller owns an already-bound synthetic loopback
// server. Never use a saved/production connection as the fixture listener.
import {closeSync, fsyncSync, lstatSync, openSync, realpathSync, writeSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';

export const ARM_POST_LIMIT = 6;
export const DRY_TOKEN = 'QX_STAGE2_FIXTURE_ONLY';
const MAX_REQUEST_BYTES = 32*1024;
const MAX_OUTPUT = 512; // Native diary needs at least 256.

function fail(code) {throw Error('qx-q12-'+code);}
export function createDryAttemptGuard({root, address, model, fetcher = globalThis.fetch} = {}) {
  if (typeof root !== 'string' || !isAbsolute(root) || !lstatSync(root).isDirectory() || realpathSync(root) !== root)
    fail('isolated-ledger-required');
  if (address?.address !== '127.0.0.1' || !Number.isSafeInteger(address.port) || address.port<1 || address.port>65535 ||
      typeof model !== 'string' || !/^deepseek[-/][a-z0-9.-]{1,64}$/u.test(model) || typeof fetcher !== 'function')
    fail('fixture-listener-required');
  const endpoint = 'http://127.0.0.1:'+address.port+'/v1/chat/completions';

  function debit() {
    for (let i = 1; i <= ARM_POST_LIMIT; i++) {
      let fd;
      try {
        // O_EXCL is the persisted admission. A reserved slot remains consumed
        // on timeout, failure, process exit, or even a failed receipt write.
        fd = openSync(join(root, 'attempt-'+i), 'wx', 0o600);
      } catch (error) {if (error?.code === 'EEXIST')continue; fail('ledger-unavailable');}
      try {writeSync(fd, 'reserved\n'); fsyncSync(fd);}
      catch {fail('ledger-unavailable');}
      finally {closeSync(fd);}
      return;
    }
    fail('attempt-limit');
  }

  return async (input, init = {}) => {
    // LLM supplies this external JSON transport for regular chat AND diary.
    // A user-provided Request, URL alias, redirect or dispatcher is not reused.
    if (String(input) !== endpoint || init.method !== 'POST' || init.dispatcher ||
       typeof init.body !== 'string' || Buffer.byteLength(init.body)>MAX_REQUEST_BYTES)
      fail('fixture-route-only');
    let body;
    try {body = JSON.parse(init.body);} catch {fail('invalid-body');}
    if (body?.model !== model || body.stream !== true || !Array.isArray(body.messages) ||
       Object.hasOwn(body, 'provider') || Object.hasOwn(body, 'models') ||
       (body.tools != null && (!Array.isArray(body.tools) || body.tools.length)))
      fail('fixture-body-not-approved');
    const caps = ['max_tokens', 'max_completion_tokens'].filter(k => Object.hasOwn(body, k));
    const limit = body[caps[0]];
    if (caps.length !== 1 || !Number.isInteger(limit) || limit<1 || limit>MAX_OUTPUT)
      fail('fixture-output-cap');
    if (new Headers(init.headers).get('Authorization') !== 'Bearer '+DRY_TOKEN)
      fail('fixture-credentials-only');
    init.signal?.throwIfAborted();
    debit();
    // Forward only the synthetic token by construction. Never read a profile,
    // return/print a real credential, copy input headers, or retry here.
    return fetcher(endpoint, {method: 'POST', redirect: 'error', credentials: 'omit',
      headers: {'content-type': 'application/json', 'authorization': 'Bearer '+DRY_TOKEN},
      body: init.body, signal: init.signal});
  };
}
