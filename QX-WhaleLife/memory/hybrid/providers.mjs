/** 嵌入与重排模型端点的安全校验、向量归一化、余弦相似度与带超时中止的 HTTP 调用封装；默认禁止未授权外发远端数据。 */
import {createHash} from "node:crypto";

const MAX_BODY = 1024*1024, MAX_INPUT = 16000, MAX_DOCS = 24, MAX_DIM = 8192;
const text = (value, max) => typeof value === "string" && value.length <= max*2 && value.trim() && [...value].length <= max;
const validDims = value => Number.isInteger(value) && value>0 && value <= MAX_DIM;
const loopback = url => url.hostname === "127.0.0.1" || url.hostname === "[::1]";
function target(cfg, defaultDimensions, allowRemote) {
  if (!cfg || !text(cfg.model, 150) || !text(cfg.url, 2500))throw Error("invalid-memory-endpoint");
  let url;
  try {url = new URL(cfg.url);} catch {throw Error("invalid-memory-endpoint");}
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname === "/")
    throw Error("invalid-memory-endpoint");
  // 非本机回环端点必须走 HTTPS 且显式开启 allowRemote，阻断明文传输或未授权外发私密记忆。
  if (loopback(url) ? false : url.protocol !== "https:" || !allowRemote)throw Error("remote-memory-provider-disabled");
  if (cfg.apiKey != null && (!text(cfg.apiKey, 2000) || /[\r\n\u0000-\u001f\u007f]/u.test(cfg.apiKey)))throw Error("invalid-memory-credential");
  if (cfg.revision != null && !text(cfg.revision, 100))throw Error("invalid-memory-model-revision");
  const dims = cfg.dimensions ?? defaultDimensions;
  if (dims !== null && !validDims(dims))throw Error("invalid-memory-dimensions");
  const providerKey = createHash("sha256").update(JSON.stringify([url.href, cfg.model, cfg.revision ?? "unversioned", dims])).digest("hex");
  return {url, external: !loopback(url), model: cfg.model, apiKey: cfg.apiKey, providerKey, dimensions: dims};
}
function credentials(endpoint, data) {
  const headers = {"Accept": "application/json", "Content-Type": "application/json"};
  if (endpoint.apiKey)headers.Authorization = "Bearer "+endpoint.apiKey;
  return {method: "POST", headers, body: JSON.stringify(data), redirect: "error", cache: "no-store"};
}

