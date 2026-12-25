# Codex 独立终审交接报告（CODEX-FINAL-REVIEW.md）

> **收件人**：Codex（作为本项目独立终审者）
> **撰写人**：独立外部架构审查员（Gemini）
> **核心原则**：本报告不回避不确定性，明确区分 A 级实证、C/D 级未证假设、自我修正记录，并主动列出**最值得 Codex 尝试推翻的五个结论**。

---

## 1. 研究涉及的全部固定 SHA 与冻结指纹

| 对象 | 固定 SHA / 指纹 | 核实说明 |
|---|---|---|
| **对象 A（旧日用产品基线）** | `6bd4486d3040d9ef493d51e8cd7da5941a512716` | 用户本机正在运行的日用程序源码（未改动） |
| **对象 A（旧配对宿主）** | `0338acc85de652f22a1083d64990bcd666d2e429` | 树 SHA `3986ab61dcdeabceb2d77e7d293f79c426bf647d`（`whalelife-pinned`，clean） |
| **对象 B（最新远端主干，2026-12-25 固定）** | `34a3f38d1e95f1c08a0e2343ecd0031efe4ee814` | `git fetch origin refs/heads/main:refs/remotes/origin/main` 核实；含 PR `#38/#39/#40/#32/#36/#41` |
| **对象 B（新配对宿主）** | `52561566143d7ea4081b5c24bcff958d200803c1` | 基于 `1e68207` 应用 4 份 patch 在仓库外缓存重建，树 SHA `73b4919356b2de5a097c952b4345f807b5d00ab2` 逐字节吻合 `desktop-release.json` |
| **独立研究分支** | `research/gemini-independent-wl-audit` | 基于 `6bd4486` 创建，**严禁合入 `main`**，未污染原始基线 |
| **Stage 1 冻结提交与 SHA-256** | 提交 `79da886df8e5aeca13a7fee8e0983b7f04c34bd0`<br>`01-INDEPENDENT-FIRST-IMPRESSION.md` SHA-256:<br>`ad8fd6e7bb2948b36756501b073d70dd682477f97c4c81feb28ffcafac36784f` | 阅读任何历史研究与用户反馈前完成并冻结，全程**未回头修改 1 个字节** |
| **各阶段研究提交链** | `79da886`（Stage 1 冻结）→ `73b5fe1`（Stage 2）→ `8f0d7c5`（Stage 3–4）→ `dc22120`（Stage 5–6）→ `9d84f62`（Stage 7）→ `cfa64db`（主干差异 + 15线体 + 12连续性）→ `1d235b4`（Stage 8 可维护性 + 就绪度）→ `9053f18`（百分制评分）→ 本终审提交 | 全部仅含脱敏分析、可复跑脚本与机器汇总 JSON |

---

## 2. 已完成研究阶段与证据位置

- **全部公开脱敏报告**：`research/gemini-independent-wl-audit/`
  - `README.md`（10 分钟总览）、`01-INDEPENDENT-FIRST-IMPRESSION.md`（冻结初判）、`02-ACTUAL-ARCHITECTURE.md`、`03-MODEL-REQUEST-TRACE.md`、`04-PERSONA-AND-CONTINUITY.md`、`05-MEMORY-LIFECYCLE.md`、`06-REAL-EXPERIENCE-AUDIT.md`、`07-EXTERNAL-RESEARCH.md`、`08-PREVIOUS-STUDIES-REVIEW.md`、`09-MAINTAINABILITY.md`、`10-ROOT-CAUSES.md`、`11-RECOMMENDED-ROADMAP.md`、`13-MAINLINE-DELTA-REVIEW.md`、`14-RELEASE-READINESS.md`、`15-INDEPENDENT-SCORE.md`、`CODEX-FINAL-REVIEW.md`。
- **全部可复跑离线脚本（零 API 调用）**：`research/gemini-independent-wl-audit/scripts/`（`index-codebase.mjs`、`analyze-telemetry.mjs`、`reconstruct-wire-requests.mjs`、`analyze-memory-stats.mjs`、`stage5-extract-experience.mjs`、`stage7-recompute-studies.mjs`、`reconstruct-15-scenarios-ab.mjs`、`verify-12-continuity-scenarios.mjs`）。
- **全部脱敏机器结果**：`research/gemini-independent-wl-audit/results/*.json`。
- **本机私有原始证据（严禁提交 Git）**：仅存于本机仓库外私有隔离目录（`stage5-private-evidence.md`）。

