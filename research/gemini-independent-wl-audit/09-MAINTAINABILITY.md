# 软件工程、复杂度与技术债审查（09-MAINTAINABILITY.md）

> **审查对象**：最新主干 Object B（`34a3f38d` + 配对宿主 `52561566`）全量结构，并对照旧日用基线 Object A（`6bd4486` + `0338acc`）及最近 6 个 PR 的工程演变。
> **审查原则**：本项目是**单人长期使用的个人 AI 陪伴系统**；不以代码行数机械判优劣，严格区分真正的技术债与有现实故障/需求支撑的必要工程约束。

---

## 一、全库规模与结构体检（Object B `34a3f38` 实测）

| 类别 | 文件数 | 总行数 | 关键结构特征 |
|---|---:|---:|---|
| 生产脚本/代码（含 `room.bundle.js`、`host-trials`） | 261 | 65,646 | 核心逻辑集中在 12 个 600–1,200 行大文件（`qq-turn.mjs` 641、`private-tools.mjs` 644、`private-native.ts` 662、`onebot.mjs` 709、`world.mjs` 813、`private-cycle.mjs` 897、`qq.js` 1,174、`private-ui.js` 1,206） |
| 宿主补丁（`host/patches/*.patch`） | 4 | **15,166** | 本项目已拥有自主修改宿主源码的权利，却仍维护 1.5 万行四分片 patch + 树 SHA 双校验机制 |
| 测试与研究脚本（`*.test.*`、`acceptance/`、`dialogue-study/`） | 203 | **44,993** | 测试/生产行比达 **0.69**（不含 `host-trials` 2,219 行）；单 PR #40 + #41 仅 ~305 行生产改动就新增 **1,351 行测试（4.4:1）** |
| Markdown 文档 | 92 | 4,703 | 规范、试跑、盲评、复验、历史迁移文档分散，缺乏单一“当前真值”维护入口 |

---

## 二、七大核心工程复杂度与反模式（具体代码实例）

### 1. 同一职责的双套实现：桌面聊天引擎 vs QQ 聊天引擎
- **现状**：桌面私聊走宿主 `core/agent.ts` + `core/context-material.ts` + `host/memory/sessions/web_*/episodes/*.jsonl`；QQ 私聊在 `QX-WhaleLife/native-life/qq-turn.mjs`（641 行）+ `onebot.mjs`（709 行）+ `qx-qq-receipts.sqlite` 里从零重写了另一套历史加载、预算裁剪、记忆注入、工具循环、语义整理和消息存储。
- **恶果**：PR #39 修复了 QQ `meaningFrame` 重复原话，却遗漏了桌面（`S01/S06/S12` 仍 `dupUser=2`）；PR #38 给桌面加上了 WB 推理档位选择器，QQ 却没有；`private-native.ts:100` 硬编码 `semanticQueue('web', 12)` 导致 QQ 队列永久积压 24/35；每日日记只读桌面 JSONL 不读 QQ SQLite。**每修一个渠道，另一个渠道自动失步。**

### 2. 名义上的插件化，实际上的双向硬编码强耦合
- **证据**：
  - 宿主 `core/runtime.ts:321` 直接硬编码 `id === "qx-life" && value.qxPrompts ? value.qxPrompts.direct(...) : options`；
  - `qx-life` 又深度依赖宿主内部的 `projectCompletedDialogue`、`qxPrompts`、私密会话路径格式 `web_[a-f0-9]{32}`；
  - 反过来，因为 `qx-life` 挂在 `plugin-process-relay.ts` 子进程运行，导致 `private-context.mjs` 调用的 `noteTurnEvidence()` 与宿主主进程的 `AsyncLocalStorage` 断链，**24/24 条 `qx_cache_metrics` 诊断记录全部 `recall: null`**！
- **结论**：当前“插件进程隔离”对 `qx-life` 自身**既没有换来解耦（宿主到处写死 `qx-life` 特判），又破坏了跨进程观测与同步上下文共享**，同时对真正的第三方插件来说，反而把宿主核心接口弄得复杂难懂。

