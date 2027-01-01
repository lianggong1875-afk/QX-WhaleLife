#!/usr/bin/env node
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {auditPairs} from './audit.mjs';
import {fixtures} from './fixtures.mjs';
import {summarizeHostReceipt} from './host-receipt.mjs';

const args = process.argv.slice(2);
const host = args.length === 2 && args[0] === '--native-audit';
const check = args.length === 1 && args[0] === '--check';
if (args.length && !host && !check) {
  process.stderr.write('Usage: node tools/language-audit/cli.mjs [--check | --native-audit <request-audit.json>]\n');
  process.exitCode = 2;
} else {
  try {
    let report;
    if (host) {
      // Explicitly supplied exported audit receipt. No discovery on the real system.
      const max = 65536;
      const handle = await open(args[1], constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0)|(constants.O_NONBLOCK ?? 0));
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size<2 || info.size>max)throw Error('invalid-host-receipt-file');
        const buf = Buffer.alloc(max+1);
        let bytes = 0;
        for (;;) {
          const {bytesRead} = await handle.read(buf, bytes, buf.length-bytes, null);
          if (!bytesRead)break;
          bytes += bytesRead;
          if (bytes>max)throw Error('invalid-host-receipt-file');
        }
        report = summarizeHostReceipt(JSON.parse(buf.subarray(0, bytes).toString('utf8')));
      } finally {await handle.close();}
    } else report = await auditPairs(fixtures);
    process.stdout.write(JSON.stringify(report, null, 2)+'\n');
    if (check && (!report.candidateIsolationPassed || report.A.context.blockedCanariesInRequest<1 ||
      report.A.context.blockedCanariesInReply<1))process.exitCode = 1;
  } catch {
    // Never print file names, supplied data or parser exception excerpts.
    process.stderr.write('Language audit input or fixture failed validation.\n'); process.exitCode = 1;
  }
}
