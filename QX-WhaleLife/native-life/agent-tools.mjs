/** 注册千星主控 Agent 口头授权工具：自主技能进化(qx_skill)、候选记忆审核(qx_review_candidates)与联网查询(qx_web_lookup)。 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isTrustedWakeSession } from './wake-runner.mjs';

const MAX_FETCH_BYTES = 262_144;
const MAX_TEXT_CHARS = 5_000;
const WEB_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;

function noAccess(status, detail) {
  return { content: { 状态: '未执行', 说明: detail }, receipt: { status } };
}

function isAbortError(signal, error) {
  return Boolean(signal?.aborted || error?.name === 'AbortError');
}

function normalizeHost(hostname) {
  const raw = typeof hostname === 'string' ? hostname.trim() : '';
  return raw.replace(/^\[|\]$/gu, '').replace(/%[^/]*$/u, '').replace(/\.+$/u, '').toLowerCase();
}

async function ensureOwnerAccess({ webSession, trusted, permits }, session, required) {
  const validSession = isTrustedWakeSession(session) || (
    session?.channel === 'web' &&
    session.account === 'local' &&
    session.personaId === 'qx' &&
    !session.contextScope &&
    session.origin?.channel === 'web' &&
    webSession(session.id) &&
    session.id === await trusted()
  );
  if (!validSession) return noAccess('forbidden', '仅限千星本机私聊窗口使用此工具。');
  if (permits && !await permits(required, session.signal)) {
    return noAccess('permission-denied', required === 'full' ? '此工具需完全权限。' : '当前仅可查看，未执行修改。');
  }
  return null;
}

export function isPrivateHost(hostname) {
  const stripped = normalizeHost(hostname);
  if (
    !stripped ||
    stripped === 'localhost' ||
    stripped.endsWith('.localhost') ||
    stripped.endsWith('.local') ||
    stripped.endsWith('.internal')
  ) {
    return true;
  }
  const ipKind = isIP(stripped);
  if (ipKind === 4) {
    const parts = stripped.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0 || parts[0] >= 224) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    return false;
  }
  if (ipKind === 6) {
    let canonical = stripped;
    try {
      canonical = new URL(`http://[${stripped}]/`).hostname.replace(/^\[|\]$/gu, '');
    } catch {
      return true;
    }
    if (
      canonical === '::1' ||
      canonical === '::' ||
      canonical.startsWith('::ffff:') ||
      /^f[cd][0-9a-f]{2}:/u.test(canonical) ||
      /^fe[89ab][0-9a-f]:/u.test(canonical) ||
      /^ff[0-9a-f]{2}:/u.test(canonical)
    ) {
      return true;
    }
  }
  return false;
}

async function lookupWithSignal(lookup, hostname, signal) {
  signal?.throwIfAborted();
  const pending = Promise.resolve().then(() => lookup(hostname, { all: true, verbatim: true }));
  if (!signal) return await pending;
  const aborted = Promise.withResolvers();
  const onAbort = () => aborted.reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  signal.addEventListener('abort', onAbort, { once: true });
  pending.catch(() => {});
  try {
    return await Promise.race([pending, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export async function resolvePublicHost(hostname, lookup = dnsLookup, signal = undefined) {
  const stripped = normalizeHost(hostname);
  if (isPrivateHost(stripped)) {
    return { ok: false, status: 'blocked-host', detail: '出于安全边界，不能用公开网页抓取访问本机或内网地址。' };
  }
  if (isIP(stripped) !== 0) {
    return { ok: true, addresses: [stripped] };
  }
  let records;
  try {
    records = await lookupWithSignal(lookup, stripped, signal);
  } catch (error) {
    if (isAbortError(signal, error)) throw error;
    return { ok: false, status: 'dns-failed', detail: '域名解析失败，无法确认目标为公开地址，已中止读取。' };
  }
  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, status: 'dns-failed', detail: '域名未解析到有效公网地址，已中止读取。' };
  }
  const addresses = [];
  for (const entry of records) {
    const address = typeof entry?.address === 'string' ? normalizeHost(entry.address) : '';
    if (!address || isIP(address) === 0 || isPrivateHost(address)) {
      return { ok: false, status: 'blocked-host', detail: '出于安全边界，域名解析结果包含本机或内网地址，已中止读取。' };
    }
    addresses.push(address);
  }
  return { ok: true, addresses };
}

export function extractReadableHtml(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/iu);
  const title = (titleMatch?.[1] ?? '').replace(/\s+/gu, ' ').trim().slice(0, 160);
  const stripped = html
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/giu, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/giu, ' ')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/&nbsp;/giu, ' ')
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;/giu, "'")
    .replace(/\s+/gu, ' ')
    .trim();
  return { title, text: stripped.slice(0, MAX_TEXT_CHARS) };
}

export function parseBingResults(html, limit = 6) {
  const results = [];
  const blockRe = /<li class="b_algo"[^>]*>([\s\S]*?)<\/li>/giu;
  let match;
  while ((match = blockRe.exec(html)) && results.length < limit) {
    const block = match[1];
    const link = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/iu);
    if (!link) continue;
    const url = link[1].replace(/&amp;/gu, '&');
    const title = link[2].replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' ').trim();
    const snip = block.match(/<p[^>]*>([\s\S]*?)<\/p>/iu);
    const snippet = (snip?.[1] ?? '').replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' ').trim().slice(0, 220);
    if (title && url) results.push({ title, url, snippet });
  }
  return results;
}

export function parseDdgResults(html, limit = 6) {
  const results = [];
  const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/giu;
  let match;
  while ((match = linkRe.exec(html)) && results.length < limit) {
    let url = match[1].replace(/&amp;/gu, '&');
    const uddg = url.match(/[?&]uddg=([^&]+)/u);
    if (uddg) {
      try { url = decodeURIComponent(uddg[1]); } catch { /* keep raw */ }
    }
    const title = match[2].replace(/<[^>]+>/gu, '').replace(/\s+/gu, ' ').trim();
    if (title && /^https?:\/\//iu.test(url)) results.push({ title, url, snippet: '' });
  }
  return results;
}

