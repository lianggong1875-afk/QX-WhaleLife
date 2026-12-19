# WhaleLife 自主宿主接入现状

## 配对与唯一事实源

- [desktop-release.json](../desktop-release.json) 记录当前配对宿主的 `whaleLifeCommit`。QX 包版本仍沿用 `0.13.10`，运行配对只看宿主提交，不看分支名或包版本。
- 宿主来源是 WhaleLife `1e68207`，经自带聊天修改到 `5bd86346`，再接入自主化宿主变更。公开仓只交付 [宿主源码补丁](../../host/whalelife.patch)，由准备脚本重建配对提交。旧 `5bd86346` 只用于历史回归。
- `native-runtime/start.mjs` 启动前核对宿主 `HEAD` 等于 pin、`core`/`market`/依赖清单等受跟踪程序无本地改动且已执行 `npm ci`；不一致时以退出码 3 拒绝启动。

## 自主宿主：零热替换

**当前为 0 处源码热替换。** 宿主本身就是可维护的运行环境，聊天附件、模型实报身份、提示层、输入恢复、回退、工具活动与控制台页面已经进入宿主自己的 `core/` 和界面源码。`native-runtime/start.mjs` 直接导入 `core/index.ts` 并调用 `core.boot(host, disabledUpdates, ...)`，不安装 `module.registerHooks`，没有 `hostEditGroups()`，也不对宿主源码做启动时字符串改写。

以下八个旧启动覆盖文件不再随 QX 交付，独立清单工具也会检查它们是否被重新加入：

| 已退役的覆盖模块 | 原职责 | 当前归属 |
| --- | --- | --- |
| `qx-memory-authority.mjs` | 人格入口、上下文、记忆与生活插件接线 | 宿主原生源码与 QX 插件/窄桥 |
| `qx-tool-activity.mjs` | 工具活动展示与通知 | 宿主会话、输入和界面 |
| `qx-shell-console.mjs` | 浏览器命令控制页 | 宿主控制台页面 |
| `qx-prompt-console.mjs` | 浏览器提示词控制台 | 宿主提示词页面 |
| `qx-archive-console.mjs` | 浏览器归档控制台 | 宿主原生归档与控制台 |
| `qx-chat-rewind.mjs` | 历史回退 | 宿主会话 |
| `qx-model-host.mjs` | 模型回执 | 宿主模型请求 |
| `qx-prompt-host.mjs` | 提示组装 | 宿主上下文 |

旧审计中的 202 条是过去针对 `5bd86346` 的替换操作数，反映 8 个覆盖模块、32 个分组的历史实现；它不是 202 个独立业务接口，也不是当前启动步骤。对应记录只保留在 [历史架构审计](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/7f014ef4237beeced90465b60e7b56b8ed6d6ab0/QX-WhaleLife/docs/archive/ARCHITECTURE-AUDIT.md) 和 [旧责任地图](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/7f014ef4237beeced90465b60e7b56b8ed6d6ab0/QX-WhaleLife/docs/archive/RESPONSIBILITY-MAP.md)。

## 当前启动链与桥接

1. 桌面壳或命令行运行 `native-runtime/start.mjs --upstream <HOST_DIR> --data <DATA_DIR>`；设置 `QX_RUNTIME_ROOT` 指向 QX 根，校验 pin 与受管依赖，建立/验证数据根和插件部署。
2. 直接 `import` 宿主 `core/index.ts`，调用 `core.boot(host, disabledUpdates, ...)`。`disabledUpdates` 使宿主原地自动更新接口返回 409；升级只靠维护者显式移植并更新 pin。
3. 宿主原生的 `core/web.ts`、`session.ts`、`llm.ts`、界面与 `core/qx-bridge.ts` 处理聊天回合和展示。`qx-bridge.ts` 是窄策略桥：只有设置了 `QX_RUNTIME_ROOT` 时才动态加载 QX 的 `continuity/cache.mjs`、`daily-budget.mjs`、`handoff-host.mjs`、`extract.mjs` 与 `native-runtime/qx-chat-documents.mjs`；普通 WhaleLife 宿主没有该环境变量时保持中性默认行为。
4. QX 侧 `native-runtime/start.mjs` 再挂载生活插件 `native-life/index.ts`、请求审计、连续性 bridge 和受管插件部署。策略在 QX，通用回合与展示语义在宿主；不增加代理进程、第二套聊天库或第二套记忆事实库。
5. `native-runtime/qx-chat-documents.mjs` 只是宿主和 `continuity/native-bridge.mjs` 共享的纯编解码/内存绑定辅助，不包含 UI 或宿主源码补丁。

## 盘点命令与结果

QX 目录内运行（`--host` 可换成已设置的 `WHALELIFE_ROOT`）：

```powershell
node tools/host-anchors.mjs --host C:\path\to\whalelife-qx --json
```

通过时 JSON 返回 `ok: true` 和 `pinMatchesHost: true`，summary 中三个数组为空。缺少宿主、版本不匹配、缺关键文件、发现旧覆盖模块或改写标记都会返回非零退出码。静态检查覆盖 native-runtime 顶层脚本及宿主 core 下的 index、qx-bridge、session，不计算运行时替换次数。仍需运行聊天回归。

修改宿主与回退流程见 [HOST-MAINTENANCE.md](HOST-MAINTENANCE.md)。

## 受管插件部署

- `native-runtime/program-integrity.mjs:6` 的 `managedProgramFiles` 是插件发货清单唯一来源；`native-runtime/plugin-deploy.mjs` 按它复制到宿主 `plugins/qx-life`，并核对回退基线。
- 插件源在 `native-life/` 与项目内被清单引用的相对路径；只改 QX 源码而不登记清单会得到“源码测试通过、真实部署缺文件”。
- 插件程序与数据分根；升级失败保留可恢复旧目录，不覆盖主人修改或未知文件。新增能力走 `ctx.tools.registerTransient` 和显式范围，详见 [EXTENSION-GUIDE.md](EXTENSION-GUIDE.md)。
