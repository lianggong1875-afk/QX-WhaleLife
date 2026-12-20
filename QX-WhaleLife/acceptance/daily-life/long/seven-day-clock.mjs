// Test-only: use the existing simulated business clock, but leave process liveness
// and synchronous RPC deadlines on the same real clock as their Node timers.
import {syncBuiltinESMExports} from 'node:module';
import workerThreads from 'node:worker_threads';

const realNow=Date.now.bind(Date);
await import(process.env.QX_DAILY_CLOCK_MODULE);
const simulatedNow=Date.now.bind(Date);
const liveness=/(?:[\\/])core[\\/]plugin-(?:process|rpc)\.ts:\d/u;
Date.now=()=>{
  const caller=new Error().stack?.split('\n',3)[2]??'';
  return liveness.test(caller)?realNow():simulatedNow();
};
const NativeWorker=workerThreads.Worker, arg='--import='+import.meta.url;
class ClockWorker extends NativeWorker{
  constructor(filename,options={}){
    const inherited=options.execArgv??process.execArgv;
    super(filename,{...options,execArgv:inherited.includes(arg)?inherited:[...inherited,arg]});
  }
}
workerThreads.Worker=ClockWorker;
syncBuiltinESMExports();