function cancelBody(body) {
  return body?.cancel?.().catch(() => { /* ignore already-closed stream */ });
}

async function readBoundedText(response) {
  if (!response.body) return '';
  const chunks = [];
  let total = 0;
  if (typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        const buf = Buffer.from(value);
        const remaining = MAX_FETCH_BYTES - total;
        if (remaining <= 0) break;
        chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf);
        total += buf.length;
        if (total >= MAX_FETCH_BYTES) break;
      }
    } finally {
      if (!finished) {
        await reader.cancel().catch(() => { /* ignore already-closed stream */ });
      }
      reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  let truncated = false;
  for await (const part of response.body) {
    const buf = Buffer.from(part);
    const remaining = MAX_FETCH_BYTES - total;
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf);
    total += buf.length;
    if (total >= MAX_FETCH_BYTES) {
      truncated = true;
      break;
    }
  }
  if (truncated) await cancelBody(response.body);
  return Buffer.concat(chunks).toString('utf8');
}

export async function runWebFetch(rawUrl, signal, { lookup = dnsLookup } = {}) {
  let currentUrl;
  try {
    currentUrl = new URL(rawUrl);
  } catch {
    return noAccess('invalid-url', '请提供合法的 http:// 或 https:// 网址。');
  }
  if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
    return noAccess('invalid-url', '只允许访问 http:// 或 https:// 公开网页。');
  }
  const fetchSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(WEB_TIMEOUT_MS)])
    : AbortSignal.timeout(WEB_TIMEOUT_MS);
  const initialHost = await resolvePublicHost(currentUrl.hostname, lookup, fetchSignal);
  if (!initialHost.ok) {
    return noAccess(initialHost.status, initialHost.detail);
  }
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) QX-WhaleLife/1.0',
    Accept: 'text/html,application/json,text/plain;q=0.9',
  };
  let res;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    res = await fetch(currentUrl.href, { redirect: 'manual', signal: fetchSignal, headers });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await cancelBody(res.body);
      if (hop === MAX_REDIRECTS) {
        return noAccess('too-many-redirects', '网页重定向次数过多，已中止读取。');
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        return noAccess('invalid-url', '网页重定向地址无效，已中止读取。');
      }
      if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
        return noAccess('invalid-url', '网页重定向到了非 http/https 地址，已中止读取。');
      }
      const nextHost = await resolvePublicHost(nextUrl.hostname, lookup, fetchSignal);
      if (!nextHost.ok) {
        return noAccess(
          nextHost.status,
          nextHost.status === 'blocked-host' ? '网页重定向到了内网地址，已中止读取。' : nextHost.detail,
        );
      }
      currentUrl = nextUrl;
      continue;
    }
    break;
  }
  const raw = await readBoundedText(res);
  const ctype = res.headers.get('content-type') || '';
  const parsedBody = ctype.includes('html')
    ? extractReadableHtml(raw)
    : { title: '', text: raw.slice(0, MAX_TEXT_CHARS) };
  return {
    content: {
      状态: res.ok ? '已获取' : `HTTP ${res.status}`,
      url: currentUrl.href,
      标题: parsedBody.title,
      正文摘录: parsedBody.text,
    },
    receipt: { ok: res.ok, status: res.status },
  };
}

