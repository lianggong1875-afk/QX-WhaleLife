# 千星日用架构

以本公开快照的工作树为准；自维护 WhaleLife 宿主的配对提交与源码树只看 [desktop-release.json](desktop-release.json)。规划见 [目标架构](ARCHITECTURE-TARGET.md)，当前状态见 [STATUS](STATUS.md)。

## 一轮私聊怎样走

1. WhaleLife 原生输入栏通过 WebSocket 提交消息。宿主给本次回复分配 assistantMessageId，管理流式输出、停止、落盘和重连。
2. [turn-scope](continuity/turn-scope.mjs) 建立当前私聊范围。[native-bridge](continuity/native-bridge.mjs) 接入历史策略、交接、引用和生活插件。部分本地直答不调用模型。
3. 可用的历史和工具经过宿主组装。[request-audit](native-runtime/request-audit.mjs) 在适配器边界按请求统计组成与用量。一次回复经过工具后可再发多次请求。
4. [cache-dashboard](continuity/cache-dashboard.mjs) 按回合汇总请求，沿用 qx_cache_metrics。用库内密钥、会话和回复 ID 计算 HMAC，保存在原有 JSON 中。界面按当前会话和选中回复精确查找，重启后仍可使用。不会按时间猜测归属。
5. 配对宿主 `core/ui/app.js` 的上下文界面从已有桌面接口读取统计。查看详情不触发生成、记忆重排或补记，不把调试信息加回对话。历史关闭时不提供记录。

## 责任分区

| 范围 | 谁决定结果 | 出问题先查什么 |
| --- | --- | --- |
| Core · 回合 | 宿主 core/web.ts、session.ts 与 turn-scope | 消息身份、队列、停止和最终落盘 |
| Context · 上下文 | native-bridge、request-audit、cache-dashboard | 组装、压缩、请求预算、计划与实发差异 |
| Memory · 事实 | [仲裁](continuity/arbiter.mjs)、[海马体](continuity/hippocampus.mjs)、[云检索](memory/cloud.mjs) | 原始来源、事实版本、撤回、作用域和候选排序 |
| Life · 后台 | [生活任务](native-life/private-native.ts)、[日记](life/private-cycle.mjs)、[审核](native-life/continuity-native.ts) | 到期时间、暂停、实际写入、调用回执 |
| Adapters · 接入 | WhaleLife 宿主 `core/web.ts`、`session.ts`、`qx-bridge.ts`；QX [范围](continuity/turn-scope.mjs)、[native-bridge](continuity/native-bridge.mjs) 与桌面/渠道界面 | 宿主 pin、消息映射、按钮、路由授权和桥接返回值 |

这些分区用来定位改动。保留现有目录。工程结果需要进入生活对话时，只交付相关结果与出处，工程日志留在工作会话。工具回执和后台检查不代表千夏说过的话。

千星自己的桌面私人会话按「完全权限」默认长期授权使用生活资料与计划工具；可在现有工作区配置中切到只读的工作区范围。详见 [人格自主权与生活权限](docs/PERSONA-AUTONOMY.md)。明确拒绝、主人暂停与范围限制仍优先，短回复不会关闭按需工具。

## 后台如何核对

会话与上下文页按时间合并最近 20 条日记状态、辅助审核回执和整理记录。日记读取 qx_private_diary 当前状态及尝试时间，撤回后显示已撤回。审核读取 qx_cache_metrics 中的 memory 请求，成功仅代表模型调用完成。整理读取 qx_hip_runs，显示新增、更新、归档数量。三类数据为本机主人范围，不能归因于当前这句聊天。

沿用各来源保留规则。请求统计查询最近 30 个自然日，原表按容量定期清理。没有单独日志数据库、轮询器或第二份聊天正文。计时器空检查、普通插件异常和所有外部服务调用不在此列表内。

## 运行状态与生命周期归属

