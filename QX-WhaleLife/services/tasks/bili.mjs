/** Bilibili 公开视频元数据与关键词检索适配器，仅返回只读引用回执，不透传凭据或短链。 */
const BASE = "https://api.bilibili.com";
const VIDEO = /^(?:BV[A-Za-z0-9]{10}|av[1-9][0-9]{0,15})$/u;

const clean = (value, max) => (
  typeof value === "string"
    ? value.replace(/[\x00-\x08\x0B-\x1F\x7F\u202A-\u202E\u2066-\u2069]/gu, "").trim().slice(0, max)
    : ""
);

const limited = (value, max) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1F\x7f]/u.test(value)) {
    throw Error("无效查询");
  }
  return value.trim();
};

// Treat links as identifiers, not destinations. In particular never forward share
// tokens, query parameters or fragments, and never resolve short links.
export function videoIdOf(value) {
  const text = limited(value, 2048);
  const id = /^https:\/\/(?:(?:www|m)\.)?bilibili\.com\/video\/([a-z0-9]+)\/?(?:[?#][^\s]*)?$/iu.exec(text)?.[1] ?? text;
  const canonical = id.replace(/^bv/iu, "BV").replace(/^av/iu, "av");
  if (!VIDEO.test(canonical)) throw Error("无效 BV/av 编号或公开链接");
  return canonical;
}

const titleOf = (row) => clean(row?.title, 200).replace(/<\/?em\b[^>]*>/giu, "").trim();
const allowed = (value) => value == null || value === 0 || value === false || value === "0";
const restricted = (row) => [
  row?.state,
  row?.is_pay,
  row?.is_upower_exclusive,
  row?.rights?.pay,
  row?.rights?.only_vip,
  row?.rights?.drm,
  row?.rights?.is_upower_exclusive,
].some((flag) => !allowed(flag));

const chapters = (row) => (
  Array.isArray(row?.pages)
    ? row.pages.slice(0, 24).flatMap((part, i) => {
      const title = clean(part?.part, 120);
      return title && part?.page === i + 1 ? [{ page: i + 1, title }] : [];
    })
    : []
);

const receipt = (videoId, title, row, method) => ({
  videoId,
  title,
  description: clean(row?.desc ?? row?.description, 1200),
  ...(method === "metadata" ? { chapters: chapters(row) } : {}),
  source: "https://www.bilibili.com/video/" + videoId,
  acquisition: "public-metadata",
  material: method,
  watched: false,
  trust: "reference-only",
});

const unavailable = (reason, status) => ({
  ok: false,
  reason,
  ...(status ? { status } : {}),
});

export function createBiliReader({ enabled = false, transport = globalThis.fetch, timeoutMs = 4500 } = {}) {
  if (
    typeof enabled !== "boolean"
    || typeof transport !== "function"
    || !Number.isInteger(timeoutMs)
    || timeoutMs < 100
    || timeoutMs > 10000
  ) {
    throw Error("无效适配器");
  }

  async function get(path, params, signal) {
    if (!enabled) return unavailable("disabled");
    if (signal?.aborted) return unavailable("cancelled");
    const endpoint = new URL(path, BASE);
    for (const [k, v] of Object.entries(params)) {
      endpoint.searchParams.set(k, v);
    }
    try {
      const timer = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timer]) : timer;
      const response = await transport(endpoint, {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        headers: { Accept: "application/json" },
        signal: requestSignal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        const reason = [401, 403, 412, 429].includes(response.status)
          ? "provider-restricted"
          : "provider-unavailable";
        return unavailable(reason, response.status);
      }
      if (!/^application\/json(?:\s*;|$)/iu.test(response.headers.get("content-type") ?? "")) {
        await response.body?.cancel();
        return unavailable("provider-schema");
      }
      const max = 262144;
      if (Number(response.headers.get("content-length")) > max) {
        await response.body?.cancel();
        return unavailable("provider-size");
      }
      const reader = response.body?.getReader();
      if (!reader) return unavailable("provider-schema");
      let size = 0;
      const chunks = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          await reader.cancel();
          return unavailable("provider-size");
        }
        chunks.push(value);
      }
      if (requestSignal.aborted) {
        return unavailable(signal?.aborted ? "cancelled" : "network-or-timeout");
      }
      let data;
      try {
        data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      } catch {
        return unavailable("provider-schema");
      }
      if (data?.code !== 0) {
        return unavailable(Number.isInteger(data?.code) ? "provider-restricted" : "provider-schema");
      }
      return { ok: true, data: data.data };
    } catch {
      return unavailable(signal?.aborted ? "cancelled" : "network-or-timeout");
    }
  }

  return Object.freeze({
    async metadata(value, { signal } = {}) {
      const videoId = videoIdOf(value);
      const query = videoId.startsWith("BV") ? { bvid: videoId } : { aid: videoId.slice(2) };
      const r = await get("/x/web-interface/view", query, signal);
      if (!r.ok) return r;
      const expected = videoId.startsWith("BV") ? r.data?.bvid : "av" + r.data?.aid;
      const title = titleOf(r.data);
      if (expected !== videoId || !title) return unavailable("provider-schema");
      if (restricted(r.data)) return unavailable("provider-restricted");
      return { ok: true, result: receipt(videoId, title, r.data, "metadata") };
    },
    async search(query, { signal } = {}) {
      const keyword = limited(query, 100);
      // Do not turn malformed, private or shortened share URLs into searches.
      if (/:\/\/|(?:b23\.tv|bilibili\.com)\/|(?:sessdata|access[_-]?token|cookie|authorization|bili_jct)\s*[:=]/iu.test(keyword)) {
        throw Error("仅支持关键词或完整公开视频链接");
      }
      const r = await get("/x/web-interface/search/type", {
        search_type: "video",
        keyword,
        page: "1",
      }, signal);
      if (!r.ok) return r;
      if (!Array.isArray(r.data?.result)) return unavailable("provider-schema");
      const seen = new Set();
      const results = [];
      for (const row of r.data.result.slice(0, 30)) {
        if (
          typeof row?.bvid !== "string"
          || !VIDEO.test(row.bvid)
          || !row.bvid.startsWith("BV")
          || seen.has(row.bvid)
          || restricted(row)
        ) {
          continue;
        }
        const title = titleOf(row);
        if (!title) continue;
        seen.add(row.bvid);
        results.push(receipt(row.bvid, title, row, "search-result"));
        if (results.length === 8) break;
      }
      return { ok: true, results };
    },
  });
}