async function runWebSearch(query, limit, signal) {
  const q = typeof query === 'string' ? query.trim().slice(0, 160) : '';
  if (!q) return noAccess('invalid-query', '请提供搜索关键词。');
  const count = Number.isSafeInteger(limit) && limit > 0 ? Math.min(8, limit) : 6;
  const fetchSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(WEB_TIMEOUT_MS)])
    : AbortSignal.timeout(WEB_TIMEOUT_MS);
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  let items = [];
  let engine = 'bing';
  try {
    const bingUrl = `https://cn.bing.com/search?q=${encodeURIComponent(q)}&count=${count}`;
    const res = await fetch(bingUrl, { signal: fetchSignal, headers });
    if (res.ok) items = parseBingResults(await readBoundedText(res), count);
    else await cancelBody(res.body);
  } catch { fetchSignal.throwIfAborted(); }
  if (!items.length) {
    engine = 'duckduckgo';
    try {
      const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
      const res = await fetch(ddgUrl, { signal: fetchSignal, headers });
      if (res.ok) items = parseDdgResults(await readBoundedText(res), count);
      else await cancelBody(res.body);
    } catch { fetchSignal.throwIfAborted(); }
  }
  if (!items.length) {
    return {
      content: { 状态: '无结果或网络受限', 检索词: q, 说明: '公开搜索引擎暂未返回可解析条目，可换关键词或直接提供网址用 fetch_url 查看。' },
      receipt: { engine, count: 0 },
    };
  }
  return { content: { 状态: '已检索', 引擎: engine, 检索词: q, 结果: items }, receipt: { engine, count: items.length } };
}

async function runSkillTool(deps, args, session) {
  const signal = session?.signal;
  try {
    const action = args?.action;
    const denied = await ensureOwnerAccess(deps, session, ['list', 'read'].includes(action) ? 'read-only' : 'workspace');
    if (denied) return denied;
    signal?.throwIfAborted();
    const { skills } = deps;
    if (action === 'list') {
      const items = skills.list(args.query ?? '');
      return { content: { 总数: items.length, 技能列表: items }, receipt: { action, count: items.length } };
    }
    if (action === 'read') {
      const item = skills.read(args.id ?? args.query ?? '');
      if (!item) return noAccess('not-found', '未找到对应技能或匹配不唯一，请先用 action="list" 确认技能 id。');
      return { content: item, receipt: { action, id: item.id } };
    }
    if (action === 'save') {
      const saved = skills.save({
        id: args.id, title: args.title, trigger: args.trigger ?? '', content: args.content, tags: args.tags, source: 'self',
      });
      return {
        content: { 状态: saved.created ? '已沉淀新技能' : '已更新技能', ...saved },
        receipt: { action, id: saved.id, created: saved.created },
      };
    }
    if (action === 'retire') {
      const retired = skills.retire(args.id);
      if (!retired) return noAccess('not-found', '未找到要归档的技能 id。');
      return { content: { 状态: '已归档退役', id: retired.id }, receipt: { action, id: retired.id } };
    }
    return noAccess('invalid-action', 'action 仅支持 list、read、save、retire。');
  } catch (error) {
    if (isAbortError(signal, error)) return noAccess('aborted', '本轮已结束或被中断。');
    return noAccess('error', `技能操作未完成：${error?.message || '参数无效'}`);
  }
}

