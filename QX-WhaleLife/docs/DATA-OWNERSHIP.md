# 数据归属（按现有源码）

位置默认是数据根目录（`native-life/index.ts` 用 `dataRoot` 指向部署布局的父级数据区；日用安装目录不是试验场）。表名来自 `native-life/index.ts`、`continuity/native-bridge.mjs` 与 Codex 文档；更细的字段以各自 store 为准。

| 数据 | 物理归属（已核实） | 写入/更新 | 读取 | 撤回/清理 | 可重建？ |
| --- | --- | --- | --- | --- | --- |
| 人格设定 | 宿主数据根 `memory/personas/*.md`（`start.mjs` 校验路径在 personas 内且非链接） | 主人/人格编辑入口 | 宿主每轮 | 主人；不是插件缓存 | 否 |
| 长期事实、关系、偏好、约定 | `qx-memory.sqlite`（统一账本；经 `ctx.memory`、仲裁） | 宿主记忆工具+`continuity/arbiter.mjs` 裁定版本 | `native-bridge`/`auto-recall`/`private-native` | `arbiter` 版本更新、撤回/失效；旧版本留历史 | 否 |
| 记忆原始来源 | `qx-memory.sqlite` 及宿主会话存储（原始聊天由宿主拥有） | 宿主落盘/迁移导入 | `ctx.memory.readSession`、摘要/核验 | 宿主会话删除/原生撤回 | 否 |
| 候选、海马体整理、日记、审核 | `qx_hip_runs`、`qx_private_diary`、`qx_cache_metrics` 等；日记由 `life/private-cycle.mjs` 管理 | 整理/日记/审核后台 | 会话与上下文页、`normal.starReview` 等 | 按各自保留/撤回规则 | 否 |
| 旧信/迁移信件 | 迁移资产导入，经 `assets`/`migration/workspace-notes.mjs` 读取；工具由 `native-life/assets-native.ts` 暴露 | 迁移导入；读信路径只读 | 信件专用业务路径 | 迁移/资产模块或主人确认后的处理；不因插件停用删除 | 否 |
| 图片、画作、相册 | `assets/vault.mjs` 的资产库及其 SQLite/元数据；`services/novel/novel-*` 负责出图协议 | 导入/上传/绘画结果 | 画廊/资产接口、生活摘要 | 画廊删除/资产库规则 | 原图否；缩略缓存可重建 |
| 念头池、小屋、菜圃、世界、日程 | `qx-world-v06.sqlite`（`createLifeEngine`、`thought-native.ts` 等） | 生活引擎、念头/日程动作 | 生活界面、主动联系 | 对应世界模块；关闭引擎不删库 | 否 |
| 工具结果/活动 | 宿主工具活动与会话历史；WhaleLife `core/session.ts`、`core/turn-input.ts`、`core/web.ts` 与 `core/ui/app.js` 直接记录通知和展示，QX 不再有 `qx-tool-activity.mjs` 挂接层 | 宿主 | 会话/本轮详情 | 宿主会话规则 | 否（属于历史） |
| 向量/重排缓存 | `qx-cloud-memory/qx-semantic.sqlite` 是 `memory/cloud.mjs` 的独立索引、外部服务配置与缓存，不是第二套事实账本 | 同步任务 | 语义检索 | 可按索引重建；撤回事实不得依赖旧向量复活 | 是（索引）；事实源否 |
| 本机收藏夹样例 | `qx-capability-bookmarks.json`（仅 `QX_ENABLE_BOOKMARKS_SAMPLE=1`，小 JSON 文件，不是新数据库） | `capabilities/bookmarks` 工具 | 同左 | `bookmark_remove` 或主人确认后删文件；停用不删 | 否（主人自存内容） |
| QQ 送达与显式保留的聊天 | `qx-qq-receipts.sqlite`（`native-life/qq-native.ts`、`onebot-store.mjs`） | OneBot 接收／回执；显式留存才落同一会话的正文 | QQ 控制台与按授权的历史投影 | 撤回及本机清除；不清理桌面历史 | 正文与实际回执不可由索引重建 |
| 生活权限与工作区选择 | 数据根的 `qx-workspace-notes.json`（沿用已有工作区文件；`permission` 为 `full` 或 `workspace`，缺省为 `full`） | 主人在「千星 · 生活」设置中修改；保留原工作区字段 | `migration/workspace-notes.mjs`、`native-life/private-native.ts` | 主人改回或删配置后默认权限；关闭插件不删数据 | 是（设置），不是经历或人格 |
| 模型配置/密钥 | 宿主配置与既有设置（不在 QX 诊断文本/Git） | 主人在设置处配置 | 适配器按需 | 主人；诊断只留公开模型名/哈希 | 否 |
| 请求/回合统计 | `qx_cache_metrics`，按保留期清理（`cache-dashboard.mjs`） | `request-audit` → `dashboard.record` | contextView/统计页 | 容量/30 天窗口由模块管理 | 是（统计），不是聊天正文 |
| 运行日志/审计事件 | 现有进程输出与宿主日志；审计事件无独立聊天正文库 | 运行时 | 排障 | 按宿主日志策略 | 否 |

## 旧库的实际用途与退出条件

- `host/qx-reviewed-memory.sqlite`：仅在磁盘上已存在旧库或处于隔离迁移演练时懒加载只读打开，新装环境不再主动创建空库。选中旧条目后才由 `arbiter.editSessionNote` 写入 `qx-memory.sqlite` 的原会话分区；旧文件原样保留。已归档或撤回的文本不能通过旧向量、旧回复或切换会话重新生效。
- `host/qx-semantic-preferences-v07.sqlite`、`host/qx-vectors-v07.sqlite`：设置与可重建的索引，不是事实库。手动搜索仍可用；勾选自动检索后，本机模型只给出会话候选编号，正文由当前统一账本读取，不再运行另一套上下文回退。旧式选择器仍可用于离线历史对照。
- `host/qx-evidence-v06.sqlite`：`/world` 写入主人确认完成的凭据，`/memory` 展示、撤回。凭据表 `memory_record`、`memory_evidence`、`memory_changes` 是本机生活记录；统一账本只登记来源，不把凭据当作任意新事实。
- `host/qx-life.sqlite`（已退役）：旧 `/plugins/qx-life/data` 路由已退役，不再创建此库。现有 `native-life/world.mjs` 使用 `qx-world-v06.sqlite`；`ProfileBackup.ps1` 仍保留对历史遗留文件的备份保护。

## 跨会话共享规则

- 私聊/群聊、不同群、不同 persona 默认隔离；memory/工具/上下文在负责的边界按 `kind`、`sessionId`、渠道与 `owner` 校验。`native-bridge` 在 `decorateSession` 再核对撤回/过期，因为异步期间状态可能改变。
- 主人范围的统计/收藏夹只服务 `channel=web, personaId=qx, account=local`；不能注入群聊或工程会话。
- 日记、信件是独立材料类型，不等于当前长期事实；只有统一仲裁认可的当前事实才能当"现在成立"回答。
