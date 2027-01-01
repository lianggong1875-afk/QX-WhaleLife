/** 私人桌面 HTTP 接口：/plugins/qx-life/private 与 /private-note。 */
import { accessHomeFiles } from './home/personal-files.mjs';
import { randomUUID } from 'node:crypto';
import { readJson, sendJson as response } from './life-routes.ts';
import {
  readWorkspaceNotes,
  lifePermission,
  configureLifePermission,
  workspaceNotesStatus,
  configureWorkspace,
  configureExternalFileRoot,
} from './migration/workspace-notes.mjs';

const url = '/plugins/qx-life/private';
const maxRequest = 2 * 1024 * 1024;
const maxPreviews = 3;
const previewValidityMs = 20 * 60 * 1000;
const pageSize = 12;
const accepted = {
  home: ['operation'],
  externalDirectory: ['directory'],
  workspace: ['directory', 'mode'],
  lifePermission: ['permission'],
  read: ['view', 'offset', 'before'],
  preview: ['files', 'source'],
  import: ['previewId'],
  retract: ['batchId'],
  search: ['query'],
  configure: ['settings', 'revision'],
  sync: ['retryUncertain', 'revision'],
  revoke: ['revision'],
  lifeSettings: ['settings'],
  budgetSettings: ['settings'],
  diaryNow: ['day'],
  diaryWithdraw: ['day'],
  review: ['id', 'approved'],
};

async function handleReadAction(deps, { v, session, signal, res }) {
  const { dataRoot, memory, settings, cycle, selection, trusted, budgets } = deps;
  const opened = { available: true, mode: 'private', session };
  if (
    v.offset !== undefined &&
    (
      v.view !== 'memory' ||
      !Number.isSafeInteger(v.offset) ||
      v.offset < 0
    )
  ) {
    return response(res, 400, { error: '无效的记忆页码。' });
  }
  if (v.before !== undefined && v.view !== 'journal') {
    return response(res, 400, { error: '日记页码只适用于日记。' });
  }
  if (v.view === 'capabilities') {
    const permission = await lifePermission(dataRoot, signal);
    return response(res, 200, { ...opened, diaryEnabled: cycle.diaryEnabled(), permission });
  }
  if (v.view === 'journal') {
    return response(res, 200, { ...opened, life: cycle.journal(v.before) });
  }
  if (v.view === 'preferences') {
    return response(res, 200, {
      ...opened,
      semantic: settings.status(),
      life: cycle.view(),
      budget: budgets.view(),
    });
  }
  if (v.view === 'memory') {
    const workspace = await workspaceNotesStatus(dataRoot, signal);
    if (session !== await trusted() || signal.aborted) {
      return response(res, 409, { error: '会话已切换，请刷新。' });
    }
    const overview = memory.status();
    const lastPage = Math.max(0, Math.ceil(overview.active / pageSize) - 1) * pageSize;
    const offset = Math.min(v.offset ?? 0, lastPage);
    const records = memory.records({ offset, limit: pageSize }).map(
      ({ id, kind, text, status, source, file, line, observedAt, expiresAt }) => ({
        id,
        kind,
        text,
        status,
        source,
        file,
        line,
        observedAt,
        expiresAt,
      }),
    );
    return response(res, 200, {
      ...opened,
      memory: overview,
      hits: selection.get(session) ?? [],
      recallPaused: cycle.recallPaused(),
      workspace,
      records: { items: records, offset, pageSize },
    });
  }
  if (v.view !== undefined) return response(res, 400, { error: '不支持此页面。' });
  return response(res, 200, {
    ...opened,
    memory: memory.status(),
    semantic: settings.status(),
    hits: selection.get(session) ?? [],
    life: cycle.view(),
    budget: budgets.view(),
  });
}

async function handlePreviewOrImport(deps, { v, session, signal, res }) {
  const { memory, settings, previews, changed, localArchivePreview } = deps;
  if (v.action === 'preview') {
    const fromNative = v.source === 'whalelife-local';
    let files = v.files;
    if (fromNative) {
      if (Object.hasOwn(v, 'files')) {
        return response(res, 400, { error: '旧事实只从当前会话原档读取。' });
      }
      const source = await localArchivePreview(session, signal);
      if (!('file' in source)) return response(res, source.status, { error: source.error });
      files = [source.file];
    } else if (
      v.source !== undefined ||
      !Array.isArray(files) ||
      files.length < 1 ||
      files.length > 24
    ) {
      return response(res, 400, { error: '请选择 1 至 24 个本地资料文件。' });
    }
    const checked = memory.preview(files);
    for (const [id, preview] of previews) {
      if (preview.expires <= Date.now() || preview.session === session) previews.delete(id);
    }
    while (previews.size >= maxPreviews) previews.delete(previews.keys().next().value);
    const previewId = randomUUID();
    previews.set(previewId, {
      session,
      expires: Date.now() + previewValidityMs,
      digest: checked.digest,
      files,
      fromNative,
    });
    const semanticDestination = settings.enabled() ? settings.status().baseUrl : null;
    return response(res, 200, { ...checked, previewId, semanticDestination });
  }
  const p = previews.get(v.previewId);
  if (!p || p.expires <= Date.now() || p.session !== session) {
    return response(res, 409, { error: '预览已失效，请重新选择资料。' });
  }
  if (p.fromNative) {
    const source = await localArchivePreview(session, signal);
    if (!('file' in source)) return response(res, source.status, { error: source.error });
    if (
      previews.get(v.previewId) !== p ||
      p.expires <= Date.now() ||
      source.file.text !== p.files[0].text
    ) {
      return response(res, 409, { error: '旧事实或会话已变化。没有写入，请重新预览。' });
    }
  }
  const receipt = memory.import(p.files, p.digest);
  changed();
  return response(res, 200, receipt);
}

