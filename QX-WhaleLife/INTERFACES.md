# 千星运行接口

当前配对以 [desktop-release.json](desktop-release.json) 为准。本文定位实际注册入口和写入责任，不复制数据库字段、测试数据或历史性能；分别见 [数据归属](docs/DATA-OWNERSHIP.md)、[当前架构](ARCHITECTURE.md) 和 [验证入口](docs/DEVELOPMENT-GUIDE.md)。

## 宿主边界

`npm start` 与 Windows 桌面壳启动 [native-runtime/start.mjs](native-runtime/start.mjs)，由固定 WhaleLife 宿主管理登录、`/#chat`、`WS /ws/chat`、会话、模型、媒体和通用插件界面。QX 不再维护另一套聊天网关或落盘路径。回环 `GET /__qx_native_ready` 用于核对启动实例；业务是否就绪要另外验证聊天或页面入口。日用模式不能从宿主管理页原地更新宿主，显式更新只走安装器。

受管插件由 [native-life/index.ts](native-life/index.ts) 装配。宿主处理鉴权和同源转发，插件通过宿主接口取得当前会话；请求参数或聊天正文不能改变信任范围。Web 页面用 GET，业务接口用 POST。下表省略 `/plugins/qx-life/` 前缀。

## 页面和业务入口

| 接口 | 注册或写入边界 |
| --- | --- |
| `life.html`、`private-memory`、`world`、`memory`、`specialties` | [life-routes.ts](native-life/life-routes.ts)；`private-memory` 跳转生活记忆页。到期、取消和实际执行由 [World](native-life/world.mjs) 决定；完成约定与完成凭据写入分别报告。日用旧补记保留原档，新审批写入[统一仲裁](continuity/arbiter.mjs)。 |
| `private`、`private-note` | [private-api.mjs](native-life/private-api.mjs)；个人记忆、工作区和生活配置。自动日记开关、写入和正文额度在 [private-cycle.mjs](life/private-cycle.mjs)，云端向量授权、索引和配额由 [memory/cloud.mjs](memory/cloud.mjs) 管理。 |
| `continuity`、`local-quote`、`semantic` | [continuity-native.ts](native-life/continuity-native.ts) 管理交接、整理与样本；[native-bridge-local.mjs](continuity/native-bridge-local.mjs) 将原生会话准确原话挂在宿主；[semantic-native.ts](native-life/semantic-native.ts) 提供语义读取和候选排序。事实/撤回不由索引反向决定。 |
| `assets.html`、`assets-state`、`assets-file`、`gallery` | [assets-native.ts](native-life/assets-native.ts) 与 [gallery.mjs](assets/gallery.mjs)。二进制暂存不代表已提交，确认、撤回和批次回执归 [vault.mjs](assets/vault.mjs)；笔记、信件、小屋和作息分别由对应资产模块维护。 |
| `room/…`、`room-snapshot`、`planner` | [planner-native.ts](native-life/planner-native.ts)。房间画面只读当前 World 投影；规划器提出行动，实际安排仍写同一 World。 |
| `home-v10/state`、`home-v10/home.html` | [home/mount.mjs](home/mount.mjs)，所有入口使用同一想做的事账本。旧 URL 和数据库名不随源码路径改名。 |
| `qq.html`、`qq` | [qq-native.ts](native-life/qq-native.ts) 组装会话，[qq-api.mjs](native-life/qq-api.mjs) 登记界面和连接操作；[OneBot](native-life/onebot.mjs) 管真实回执、去重和显式留存。窗口展示不是送达事实源。共享资料授权、群范围、历史和验证入口见 [QQ-TRIAL](QQ-TRIAL.md)。 |
| `registry` | [registry-native.ts](native-life/registry-native.ts) 与 [registry/store.mjs](registry/store.mjs)。声明式能力包不等于宿主外部可执行插件。「千星生活 → 能力 → 聊天工具」可启停 `qx_web_lookup`，不影响「资料与作品」手动读取 B 站，也不是所有内置模块的停用开关。外部宿主插件仍由宿主管理。 |
| `connections`、`novel-art` | [connections.ts](native-life/connections.ts) 接既有公开 B 站读取及 DSH 工单；[novel-native.ts](native-life/novel-native.ts) 做绘图预览及资料交互。实际 NovelAI 出图沿[已有本机操作器](services/novel/NOVELAI.md)，不从聊天暴露密钥。 |
| `move-status` | [move-native.ts](native-life/move-native.ts) 核对隔离迁移授权与批次，不触发正式迁移。旧 `data` 路由已经退役，不要用来替代 World。 |

### QQ、工具和后台

QQ 客户端先核 OneBot 登录账号、对端与会话类型，再决定可见资料和回复范围。主人私聊续接、资料共享和群聊分别有自己的授权；不能把群消息、工程工具回执或后台事件当主人原话。多条 QQ 气泡可以是同一逻辑回答；只把已确认送达的内容标为已发送。

显式格式命令由 [chat-appointments.mjs](native-life/chat-appointments.mjs) 解析，世界状态由 [World](native-life/world.mjs) 写入和调度。生活资料工具按[授权范围](docs/PERSONA-AUTONOMY.md)提供，查看或按需读取不等于自动把全部资料加进上下文。写入失败、回执不明和模型补答分别记录，不能凭空重发或宣布已成功。

### 工单、搬家及 Windows

- **DSH**：[任务交换](services/tasks/README.md) 持久化工单、领取与完成；本机 Runner 和 [DSH 独立适配器](services/dsh-adapter/README.md) 走同一契约，不加载私人生活历史。认领不代表完成，超时或结果不明不自动重派。
- **合成回归与迁移**：[搬家 CLI](move/README.md)、[工作区盘点](docs/PROJECT-MAP.md#离线工具与验收)与[资产导入](assets/VAULT.md) 操作独立资料或显式选择的来源。归档、撤回和读回不能被下一次重试绕开。
- **启动、升级与回退**：[Windows 安装入口](installer/README.md) 提供 `Start/Stop/Update/Diagnose/Recover`、资料备份验包和 `RestorePrevious`。稳态只保留当前、上一成功程序位；中断恢复不是资料降级。退回旧程序时在另一目录恢复资料，原安装不做回写；不把真实日用根当验收目录。
- **验证**：`npm run test:host` 验三条实际宿主链路；[日用验收](acceptance/daily-life/README.md) 运行桌面、继承、跨渠道与七天合成场景。只读探针、真实界面、结构化业务结果和真实供应商行为不是同一级证据。
