import {readFile} from "node:fs/promises";
import {createHomeLedger} from "./ledger.mjs";
import {createHomeApi} from "./native-api.mjs";

export function mountHome(ctx,{file,resolveOwnerSession}={}){
  if(typeof resolveOwnerSession!=="function")throw Error("trusted owner-session resolver required");
  const ledger=createHomeLedger({file});
  ctx.effect(()=>()=>ledger.close());
  const base="/plugins/qx-life/home-v10/";
  ctx.web.api(base+"state",createHomeApi({ledger,resolveOwnerSession}));
  for(const [part,type] of [["home.html","text/html"],["home.js","text/javascript"],["home.css","text/css"]]){
    ctx.web.page(base+part,async (req,res)=>{
      const grant=await resolveOwnerSession(req);
      if(grant?.ownerVerified!==true||grant.kind!=="private"){res.writeHead(403,{"Cache-Control":"no-store"});res.end("Forbidden");return;}
      const content=await readFile(new URL(part,import.meta.url));
      res.writeHead(200,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff",
        "Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"});
      res.end(content);
    });
  }
  return ledger;
}