async function dispatchPrivateAction(deps, { v, session, origin, signal, res }) {
  const {
    ctx,
    dataRoot,
    memory,
    settings,
    cycle,
    selection,
    toolTurns,
    trusted,
    changed,
    background,
    refreshMeaningTool,
    budgets,
  } = deps;
  if (v.action === 'read') return await handleReadAction(deps, { v, session, signal, res });
  if (v.action === 'home') {
    if (!origin) return response(res, 403, { error: '请从千星本机的个人空间操作。' });
    const result = await accessHomeFiles(dataRoot, v.operation, signal, async () => session === await trusted());
    return response(res, result.ok ? 200 : 409, result);
  }
  if (v.action === 'externalDirectory') {
    if (!origin) return response(res, 403, { error: '请从本机记忆页设置外部文件目录。' });
    try {
      await configureExternalFileRoot(dataRoot, v.directory, signal, async () => session === await trusted());
    } catch {
      return response(res, 409, { error: '外部目录未更改。请核对目录和当前私聊。' });
    }
    return response(res, 200, { saved: true });
  }
  if (v.action === 'workspace') {
    if (!origin) return response(res, 403, { error: '请从本机记忆页设置工作区。' });
    try {
      await configureWorkspace(dataRoot, v, signal, async () => session === await trusted());
    } catch {
      return response(res, 409, {
        error: '工作区未更改。请核对本机生活目录、读取权限和当前私聊。',
      });
    }
    toolTurns.clear();
    selection.clear();
    return response(res, 200, { saved: true });
  }
  if (v.action === 'lifePermission') {
    if (!origin) return response(res, 403, { error: '请从本机生活页面设置生活权限。' });
    try {
      await configureLifePermission(dataRoot, v.permission, signal, async () => {
        return session === await trusted();
      });
    } catch {
      return response(res, 409, {
        error: '生活权限未更改。请核对选择、当前私聊或稍后重试。',
      });
    }
    toolTurns.clear();
    selection.clear();
    return response(res, 200, {
      saved: true,
      permission: await lifePermission(dataRoot, signal),
    });
  }
  if (v.action === 'preview' || v.action === 'import') {
    return await handlePreviewOrImport(deps, { v, session, signal, res });
  }
  if (v.action === 'retract') {
    const receipt = memory.withdraw(v.batchId);
    changed();
    return response(res, 200, receipt);
  }
  if (v.action === 'review') {
    if (typeof v.approved !== 'boolean') {
      return response(res, 400, { error: '请选择确认或保留不启用。' });
    }
    const record = memory.review(v.id, v.approved);
    changed();
    return response(res, 200, { record });
  }
  if (v.action === 'lifeSettings') {
    const life = cycle.configure(v.settings);
    refreshMeaningTool();
    toolTurns.clear();
    selection.clear();
    return response(res, 200, { life });
  }
  if (v.action === 'budgetSettings') {
    return response(res, 200, { budget: budgets.configure(v.settings) });
  }
  if (v.action === 'diaryWithdraw') {
    if (!cycle.withdrawDiary(v.day)) {
      return response(res, 404, { error: '这则日记已不在现行日记里。' });
    }
    selection.clear();
    return response(res, 200, { withdrawn: true });
  }
  if (v.action === 'diaryNow') {
    const day = typeof v.day === 'string' && v.day.trim() ? v.day.trim() : null;
    const result = await cycle.run({ manual: true, day, signal });
    if (session !== await trusted()) {
      return response(res, 409, { error: '会话已切换，请刷新此页。' });
    }
    if (!signal.aborted) return response(res, 200, { result, life: cycle.view() });
    return;
  }
  if (v.action === 'search') {
    if (typeof v.query !== 'string' || !v.query.trim() || v.query.length > 512) {
      return response(res, 400, { error: '请输入 1 至 512 个字符。' });
    }
    const workspace = await readWorkspaceNotes(dataRoot, v.query, signal);
    if (session !== await trusted() || signal.aborted) {
      return response(res, 409, { error: '会话已切换，请刷新。' });
    }
    return response(res, 200, { results: memory.search(v.query), workspace });
  }
  if (v.revision !== settings.revision()) {
    return response(res, 409, { error: '云端设置已变化，请刷新后再操作。' });
  }
  if (v.action === 'configure') {
    const semantic = settings.configure(v.settings);
    background();
    return response(res, 200, { semantic });
  }
  if (v.action === 'revoke') return response(res, 200, { semantic: settings.revoke() });
  if (v.action === 'sync') {
    const result = await settings.sync({ signal: ctx.signal, manual: v.retryUncertain === true });
    if (!signal.aborted) return response(res, 200, { result, semantic: settings.status() });
  }
}

