# 责任地图（接口规划与现状审计，2026-12-17）

本表描述现有代码归属与建议边界，不表示下面每个"建议"都已重构完成。两条正在修复的业务线（聊天/时钟/念头/信件/继承 与 记忆形成/事实版本/时间语义/召回）优先持有各自业务逻辑；本轮不改它们的业务规则。

| 区域 | 拥有的数据 | 有权写入 | 允许读取 | 公共入口 | 订阅事件 | 提供能力 | 禁止承担 | 异常先查 | 测试责任 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Core | 会话身份、回合、模型路由状态、流式/取消、宿主消息 | 宿主消息落盘、回合状态、模型切换事件 | 渠道映射后的会话、当前模型 | 宿主 `session.ts/web.ts/llm.ts/runtime.ts`；QX 只经 `turn-scope` 读当前范围 | 渠道消息、停止/取消、模型切换 | 收发消息、停止、取消、工具生命周期 | 信件语义、绘画、记忆内容判断、生活事件 | 回合是否建立、是否停止、模型是否真正返回/落盘；`native-runtime/qx-memory-authority.mjs` 对应覆盖 | 宿主集成测试由宿主/QX 验收脚本负责；不把业务单测伪装成真实浏览器/真模 |
| Context | 提示词组成、历史窗口、工具定义选择、预算、压缩/交接 | 本轮系统/参考材料（宿主落盘由 Core） | 已授权当前会话、记忆材料、工具声明、人格 | `ctx.sessions.registerContextProvider`；`native-bridge.prepare`；`request-audit.summarizeRequest/contextComposition` | 新会话/压缩后/换模型/长间隔/工程结束 | 组装最终请求、统计来源、跟踪交接 | 产生记忆事实、解析信件内容、决定模型是否记得 | 最终请求是否含材料看 `request-audit`/dashboard contextView；自动召回回执看 `auto-recall` | `continuity/tests`、`context-audit-v10`、`verify-v11/v12`（合成；非真模体验） |
| Memory | 长期事实、关系、偏好、约定、版本、候选、向量索引、日记/审核/海马体回执 | 经 `ctx.memory` 工具和统一仲裁写 `qx-memory.sqlite`；日记/审核各自表；撤回/失效走版本规则 | 当前/历史事实、原始来源、候选、证据；不得跨范围读 | `ctx.memory.readSession/localFacts`；`continuity/arbiter.mjs`、`hippocampus.mjs`、`extract.mjs`、`memory/cloud.mjs`、`memory-v05~v08` | 用户消息完成后的提取、整理/同步后台、审核动作 | 提取、仲裁、当前/历史筛选、召回、重排、失效撤回 | 渠道鉴权之外的会话身份、聊天流式、宿主停止、信件读取 UI | 先看候选是否形成、是否准入、是否写入/更新、旧事实是否退休、向量/重排状态、最终注入；`diagnostics/memory-evidence.mjs` 只归一化已有回执 | `memory-v05~v08`、`continuity/tests/{arbiter,hippocampus}`、`verify-v12`（合成）；真模型由真实测试窗口负责 |
| Life | 世界状态、小屋/菜圃、念头、日程、生活事件、主动联系状态 | `qx-world-v06.sqlite`（`world-v06.mjs`）、念头/日程动作；主动联系只经 `thought-native.ts→mountThoughts` 的发送口 | 世界时钟、主人批准的计划、私有来源、相关念头 | `createLifeEngine/createLifeScheduler`；`mountPrivate` 的背景循环；`mountThoughts` | 宿主空闲/定时唤醒/消息后触发 | 自主生活、整理、日记触发、主动联系 | 把生活事件写成用户消息；重复调度；主动联系 KPI | 调度器是否单例、任务是否到期/已取消、是否被允许联系、工具是否完成 | `life/*`、`native-life/thought*` 关联测试、`verify-v13` 生活验收（注意符号时钟必须覆盖 worker） |
| Capabilities | 每个功能自己的数据（样例：收藏夹小 JSON 文件） | 自己独占文件/表；不写记忆库 | 自己的数据 + 显式传入的会话范围 | `capabilities/*/index.mjs` 的 `mount(ctx,{dataRoot})`；工具 `ctx.tools.registerTransient`；`capabilities/catalog.mjs` | 由功能自己订阅；宿主卸载走 `dispose` | 声明 id/名称/工具/存储/诊断；按需清单 `capability_list` | 改聊天核心、其他功能数据、通用插件平台/微服务 | 工具是否注册/注销、数据文件是否可读写、诊断计数；样例仅主人私聊可写 | 功能自测（`capabilities/bookmarks/bookmarks.test.mjs`）；部署清单由 `assets/tests/vault.test.mjs` 等覆盖 |
| Adapters | 宿主/QQ/DSH/模型/Embedding/Rerank/NovelAI 的协议转换状态 | 只写协议适配状态；业务数据由责任方写 | 外部响应字段、规范化后的会话/模型配置；密钥只在配置/调用内 | `native-runtime/*`（宿主接线/start）、`qq-native.ts`/`onebot.mjs`、`services/dsh-adapter`、`memory/cloud.mjs` 的供应商部分 | 宿主生命周期、渠道连接/重连 | 把外部格式故障在入口转换、发真实请求并记录用量 | 判断记忆该不该生效、写日记/事实、改人格 | 请求是否发出/返回、超时、密钥/地址配置是否有效、渠道映射是否正确；见 `request-audit`、start 错误码 | `native-runtime.test.mjs`、`onebot.test.mjs`、网关测试（合成供应商；非真实云端） |
| Diagnostics | 已发生的请求/回合统计、审计事件、策略回执、证据视图 | 只写统计/审计，不写人格、事实、原始聊天；`qx_cache_metrics` 由 dashboard 保留 | 既有回执/统计、按 HMAC 映射的会话/回复；禁止复制正文/密钥 | `installRequestAudit`、`openCacheDashboard`、`auto-recall` 的 `recordAudit`、`diagnostics/memory-evidence.mjs` | 消费适配器/召回/后台事件，不反向触发业务 | 汇总本轮、后台回执、记忆证据归一化与缺口诊断 | 重复模型/检索调用、改业务状态、自动判断"模型忽略" | 数据是否缺（unknown）还是观测为 0；阶段 `state/outcome/reason` | `tests/cache-dashboard.test.mjs`、`diagnostics/memory-evidence.test.mjs`（合成回执） |
| Migration | DSH/旧版本导入的原始资料、迁移记录、旧基线清单 | 迁移目标库（受控）；不写日用库 | 旧数据源、映射表、迁移清单 | `migration/*`、`migration-v07/v10`、`migration/v10`；`native-life/assets-native.ts` 的导入入口 | 安装/升级/手动恢复 | 导入旧资料、规范化、资产迁移、回滚验证 | 日常聊天意图判断、信件读取业务、当前对话路由 | 源是否存在、格式版本、是否已迁移、导入失败行；`migration/workspace-notes.mjs` 的日常识别是待拆耦合 | `migration/*.test.mjs`、`migration-v*/`、升级/回滚测试（依赖旧基线时需提供夹具，未提供则 skip） |
| UI | 页面展示状态、草稿/选择态；不拥有业务事实 | 只写 UI 状态与用户明确提交的动作 | 诊断 API、生活/画廊/信件/记忆等授权视图 | `native-life/index.ts` 的 `ctx.web.page/api`；`private-ui.js`、`life.js`、`thought-ui.js`、`novel-ui.js`、`qq.js`、`registry-ui.js`、`continuity-ui.js` | 用户交互事件、页面刷新 | 原生风格聊天内页面/设置/详情视图 | 另起独立聊天前端、在正常聊天常驻工程统计、伪造业务结果 | 路由/API 返回码、选中回复/会话是否对得上、空/失败状态是否真实 | 真实浏览器验收单独归类；合成 DOM/模块测试不能写成真实桌面体验 |

## 跨区规则

- 会话身份由 Core/适配器在边界确认；Memory/Life/Capabilities 使用规范化 session，不再各自造一套身份判断（确因异步失效的必要复核除外）。
- 可观测性只消费已经发生的事实；任何"模型忽略材料"只能标待分析，不从关键词猜测。
- 后台形成/整理/日记不冒充用户发言，不直接写人格；写入长期事实只经 Memory 的统一仲裁。
- 共享业务模块上的架构改动等待业务修复分支完成后集成；本轮对 `native-life/index.ts` 只加 opt-in 能力挂载，没有改上述六个共享业务文件。
