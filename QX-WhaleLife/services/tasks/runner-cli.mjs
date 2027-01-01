/** 工程任务交接（claim/complete）的操作员命令行入口，从 stdin 限长读取 JSON 并复用 dsh-adapter/runner-client.mjs 发送。 */
// Explicit operator invocation. Shares one transport with the DSH human command.
import {callRunner, validRunner} from "../dsh-adapter/runner-client.mjs";
const action = process.argv[2];
const endpoint = process.env.QX_RUNNER_URL ?? "", token = process.env.QX_RUNNER_TOKEN ?? "";
async function run() {
  if (process.argv.length !== 3 || !["claim", "complete"].includes(action) || !validRunner(endpoint, token))
    return {ok: false, code: "usage-or-config"};
  const chunks = []; let size = 0;
  for await(const chunk of process.stdin) {
    if ((size += chunk.length)>8192)return {ok: false, code: "request-size"};
    chunks.push(chunk);
  }
  let request;
  try {request = JSON.parse(Buffer.concat(chunks).toString("utf8"));} catch {return {ok: false, code: "invalid-json"};}
  return callRunner({endpoint, token, action, request});
}
const result = await run().catch(() => ({ok: false, code: "runner-network-or-timeout"}));
process.stdout.write(JSON.stringify(result)+"\n");
if (!result.ok)process.exitCode = result.status ? 1 : 2;