function hasVerifiedOwnerQuote(turnUserText, sessionId, rawQuote) {
  const quote = typeof rawQuote === 'string' ? rawQuote.trim() : '';
  const userText = typeof turnUserText === 'function' ? turnUserText(sessionId) : null;
  return !!quote && typeof userText === 'string' && userText.includes(quote);
}

async function runCandidateReview(deps, args, session) {
  const signal = session?.signal;
  try {
    const action = args?.action;
    const denied = await ensureOwnerAccess(deps, session, action === 'list' ? 'read-only' : 'workspace');
    if (denied) return denied;
    signal?.throwIfAborted();
    const { memory, cycle, changed } = deps;
    if (cycle.recallPaused()) return noAccess('paused', '记忆召回当前已暂停，暂不操作候选条目。');
    if (action === 'list') {
      const candidates = memory.records({ includeCandidates: true })
        .filter(r => r.status === 'candidate')
        .map(r => ({
          id: r.id, kind: r.kind, text: r.text, origin: r.origin ?? null,
          observedAt: r.observedAt ? new Date(r.observedAt).toISOString().slice(0, 10) : null,
        }));
      return { content: { 候选总数: candidates.length, 候选列表: candidates }, receipt: { action, count: candidates.length } };
    }
    if (action !== 'approve' && action !== 'reject') {
      return noAccess('invalid-action', 'action 仅支持 list、approve、reject。');
    }
    if (!hasVerifiedOwnerQuote(deps.turnUserText, session.id, args.quote)) {
      return noAccess('missing-quote', '审核或转正候选记忆必须附带本轮主人明确口头授权的原话片段 quote。');
    }
    const ids = Array.isArray(args.ids) ? [...new Set(args.ids.filter(x => typeof x === 'string' && x.trim()))].slice(0, 20) : [];
    if (!ids.length) return noAccess('invalid-ids', '请提供至少一个候选条目的 id（先用 action="list" 获取）。');
    const approved = action === 'approve';
    const sourceId = deps.turnSourceId?.(session.id) ?? null;
    const succeeded = [];
    const failed = [];
    for (const id of ids) {
      try {
        const rec = memory.review(id, approved, sourceId ? { sourceId } : undefined);
        succeeded.push({ id, status: rec?.status ?? (approved ? 'current' : 'rejected'), text: rec?.text ?? '' });
      } catch (error) {
        failed.push({ id, reason: error?.message || '操作失败' });
      }
    }
    if (succeeded.length) changed();
    return {
      content: { 状态: succeeded.length ? '已处理' : '未变更', 动作: approved ? '转正生效' : '拒绝不启用', 成功: succeeded, 失败: failed },
      receipt: { action, succeeded: succeeded.length, failed: failed.length },
    };
  } catch (error) {
    if (isAbortError(signal, error)) return noAccess('aborted', '本轮已结束或被中断。');
    return noAccess('error', `候选记忆审核未完成：${error?.message || '存储暂不可用'}`);
  }
}

