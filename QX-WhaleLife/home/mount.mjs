/** 挂载旧版小屋清单页面与受限状态接口，并按需懒打开 qx-home-v10.sqlite；底层账本委托 ./ledger.mjs。 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHomeLedger, HomeError } from "./ledger.mjs";
import { createHomeApi } from "./native-api.mjs";

const BASE = "/plugins/qx-life/home-v10/";
const TOKEN_RE = /^[\w:-]{1,96}$/;

function validateReadArgs(scope, { offset = 0, limit = 30 } = {}) {
  const validScope = scope
    && scope.kind === "private"
    && typeof scope.ownerId === "string"
    && TOKEN_RE.test(scope.ownerId)
    && typeof scope.sessionId === "string"
    && TOKEN_RE.test(scope.sessionId);
  if (!validScope) {
    throw new HomeError("forbidden");
  }
  const validRange = Number.isSafeInteger(limit)
    && limit >= 1
    && limit <= 50
    && Number.isSafeInteger(offset)
    && offset >= 0
    && offset <= 250;
  if (!validRange) {
    throw new HomeError("bad-input");
  }
}

export function mountHome(ctx, { file, resolveOwnerSession } = {}) {
  if (typeof resolveOwnerSession !== "function") {
    throw Error("trusted owner-session resolver required");
  }
  if (typeof file !== "string" || !file.length) {
    throw new HomeError("bad-input");
  }

  let activeLedger = null;

  function openIfNeeded(create) {
    if (activeLedger) return activeLedger;
    if (!create && file !== ":memory:" && !existsSync(file)) return null;
    activeLedger = createHomeLedger({ file });
    return activeLedger;
  }

  const ledger = Object.freeze({
    get(scope, options = {}) {
      const store = openIfNeeded(false);
      if (!store) {
        validateReadArgs(scope, options);
        return { paused: false, version: 0, nextOffset: null, items: [] };
      }
      return store.get(scope, options);
    },
    write(scope, op) {
      return openIfNeeded(true).write(scope, op);
    },
    close() {
      activeLedger?.close();
      activeLedger = null;
    },
  });

  ctx.effect(() => () => ledger.close());
  ctx.web.api(BASE + "state", createHomeApi({ ledger, resolveOwnerSession }));

  for (const [part, type] of [["home.html", "text/html"], ["home.js", "text/javascript"], ["home.css", "text/css"]]) {
    ctx.web.page(BASE + part, async (req, res) => {
      const grant = await resolveOwnerSession(req);
      if (grant?.ownerVerified !== true || grant.kind !== "private") {
        res.writeHead(403, { "Cache-Control": "no-store" });
        res.end("Forbidden");
        return;
      }
      const content = await readFile(new URL(part, import.meta.url));
      res.writeHead(200, {
        "Content-Type": type + "; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
      });
      res.end(content);
    });
  }

  return ledger;
}
