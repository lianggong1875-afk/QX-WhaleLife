/** 本地资产目录导入 CLI（preview/list/show/confirm/report/cancel）；不启动 WhaleLife 宿主，依赖 sqlite-snapshot.mjs 与 vault.mjs。 */
// Node 24 CLI for a local, owner-selected directory. It does not start WhaleLife.
import {resolve, join, isAbsolute} from 'node:path';
import {existsSync, readdirSync, lstatSync, readFileSync} from 'node:fs';
import {assertSeparate, localDirectory} from './sqlite-snapshot.mjs';
import {openAssetVault, rescanHint} from './vault.mjs';
import {okHash, IntakeError, reject} from './asset-format.mjs';

const help = [
  '用法：node assets/import-cli.mjs <操作> --target <隔离目录或已初始化的 QX 数据根>',
  '  preview --source <旧世界目录> [--resume <批次>]  仅暂存预览；原始目录不作改写',
  '  list                                            查看批次与断点',
  '  show --batch <批次>                             重新查看已封存预览',
  '  confirm --batch <批次> --digest <摘要> (--all | --ids <逗号分隔的条目 ID>)',
  '  report --batch <批次>                           查看历史回执及撤回状态',
  '  cancel --batch <批次>                           丢弃未确认的暂存',
  '  retract --batch <批次> --yes                    撤回所选批次的变更',
  '  audit                                           核验当前全部可见对象',
  '  cleanup --yes                                   回收过期暂存和数据库空闲页',
  '只选择有权使用的素材；确认不授权上传、生成或训练。SQLite 导出只包含受支持的逻辑表。'
].join('\n');
const args = {
  preview: ['source', 'resume'], list: [], show: ['batch'], confirm: ['batch', 'digest', 'ids', 'all'],
  report: ['batch'], cancel: ['batch'], retract: ['batch', 'yes'], audit: [], cleanup: ['yes']
};
function run([cmd, ...argv]) {
  if (!Object.hasOwn(args, cmd))reject('bad-command');
  const p = {};
  while (argv.length) {
    const option = argv.shift(), k = option.slice(2);
    if (!option.startsWith('--') || !['target', ...args[cmd]].includes(k) || Object.hasOwn(p, k))reject('invalid-option');
    if (k === 'all' || k === 'yes')p[k] = true;
    else if (!argv[0] || argv[0].startsWith('--'))reject('missing-value');
    else p[k] = argv.shift();
  }
  if (!p.target || cmd === 'preview' && !p.source || args[cmd].includes('batch') && !okHash(p.batch) ||
     args[cmd].includes('yes') && !p.yes || p.resume && !okHash(p.resume) ||
     cmd === 'confirm' && (!okHash(p.digest) || !!p.ids === !!p.all))reject('invalid-arguments');
  if (!isAbsolute(p.target) || p.source && !isAbsolute(p.source))reject('absolute-path-required');
  const target = resolve(p.target), source = p.source && localDirectory(p.source);
  if (source)assertSeparate(source, target);
  const names = existsSync(target) ? readdirSync(localDirectory(target)) : [];
  // 存在运行时锁文件时拒绝离线导入，避免与正在运行的宿主并发写库。
  if (names.includes('native-runtime.lock'))reject('stop-target-before-cli');
  if (names.includes('native-runtime.format')) {
    const marker = join(target, 'native-runtime.format'), st = lstatSync(marker);
    if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1 || st.size>128 ||
       readFileSync(marker, 'utf8').trim() !== 'QX_WHALELIFE_NATIVE_HOST_V1')reject('wrong-target');
  } else if (names.length && !names.includes('qx-assets.sqlite'))reject('unknown-target');
  if ((cmd !== 'preview' || p.resume) && !names.includes('qx-assets.sqlite'))reject('missing-store');
  const vault = openAssetVault(target);
  try {
    switch (cmd) {
      case 'preview':
        return vault.previewDirectory(source, {resume: p.resume, onBegin: batchId => console.error(JSON.stringify({batchId, event: 'staging'}))});
      case 'list':return vault.batches();
      case 'show':return vault.seal(p.batch, {readOnly: true});
      case 'confirm':return vault.confirm(p.batch, p.digest, p.ids?.split(','));
      case 'report':return vault.report(p.batch);
      case 'cancel':return vault.cancel(p.batch);
      case 'retract':return vault.retract(p.batch);
      case 'audit':return vault.audit();
      case 'cleanup':vault.cleanup(); return {cleanup: true};
    }
  } finally {vault.close();}
}
const argv = process.argv.slice(2);
if (!argv.length || argv[0] === '--help')console.log(help);
else {
  try {console.log(JSON.stringify(run(argv), null, 2));}
  catch (e) {
    const code = e instanceof IntakeError ? e.code : 'local-read-or-storage-failed';
    const hint = ['source-conflict', 'source-changed'].includes(code) ? rescanHint :
      '核对本机目录、权限、可用空间、批次和确认参数；使用 --help 查看用法。';
    console.error(JSON.stringify({error: code, hint}));
    process.exitCode = 1;
  }
}
