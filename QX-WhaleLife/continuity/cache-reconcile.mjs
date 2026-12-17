// Local reconciliation of one COMPLETE measured study with an explicitly
// owner-matched receipt. Never query an account or apportion a total as estimates.
import {lstatSync,readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {COUNT} from '../verify-v11/transport.mjs';

const requireMatch = match => { if (!match) throw Error('billing-scope-or-totals-unmatched'); };
const nonnegative = x => Number.isSafeInteger(x) && x >= 0;
const cost = s => {
  requireMatch(typeof s==='string' && /^(0|[1-9][0-9]{0,8})(\.[0-9]{1,12})?$/u.test(s));
  const [whole,part=''] = s.split('.');
  return BigInt(whole+part.padEnd(12,'0'));
};

export function reconcile(report, receipt) {
  const n=Object.hasOwn(COUNT,report?.suite)?COUNT[report.suite]:0;
  requireMatch(report?.schema==='qx.study.v1' && report.basis==='live-sse-synthetic-input' && n>0 &&
    Array.isArray(report.rows) && report.rows.length===n && report.planned_attempts===n && report.attempts===n);
  const fields=['schema','matched_exclusive_run','currency','first_sent_at','last_sent_at','requests',
    'prompt_tokens','completion_tokens','input','output','total'];
  requireMatch(receipt?.schema==='qx.study-receipt.v1' && receipt.matched_exclusive_run===true &&
    Object.keys(receipt).length===fields.length && fields.every(k=>Object.hasOwn(receipt,k)) &&
    ['CNY','USD'].includes(receipt.currency) && receipt.requests===n &&
    receipt.first_sent_at===report.rows[0].sent_at && receipt.last_sent_at===report.rows.at(-1).sent_at);
  let input=0,output=0,previous=-1;
  const unique=new Set();
  for(const row of report.rows){
    const ms=Date.parse(row.sent_at), id=JSON.stringify([row.arm,row.round,row.step]);
    requireMatch(Number.isFinite(ms) && ms>=previous && !unique.has(id) &&
      row.timing_basis==='provider-sse-local-clock' && nonnegative(row.metrics?.prompt_tokens) &&
      nonnegative(row.metrics?.completion_tokens) && row.metrics.prompt_tokens>0 && row.metrics.completion_tokens>0);
    input+=row.metrics.prompt_tokens;output+=row.metrics.completion_tokens;previous=ms;unique.add(id);
  }
  requireMatch(nonnegative(input)&&nonnegative(output)&&input===receipt.prompt_tokens&&output===receipt.completion_tokens);
  const total=cost(receipt.total);
  if(receipt.input!==null||receipt.output!==null)requireMatch(cost(receipt.input)+cost(receipt.output)===total);
  return {basis:'owner-matched-receipt',provider_authenticated:false,scope:'entire-study-including-warmup',
    requests:n,prompt_tokens:input,completion_tokens:output,currency:receipt.currency,
    input:receipt.input,output:receipt.output,total:receipt.total};
}

function read(file) {
  const s=lstatSync(file);
  requireMatch(s.isFile()&&!s.isSymbolicLink()&&s.size<=1048576);
  return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/u,''));
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    requireMatch(process.argv.length===4);
    console.log(JSON.stringify(reconcile(read(process.argv[2]),read(process.argv[3]))));
  } catch {console.error('billing-scope-or-totals-unmatched');process.exitCode=2;}
}