- 生活调度的唯一运行状态由 [world 调度器](native-life/world.mjs) 持有：`stopped / waiting / running / retrying` 以及最近真实失败的原因和时间。宿主接口的 `schedulerFault` 只从该状态派生；重试成功后无需外部清标志。不要在入口或页面另存一份健康布尔值，也不要靠轮询同步。失败等待按既有 1/5/15/30/60 分钟重试，忙碌只会延后本轮，正常停止会释放定时器。
- [入口](native-life/index.ts) 只做配置读取、共享资源打开、服务创建、路由与生命周期注册。记忆仲裁先打开；语义快照直接读已打开的记忆会话，资产从纯数据面取得对象后再挂页面；私聊用同一个仲裁对象初始化连续性、语义工具和路由，最后启动随私聊循环触发的收尾回调。路由挂载不再要求“先有一个稍后才会赋值的变量”。
- 私有调用注册表维护的延迟回调，必须有明确的首次调用阶段和所有者；能用参数传入的对象不要放到共享闭包。清理留在打开资源的那一层：资产面持有金库、节律和快照状态，页面挂载只登记路由；私聊的 60 秒循环由 `startIdleCycle` 启动并登记清理；海马体设置保存后立即刷新已注册的语义工具说明。

## 检索决策

保留当前统一仲裁、向量候选和重排。暂不引入 SAG 或自写扩展。依据和局限见 [独立复核的历史提交](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/7f014ef4237beeced90465b60e7b56b8ed6d6ab0/QX-WhaleLife/docs/archive/SAG-REVIEW.md)。

## 插件扩展与解耦边界

1. **新增独立功能（推荐且已实测解耦）**：以 WhaleLife 原生隔离插件形态放入 `<data>/host/plugins/<plugin-id>/`（仅需 `plugin.yaml` + `index.ts`）。宿主以独立隔离进程 (`PluginProcess`) 加载，通过 `ctx.tools.register` / `ctx.web.api` 注册工具与接口，零改动主程序源码；宿主负责启停与卸载程序；插件资料按各自的保留规则处理，不能用卸载程序代替删除资料。
2. **QX 注册表能力包**：通过 `/plugins/qx-life/registry`（`qx-registry-v10.sqlite`）按现有入口安装、启停、调用与卸载声明式数据能力包。「能力」页也可停用公开聊天查询，不会停用资料页手动 B 站查阅。
3. **内置 `qx-life` 边界（历史现状，需诚实知晓）**：[native-life/index.ts](native-life/index.ts) 目前将核心生活子模块（`world` / `qq` / `private` / `assets` / `starmap` / `gallery` / `thoughts` / `novel` 等）装配在同一个受管插件中，由 [program-integrity.mjs](native-runtime/program-integrity.mjs) 核对受管文件清单和指纹。因此后续新增独立功能**禁止继续塞进 `native-life/index.ts`**，应做成独立 WhaleLife 插件。
4. **回退与数据兼容约束**：`life6_activity` 必须维持 9 列结构，来源引用存放于独立伴生表 `life6_origin`，确保新旧宿主升级与回退双向兼容；`onebot.mjs` 仅允许导入 `node:*` 与 `./onebot-store.mjs` 以兼容扁平部署布局。

## 宿主边界与来源

启动时源码替换已经清零：宿主直接拥有聊天附件、模型身份回执、提示层、输入恢复、工具活动与控制台页面；QX 不再安装 `registerHooks`。当前盘点、提交配对与桥接边界见 [HOST-INTEGRATION](docs/HOST-INTEGRATION.md)；维护流程见 [HOST-MAINTENANCE](docs/HOST-MAINTENANCE.md)；工程取舍见 [DEVELOPMENT-PRINCIPLES](docs/DEVELOPMENT-PRINCIPLES.md)。第一次基线盘点保留在 [架构审计的历史提交](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/7f014ef4237beeced90465b60e7b56b8ed6d6ab0/QX-WhaleLife/docs/archive/ARCHITECTURE-AUDIT.md) 作为历史快照，其中 202 条旧替换计数不代表当前。数据归属见 [DATA-OWNERSHIP](docs/DATA-OWNERSHIP.md)；扩展与诊断见 [EXTENSION-GUIDE](docs/EXTENSION-GUIDE.md)、[DIAGNOSTICS](docs/DIAGNOSTICS.md)。本文件仍以实际调用路径为准，以上专题文档不宣称未验证的链路。