export function normalizeVector(value, dims) {
  if (!(Array.isArray(value) || value instanceof Float32Array || value instanceof Float64Array) ||
     !validDims(dims) || value.length !== dims)throw Error("invalid-memory-vector");
  let sq = 0;
  for (const part of value) {
    if (typeof part !== "number" || !Number.isFinite(part) || Math.abs(part)>1e9)throw Error("invalid-memory-vector");
    sq += part*part;
  }
  if (sq <= 1e-30)throw Error("invalid-memory-vector");
  const norm = Math.sqrt(sq);
  return Float32Array.from(value, n => n/norm);
}
async function readResponse(resp) {
  if (!resp?.ok || !resp.body || !resp.headers?.get("content-type")?.toLowerCase().includes("application/json")) {
    await resp?.body?.cancel?.().catch(() => {});
    throw Error("memory-provider-response");
  }
  const length = Number(resp.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length>MAX_BODY) {await resp.body.cancel(); throw Error("memory-provider-response");}
  const reader = resp.body.getReader(), chunks = [];
  let bytes = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done)break;
    bytes += value.length;
    if (bytes>MAX_BODY) {await reader.cancel(); throw Error("memory-provider-response");}
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** No provider exists until an operator explicitly enables this config. It never reads a global environment key. */
export function createMemoryProvider(config, {fetchImpl = globalThis.fetch} = {}) {
  if (config?.enabled !== true)return null;
  const embedding = target(config.embedding, 4096, config.allowExternal === true);
  const reranker = config.rerank ? target(config.rerank, null, config.allowExternal === true) : null;
  const timeoutMs = config.timeoutMs ?? 3000;
  if (!Number.isInteger(timeoutMs) || timeoutMs<100 || timeoutMs>15000 || typeof fetchImpl !== "function")
    throw Error("invalid-memory-provider-settings");
  async function request(endpoint, data, opts = {}) {
    if (endpoint.external && opts.allowExternalData !== true)throw Error("memory-provider-data-not-authorized");
    opts.signal?.throwIfAborted();
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([timer, opts.signal]) : timer;
    try {return await readResponse(await fetchImpl(endpoint.url, {...credentials(endpoint, data), signal}));}
    catch (e) {opts.signal?.throwIfAborted(); throw Error(timer.aborted ? "memory-provider-timeout" : "memory-provider-unavailable");}
  }
  return Object.freeze({
    providerKey: embedding.providerKey, dimensions: embedding.dimensions,
    embeddingExternal: embedding.external, rerankExternal: !!reranker?.external,
    async embed(input, opts = {}) {
      if (!text(input, MAX_INPUT))throw Error("invalid-memory-input");
      const payload = {model: embedding.model, input: [input], encoding_format: "float"};
      // When a compatible service rejects dimensions, configure it explicitly on the upstream service
      // and leave sendDimensions off; the response is always validated independently.
      if (config.embedding.sendDimensions === true)payload.dimensions = embedding.dimensions;
      const json = await request(embedding, payload, opts);
      if (!Array.isArray(json?.data) || json.data.length !== 1 || json.data[0]?.index !== 0)
        throw Error("memory-provider-response");
      return normalizeVector(json.data[0].embedding, embedding.dimensions);
    },
    ...(reranker ? {async rerank(query, documents, opts = {}) {
      if (!text(query, MAX_INPUT) || !Array.isArray(documents) || documents.length === 0 || documents.length>MAX_DOCS ||
         documents.some(value => !text(value, 4000)) || documents.reduce((a, b) => a+[...b].length, 0)>24000)
        throw Error("invalid-memory-rerank-input");
      const json = await request(reranker, {model: reranker.model, query, documents, top_n: documents.length, return_documents: false}, opts);
      // OpenAI-like proxies commonly return results; some put it under data. Never trust a returned document body.
      const results = json?.results ?? json?.data;
      if (!Array.isArray(results) || results.length === 0 || results.length>documents.length)
        throw Error("memory-provider-response");
      const seen = new Set(), result = [];
      for (const row of results) {
        const {index, relevance_score:score} = row ?? {};
        if (!Number.isInteger(index) || index<0 || index >= documents.length || seen.has(index) || !Number.isFinite(score))
          throw Error("memory-provider-response");
        seen.add(index); result.push({index, score});
      }
      return result.sort((a, b) => b.score-a.score || a.index-b.index);
    }} : {}),
  });
}

export function localSemanticModel(models, key, type) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(key))return null;
  try {
    const c = models.connection(key), u = new URL(c.base_url);
    if (c.type !== type || c.protocol !== 'openai-compatible' || u.protocol !== 'http:' || !loopback(u) ||
       !u.port || u.username || u.password || u.search || u.hash || !/^\/v1\/?$/.test(u.pathname) || c.proxy_url)return null;
    if (type === 'embedding' && (!Number.isInteger(c.dimensions) || c.dimensions<1 || c.dimensions>8192))return null;
    const url = new URL(type === 'embedding' ? 'embeddings' : 'rerank', u.href.replace(/\/?$/, '/')).href;
    const attestation = createHash('sha256').update(JSON.stringify([key, c.model, c.provider_id, url, c.dimensions])).digest('hex');
    return {id: key, url, model: c.model, dimensions: c.dimensions, apiKey: c.api_key || undefined, attestation};
  } catch {return null;}
}

export function vectorCosine(bytes, query, dimensions = query.length) {
  if (bytes.byteLength !== dimensions * 4) return -1;
  const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dot = 0, norm = 0;
  for (let i = 0; i<dimensions; i++) {
    const x = source.getFloat32(4*i, true); if (query)dot += query[i]*x; norm += x*x;
  }
  return Math.abs(norm - 1) < 1e-4 ? Math.min(1, dot) : -1;
}