---

## 3. 最重要的研究发现 & 最严重的十项问题（均为 A 级直接证实）

1. **`RC-01` [P0] QQ `recallRefsValid` 滚雪球清空 17/26（65.4%）自身回复**：`qq-turn.mjs:520` 将历史 `seenHistoryRefs` 传递闭包滚入后续每轮（4→35 条）；12/21 盘中 `qx_organize_memory` 修订同一条表达偏好 4 次后，此前 17 轮千星回复全部被静默抹空，模型反复在看不到自己刚道过歉的状态下重演三段式道歉。**Object B 未修。**
2. **`RC-02` [P0] WB 代理强制落入 `"quoted"` 历史折叠，缓存腰斩且污染此前全部 3,900 轮研究**：`core/llm.ts` 仅白名单 `api.deepseek.com` 为 `native`。实测桌面首轮缓存中位 **0.0%**，3000 轮原始线体实证原生 A/B 缓存命中 **93–95%** 而 `"quoted"` WL 桌面跌至 **43–58%**、QQ 跌至 **27%**，且 3000 轮 C–H 与 900 轮消融 E/F/E+F 全程均在 `"quoted"` 折叠态下运行。**Object B 未修。**
3. **`RC-03` [P0] `matchesClaim` 默认过滤 `subject='persona'` 的 `history`/`event`（隐藏千星生日）**：真实库中千星生日为 `kind='history', subject='persona'`，被 `recall.mjs:218` 默认过滤（隐藏 3/11 自动记忆）；PR #39 的生日测试硬编码 `kind='event'` + 显式 `{ subject: 'persona' }` 绕过了该 Bug。**Object B 未修。**
4. **`RC-04` [P0] `private-native.ts:100` 硬编码 `semanticQueue('web', 12)` 致 QQ 24/35（68.6%）语义回执永久 `pending`**。**Object B 未修。**
5. **`RC-05` [P1] `onebot.mjs` DSML 清洗正则漏前导空白**：12/21 QQ #5 把 `</｜｜DSML｜｜ invoke>` 原样发给真人，紧接 4 连 0 字失败。**Object B 未修。**
6. **`RC-06` [P1] `qq-turn.mjs` 用原始 `sha256(qx.md)` 作为回放 `scope`**：改 1 个标点清零全部 QQ 历史。**Object B 未修。**
7. **`RC-07` [P1] 桌面 ~6,700 tok 重脚手架 + 7 工具常驻误触**：平均 2.24 请求/轮、首字 p90 7.25s、`qx_life_plan` 在长聊实测误触 390 次、桌面 `meaningFrame` 仍重复原话。**Object B 未修。**
8. **`RC-08` [P1] 桌面 ↔ QQ 原始对话完全隔离 + 每日日记断链**：日记 4 次仅成 1 次，不读 `qx.md`、不读 QQ、全 `system` 角色（0 `user`）；但那篇脱离 `"quoted"` 与工具脚手架的 12/21 日记反而比 QQ 聊天自然得多。**Object B 未修。**
9. **`RC-09` [P2] 75 条活跃记忆（5,049 字）却依赖 355ms 同步云端 Rerank（29.4% 超时失败）+ 后台语义 3/7 失败（1024 思考耗尽）+ 海马体 7 次 0 产出**。**Object B 未修。**
10. **`RC-10` [P2] 跨进程 `AsyncLocalStorage` 断裂致 24/24 条诊断 `recall=null` + 15,166 行 4 分片宿主补丁税 + 45,000 行测试膨胀**。**Object B 未修（测试反而继续膨胀 +1,351 行）。**

---

## 4. 已经证实的真实缺陷 vs 尚未证实的推论

- **已证实（A 级）**：上述 `RC-01`–`RC-10`、`qq-tide.mjs` 0 命中正则却凭 4× 乘子算成“难耐”（`RC-11`）、以及 `language-inertia-research/study/selection.mjs:27` 的 `repeatedTurns` 恒饱和常数 Bug（3 会话同用 `1..100` 导致 C/D/E/F 全员精确等于 100/300）。
- **尚未证实（C/D 级）**：
  1. 修复 `RC-01`–`RC-07` 后，千星在 `deepseek-v4.1-flash` 上对真人体验的**精确改善幅度**（未调用真模，不能把离线/模拟结果当真人体验证明）；
  2. **PR #39 删除 QQ 短句提示**在真实模型上究竟是更自然还是变啰嗦（`RC-13`，完全未验证）；
  3. 基模固有批评防御/奉承三段腔占比 vs 系统故障放大占比的精确拆分（`RC-12`）；
  4. 1,000,000 窗口数月后自然触发宿主压缩是否复现 16k 压力组中的排程失忆（`RC-14`）；
  5. 切换其他模型家族（Claude / Gemini / GLM）时的真实跨模人格连续性。

