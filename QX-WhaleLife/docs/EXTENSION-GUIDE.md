# 扩展指南（2026-12 架构基线）

先说结论：QX-WhaleLife 没有通用微内核。运行时是 WhaleLife 原生 Cordis 服务（`ctx.tools`、`ctx.effects`、`ctx.on`、`ctx.web`、`ctx.sessions`），插件是 `native-life/index.ts` 里的 `apply(ctx)`。新能力直接使用这些服务，不需要再写一层框架。

## 新能力最小组装方式

`capabilities/catalog.mjs` 只做一件事：把一个功能自己注册的工具收拢成可列举、可一起停用的单元。

```js
// capabilities/bookmarks/index.mjs（测试样例，不是正式产品功能）
export const bookmarksCapability = {
  id: 'bookmarks', name: '本地收藏夹', description: '…',
  tools: ['bookmark_save', 'bookmark_list', 'bookmark_remove'],
  mount(ctx, {dataRoot}) {
    const store = openBookmarks(join(dataRoot, 'qx-capability-bookmarks.json'));
    const remove = registerTransientTool(ctx, {name: 'bookmark_save', danger: 'safe', description: '…', schema, run});
    return {tools: […], diagnostics: () => ({count: store.size('native-desktop-owner')}), dispose() { remove?.(); store.close(); }};
  }
};
```

接入入口（已实际存在于 `native-life/index.ts`）：

```ts
if (process.env.QX_ENABLE_BOOKMARKS_SAMPLE === '1') {
  const capabilities = mountCapabilities(ctx, {dataRoot, entries: [bookmarksCapability]});
  ctx.effect(() => () => capabilities.dispose());
}
```

`mountCapabilities` 同时注册 `capability_list` 临时工具，返回当前启用的 id、名称、一句话说明和工具名；初始化失败的条目不进 `capabilities`，只进 `unavailable` 供排查。模型只有在需要确认能力时才查这一条清单；每轮不加载任何功能的完整 schema。默认不设环境变量时不注册样例工具，日用会话不会多出工具定义。

**真实宿主契约（当前 [desktop-release.json](../desktop-release.json) 锁定宿主的 `core/tools.ts`）**：`registerTransient` 注册的工具，`run()` 必须返回 `{content, receipt}`。真实 `Tools.invoke` 把 `content` 作为模型拿到的工具结果，把 `receipt` 快照单独留给历史持久化；返回普通业务对象会在校验处失败（`临时工具必须返回content和receipt`）。`content` 是业务数据，`receipt` 为 `null` 表示不另存可重放回执，不是把业务结果塞进 `receipt`。`capabilities/catalog.mjs` 的 `registerTransientTool(ctx, tool)` 只做这一项转换，所有新能力统一用它，不另建工具代理层。工具抛错时宿主返回 `ok:false`，且为了不把临时参数/错误写入历史，错误文本会被替换成宿主的固定提示；需要让模型知道的业务失败应作为 `content` 里的 `{ok:false,error}` 返回。

### 新增一个功能要碰哪些文件

| 文件 | 为什么 |
| --- | --- |
| `capabilities/<name>/store.mjs`（或同名实现文件） | 数据与业务；复用明确归属的存储；样例只用小 JSON 文件，不新增数据库 |
| `capabilities/<name>/index.mjs` | 声明能力元信息；在 `mount` 里注册工具、路由、页面、后台任务 |
| `native-life/index.ts` | 仅加导入和一次挂载 |
| `native-runtime/program-integrity.mjs` 的 `managedProgramFiles` | **漏掉这一项，安装到宿主插件目录时文件不会被复制**，运行即缺模块 |
| `capabilities/**/…test.mjs` | 功能自测；已纳入默认 `npm test`（`capabilities/*.test.mjs capabilities/bookmarks/*.test.mjs diagnostics/*.test.mjs`） |

