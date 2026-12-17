# 诊断数据说明

## 已有信号（不要另造统计系统）

1. **请求/通话统计**：`native-runtime/request-audit.mjs` 在 `llm.chat` 与 `fetch` 边界产生事件，`schema:1`；阶段包括 `host-chat-before-provider-serialization`、`provider-http-json`（仅启用 wire 时）、`provider-usage`。`provider-usage` 带 `ok`、首 delta 类型、耗时、token/缓存指标；失败或未观测字段不补造。
2. **回合归属**：`continuity/cache-dashboard.mjs`（`openCacheDashboard`）按现有 `qx_cache_metrics` 表记录，使用库内密钥/会话/回复 ID 的 HMAC，不存明文聊天；`contextView` 按选中回复精确查找。`ARCHITECTURE.md` 记录了此链路。
3. **自动召回回执**：`memory-v08/auto-recall.mjs` 的 `createAutoRecallPolicy` 用 `recordAudit(receipt, scope)` 上报阶段 `auto-recall-policy`。`outcome` 实测有 `skipped`、`reference-only`、`empty`、`invalid-reference`、`over-budget`、`timeout`、`selection-unavailable`；`reason` 区分 `disabled`、`scope-not-attested`、`acknowledgement`、`owner-opt-out` 等。回执只说明策略层是否放行材料，**不证明模型看过或使用**，所以 `delivery:"not-observed"`。
4. **后台**：Codex 在 `ARCHITECTURE.md` 记录的 `qx_private_diary`、`qx_cache_metrics` 的 memory 请求、`qx_hip_runs` 分别给出日记、辅助审核、海马体整理的回执；本轮未改其格式。

## 记忆故障怎么读

| 用户现象 | 先看哪个信号 | 能得出 / 不能得出 |
| --- | --- | --- |
| 千星说不记得 | 本轮 contextView 的自动召回回执 + 实际请求上下文 | `skipped:disabled` = 开关/策略未启用；`empty` = 策略放行后下游无材料；`over-budget` = 预算不足；`timeout`/`selection-unavailable` = 外部/选择阶段失败；`reference-only` = 材料已作为参考返回，是否进最终请求及模型是否使用仍需对照请求记录，不能靠关键词判定 |
| 有信却说没有 | 信件专用路径（`inbox/letter` 工具读取）与召回不是同一条链路 | 自动召回未命中不等于信件不存在；要分别看能力是否启用、是否调用读信工具、工具结果 |
| 旧约定当当前约定 | 仲裁/生效版本与最终注入 | 过滤发生在仲裁/生命周期阶段，不在召回文案里；不要把旧摘要命中直接当当前事实 |

没有按每条候选分别保存“为什么被淘汰”的明细；命中的候选行已经过海马体生命周期与相关性筛选，下面只记录进入投影后的数量，不能反推早先排除了多少条或逐条原因。

## 逐轮记忆证据（已接入真实桌面回合）

数据流只有一条：既有业务点调用 `continuity/turn-scope.mjs:noteTurnEvidence` → 回合结束时 `native-bridge.finish` 把形成/写入回执写进同一回合 → `cache-dashboard.finish` 在已完成的 `qx_cache_metrics` 行附属保存归一化证据与诊断 → `contextView` 还原 → 本轮详情渲染。它不新增表、不重查记忆、不调模型。

