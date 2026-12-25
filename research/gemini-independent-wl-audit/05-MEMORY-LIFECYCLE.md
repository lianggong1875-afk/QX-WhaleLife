# 05. 第四阶段：记忆系统真实生命周期独立研究

> **研究原则**：不预设必须引入向量数据库、知识图谱、RAG 或反思框架；严格依据本项目的实际数据规模（当前活跃记忆 **75 条、总计 5,049 字**）、真实代码路径与只读统计数据（[`results/stage34-memory-stats.json`](file:///D:/0QX-WhaleLife-Trial/gemini-independent-wl-audit/research/gemini-independent-wl-audit/results/stage34-memory-stats.json)）做出工程判断。

---

## 1. 一条消息在记忆系统中的真实全生命周期

### 1.1 进入与识别阶段
- **桌面私聊消息**：先由 `core/session.ts` 写入 `host/memory/sessions/web_*.jsonl`（此时宿主 `memory.onChange` 立即广播 `channel/message`）。`qx-life` 监听到事件后：
  1. `admitOwnerTurn()` 过滤非主人/非纯文本/过长消息；
  2. `stage()` 写入 `qx-memory.sqlite:qx_semantic_receipts`（初始 `state='pending'`），并用本地词法 `choose()` 给至多 1 条高度相关旧记忆打上 `semantic-topic` 关联；
  3. 同一回合结束时，`native-bridge-turns.mjs:finish()` 再把最近 48 条会话行经 `dialogue.ingest()` 写入 `qx_dialogue_rows`（当前 113 行，其中 50 行为不可用 `tool-result`）。
- **QQ 主人私聊消息**：先由 `onebot.mjs` 写入 `qx-qq-receipts.sqlite`（`qq_receipts` + `qq_bodies`），`qq-native.ts:acceptOwnerText()` 立即调用 `stageQQ()` 写入 `qx_semantic_receipts(channel='qq', state='pending')`。
- **不会进入记忆整理的内容**：助手回复（`role='assistant'`，除非经由 `world` 事件凭据）、工具调用输出、群聊消息、带 `context_scope` 的临时任务、超过 2,400/4,096 字的长文、以及暂停期间（`paused=1`）的消息。

### 1.2 提取、生成与修订阶段（双轨机制与重大断层）

系统有**两条提取轨道**，最终都调用同一套确定性校验 `meaningOperations()` + 落库控制器 `applySemantics()`：

1. **轨道一：实时对话内提取（桌面 & QQ 均开启）**
   - 当轮向模型注入 `meaningFrame`（`【当轮记忆整理】` + 当前原话 + 前 2 句 + 经 `rankTargets` 挑出的至多 4–10 个 `可改对象` 槽位）与工具 `qx_organize_memory`。
   - 模型需在一次工具调用中提交 1–4 项操作（`create`/`revise`/`cancel`/`retire`/`conflict`/`noop`），并**逐字摘录原话 `quote`**、填对整数 `target` 槽位、给出 `kind`/`subject`/`world`/`certainty`/`persistence`/`eventAt`。
   - **写入规则设计亮点**：
     - `certainty='uncertain'`、`action='conflict'` 或 `persistence='uncertain'` 只能落入 `candidate`（待主人核对），不污染当前事实；
     - `kind='state'` 且 `persistence='lasting'` 自动晋升为长期 `preference`；`persistence='temporary'` 自动赋予 **7 天 TTL**（`expiresAt = source.at + 7天`），且临时状态对长期偏好发起 `revise` 时强制降级为独立 `create`，避免短期例外顶掉长期偏好。
   - **实际落库结果**：每次变更写 `qx_memories` + `qx_memory_changes` + `qx_rulings` + `qx_semantic_claims` + `qx_fact_times`，并将 `qx_semantic_receipts.state` 推进为 `applied`/`noop`/`conflict`。
2. **轨道二：后台批量提取（`hippocampus-run.mjs:planSemanticReview`）**
   - 每日 20:30 之后随 60 秒轮询拉取 `pending` 原话，调用 `meaningBatch()` 要求模型输出严格 JSON。
   - **A 级证实缺陷 #1：QQ 待整理队列彻底无人消费！**
     - `private-native.ts:100` 调用 `semanticQueue('web', 12, excluded)`，**硬编码只查 `channel='web'`**！
     - 实测数据库统计：**`qq | pending = 24` 条**（占全部 QQ 语义回执 35 条的 **68.6%**！），而 `web | pending` 仅 3 条。只要 QQ 聊天当下模型没主动调用 `qx_organize_memory`，那条 QQ 消息就**永远卡在 `pending` 里**，既不会被后台整理，还会在后续相关记忆召回时触发 `整理进度: '后续相关对话尚未整理，没有新的事实结论。'` 的噪音提示！
   - **A 级证实缺陷 #2：后台批量提取失败率高且性价比低**
     - 7 次 `qx_hip_review` 记录中 **3 次失败（42.9%）**：12/19、12/20 因思考耗尽 `1024/1024` tokens 失败；12/24 因 `empty_reply`（`comp=16`，纯 `system` 无 `user` 消息）失败；成功 4 次中仅 1 次实际改库（`changed=true`），但单次耗时达 14–30 秒、消耗 1,806–5,058 输出 token（89%–95% 为思考 token）。

### 1.3 召回与使用阶段（过窄的瓶颈与盲区）

一条有效记忆要进入模型的当前对话，必须连续闯过 **5 道关卡**：
1. **门禁关（`auto-recall.mjs`）**：过滤寒暄、短确认词、禁忆句、代码块/JSON 粘贴；
2. **结构过滤关（`recall.mjs:matchesClaim`）**：**A 级证实盲区**——无显式筛选参数时，**强制屏蔽** `subject='persona'`（非 `identity` 类）、`subject='third-party'`、`world='creative'`、`world='virtual'`、`certainty='uncertain'`！实测 11 条当前有效语义记忆中已有 **3 条（27.3%）在日常召回中彻底不可见**（包括千星自身的真实经历 `history|persona|real|stated` 与虚拟/创作经历）；
3. **语义+词法排序关（`cloud.mjs` + `hippocampus-query.mjs` + `recall.mjs:choose`）**：
   - 桌面端并发请求 SiliconFlow（`Qwen3-Embedding-8B` + `Qwen3-Reranker-8B`），但强加 **`355ms–385ms` 硬超时**（外层宿主 RPC 总超时 500ms）——实测日志在 34 轮桌面对话中记录了 **10 次 `本轮语义检索失败，仅使用本机资料`（失败率 ~29.4%）**；
   - QQ 端被动召回**根本不查云端向量**，只靠 2–3 字中文 n-gram 词法匹配（`choose()` 对 `history` 类默认要求 `lexical >= 3`，短句或同义表达极易漏召）；
   - `hippocampus-query.mjs` 对非核心类叠加半衰期热度衰减（`chat` 10 天、`daily` 30 天、`engineering` 2 天），低于 `0.04` 且词法<3 直接归零；
4. **数量与字符预算关**：
   - 桌面：`qx_cache_config` 设 `recallCount = 2`；`appendRecallItems` 在 `ambient` 模式下上限 **410 字符**（`explicit` 720 字符）；外层 `fitsHostReference` 将含 `self-cognition` 目录在内的**整个插件参考限制在 1,024 字符 / 1,024 tokens**——且 `recallValue()` 每条记忆自带约 70–100 字的固定中文 JSON 键名与免责文案（`类别`/`状态`/`截至这条记录仍是计划或约定，非完成事实`/`主体`/`环境`/`日期`/`记忆`），**有效记忆正文空间被严重挤压**；
   - QQ：被动召回上限仅 **230 字符、最多 2 条**，且插入在历史消息**之前**（`messages[2]`），每次变化都击穿后续整段历史的前缀缓存！
5. **按需工具兜底关**：当自动召回漏掉或被截断时，模型必须自己判断「可能漏了」并调用 `qx_read_local_memory`（桌面）或 `qx_read_shared_memory` / `qx_read_owner_life`（QQ）。这直接解释了为何实测主会话 26 条用户消息中，模型竟然调用了 **32 次 `qx_read_local_memory`**！

### 1.4 失效、撤回与溯源阶段（设计最扎实的部分）
- **版本与撤回**：`qx_memories` 不做物理删除，通过 `status`（`current`/`superseded`/`candidate`/`expired`/`rejected`）+ `qx_memory_changes` + `qx_rulings` 形成可回溯链；撤回 QQ/桌面原话时，`createSemanticRetraction` 能自动把仅由该原话支撑的 `current` 记忆标为 `superseded`（多证据支撑时仅移除该条证据 ID）。
- **过期与隐藏**：临时状态 7 天后通过 `expiresAt <= now` 逻辑失效（实测已有 2 条 `expired_by_clock`）；已失效记忆通过 `sessionDecorator` 的 Aho-Corasick 子串匹配从桌面历史与原话搜索中同步屏蔽（`arbiter-schema.mjs:retiredSubstrings`）——但需警惕：如果某条被退休的旧记忆正文较短，子串匹配可能误伤包含相同短语的新对话行。

---

## 2. 数据库结构与真实权威数据源全景审查

当前 `native-life` 下共 **16 个 SQLite 文件 + 宿主 JSONL 文件集**，存在严重的「历史遗留空库堆积」与「数据源碎片化」：

| 存储位置 | 大小 | 活跃行数 | 真实角色 | 权威性 | 健康度评估 |
|---|---:|---:|---|---|---|
| `qx-memory.sqlite`（38 表） | 936 KB | `qx_memories`(97, 有效75)、`qx_memory_changes`(118)、`qx_semantic_receipts`(59)、`qx_cache_metrics`(83)、`qx_dialogue_rows`(113)、`qx_private_diary`(4) | **真正的核心结构化记忆、策略与观测总库** | **事实记忆主权威** | 核心有效，但 38 张表混装了记忆、缓存看板、海马体、日记、模型预算、提示词配置；`qx_hip_*` 多表 0 行 |
| `qx-assets.sqlite`（19 表） | **458.5 MB** | `ax_entry`(453: 图214/音76/md119/jsonl38/json6)、`ax_object`(410)、`qx_notebook_entry`(10) | 个人多媒体、信匣、手记、历史归档资产库 | **个人资产主权威** | 职责清晰，内容寻址合理；但与对话记忆的桥梁仅靠人工按需查工具 |
| `host/memory/sessions/*` | ~172 KB | 3 个会话（主会话 102 行：26 user / 23 assistant / 53 tool） | 桌面原始对话流 | **桌面对话主权威** | 与 QQ 彻底割裂 |
| `qx-qq-receipts.sqlite` | 144 KB | `qq_receipts`(39)、`qq_bodies`(35) | QQ 去重回执与原始对话流 | **QQ 对话主权威** | 与桌面彻底割裂；`context` 耦合 `qx.md` 哈希 |
| `qx-cloud-memory/qx-semantic.sqlite` | 1.18 MB | `vectors`(68)、`vector_sources`(68)、`attempts`(7天) | 可重建的 SiliconFlow 4096 维向量缓存 | 非权威派生索引 | 68/75 覆盖率正常（排除了 7 条 `identity`），但对 68 条共 5KB 文本而言属于**极度重型依赖**，且线上 355ms 超时频发 |
| `host/qx-world-v06.sqlite` | 84 KB | `life6_activity`(1)、`life6_contact`(3全关)、`life6_diary`(1)、`life6_event`(3)、`life6_thought`(0) | 生活日程、主动联系与随手念头库 | **日程/念头主权威** | 基本闲置；`life6_diary` 与 `qx_private_diary` 形成双日记表冲突 |
| `host/memory/facts.md` | 8 B | 0 | 宿主原生事实文件 | 已对 `qx` 废弃 | 被 `session.ts` 屏蔽 |
| **`host/` 下其余 10 个版本化 SQLite 库** (`qx-evidence-v06`, `qx-home-v10`, `qx-life`, `qx-planner-models-v07`, `qx-planner-v07`, `qx-registry-v10`, `qx-reviewed-memory`, `qx-specialties-v06`, `qx-task-exchange-v07`, `qx-vectors-v07`) | 各 12–56 KB | **合计几乎全为 0 行**（仅 2 条默认配置行） | 历次迭代残留的兼容/扩展空库 | **死重 / 遗留** | 仍被 `native-life/index.ts` 与 `native-bridge.mjs` 按需或直接打开，制造巨大认知与维护负担 |

---

## 3. 对十项记忆核心问题的独立技术判断

1. **真实权威数据源**：实际上只有 4 个（`qx-memory.sqlite` 管结构化事实/日记、`qx-assets.sqlite` 管信件/资产、`host/memory/sessions/` 管桌面对话、`qx-qq-receipts.sqlite` 管 QQ 对话），加上 1 个轻量状态库（`qx-world-v06.sqlite`）。其余 11 个库要么是可重建缓存，要么是近空历史遗留。
2. **原始档案与结构化记忆的关系**：溯源链设计良好（`qx_semantic_receipts` → `qx_semantic_claims` → `qx_memories` → `qx_memory_changes`），但在跨渠道场景断裂（QQ 原文滞留 `pending`，日记看不到 QQ 原文，资产库长文本与记忆库无索引联动）。
3. **语义检索与本地检索的实际职责（关键反共识判断！）**：
   - **当前活跃记忆总共只有 75 条、5,049 个中文字符（约 5–7 KB）！** 即使未来运行 1–2 年涨到 300–500 条，总大小也不过 20–35 KB。
   - 在这个规模下，引入外部付费云端 Embedding（4096 维 `Qwen3-Embedding-8B`）+ 云端 Reranker（`Qwen3-Reranker-8B`）+ DPAPI 密钥库 + 同步状态机，再为了不拖慢聊天硬切 **355ms 超时**导致近 30% 请求直接超时白花钱——**这是典型的「为万级/十万级企业文档库设计的重型 RAG 方案，错误地套在了百条级个人伴侣记忆上」**！
   - 对于 75–500 条个人记忆：核心稳定记忆（身份、关系、核心偏好、关键共同经历，约 30–50 条、2,000–3,000 字）完全可以**作为稳定的前缀块直接常驻上下文（顺带享受高前缀缓存命中率！）**，其余几百条归档经历靠本地 SQLite FTS5 / 分词检索或轻量本地召回工具即可毫秒级（<5ms）零成本完成，**根本不需要在每轮实时聊天中强依赖外部云端 Embedding + Rerank API**！
4. **不同数据源协作状况**：较差。桌面对话、QQ 对话、每日日记（`qx_private_diary`）、World 日记（`life6_diary`）、资产信件/笔记、工作区笔记（`qx-workspace/记忆`）、技能卡（`native-life/skills`）之间存在多套入口和各自独立的格式。
5. **时序、主体、状态与来源处理**：数据模型本身（`subject`/`world`/`certainty`/`persistence`/`eventAt`/`expiresAt`）是全项目最优秀的设计之一；但消费端 `matchesClaim()` 一刀切屏蔽了 `persona`（非 identity）和 `creative`/`virtual`/`third-party`，反而让这套精细分类适得其反，隐藏了千星自己的经历和千夏的创作/游戏世界。
6. **日记与记忆系统的关系**：目前割裂且不可靠。`qx_private_diary` 4 次尝试仅成功 1 次（12/21，262 字），不读 QQ 对话，不加载 `qx.md`；同时 `life6_diary` 另存了一份 12/19 的 38 字日记；此外宿主原生压缩机制还有第三套 `state.diaries`（`memory-diary.ts`）——**系统里同时存在三套「日记」概念！**
7. **历史资料与当前有效事实的关系**：`superseded` / `expired` / `candidate` 分层清晰，避免旧事实污染现状；但 `搬家准备/人格继承` 的 91 KB 核心继承文档除了 81 条拆出的短句外，其余叙述全躺在 `qx-assets.sqlite` 里，聊天时很难被自然触达。
8. **大量记忆积累后的性能与可维护性**：`arbiter-schema.mjs` 的 `allRows` / `semanticCandidates` 每次在内存中全表扫描+分词；百条级无压力，但到数千条后单轮同步查询与 SQLite 双进程竞争将成为瓶颈。更重要的是，当前 **38 张表 + 10 个空库 + 双进程打开同一 SQLite** 已经严重透支了可维护性。
9. **长期运行的可预期数据问题**：
   - `qx_semantic_receipts` 中 QQ `pending` 记录无限堆积（已积压 24 条），导致相关记忆永久携带「后续相关对话尚未整理」后缀；
   - `qx_hip_review` 遇模型偶发失败（如 `empty_reply`）且 `chargeUnknown` 标记后，涉及的原话会被永久跳过（`heldRows`），无自动清理或温和重试机制；
   - 7 天自动过期的临时状态没有按事件类型区分（比如「这周感冒」7 天合理，但「这个月赶项目」7 天就过早失效）。
10. **对人格连续性的支持是否足够**：**不够。** 记忆底层账本的数据质量其实不差（75 条有效事实结构规整），真正卡住人格连续性的不是「缺少更复杂的记忆算法或知识图谱」，而是 **「存进去了却召不出来 / 召出来被截断和公文化包装 / 跨渠道断裂 / 75 条总计仅 5 千字却还要走 355ms 易超时云端检索」**。