### 3. 用脆弱的自然语言正则取代模型判断与能力声明
- **具体案例**：
  1. `qq-tide.mjs`：用硬编码情绪/关键词正则扫描用户消息更新想念度事件，**真实运行至今 `eventCount = 0`（从未命中一条！）**，却靠 4× 季节乘子把状态推到“难耐”注入每轮 system prompt。
  2. `qq-turn.mjs:550`：`isThinkingModel` 在旧版用 `/^deepseek|glm-5/i` 猜思考模型，遇到 `wb/deepseek-*` 就误截 480 tok；PR #40 改成 `/deepseek|glm-5|gemini-2\.5|gemini-3/i` 仍只是临时补丁，换用 Claude/Qwen 思考模型仍会复发。
  3. `onebot.mjs` DSML 清洗正则：漏写标签前可选空白 `\s*`，导致 12/21 QQ #5 把 `</｜｜DSML｜｜ invoke>` 原样发给真人。
  4. `migration/recall.mjs`：`isAmbientAcknowledgement`、`isNoRecallTurn`、`looksEngineering`、`cues` 等大量中文短语正则，维护成本高且易误杀/漏杀。

### 4. 为假设风险构建的超重防御与级联失效陷阱
- **典型反例（A 级灾害）**：`qq-turn.mjs:520` `seenHistoryRefs = mergeRefs(seenHistoryRefs, lastHistoryRefs)` + `private-context.mjs:368` `recallRefsValid()`。
  - **初衷**：防止已被用户撤回的记忆通过旧助手回复“幽灵回流”。
  - **过度设计后果**：把“引用集合”做成**跨轮传递闭包（滚雪球）**且把“正常修订更新版本号”与“主人主动撤回隐私”一视同仁！结果只要盘中正常修订 1 条偏好，前 17 轮千星回复全部被静默清空，直接毁掉了 12/21 的正常对话。
- **同类反例**：`qq-turn.mjs` 用 `sha256(qx.md)` 作为 QQ 回放 `scope`，改一个标点清空全部历史；`fitQQHistory` 为兼容 `"quoted"` 在每删 1 对历史时循环重新序列化整包 JSON。

### 5. 15,166 行宿主补丁税（Patch Tax）
- 本项目已经明确“**拥有自主修改宿主源码的权利，不需要优先考虑兼容原始上游的后续更新**”。
- 但当前仓库仍把宿主改动保存在 `host/patches/{runtime,ui,distribution,tests}.patch`（共 15,166 行），每次改一行 `core/model-config.ts` 或 `core/runtime.ts`（如 PR #38、PR #39），都要重建整个宿主、重新导出 patch、重新计算 `desktop-release.json` 的 `whaleLifeCommit` / `whaleLifeTree` 以及 `dialogue-study/native-frames.mjs` 的 `FILE_DIGEST`！
- 这是**巨大的纯摩擦成本**，直接阻碍了对 `core/llm.ts`（`"quoted"` 协议）等核心宿主问题的快速迭代。

### 6. 测试膨胀与“绿灯幻觉”
- 全库已有 **44,993 行测试**，最近 PR #40 + #41 又一次塞进 **1,351 行**（其中 `ui-loading-and-escape.test.mjs` 仅为了测 5 个前端加载/转义小修，就手搓了近 300 行伪 DOM 引擎）。
- **但高测试行数 ≠ 高可信度**：
  - `release-evidence.json` 280 项全绿，`actualWindowsTested: false`、`paidRequests: 0`、`humanBlindGrades: null`；
  - PR #39 的 `CROSS-PERSONA-BIRTHDAY` 测试全绿，却用 `kind='event'` + 显式 `{ criteria: { subject: 'persona' } }` **绕过了真实日用里 `matchesClaim` 默认过滤千星生日的 Bug**；
  - 280+ 条测试全部通过的情况下，真实 QQ 首日依然发生了 DSML 泄漏、4 连 0 字失败、17/26 历史被抹除、24/35 语义队列永久 `pending`。

### 7. 沉睡/空转模块与历史遗留数据堆积
- `native-life/host/` 下存在 **10 个近空或历史遗留 SQLite 库**；
- `qx_expression` 表为 0 行，但 `samples=1` 仍使 `turn-scope` 链路保持激活；
- 海马体定期整理运行 7 次，产出 **0 新增 / 0 更新 / 0 归档**；
- `dialogue-study/`（v0.11 实验室）绑定已过时的 `1e68207` 摘要校验，在日常开发中几乎只剩“每次改宿主都要跟着改一行 `FILE_DIGEST`”的负担。

---

## 三、技术债 A / B / C / D 四级分类清单

