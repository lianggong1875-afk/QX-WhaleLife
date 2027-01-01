/** 本地能力包清单的规范化排序、SHA-256 封装与完整性校验；不读写磁盘也不执行插件代码，依赖 sdk.mjs。 */
import {createHash} from 'node:crypto';
import {validateManifest, shape, fail} from './sdk.mjs';
const sorted = value => {
  if (Array.isArray(value))return value.map(sorted);
  if (value && typeof value === 'object')return Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])]));
  return value;
};
const sha = manifest => createHash('sha256').update(JSON.stringify(sorted(manifest))).digest('hex');
export function buildPackage(data) {
  const manifest = validateManifest(data);
  return {format: 'qx-local-capability-v1', sha256: sha(manifest), manifest};
}
export function verifyPackage(envelope) {
  if (!shape(envelope, ['format', 'sha256', 'manifest']) || envelope.format !== 'qx-local-capability-v1' ||
    typeof envelope.sha256 !== 'string' || !/^[a-f\d]{64}$/u.test(envelope.sha256))fail('invalid-package');
  const manifest = validateManifest(envelope.manifest);
  if (sha(manifest) !== envelope.sha256)fail('package-digest-mismatch');
  return manifest;
}
