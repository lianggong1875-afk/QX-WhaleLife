# 千星日用架构

以本公开快照的工作树为准，使用自维护 WhaleLife 宿主 `4256ee76301dc81163970925771d4ece925d2b23`（配对唯一来源为 [desktop-release.json](desktop-release.json)）。规划见 [目标架构](ARCHITECTURE-TARGET.md)，当前状态见 [STATUS](STATUS.md)。

## 一轮私聊怎样走

1. WhaleLife 原生输入栏通过 WebSocket 提交消息。宿主给本次回复分配 assistantMessageId，管理流式输出、停止、落盘和重连。
2. [turn-scope](continuity/turn-scope.mjs) 建立当前私聊范围。[native-bridge](continuity/native-bridge.mjs) 接入历史策略、交接、引用和生活插件。部分本地直答不调用模型。
3. 可用的历史和工具经过宿主组装。[request-audit](native-runtime/request-audit.mjs) 在适配器边界按请求统计组成与用量。一次回复经过工具后可再发多次请求。
4. [cache-dashboard](continuity/cache-dashboard.mjs) 按回合汇总请求，沿用 qx_cache_metrics。用库内密钥、会话和回复 ID 计算 HMAC，保存在原有 JSON 中。界面按当前会话和选中回复精确查找，重启后仍可使用。不会按时间猜测归属。
5. [上下文界面](native-runtime/qx-context-console.mjs) 从已有桌面接口读取统计。查看详情不触发生成、记忆重排或补记，不把调试信息加回对话。历史关闭时不提供记录。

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

## 检索决策

保留当前统一仲裁、向量候选和重排。暂不引入 SAG 或自写扩展。依据和局限见 [独立复核](docs/archive/SAG-REVIEW.md)。

## 2026-12-17 宿主自主化重构

启动时源码替换已经清零：宿主直接拥有聊天附件、模型身份回执、提示层、输入恢复、工具活动与控制台页面；QX 不再安装 `registerHooks`。当前盘点、提交配对与桥接边界见 [HOST-INTEGRATION](docs/HOST-INTEGRATION.md)；维护流程见 [HOST-MAINTENANCE](docs/HOST-MAINTENANCE.md)；工程取舍见 [DEVELOPMENT-PRINCIPLES](docs/DEVELOPMENT-PRINCIPLES.md)。第一次基线盘点保留在 [架构审计](docs/archive/ARCHITECTURE-AUDIT.md) 作为历史快照，其中 202 条旧替换计数不代表当前。数据归属见 [DATA-OWNERSHIP](docs/DATA-OWNERSHIP.md)；扩展与诊断见 [EXTENSION-GUIDE](docs/EXTENSION-GUIDE.md)、[DIAGNOSTICS](docs/DIAGNOSTICS.md)。本文件仍以实际调用路径为准，以上专题文档不宣称未验证的链路。