### A 类：已经直接影响实际聊天与用户体验（必须立即处理）
1. **WB 代理触发 `"quoted"` 历史折叠**（`core/llm.ts:thinkingHistoryProtocol`）——破坏原生角色结构、令 KV 缓存从 95% 跌至 0%–58%。
2. **QQ `recallRefsValid` 滚雪球清空助手历史**（`qq-turn.mjs:520`、`private-context.mjs:368`）——实测抹除 12/21 对话 17/26 条回复。
3. **`onebot.mjs` DSML 清洗正则漏匹配前导空格**——导致原始工具标签发给真人 QQ。
4. **`matchesClaim` 默认过滤 `subject='persona'` 的 `history`/`event`**（`migration/recall.mjs:218`）——导致千星生日等个人史自动召回不可见。
5. **`private-native.ts:100` 硬编码 `semanticQueue('web', 12)`**——导致 24/35 QQ 语义回执永久 `pending`。
6. **桌面 7 工具常驻 + `qx_life_plan` 高频误触 + ~6,700 tok 脚手架**——导致平均 2.24 次请求/轮、首字 p90 7.25s 与高额费用。
7. **`qx.md` 原始文本 SHA-256 绑定 QQ 回放 `scope`**——改 1 个标点清零全部 QQ 对话历史。
8. **每日日记断链**（不读 `qx.md`、不读 QQ 聊天、全 `system` 角色、4 次仅 1 次成功）。

### B 类：已经显著影响后续维护与故障排查（应尽快整理）
1. **跨进程 `AsyncLocalStorage` 断链**（`private-context.mjs` vs 宿主进程）——24/24 条诊断遥测 `recall=null`，出问题根本看不见召回了什么。
2. **15,166 行四分片宿主 patch + 三处哈希同步机制**（`host/patches/` + `desktop-release.json` + `native-frames.mjs`）——改宿主像拆炸弹。
3. **桌面与 QQ 两套割裂的聊天/整理/预算实现**（`qq-turn.mjs` + `qx-prompts.mjs` vs 宿主 `core/agent.ts`）——改一处漏一处。
4. **测试膨胀与伪 DOM 维护债**（44,993 行测试，含 715 行自制 DOM 单测 `ui-loading-and-escape.test.mjs`），且验收指标偏向离线结构断言而非真实故障防线。
5. **92 份分散 Markdown 文档**——新维护者很难分清哪些是现行设计、哪些是废弃研究。

### C 类：暂时没有明显影响，但值得后续整理
1. `native-life/host/` 下 10 个近空遗留 SQLite 数据库与旧迁移代码（`migration/` 历史兼容分支）。
2. `qq-tide.mjs` 0 命中的情绪正则与 4× 季节乘子（当前仅多占 ~90 tok，但长期会产生莫名其妙的“难耐”情绪污染）。
3. `qq.js` 多处重复的 `btn.disabled = true / try / finally` 模板代码，及 `starmap.js` / `private-ui.js` / `gallery-ui.js` 三个千行级前端单文件。
4. `dialogue-study/` 旧实验室与 `tools/language-audit/` 历史脚本的归档收口。
5. `qx_expression` 0 行空表对应的常驻 `turn-scope` 检查。

### D 类：正常必要工程实现，不应被误判为技术债（必须保留）
1. **单事实源账本 `qx_memories` + 不可变变更日志 `qx_memory_changes` + `qx_rulings`**：审计清晰、支持撤回与冷重启一致，是整个项目最扎实的工程底座。
2. **PR #40 的安全与生命周期修复**：SSRF 逐跳重定向检查、`Promise.race` 败者防未捕获异常、`reschedule` 自然语言时间解析、409 乐观锁冲突区分、原子写 `.tmp` 清理。
3. **PR #38 的 WB 推理档位发现与 `reasoning_can_disable` 约束**：精准、简洁、无副作用。
4. **PR #41 的前端首次失败态与按钮防卡死恢复**：生产代码直接提升日用可用性。
5. **所有权绑定固定 ID `qx`、`transfer` 模型切换策略、插件开关非破坏性暂停、QQ 回执三态（`sent`/`noted`/`not_sent`）与不伪造送达确认**：均来自真实故障与合理产品边界，绝不应为了省行数而删掉。

---

## 四、建议删除与建议新增组件的逐项论证

### 4.1 建议直接删除或大幅删减的旧实现

