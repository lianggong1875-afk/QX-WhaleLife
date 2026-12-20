// Acceptance-only wall clock. Preload into an isolated host with NODE_OPTIONS;
// production modules never import this file, and formal message validation stays intact.
// Only Date reads are simulated. Monotonic clocks, timers and network timeouts stay real.
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import workerThreads from 'node:worker_threads';
const { threadId, isMainThread, Worker: HostWorker } = workerThreads;

const raw = process.env.QX_SIM_NOW;
if (raw) {
  const initial = Date.parse(raw);
  if (!Number.isFinite(initial)) throw new Error('Invalid QX_SIM_NOW');
  const control = process.env.QX_SIM_CLOCK || '';
  const NativeDate = Date;
  const NativeNow=NativeDate.now;
  // Between explicit steps the simulated clock advances one-for-one with real
  // elapsed time. This preserves ordering of messages created close together
  // while still moving the date and supporting a rollback step.
  let offset=initial-NativeNow();
  function now() {
    if (!control) return NativeNow()+offset;
    try {
      const value = JSON.parse(readFileSync(control, 'utf8'));
      const base = typeof value.ms === 'number' ? value.ms : Date.parse(value.now);
      const realBase = typeof value.realAt === 'number' ? value.realAt : NativeNow();
      if (Number.isFinite(base)&&Number.isFinite(realBase)) offset=base-realBase;
    } catch {
      // A transient sharing error keeps the last complete offset.
    }
    return NativeNow()+offset;
  }
  class TrialDate extends NativeDate {
    constructor(...args) {
      if (args.length === 0) super(now());
      else super(...args);
    }
    static now() { return now(); }
  }
  globalThis.Date = TrialDate;

  // The pinned host forks its relay with execArgv: []. NODE_OPTIONS still starts
  // the relay, but its ESM Worker does not inherit NODE_OPTIONS. Keep the same
  // acceptance preload on every Worker in this isolated process tree.
  const self = import.meta.url;
  const arg = `--import=${self}`;
  // The pinned core creates its in-process plugin worker with default options.
  // Make preload explicit for every Worker constructed in this test partition;
  // syncBuiltinESMExports updates core's named ESM import as well as require().
  class AcceptanceWorker extends HostWorker {
    constructor(filename, options = {}) {
      const inherited = options.execArgv ?? process.execArgv;
      super(filename, { ...options, execArgv: inherited.includes(arg) ? inherited : [...inherited, arg] });
    }
  }
  workerThreads.Worker = AcceptanceWorker;
  syncBuiltinESMExports();
  const trace = process.env.QX_SIM_TRACE;
  if (trace) {
    try {
      const measured=now(),realNow=NativeNow();
      appendFileSync(trace, JSON.stringify({ pid: process.pid, threadId, isMainThread,
        simulatedAt: new NativeDate(measured).toISOString(), realAt: new NativeDate(realNow).toISOString(),
        timezoneOffsetMinutes: new NativeDate(measured).getTimezoneOffset() }) + '\n');
    } catch { /* diagnostics must not alter the isolated app */ }
  }
}

// Test harness control plane, deliberately outside the patched branch. The
// harness itself must keep the real wall clock while it moves the host's time.
export function setTrialClock(file, when) {
  const ms = typeof when === 'string' ? Date.parse(when) : when;
  if (!Number.isFinite(ms) || !file) throw new Error('Invalid trial clock control');
  const temporary = `${file}.${process.pid}.tmp`;
  const realAt = Date.now();
  writeFileSync(temporary, JSON.stringify({ now: new Date(ms).toISOString(), ms, realAt }), 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(temporary, file);
      return ms;
    } catch (error) {
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
    }
  }
}
