#!/usr/bin/env node
import {open, lstat} from "node:fs/promises";
import {constants} from "node:fs";
import {TextDecoder} from "node:util";
import {reviewContextAudit} from "./index.mjs";
const SIZE = 262144;
const decoder = new TextDecoder("utf-8", {fatal: true});
const sample = (status, value) => {if (!status)process.stdout.write(JSON.stringify(value, null, 2)+"\n"); return status;};
function usage() {
 process.stderr.write("Usage: node tools/context-audit/cli.mjs --input <request-audit.json> [--stage all|host-markers|trial-receipt] [--source-slot N] [--bucket NAME] [--export]\n");
 return 2;
}
function parse(args) {
 const opts = Object.create(null);
 const names = {"--input": "input", "--stage": "stage", "--source-slot": "sourceSlot", "--bucket": "bucket", "--export": "redacted"};
 for (let i = 0; i<args.length; i++) {
  const k = Object.hasOwn(names, args[i]) ? names[args[i]] : null;
  if (!k || Object.hasOwn(opts, k))return null;
  if (k === "redacted") {opts.redacted = true; continue;}
  const value = args[++i];
  if (!value || value.startsWith("--"))return null;
  opts[k] = value;
 }
 if (!opts.input || /^(?:\\\\|\/\/)/u.test(opts.input) || opts.input.includes("\0"))return null;
 if (opts.sourceSlot !== undefined) {
  if (!/^[1-9][0-9]{0,2}$/u.test(opts.sourceSlot))return null;
  opts.sourceSlot = Number(opts.sourceSlot);
 }
 return opts;
}
async function fromFile(path) {
 const info = await lstat(path);
 if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size<2 || info.size>SIZE)throw Error("invalid-file");
 const handle = await open(path, constants.O_RDONLY|(constants.O_NONBLOCK ?? 0)|(process.platform === "win32" ? 0 : constants.O_NOFOLLOW ?? 0));
 try {
  const actual = await handle.stat();
  if (!actual.isFile() || actual.nlink !== 1 || actual.ino !== info.ino || actual.dev !== info.dev || actual.size !== info.size)throw Error("invalid-file");
  const bytes = Buffer.alloc(SIZE+1);
  let total = 0;
  for (;;) {
   const {bytesRead} = await handle.read(bytes, total, bytes.length-total, null);
   if (!bytesRead)break;
   if ((total += bytesRead)>SIZE)throw Error("invalid-file");
  }
  if (total !== actual.size)throw Error("receipt-changed");
  const after = await handle.stat();
  if (after.size !== actual.size || after.mtimeMs !== actual.mtimeMs)throw Error("receipt-changed");
  return JSON.parse(decoder.decode(bytes.subarray(0, total)));
 } finally {await handle.close();}
}
const opts = parse(process.argv.slice(2));
if (!opts)process.exitCode = usage();
else {
 try {process.exitCode = sample(0, reviewContextAudit(await fromFile(opts.input), opts));}
 catch {process.stderr.write("Context audit receipt or filter rejected. No source data exported.\n"); process.exitCode = 1;}
}
