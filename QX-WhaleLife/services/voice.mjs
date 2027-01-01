/** 本机已审核语音引擎（TTS/ASR）的宿主专用端口，管理串行执行、确认门禁与版本号撤销；不内置适配器，也不接受网络地址、密钥或模型签发授权，依赖 gallery-media.mjs。 */
// Host-only interface for pre-reviewed, local speech engines. Never accepts an
// endpoint, model path, voice clone, API key, JS source or model-issued grant.
// No adapter is bundled; an injected function is trusted application code,
// not sandboxed by this interface.
import {createHash} from "node:crypto";
import {audioOK, original, supported} from "../assets/gallery-media.mjs";
const check = (condition, code) => {if (!condition)throw Error(code);};
const validId = x => typeof x === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(x);
const textOK = x => typeof x === "string" && x.trim() && x.length <= 4000 && !/[\x00-\x08\x0B-\x1F\x7F\u202A-\u202E\u2066-\u2069]/u.test(x);
const hash = x => createHash("sha256").update(x).digest("hex");
const cap = 12*1024*1024;
const owns = (o, keys) => !!o && Object.getPrototypeOf(o) === Object.prototype && Object.keys(o).every(k => keys.includes(k));
export function createSpeechPort({vault, adapters = []}) {
  check(vault && typeof vault.lookup === "function" && typeof vault.read === "function", "audio-vault-required");
  const providers = new Map();
  for (const item of adapters) {
    check(owns(item, ["id", "localOnly", "costMicros", "stockVoiceOnly", "tts", "asr"]) && validId(item.id) &&
      item.localOnly === true && item.costMicros === 0 && (!item.tts || item.stockVoiceOnly === true) && !providers.has(item.id) &&
      (typeof item.tts === "function" || typeof item.asr === "function"), "offline-provider-required");
    providers.set(item.id, {tts: item.tts, asr: item.asr});
  }
  let revision = 0, settings = {tts: null, asr: null}, active = false, closed = false;
  let life = new AbortController();
  const status = () => ({revision, ...settings, closed, active, allowedCostMicros: 0, network: false});
  function revoke() {
    const old = life;
    // 配置变更或撤销时先递增 revision 再中止旧请求，防止在途调用使用过期配置或重放旧确认。
    life = new AbortController(); revision++; old.abort();
  }
  function configure(options) {
    check(!closed && owns(options, ["revision", "tts", "asr"]) && options.revision === revision, "invalid-or-stale-speech-options");
    const next = {...settings};
    for (const kind of ["tts", "asr"]) {
      if (!Object.hasOwn(options, kind))continue;
      const id = options[kind];
      check(id === null || typeof providers.get(id)?.[kind] === "function", "unknown-local-provider");
      next[kind] = id;
    }
    settings = next; revoke(); return status();
  }
  async function perform(input, {signal} = {}) {
    const kind = input?.kind;
    check(!closed && !active && ["tts", "asr"].includes(kind) && input.confirmed === true && input.revision === revision &&
      owns(input, ["kind", "confirmed", "revision", ...(kind === "tts" ? ["text"] : ["ref", "sha256"])]), "confirm-one-speech-request");
    const id = settings[kind], adapter = providers.get(id)?.[kind];
    check(typeof adapter === "function", "speech-disabled");
    const timer = AbortSignal.timeout(30000);
    const combined = AbortSignal.any([life.signal, timer, ...(signal ? [signal] : [])]);
    const open = () => check(!combined.aborted && !closed && input.revision === revision, "speech-revoked");
    open(); active = true;
    const {ref, sha256} = input;
    try {
      let request;
      if (kind === "tts") {
        check(textOK(input.text), "invalid-speech-text");
        request = {text: input.text};
      } else {
        const row = vault.lookup(ref);
        check(supported(row) && row.kind === "audio" && row.hash === sha256 && row.size <= cap, "authorized-audio-required");
        const audio = original(vault, ref, sha256);
        check(hash(audio.data) === sha256, "audio-integrity");
        request = {mime: audio.mime, data: Buffer.from(audio.data)};
      }
      let result;
      try {result = await adapter(request, {signal: combined});}
      catch {open(); throw Error("speech-failed");}
      open();
      if (kind === "asr") {
        check(vault.lookup(ref)?.hash === sha256, "audio-withdrawn");
        check(textOK(result?.text), "invalid-transcript");
        return {kind, id, text: result.text, trust: "reference-only", costMicros: 0, sent: false};
      }
      check(Buffer.isBuffer(result?.data) && result.data.length <= cap && audioOK(result.data, result.mime), "invalid-speech-audio");
      return {kind, id, data: Buffer.from(result.data), mime: result.mime, costMicros: 0, sent: false};
    } finally {active = false;}
  }
  return Object.freeze({status, configure, perform, close() {if (!closed) {closed = true; settings = {tts: null, asr: null}; revoke(); providers.clear();}}});
}