---

## 5. 自己此前判断被推翻或显著修正的地方

1. **修正了对 `"quoted"` 存在动机的初判**：Stage 1 我把 `"quoted"` 简单视为“多余的防御性编码”；Stage 6 查阅 DeepSeek 官方文档后修正认识——思考模式带 `tools` 时，官方协议在缺少旧 `reasoning_content` 场景下确有 HTTP 400 风险，`"quoted"` 是因宿主未持久化旧 `reasoning_content` 采取的权宜之计。但这也说明正确解法是“按需去工具或持久化 `reasoning_content` / 探测 WB 能力”，而不是长期接受 0 历史 `assistant` 与缓存腰斩。
2. **修正了对静态人格文案影响力的低估**：Stage 1–5 我认为静态人格文案占比很小、几乎不是主要问题；Stage 7 离线揭盲 1221 盲评发现 **Arm B（纯物件清单原人格、无 WL 宿主、原生多轮）全场垫底（`overall=3.777`），低于纯模型 Arm A（`4.083`）**，说明物件堆砌型短人格本身就会诱发基模生硬“打卡”，后续除修工程根因外，精简 `qx.md` 也有真实辅助价值。
3. **修正了桌面工具误触主力的认知**：Stage 2–5 基于日用 26 轮我以为 `qx_read_local_memory` 是最大误触源（32 次）；Stage 7 复算 3,000 + 900 轮长聊后发现真正的高频误触主力是 **`qx_life_plan`（390 次）**，推动我们将“闲聊默认隐藏 `qx_life_plan`”提到工具瘦身首位。
4. **修正了对 `matchesClaim` 生效层的定位**：Stage 5 我粗略以为 `arbiter.recall()` 过滤了生日；Stage 8/连续性脚本实跑后精准定位为 **`hippocampus-query.mjs` 调用 `migration/recall.mjs:218` `matchesClaim` 过滤**，且证实它同时过滤了 `kind='history'` 和 PR #39 测试用的 `kind='event'`（当未显式传 `subject:'persona'` 时）。

---

## 6. 与此前研究的一致、矛盾与此前开发者的最大误判

- **一致之处**：① 词频/句长/分泡数不等于“机械腔”，固定套话（“我在/我听着呢”）在多数语境下是合理倾听确认；② `REPORT.md` / `v1.1` 强调的观测层分离与 16k 压缩排程失忆线索非常有价值；③ PR #38/#40/#41 识别并修复的安全与 UI 加载问题真实存在。
- **矛盾之处**：
  1. 此前近 2,000 credit 的研究将主焦点放在“改写几十个字的 E/F 软提示”上；我们证明此前全部 3,900 轮 WL 实验都在 `"quoted"` 折叠态下运行、H 自动选臂存在 `repeatedTurns` 恒饱和 Bug、1221 盲评是同模自评且未跑完配对阶段，因此 **E/F 措辞微调结论不能作为产品改进依据**。
  2. PR #39 文档统计出 12/21 QQ 有 `9/26` 有效回放（即 `17/26` 失效）却没有修复 `recallRefsValid` 滚雪球，反而优先删掉了 38 字 QQ 短句提示；我们认为主次完全颠倒。
- **此前开发者最严重的 3 项判断错误**：
  1. **用“重型防御补丁”叠加解决局部假设风险**（`seenHistoryRefs` 滚雪球、`sha256(qx.md)` 锁历史、`"quoted"` 一刀切折叠），反而亲手制造了最严重的真实聊天失忆与缓存崩溃。
  2. **在没有验证最终 wire 请求健康度之前，投入近 2,000 credit 跑上千轮合成提示词消融与同模自评盲评**，导致“边烧额度边绕开真凶”。
  3. **在已拥有宿主自主修改权的前提下，继续维护 15,166 行四分片补丁 + 45,000 行重测试 + 双套聊天引擎**，把个人陪伴项目做成了高摩擦企业级补丁工程。

---

