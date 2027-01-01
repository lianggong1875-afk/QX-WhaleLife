// Isolated test process. No actual task execution, shell, or filesystem path is accepted.
const url = process.argv[2], token = process.env.QX_FIXTURE_RUNNER_TOKEN;
if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(url) || !token)process.exit(2);
const post = async(endpoint, body) => {
 const r = await fetch(url+endpoint, {method: "POST", redirect: "error", signal: AbortSignal.timeout(3000),
  headers: {"content-type": "application/json", authorization: "Bearer "+token}, body: JSON.stringify(body)});
 if (!r.ok)throw Error("fixture-runner-rejected");
 return (await r.json()).value;
};
const claim = {worker: "fixture-process", claimId: "opaque-attempt-one"};
const claimed = await post("/qx/v1/claim", claim);
if (!claimed || claimed.isReplay || claimed.task.status !== "claimed")process.exit(3);
const completion = {id: claimed.task.id, ...claim, status: "succeeded", summary: "Synthetic isolated result", archiveRef: "fixture-archive"};
const result = await post("/qx/v1/complete", completion);
const duplicate = await post("/qx/v1/complete", completion);
if (JSON.stringify(duplicate) !== JSON.stringify(result))process.exit(4);
console.log(JSON.stringify({id: result.id, provenance: result.provenance, status: result.status}));
