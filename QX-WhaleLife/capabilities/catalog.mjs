/** 可插拔能力目录与临时工具注册封装；仅负责按功能分组挂载与逆序卸载，不承载具体业务状态，并隔离 transient 工具的 content 与 receipt。 */
// Capability registration rides on WhaleLife's own transient tools and effects.
// This module only groups one feature so its tools can be listed and removed.
// WhaleLife's Tools.invoke requires transient tools to return content + receipt;
// receipt is persisted as the model-visible result, so ordinary business data
// belongs in content and must never be dropped into receipt.
export function registerTransientTool(ctx, tool) {
  return ctx.tools.registerTransient({
    ...tool,
    async run(args, session) {
      try {
        return { content: await tool.run(args, session), receipt: null };
      } catch (error) {
        const aborted = Boolean(session?.signal?.aborted || error?.name === 'AbortError');
        ctx.logger?.warn?.('临时能力工具执行失败', {
          tool: tool.name,
          aborted,
          code: error?.code ?? error?.name ?? 'Error',
        });
        return {
          content: {
            ok: false,
            error: aborted ? '本轮已结束或被中断。' : '工具执行失败，请检查参数或本机状态后重试。',
          },
          receipt: null,
        };
      }
    },
  });
}

/** @param {any} ctx @param {{dataRoot:any, entries?:any[]}} options */
export function mountCapabilities(ctx, {dataRoot, entries = []}) {
  const records = [];
  const removeCatalog = registerTransientTool(ctx, {
    name: 'capability_list',
    description: '查看千星当前可用的功能能力及其工具名。只在需要确认自己拥有哪些能力时调用。',
    schema: {type: 'object', properties: {}, additionalProperties: false},
    danger: 'safe',
    run() {
      return {
        capabilities: records.filter(c => c.status === 'active')
          .map(({id, name, description, tools}) => ({id, name, description, tools})),
        unavailable: records.filter(c => c.status === 'failed')
          .map(({id, name, error}) => ({id, name, error}))
      };
    }
  });
  for (const entry of entries) {
    let handle;
    try {
      handle = entry.mount(ctx, {dataRoot});
      if (!handle || typeof handle.dispose !== 'function') throw Error('能力初始化未返回可停用的句柄');
      records.push({id: entry.id, name: entry.name, description: entry.description,
        tools: handle.tools ?? entry.tools ?? [], status: 'active', error: null, handle});
    } catch (error) {
      records.push({id: entry.id, name: entry.name, description: entry.description,
        tools: [], status: 'failed', error: String(error?.message ?? error), handle: null});
    }
  }
  let disposed = false;
  return {
    list: () => records.filter(c => c.status === 'active')
      .map(({handle, error, ...rest}) => rest),
    diagnostics: () => records.map(c => ({id: c.id, status: c.status, tools: c.tools,
      detail: c.status === 'failed' ? c.error : (c.handle.diagnostics?.() ?? null)})),
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const c of records.reverse()) c.handle?.dispose();
      removeCatalog?.();
    }
  };
}