新能力不需要改聊天入口、`private-native.ts` 的上下文组装、WhaleLife 宿主源码或数据库迁移脚本。QX 已没有 `qx-memory-authority.mjs` 之类的启动覆盖层；只有当能力真要进入聊天上下文/改变宿主行为时，才在宿主自维护分支的对应责任模块实现窄接口，并同步配对 SHA。

### 停用与清理

- 停止提供能力：`dispose()` 逐个调用注册返回的注销函数、关闭自己的存储，并注销 `capability_list`；半途注册失败的条目由能力自己回滚已注册工具，`capability_list` 只列可用能力。
- 停用不等于删除主人资料。样例把数据文件留在数据根目录，重新启用后原记录仍在。
- 彻底清理：由主人明确确认后，再删除该能力独占的数据文件；不要在停用时顺手删。

### 验证

```powershell
cd QX-WhaleLife
node --test capabilities/bookmarks/bookmarks.test.mjs
```

该测试经真实宿主的 `Tools.registerTransient / Tools.call / Tools.stored`：覆盖 `capability_list`、保存、查询、移除，含超出默认 20 条分页的旧收藏查询；并覆盖参数错误、权限不足、错误渠道、非主人会话、绑定其他渠道、已取消请求、重复启用、部分注册失败回滚、停用与重启后持久化、`receipt:null` 的临时结果规则。`WHALELIFE_ROOT` 指向固定宿主时运行真实契约测试；存储单测不依赖宿主。

## 日用内置能力：聊天联网查询

在 **千星生活 → 能力 → 聊天工具** 可以为整台主控启停 `qx_web_lookup`。它默认开启；停用时从宿主工具目录注销，宿主会中止这项工具正在进行的调用。聊天、记忆和历史记录保留。选择保存在现有能力注册表中，重启仍生效，不写入可替换的插件程序目录。

这不是「资料与作品」中手动检索 B 站的授权。后者是人主动打开资料页填入的查询，有独立的会话开关和每日授权。此处也不控制另行安装的宿主插件。

## 日记设置入口

**千星生活 → 能力 → 自动写日记** 显示已保存的日记开关状态，点开即到原有的日记设置。开启仍需选择模型，
时段、每日预算和全局勿扰保持原样。关闭后，自动写作与「现在写日记」都不可用；以前的日记不受影响。

## 其他扩展点

| 要做的事 | 现成入口 | 示例位置 |
| --- | --- | --- |
| 注册常驻工具 | `ctx.tools.registerTransient({name,description,schema,danger,run})`，返回注销函数 | `native-life/private-native.ts`、`thought-native.ts` |
| 注册网页/API | `ctx.web.page(path, handler)`、`ctx.web.api(path, handler)` | `native-life/index.ts` |
| 监听渠道消息 | `ctx.on("channel/message", handler)` | `native-life/index.ts`（约会命令） |
| 注入上下文 | `ctx.sessions.registerContextProvider(handler)` | `native-life/index.ts`（私有记忆、迁移演练） |
| 后台任务/定时器 | 由所属模块创建并在 `ctx.effect` 返回的清理函数中关闭 | `createLifeScheduler`、`createAutoRecallPolicy` |
| 模型供应商 | 只改适配层；业务仍使用统一账本/仲裁/检索 | `memory/cloud.mjs` 是云端向量/重排边界；模型请求统计在 `native-runtime/request-audit.mjs` |

新消息渠道必须先把渠道、账号、会话规范化成宿主 session 身份，再进入记忆和 QQ/生活业务；不要在业务模块里比较供应商原始字段。

后台任务若需要诊断，只上报已发生的开始/结束/结果/实际变化/已知费用，不要把完整聊天、信件、工具参数或密钥写进日志。

## 本样例没做的事

- 没把收藏夹加进生活页面（页面入口 `ctx.web.page` 已知可用，本轮未做 UI）。
- 没在完整 WhaleLife 桌面进程里用环境变量开机做界面验收；已做的是固定 SHA 宿主的真实 `Tools` 类调用契约、持久化与生命周期回归。"真实 `Tools` 类调用"不等于"真实桌面进程启用样例"，两者不混报。