| 待删对象 | 实际调用关系 | 删除影响 | 替代方案 |
|---|---|---|---|
| **1. `qq-turn.mjs:520` 的 `seenHistoryRefs` 滚雪球传递闭包** | 仅被 `qq-turn.mjs` 内部用来写入 `qq_bodies.revision.refs` 并供 `privateHistory` 校验 | **消除 17/26 助手回复被连锁清空的灾难性缺陷**；仅失去“前轮曾引用过某条后来被正常修订的事实就隐藏此后全部回复”的过度防线 | 仅记录**当轮直接由 `qx_read_local_memory` / 自动召回注入的 `refs`**，且 `recallRefsValid` **只拦截被主人显式 `withdrawn`/`evicted` 的隐私记忆**，绝不因正常 `revise` 版本号变化而抹除历史对话 |
| **2. `qq-turn.mjs` 用原始 `sha256(qx.md)` 做 `scope` 隔离** | `privateHistory()` 读取历史时按 `scope` 过滤 | 改 `qx.md` 一个标点不再一夜失忆；不影响群聊与主人隔离 | `scope` 绑定固定 `owner:qx`（或由用户显式点击“新开一段 QQ 对话”才递增 `conversationEpoch`） |
| **3. `qq-tide.mjs` 情绪正则与 4× 季节乘子注入**（或默认关闭） | `qq-turn.mjs` 每轮拉取 `prompt` 作为一条独立 `system` 消息 | 省 ~90 tok/轮，消除“0 命中却凭时间算成难耐”的虚假情绪注入；不影响主动问候定时机制 | 主动联系仅保留简单的安静时段 + 间隔阈值；情绪由模型从真实对话上下文自然延续 |
| **4. 桌面普通闲聊轮次的 `qx_life_plan` / `qx_skill` / `qx_review_candidates` 默认工具暴露** | 宿主 `core/agent.ts` 每轮把全部 7 个工具 JSON 塞入 `tools` | 减少 30%–40% 无谓工具续轮（3000/900 轮实测 `qx_life_plan` 被误触 390 次）与 ~1,500+ tok 脚手架 | 普通闲聊只保留最小只读查记忆工具（或按需/轻量路由挂载），生活计划与技能改由显式面板或明确意图触发 |
| **5. `host/patches/` 补丁工作流 + `dialogue-study/` 宿主摘要锁**（若采用方案 B/C） | 仅构建/发版/测试时被 `host/prepare.mjs` 与 `native-frames.mjs` 调用 | 消除每次改宿主必须同步 4 个 patch 和 3 处哈希的沉重摩擦 | 将已获自主修改权的 WhaleLife 宿主直接合入单仓库（或 git submodule 固定分支）直接维护 |
| **6. `qx_expression` 0 行表的常驻 `turn-scope` 检查与 10 个近空遗留 DB 的运行时探测** | 启动/每轮轻量探测 | 降低启动与排障认知负担，无任何活跃用户数据丢失（先离线只读备份） | 仅保留 `qx-memory.sqlite`、`qx-qq-receipts.sqlite` 与宿主会话存储三处清晰数据源 |

### 4.2 建议谨慎新增的最小能力（严控维护成本）

| 建议新增能力 | 当前缺失了什么 | 为什么现有实现不能承担 | 新增成本与未来维护负担 |
|---|---|---|---|
| **1. 单一可观测的 Wire 诊断快照（最近 20 轮脱敏摘要）** | 跨进程 `AsyncLocalStorage` 断链导致 `qx_cache_metrics` 全是 `recall=null`，且无 QQ 最终请求结构记录 | 当前诊断散落于宿主日志、SQLite 遥测（断链）和回执 JSON（无 `messages` 形状），出问题无法 1 分钟定位 | ~60 行纯数据记录（写在 `core/llm.ts` 发出前只记角色序列、各块字节/token、协议 `native/quoted`、缓存命中率、召回 ID 列表，不落原文）；维护成本极低 |
| **2. 面向 WB/兼容思考模型的历史协议策略（允许显式配置 `native` 或持久化 `reasoning_content`）** | `core/llm.ts:thinkingHistoryProtocol()` 仅硬编码白名单 `https://api.deepseek.com` | 现有白名单把本机 WB 代理全部打入 `"quoted"`，导致 0 历史 `assistant` 与缓存腰斩 | 若 WB 支持多轮不带旧 `reasoning_content`（或仅清旧轮 `reasoning_content`），仅需 ~20 行配置化协议选项 + 10 行发前探针；维护成本极低 |
| **3. 跨渠道共享“最近对话摘要”桥接（桌面 ↔ QQ + 日记读 QQ）** | 桌面、QQ、日记三方互相看不见对方的近期交流 | 三个模块各自直读不同物理存储，没有统一的“近 24 小时跨渠道对话读取接口” | ~80 行只读聚合函数 `readRecentOwnerDialogue({ since, limit })` 统一读桌面 JSONL + `qq_bodies`；让每日日记和跨渠道恢复共用同一函数，维护负担极小 |