## 7. 最新主干（Object B `34a3f38`）变化总评与日用更新建议

- **已解决**：PR #38 WB 推理档位发现；PR #39 QQ `meaningFrame` 去重原话（-42~110 tok）与 8k 窄窗 `fitQQHistory`（`S11`: 1,388 → 7,249 tok）；PR #40 SSRF 逐跳重定向、IPv6/CGNAT、`Promise.race` 异常、`reschedule` `when` 解析、409 冲突、`.tmp` 清理、前缀思考模型 480 上限解除（`S10`: `480 → null`）；PR #41 首次加载失败态、按钮 `try/finally`、非 JSON 保护、`BroadcastChannel` 关闭、`starmap` 引号转义。
- **仍然存在**：`RC-01` 至 `RC-11` 全部核心聊天与记忆断点均未解决（百分制得分仅从 **46.4 → 51.4**）。
- **新增问题 / 风险**：① PR #39 无真模验证删除 QQ 短句引导句（效果未明）；② PR #40/#41 引入 1,351 行重型测试（含 715 行手搓伪 DOM），进一步推高维护债；③ PR #39 生日测试用显式 `criteria` 掩盖了默认召回 Bug，制造“绿灯幻觉”。
- **当前是否建议更新日用？—— 否！**
  - **日用前必须解决（方案 A）**：① 取消 `seenHistoryRefs` 滚雪球并让 `recallRefsValid` 仅拦撤回不拦修订；② 探针验证并打通 WB 原生 `native` 历史协议；③ `matchesClaim` 默认放行 `subject='persona'` 真实记忆；④ `semanticQueue` 排空 `'qq'` 并放宽后台思考 `max_tokens`；⑤ 修补 `onebot.mjs` DSML 空白正则；⑥ `qq-turn` `scope` 去 `sha256(qx.md)` 绑定；⑦ 桌面同步去重 `meaningFrame`、关闭 <500 条同步云端 Rerank 与 `qq-tide` 虚假情绪注入。
  - **可以推迟处理的技术债**：宿主源码合并去 15k patch 税、桌面↔QQ 共享编排层统一、日记读 QQ/`qx.md`、桌面闲聊工具瘦身、跨进程统一 wire 诊断、清理 10 个遗留空库与 92 文档收口（归入方案 B 分批执行）。

---

## 8. 现有设计最值得保留 vs 可直接删除

- **最值得保留（D 类）**：`qx_memories` 单事实源 + `qx_memory_changes` 不可变审计账本 + 撤回不删物理记录；所有权绑定固定 `qx` ID；冷重启持久化一致性；OneBot 回执三态与不伪造送达确认；`dialogue-model.mjs` 客观模型切换提示；PR #38/#40/#41 的安全与 UI 容错修复。
- **可直接取消/删除**：`seenHistoryRefs` 滚雪球传递闭包；`sha256(qx.md)` 绑定 QQ 历史；`qq-tide.mjs` 0 命中正则与 4× 季节乘子注入；<500 条记忆时的默认同步云端 Rerank；桌面普通闲聊默认挂载的 `qx_life_plan`/`qx_skill`/`qx_review_candidates`；`qx_expression` 0 行常驻探测；10 个近空遗留 SQLite 库；`host/patches/` 导出层与 `dialogue-study/` 过期摘要锁；重型伪 DOM 冗余单测框架。

---

## 9. 推荐路线、研发优先级与最小真模验证计划

- **最小修复方案**：**方案 A**（2–3 天，~200–350 行生产改动，零数据库 schema 变更，随时可 `git revert`）。
- **长期架构**：**方案 B**（2–3 周，在方案 A 验证后合并自主宿主源码、统一桌面/QQ 私聊管线、精简工具与日志、大幅净删代码）；**明确否决方案 C（全量重写）**。
- **下一阶段研发优先级**：`P0` 方案 A 7 项外科修复 → `P1` 14–24 次真模最小验证 + 升级日用 → `P2` 宿主源码合并去 patch 税 + 统一 wire 诊断 → `P3` 桌面工具瘦身 + 日记打通 QQ/`qx.md` → `P4` 桌面/QQ 共享编排层与历史资产/测试瘦身。
- **最小真实模型验证计划与成本估算**：
  1. **WB 协议探针（2–4 次 Flash `low`）**：验证原生 `user/assistant` 历史在带/不带 `tools` 时 WB 是否 HTTP 200；
  2. **6 轮痛点对照（A 基线 vs 方案 A，共 12–16 次 Flash `low`）**：同一剧本覆盖告知生日 + 盘中批评修订偏好 + 追问防复读 + 自动召回生日，核验缓存命中率、100% 历史留存、自动召回生日，并由**用户本人盲读评估**；
  3. **可选 QQ 长度对照（0–4 次）**：仅当 Step 2 显示 QQ 明显变啰嗦时再测。
  - **总成本**：**14–24 次调用 ≈ 5–12 WB credit（< ¥2）**，不到此前研究开销的 1%。

