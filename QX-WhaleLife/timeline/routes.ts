/** 挂载人生时间线页面（/plugins/qx-life/timeline/*）与同源鉴权 API（/plugins/qx-life/timeline），兼容源码与扁平部署布局。 */
import { readFile } from 'node:fs/promises';

const PAGE_PREFIX = '/plugins/qx-life/timeline/';
const API_PATH = '/plugins/qx-life/timeline';
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' blob: data:",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const ALLOWED_ACTIONS: Record<string, string[]> = {
  locate: [],
  calendar: ['mode', 'includeHistory', 'includeGroup'],
  list: [
    'mode', 'query', 'category', 'from', 'to', 'date', 'yearMonth', 'sort',
    'includeHistory', 'includeGroup', 'onlyPinned', 'onlyUnknown', 'subject', 'world', 'originEra',
    'offset', 'limit',
  ],
  search: [
    'mode', 'query', 'category', 'from', 'to', 'date', 'yearMonth', 'sort',
    'includeHistory', 'includeGroup', 'onlyPinned', 'onlyUnknown', 'subject', 'world', 'originEra',
    'offset', 'limit',
  ],
  read: ['id'],
  related: ['id', 'date', 'limit'],
  mark: ['eventId', 'pinned', 'importance', 'note', 'expectedUpdatedAt'],
  add: ['title', 'text', 'kind', 'occurredAt', 'subject', 'world', 'certainty', 'importance', 'pinned', 'note'],
  revise: ['eventId', 'text', 'reason', 'expectedVersion'],
};

function sendJson(res: any, status: number, data: unknown) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sameOrigin(req: any) {
  return !req.headers.origin || req.headers.origin === 'http://' + req.headers.host;
}

async function readBoundedJson(req: any, res: any, signal: AbortSignal, maxBytes: number) {
  try {
    if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type'] ?? '')) {
      sendJson(res, 415, { error: '只接受 JSON。' });
      return null;
    }
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of req) {
      const buf = Buffer.isBuffer(part) ? part : Buffer.from(part);
      size += buf.length;
      if (size > maxBytes) {
        sendJson(res, 413, { error: '请求太大。' });
        return null;
      }
      parts.push(buf);
    }
    signal.throwIfAborted();
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      sendJson(res, 400, { error: '无效操作。' });
      return null;
    }
    return value;
  } catch (error) {
    if (signal.aborted || res.writableEnded) return null;
    sendJson(res, error instanceof SyntaxError ? 400 : 400, { error: '无效操作。' });
    return null;
  }
}

export function mountTimelineRoutes(ctx: any, { trusted, timeline, cycle }: any) {
  const staticFiles: [string, string][] = [
    ['timeline.html', 'text/html'],
    ['timeline.css', 'text/css'],
    ['timeline-modal.js', 'text/javascript'],
    ['timeline.js', 'text/javascript'],
  ];

  if (typeof ctx.web?.page === 'function') {
    for (const [name, mime] of staticFiles) {
      const resource = new URL(name, import.meta.url);
      ctx.web.page(
        PAGE_PREFIX + name,
        async (_req: any, res: any) => {
          if (!await trusted()) {
            return sendJson(res, 403, { error: '请先选择千星的桌面私聊。' });
          }
          const body = await readFile(resource);
          res.writeHead(200, {
            ...HEADERS,
            'Content-Type': `${mime}; charset=utf-8`,
            'Content-Security-Policy': CSP,
          });
          res.end(body);
        },
        name === 'timeline.html' ? { title: '人生时间线', navigation: true } : undefined,
      );
    }
  }

  ctx.web.api(API_PATH, async (req: any, res: any, { signal }: any) => {
    try {
      if (req.method !== 'POST') return sendJson(res, 405, { error: '请从人生时间线页面操作。' });
      if (!sameOrigin(req)) return sendJson(res, 403, { error: '只接受本机控制台请求。' });

      const body = await readBoundedJson(req, res, signal, 32_768);
      if (!body) return;
      if (
        typeof body.action !== 'string'
        || !Object.hasOwn(ALLOWED_ACTIONS, body.action)
        || Object.keys(body).some((k) => k !== 'action' && k !== 'session' && !ALLOWED_ACTIONS[body.action].includes(k))
      ) {
        return sendJson(res, 400, { error: '不支持的时间线操作。' });
      }

      const session = await trusted();
      signal.throwIfAborted();
      if (!session) return sendJson(res, 403, { error: '请先切换到千星的本机私聊。' });

      if (body.action === 'locate') {
        return sendJson(res, 200, { session });
      }
      const allowBind = (body.action === 'list' || body.action === 'search' || body.action === 'calendar')
        && body.session === undefined;
      if (!allowBind && body.session !== session) {
        return sendJson(res, 409, { error: '当前会话已切换，请刷新页面。' });
      }

      switch (body.action) {
        case 'calendar':
          return sendJson(res, 200, { session, calendar: timeline.calendar(body) });
        case 'list':
        case 'search':
          return sendJson(res, 200, { session, ...timeline.list(body) });
        case 'read': {
          const detail = timeline.read(body.id, { recallPaused: Boolean(cycle?.recallPaused?.()) });
          if (!detail) return sendJson(res, 404, { error: '这条记录已不存在或已被撤回。' });
          return sendJson(res, 200, { session, detail });
        }
        case 'related':
          return sendJson(res, 200, { session, related: timeline.related(body.id ?? body.date, { limit: body.limit }) });
        case 'mark':
          return sendJson(res, 200, { session, ...timeline.mark({ ...body, actor: 'owner' }) });
        case 'add':
          return sendJson(res, 200, { session, ...timeline.add({ ...body, actor: 'owner' }) });
        case 'revise':
          return sendJson(res, 200, { session, ...timeline.revise({ ...body, actor: 'owner' }) });
      }
    } catch (error: any) {
      if (signal.aborted || res.writableEnded) return;
      const status = [400, 403, 404, 409].includes(error?.statusCode) ? error.statusCode : 400;
      return sendJson(res, status, { error: error?.message || '时间线操作未完成，请稍后重试。' });
    }
  });
}