- **来源与时间**：`turn-scope` 记录通道 `web`、接收时间、宿主与插件时钟。准入只记录已经进入该钩子并获准的桌面私人回合（`admitted`）；在钩子之前被拒、非私人、本地快捷回答或未开启观察的请求不会产生这份回执，不能从“没有记录”推断具体拒绝原因。
- **形成与写入**：`native-bridge.finish` 从既有 `extraction` 指针与写入回执记 `formation.entered/pending/failed`、`writes.written/updated/retiredOldFacts/failed`。`entered:true` 只表示进入形成队列，不代表每条都写成功；没有变化不自动等于故障。
- **召回**：`native-life/private-native.ts` 的投影函数记 `recall.executed/hits/filtered/injected/sources/policyOutcome` 与 `candidates.selected/budgetTrimmed/actuallyInput`。当前 `hits` 是 `hip.recall` 返回的候选行数；`filtered = hits - injected` 包含重复行与预算裁剪，不是仅指生命周期过滤；`budgetTrimmed` 是投影时因 410/720 字门限被裁掉的行数；`actuallyInput` 是追加到本轮插件参考材料的行数。字母、日记、约定、信件等来源是是否参与本轮投影的标记，不表示每一类都有命中。
- **语义与重排**：`memory/cloud.mjs` 通过可选 `report` 返回实际调用状态，`private-native.ts` 记 `semantic=attempted/used/failed/timeout/skipped/disabled` 与 `rerank=used/failed/timeout/skipped/disabled`。它表示云端这一步的结果；`used` 不证明最终答案采用。超时与外层 385 ms 兜底分别保留，尚不细分是 Embedding 还是 Rerank 超时以外的每个底层阶段。
- **工具**：`turn-scope` 包装宿主已有的 `input.qxToolActivity` 回调，记录工具名与 `completed/failed/interrupted` 生命周期。它没有工具参数、结果正文或逐工具耗时；`partial` 字段可被适配层表达，但当前生产事件没有产生它。
- **模型请求**：`native-runtime/request-audit.mjs` 在 wire 模式下，把适配层已向 `fetch` 提交的 POST 记为 `sent:true`；这证明请求交到了网络边界，不证明服务端收到。`completed` 来自 `llm.chat` 是否正常返回，失败/取消记 `false`。`wire=false` 时 `sent` 保持未知。
- **相关材料是否送达 / 模型是否采用**：目前两者都保持 `null`（未知）。运行时没有把召回条目内容与最终发出的请求做逐条对应，因此不能从“注入过”直接推出“最终请求包含了它”；更不根据回答措辞或关键词判断模型忽略材料。此前文档提到 `update-without-retirement`，当前函数并未输出该规则，更新事实本身也不能推出必须退休旧事实。

`diagnostics/memory-evidence.mjs` 只做归一化（`qx.memory-evidence.v2`）与线索推导：缺项为 `null`，实测的 0/false 保留；`diagnoseMemoryGap` 只列已观测检查点，例如形成积压、写入失败、召回超时、语义/重排失败或超时、命中全部未注入、预算裁剪足以解释未注入、工具失败/部分返回、请求未发送/未完成。预算裁剪与生命周期过滤分开提示，`modelUsedMaterial` 永远为 `null`。

## 本轮详情里的匿名导出

`native-runtime/qx-context-console.mjs` 在选中某一轮的详情底部显示以上回执，提供“复制匿名 JSON”“下载 JSON”“下载可读摘要（Markdown）”。服务端在保存到统计库前已把会话 ID、任务 ID 清空；匿名报告另去掉准入原因原文、来源字符串白名单外内容、工具参数与结果，只保留计数、枚举、耗时、模型请求名/实报名、工具定义与消息数、工具名与结果枚举、带版本与宿主 SHA 的关联编号。`correlationId` 是原会话/任务组合的短散列或既有服务端关联值，用于对齐同一轮，不含原始标识。

证据范围：`diagnostics/memory-evidence.test.mjs`、`continuity/tests/cache-dashboard.test.mjs` 验证合成回执、跨重开持久化与隐私；真实 Edge 159 针对同一 `contextConsole` 代码与合成页验证了渲染、复制、两种下载、390px 窄屏无横向溢出（当时脚本与截图属于本机审计证据，未随公开快照附带）。**没有**在真实 WhaleLife 业务数据库注入以下故障做端到端验收：信件存在但未命中、已撤回记忆、真实向量/重排超时、真实上下文预算不足、跨会话越权读取和真实模型忽略材料。本轮真实回归中也没有发出云端模型请求。

## 隐私边界

- 诊断输出默认只留数值、ID 的 HMAC、阶段、原因枚举和耗时；不写原始聊天、信件正文、工具参数、密钥。
- 自动召回的设计只做策略/回执，不额外调用模型。
- 逐轮导出的输入只来自已发生的 dashboard 回执；缺字段标 `unknown`，本地详情可见的汇总也不含原始正文。