export function registerPrivateApi(deps) {
  const { ctx, memory, trusted, changed } = deps;
  ctx.web.api(url, async (req, res, { signal }) => {
    try {
      if (req.method !== 'POST') {
        return response(res, 405, { error: '请用千星生活页面进行操作。' });
      }
      const contentType = req.headers['content-type'] ?? '';
      if (!/^application\/json(?:\s*;.*)?$/iu.test(contentType)) {
        return response(res, 415, { error: '只接受 JSON。' });
      }
      if (Number(req.headers['content-length'] ?? 0) > maxRequest) {
        return response(res, 413, { error: '文件过大，请分批选择。' });
      }
      const origin = req.headers.origin;
      if (origin && origin !== 'http://' + req.headers.host) {
        return response(res, 403, { error: '只接受本机控制台请求。' });
      }
      const incoming = [];
      let size = 0;
      for await (const value of req) {
        const part = Buffer.isBuffer(value) ? value : Buffer.from(value);
        size += part.length;
        if (size > maxRequest) return response(res, 413, { error: '文件过大，请分批选择。' });
        incoming.push(part);
      }
      const v = JSON.parse(Buffer.concat(incoming).toString('utf8'));
      if (
        !v ||
        typeof v !== 'object' ||
        Array.isArray(v) ||
        typeof v.action !== 'string' ||
        !Object.hasOwn(accepted, v.action) ||
        Object.keys(v).some(key => {
          return key !== 'action' && key !== 'session' && !accepted[v.action].includes(key);
        })
      ) {
        return response(res, 400, { error: '不支持此操作。' });
      }
      const session = await trusted();
      signal.throwIfAborted();
      if (!session) return response(res, 403, { error: '请切换到千星的本机私人聊天。' });
      if (v.session !== session && !(v.action === 'read' && v.session === undefined)) {
        return response(res, 409, { error: '会话已切换，请刷新此页。' });
      }
      await dispatchPrivateAction(deps, { v, session, origin, signal, res });
    } catch (error) {
      if (signal.aborted || res.writableEnded) return;
      // 不回传文件系统错误、私人文件名或第三方响应正文。
      if (error?.message === 'invalid-diary-day') {
        return response(res, 400, { error: '请选择有效的日记日期。' });
      }
      if (error?.message === 'stale-life-options') {
        return response(res, 409, { error: '生活设置已在另一窗口更新，请刷新后重试。' });
      }
      if (error?.message === 'model-budget-changed') {
        return response(res, 409, {
          error: '后台输出预算已在另一窗口更新，请刷新后再保存。',
        });
      }
      if (error?.message === 'invalid-model-budget') {
        return response(res, 400, { error: '后台输出预算超出允许范围，请检查后再保存。' });
      }
      return response(res, error instanceof SyntaxError ? 400 : 409, {
        error: '操作未完成。请检查资料格式、批次或服务配置后再试。',
      });
    }
  });
  ctx.web.api('/plugins/qx-life/private-note', async (req, res, { signal }) => {
    try {
      const v = await readJson(req, signal, 4096);
      const session = await trusted();
      signal.throwIfAborted();
      if (
        !session ||
        req.headers['x-qx-checked-desktop'] !== session ||
        v.session !== session
      ) {
        return response(res, 403, {
          error: '请在未绑定其他渠道的千星桌面私聊记下这条手记。',
        });
      }
      if (Object.keys(v).some(key => !['session', 'kind', 'text'].includes(key))) {
        return response(res, 400, { error: '手记只接受类别与正文。' });
      }
      const route = await ctx.memory.localFacts(session, { scopeOnly: true });
      signal.throwIfAborted();
      if (
        !route.current ||
        route.binding == null ||
        route.binding !== req.headers['x-qx-binding-epoch']
      ) {
        return response(res, 409, { error: '私聊来源已变化。请重新打开后再记。' });
      }
      const record = memory.recordOwnerNote({ kind: v.kind, text: v.text });
      if (record.inserted) changed();
      return response(res, 200, {
        inserted: record.inserted,
        active: record.active,
        withdrawn: record.withdrawn === true,
      });
    } catch {
      if (!signal.aborted && !res.writableEnded) {
        response(res, 400, { error: '未能保存手记。请核对文字后重试。' });
      }
    }
  });
}