---

## 10. 本次研究最容易出错的地方 & 最值得 Codex 尝试推翻的 5 个结论

### 本次研究自身的局限与易错点
1. **零真实模型调用约束**：所有 A/B 对比均基于真实历史库、3,900 轮既有轨迹与离线回环 HTTP 重建，**无法直接测量修复后真实大模型的体感自然度**。
2. **日用真实样本时间窗口窄**：本机真实 QQ 与桌面数据集中在 2026-12-18 至 12-24（尤其 12/21 晚 25 分钟），样本量有限，存在把单次冲突放大为全局规律的风险。
3. **WB 本地网关黑盒**：我们核验了发送到 `127.0.0.1:8788/v1` 的 wire 请求与网关回传用量，但未审计本机 WB 网关内部如何把 OpenAI 请求转译给上游 DeepSeek（例如 WB 自身是否会静默改写 `messages` 或补 `reasoning_content`）。

### 最值得 Codex 再次独立复查并尝试推翻的 5 个结论
1. **推翻目标 #1：“WB 代理下 `core/llm.ts` 切回 `native` 原生多轮历史能安全跑通且大幅提升缓存命中与对话自然度”**
   - *如何证伪*：直接审计本机 WB 网关转译逻辑或跑 2 轮探针。如果 WB 在带 `tools` 且缺少历史 `reasoning_content` 时确实返回 HTTP 400（或内部重写前缀破坏缓存），则 `RC-02` 的最小解法必须改为“普通闲聊不挂 `tools` 走 `native`”或“持久化旧 `reasoning_content`”，而不能简单把 WB 加入 `native` 白名单。
2. **推翻目标 #2：“`RC-01`（`recallRefsValid` 滚雪球清空 17/26 条助手回复）是 12/21 QQ 争执中反复出现机械三段道歉的主因之一”**
   - *如何证伪*：我们通过最终 DB 快照反算出 17/26 在最终时刻失效，但没有逐轮还原 19:31–19:56 每一分钟修订发生的精确时序，来计算**每一轮发送当下**具体被清空了几条。Codex 可按 `qx_memory_changes.at` 时间戳逐轮精确重放 26 轮各自的实时失效数；若多数失效发生在第 22 轮之后而非第 17–21 轮，则 `RC-01` 对当晚体感的影响权重应下调（尽管它仍是确凿的 A 级定时炸弹）。
3. **推翻目标 #3：“PR #39 删除 QQ 固定短句提示存在让 QQ 回复变长变端着的风险”**
   - *如何证伪*：我们主要依据 1221 单轮盲评 `G:dev`（4.433）高分做出的谨慎保留；如果真实多轮对比证明 `deepseek-v4.1-flash` 在无该句 + 原生历史下本来就更自然且不会写小作文，则应推翻我们的保守判断，直接认可 PR #39 的删句决策。
4. **推翻目标 #4：“现有 75 条活跃记忆规模下应关闭同步云端 Rerank，纯用本地检索”**
   - *如何证伪*：随着千星使用 1–2 年积累到 1,000+ 条记忆、同义词表达多样化后，纯词法检索可能出现明显召回遗漏；Codex 可评估“同步纯本地 + 异步/显式工具走语义检索”或“把 Rerank 阈值设为 `activeCount >= 300`”是否比彻底关闭更稳妥。
5. **推翻目标 #5：“方案 B 应直接合并 WhaleLife 宿主源码取消 `host/patches/`，同时否决方案 C 重写”**
   - *如何证伪*：如果用户未来仍有跟踪上游 WhaleLife 新功能（如新版桌面 UI/多模态附件）的隐性计划，取消 patch 会增加未来同步成本；或者如果 WhaleLife 宿主内部对插件进程/状态机的限制比我们评估得更难拆解，则方案 B 的实际工期可能逼近方案 C。Codex 应结合用户未来半年的真实演进意图复核 B vs C 边界。
