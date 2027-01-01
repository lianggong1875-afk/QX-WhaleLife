import {mountHome} from "./mount.mjs";
import {createServer} from "node:http";
const routes = new Map(), end = [];
let session = "only-test-lane";
mountHome({effect(fn) {end.push(fn());}, web: {
  page(path, handler) {routes.set("GET "+path, handler);},
  api(path, handler) {routes.set("POST "+path, handler);}
}}, {file: ":memory:", resolveOwnerSession: req => req.headers.host === host
     ? {kind: "private", ownerVerified: true, ownerId: "fixture", sessionId: session} : null});
const server = createServer((req, res) => {
  if (req.method === "POST" && req.url === "/fixture-switch") {
    session = "other-test-lane"; res.writeHead(204); res.end(); return;
  }
  const handler = routes.get(req.method+" "+req.url);
  if (handler)void handler(req, res, {signal: new AbortController().signal});
  else {res.writeHead(404); res.end();}
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const host = "127.0.0.1:"+server.address().port;
console.log("http://"+host);
process.stdin.on("end", () => server.close(() => end.forEach(fn => fn())));
process.stdin.resume();
