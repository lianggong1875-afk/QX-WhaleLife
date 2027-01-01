/** Data-only capability protocol v1. This object is never imported as executable source. */
const HOST = 'whalelife-1e68207';
const API = 1;
export const MAX_PACKAGE = 32_768;
const plain = v => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
export const shape = (v, keys) => plain(v) && Object.keys(v).sort().join(',') === [...keys].sort().join(',');
export const id = v => typeof v === 'string' && /^[a-z][a-z0-9-]{1,39}$/u.test(v) && !['constructor', 'prototype'].includes(v);
export const capId = v => typeof v === 'string' && /^[a-z][a-z0-9-]{1,24}(\.[a-z][a-z0-9-]{1,24}){1,3}$/u.test(v);
const str = (v, n) => typeof v === 'string' && v.trim().length>0 && v.length <= n && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(v);
const version = v => typeof v === 'string' && /^([0-9]{1,5})\.([0-9]{1,5})\.([0-9]{1,5})$/u.test(v);
export const compareVersion = (a, b) => {const x = a.split('.').map(Number), y = b.split('.').map(Number); return x.findIndex((n, i) => n !== y[i])<0 ? 0 : x.map((n, i) => n-y[i]).find(n => n !== 0);};
export const toPath = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,96}$/u.test(v);
export class RegistryError extends Error{
  constructor(code, status) {super(code); this.code = code; this.status = status;}
}
export const fail = (code, status = 400) => {throw new RegistryError(code, status);};
const operators = Object.freeze({
  'text-count': {inputSchema: {text: {type: 'string', minLength: 1, maxLength: 2000}}, run: ({text}) => ({codepoints: [...text].length, nonemptyLines: text.split(/\r?\n/u).filter(x => x.trim()).length})},
  'text-literal-find': {inputSchema: {query: {type: 'string', minLength: 1, maxLength: 80}}, run: ({query}, cfg) => ({
    matches: cfg.entries.filter(x => x.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 12),
  })},
});
export function validateManifest(value) {
  if (!shape(value, ['schema', 'host', 'id', 'version', 'name', 'description', 'dataVersion', 'migration', 'dependencies', 'capabilities', 'config'])
    || value.schema !== API || value.host !== HOST || !id(value.id) || !version(value.version) || !str(value.name, 80) ||
    !str(value.description, 240) || !Number.isSafeInteger(value.dataVersion) || value.dataVersion<1 || value.dataVersion>100 ||
    !['none', 'retain-v1'].includes(value.migration) || !Array.isArray(value.dependencies) || value.dependencies.length>8 ||
    !Array.isArray(value.capabilities) || value.capabilities.length<1 || value.capabilities.length>8 ||
    !shape(value.config, ['entries']) || !Array.isArray(value.config.entries) || value.config.entries.length>100 ||
    !value.config.entries.every(x => str(x, 240)) || Buffer.byteLength(JSON.stringify(value), 'utf8')>MAX_PACKAGE)fail('invalid-manifest');
  const seen = new Set();
  for (const d of value.dependencies) {
    if (!shape(d, ['id', 'version']) || !id(d.id) || !version(d.version) || d.id === value.id || seen.has(d.id))fail('invalid-dependency');
    seen.add(d.id);
  }
  seen.clear();
  for (const c of value.capabilities) {
    if (!shape(c, ['id', 'title', 'operator', 'cost', 'permission', 'autonomous']) || !capId(c.id) || !str(c.title, 80) ||
      !Object.hasOwn(operators, c.operator) || c.cost !== 'free' || c.permission !== 'private-manual' || c.autonomous !== false || seen.has(c.id))fail('invalid-capability');
    seen.add(c.id);
  }
  return structuredClone(value);
}
export function descriptor(c) {
  return {id: c.id, title: c.title, operator: c.operator, cost: c.cost, permission: c.permission, autonomous: false,
    inputSchema: structuredClone(operators[c.operator].inputSchema)};
}
export function validateInput(c, input) {
  const {inputSchema} = operators[c.operator];
  if (!shape(input, Object.keys(inputSchema)))fail('invalid-input');
  for (const [k, r] of Object.entries(inputSchema))if (!str(input[k], r.maxLength))fail('invalid-input');
  return Object.fromEntries(Object.keys(inputSchema).sort().map(k => [k, input[k]]));
}
export function execute(c, input, manifest) {return operators[c.operator].run(input, manifest.config);}
