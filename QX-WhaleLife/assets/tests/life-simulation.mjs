/**
 * Synthetic private-life soak, driven by a virtual +08:00 clock.
 * Run from the package root: node assets/tests/life-simulation.mjs
 * Reports observable database changes and logical wakes, not token estimates.
 */
import {strict as assert} from 'node:assert';
import {mkdtempSync, realpathSync, rmSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {openAssetVault} from '../vault.mjs';
import {openNotebook} from '../notebook.mjs';
import {openRhythm} from '../rhythm.mjs';
const START = Date.parse('2026-01-01T00:00:00+08:00'), MINUTE = 60000, DAY = 1440*MINUTE;
const active = new Set(['planned', 'due', 'paused', 'active']);
const cap = bytes => assert.ok(bytes<1024, 'wake context exceeded 1 KiB');

export function simulateLife({cadence = 1} = {}) {
  if (!Number.isInteger(cadence) || cadence<1 || 30%cadence !== 0)throw Error('cadence must divide 30 minutes');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'qx-asset-year-'));
  let now = START;
  const vault = openAssetVault(root, 'native-desktop-owner', {now: () => now});
  const {db} = vault;
  const book = openNotebook({vault, now: () => now}), r = openRhythm({db, now: () => now});
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const report = {clock: 'Asia/Shanghai', synthetic: true, cadenceMinutes: cadence, checkpoints: []};
  const write = op => r.write({...op, rev: r.view().rev});
  const counter = {ticks: 0, primary: 0, followUp: 0, expired: 0, completed: 0, crossDay: 0, interestChanges: 0, quiet: 0, peakContextBytes: 0};
  const byDay = new Map(), from = new Set();
  let idleStart, initialBytes, completedRecords = 0;
  try {
    const disk = () => readdirSync(root).map(name => statSync(join(root, name)).size).reduce((a, b) => a+b, 0);
    initialBytes = disk();
    write({action: 'configure', enabled: true, dailyAt: '09:00'});
    write({action: 'cue', note: '窗边那一株番茄已经移到向阳的一侧。'});
    const canary = 'PRIVATE_NOTE_4791';
    book.write({action: 'create', kind: 'letter', title: '只保存在信匣', body: canary});
    for (let day = 1; day <= 365; day++) {
      now = START+(day-1)*DAY;
      const idle = day >= 91 && day <= 150;
      if (day === 91) {
        const {activity, interests} = r.view();
        if (active.has(activity?.status))write({action: 'cancel'});
        for (const i of interests)write({action: 'retire', title: i.title});
        idleStart = changes();
      }
      if (!idle) {
        if ((day-1)%15 === 0) {
          const labels = ['记录果实颜色', '制作花园手帐', '整理旧画', '学做小菜', '临窗听雨', '记录云形'];
          const title = labels[Math.floor((day-1)/15)%labels.length];
          write({action: 'interest', title}); counter.interestChanges++;
          if (r.view().interests.length>3)write({action: 'retire', title: r.view().interests.at(-1).title});
        }
        if (day%7 === 0)book.write({action: 'create', kind: 'thought', title: '第 '+day+' 天的随想', body: '仅为合成的未定意向。'});
        if (day%10 === 0)book.write({action: 'create', kind: 'diary', title: '第 '+day+' 天', body: '模拟记录，并非实际发生的个人经历。'});
      }
      for (let minute = 0; minute<1440; minute += cadence) {
        now = START+(day-1)*DAY+minute*MINUTE;
        const available = minute >= 420 && minute<1380;
        const result = r.tick({available});
        counter.ticks++;
        if (!available)counter.quiet++;
        if (result.changed) {
          assert.ok(available && !idle);
          assert.doesNotMatch(JSON.stringify(result), /PRIVATE_NOTE_4791/u);
          if (result.context) {
            const size = Buffer.byteLength(JSON.stringify(result.context)); cap(size);
            counter.peakContextBytes = Math.max(counter.peakContextBytes, size);
          }
          if (result.status === 'primary') {
            counter.primary++;
            assert.equal(byDay.has(day), false, 'a single primary per day');
            byDay.set(day, 1);
            from.add(result.receipt.title);
          } else if (result.status === 'follow-up')counter.followUp++;
          else if (result.status === 'expired')counter.expired++;
          else assert.fail('unexpected tick');
        }
        if (idle)continue;
        if (minute === 660) {
          const a = r.view().activity;
          if (a?.status === 'due' && (a.startedAt != null || day%4 !== 2)) {
            write({action: a.startedAt != null ? 'continue' : 'start'});
          }
        }
        if (minute === 1140) {
          const a = r.view().activity;
          if (a?.status === 'active') {
            const continued = now-a.startedAt >= DAY;
            if (continued || day%6 !== 1) {
              write({action: 'finish', note: '合成测试：本次活动由模拟主人确认。'});
              counter.completed++; if (continued)counter.crossDay++;
            } else if (day%12 === 7) {
              write({action: 'pause', note: '合成测试：下次从页尾继续。', at: now+15*3600000});
            }
            // Other long activities remain active, including across midnight.
          }
        }
      }
      if (day === 150) {
        report.idle = {days: 60, fromDay: 91, throughDay: 150, sqlChanges: changes()-idleStart};
        assert.equal(report.idle.sqlChanges, 0);
      }
      if ([30, 90, 365].includes(day)) {
        const {n, finished, unproven} = db.prepare(`SELECT count(*) n,
          count(*) FILTER(WHERE event='finish') finished,
          count(*) FILTER(WHERE event='finish' AND evidence!='owner-reported') unproven FROM qx_rhythm_receipt`).get();
        assert.equal(finished, counter.completed); assert.equal(unproven, 0); completedRecords = finished;
        const view = r.view();
        assert.doesNotMatch(JSON.stringify(view), /PRIVATE_NOTE_4791/u);
        assert.equal(book.view({kind: 'letter'}).items[0].body, canary);
        const bytes = disk();
        report.checkpoints.push({days: day, ...counter, receiptCount: n, distinctPrimaryTitles: from.size,
          availableInterests: view.interests.length, thoughts: book.view({kind: 'thought'}).total,
          diaries: book.view({kind: 'diary'}).total, directoryBytes: bytes, growthBytes: bytes-initialBytes});
      }
    }
    const last = report.checkpoints.at(-1);
    assert.ok(last.primary>0 && last.primary <= 305 && last.expired>0 && last.crossDay>0);
    assert.ok(last.distinctPrimaryTitles >= 3 && completedRecords>0);
    assert.ok(last.directoryBytes<2*1024*1024);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    return report;
  } finally {
    r.close(); book.close(); vault.close(); rmSync(root, {recursive: true, force: true});
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)console.log(JSON.stringify(simulateLife(), null, 2));