async function runWebLookup(deps, args, session) {
  const signal = session?.signal;
  try {
    const denied = await ensureOwnerAccess(deps, session, 'full');
    if (denied) return denied;
    signal?.throwIfAborted();
    const action = args?.action;
    if (action === 'search') return await runWebSearch(args.query, args.limit, signal);
    if (action === 'fetch_url') return await runWebFetch(args.url, signal, { lookup: deps.lookup });
    if (action === 'bili_search' || action === 'bili_video') {
      const reader = deps.biliReader;
      if (!reader) return noAccess('unavailable', 'B 站查询模块当前未启用。');
      if (action === 'bili_search') {
        const q = typeof args.query === 'string' ? args.query.trim().slice(0, 120) : '';
        if (!q) return noAccess('invalid-query', '请提供 B 站检索关键词。');
        const res = await reader.search(q, { limit: Math.min(8, args.limit || 5), signal });
        if (res.ok) return { content: res, receipt: { action, ok: true } };
        signal?.throwIfAborted();
        // Bilibili's unauthenticated search endpoint occasionally returns 412; fall back to public web search.
        const fallback = await runWebSearch(`site:bilibili.com/video ${q}`, args.limit || 5, signal);
        return {
          content: { ...fallback.content, B站直连状态: res.reason || 'unavailable' },
          receipt: { action, ok: fallback.receipt.count > 0, fallback: true },
        };
      }
      const bvid = typeof args.bvid === 'string' ? args.bvid.trim() : '';
      if (!bvid) return noAccess('invalid-bvid', '请提供 B 站视频 BV 号或链接。');
      const res = await reader.metadata(bvid, { signal });
      return { content: res, receipt: { action, ok: res.ok === true } };
    }
    return noAccess('invalid-action', 'action 仅支持 search、fetch_url、bili_search、bili_video。');
  } catch (error) {
    if (isAbortError(signal, error)) return noAccess('aborted', '查询已中止。');
    return noAccess('error', `公开联网查询失败：${error?.message || '网络不可用'}`);
  }
}

export function registerAgentTools(deps) {
  const { ctx } = deps;
  const fullDeps = deps;

  ctx.tools.registerTransient({
    name: 'qx_skill',
    description:
      '千星自主技能与经验手册工具。list 浏览目录，read 读取全文，save 在解决新问题、摸清流程或主人教授新技巧后沉淀/进化为持久技能（支持完整 Markdown），retire 归档过时技能。',
    schema: {
      type: 'object', required: ['action'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'save', 'retire'] },
        id: { type: 'string', maxLength: 80 },
        query: { type: 'string', maxLength: 120 },
        title: { type: 'string', maxLength: 120 },
        trigger: { type: 'string', maxLength: 200 },
        content: { type: 'string', maxLength: 24000 },
        tags: { type: 'array', items: { type: 'string', maxLength: 32 }, maxItems: 8 },
      },
    },
    danger: 'safe',
    run: (args, session) => runSkillTool(fullDeps, args, session),
  });

  ctx.tools.registerTransient({
    name: 'qx_review_candidates',
    description:
      '查看或按千夏本轮明确口头授权审核记忆库中的 candidate 候选条目：list 列出全部待确认候选及 id；approve/reject 仅限千夏本轮明确授权时调用，必须附带本轮主人原话片段 quote 与指定 ids。',
    schema: {
      type: 'object', required: ['action'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'approve', 'reject'] },
        ids: { type: 'array', items: { type: 'string', maxLength: 160 }, maxItems: 20 },
        quote: { type: 'string', maxLength: 200 },
      },
    },
    danger: 'safe',
    run: (args, session) => runCandidateReview(fullDeps, args, session),
  });

  // The capability page owns this optional registration; the other tools stay mounted.
  return () => ctx.tools.registerTransient({
    name: 'qx_web_lookup',
    description:
      '公开只读联网查询工具：search 网页搜索，fetch_url 读取指定公开网页正文，bili_search 搜索 B 站公开视频，bili_video 查询 B 站视频信息。严禁编造未查到的网络内容。',
    schema: {
      type: 'object', required: ['action'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['search', 'fetch_url', 'bili_search', 'bili_video'] },
        query: { type: 'string', maxLength: 160 },
        url: { type: 'string', maxLength: 500 },
        bvid: { type: 'string', maxLength: 120 },
        limit: { type: 'integer', minimum: 1, maximum: 8 },
      },
    },
    danger: 'safe',
    run: (args, session) => runWebLookup(fullDeps, args, session),
  });
}
