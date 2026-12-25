# QX-WhaleLife 独立技术研究与架构审查（10 分钟总览）

> **研究分支**：`research/gemini-independent-wl-audit`（基于旧日用基线 `6bd4486d` 创建，严禁合入 `main`）
> **对照版本**：
> - **对象 A（旧日用基线，当前正在运行）**：产品 `6bd4486d3040d9ef493d51e8cd7da5941a512716` + 宿主 `0338acc85de652f22a1083d64990bcd666d2e429`
> - **对象 B（最新远端主干，2026-12-25 固定）**：产品 `34a3f38d1e95f1c08a0e2343ecd0031efe4ee814`（含 PR `#38/#39/#40/#32/#36/#41`）+ 宿主 `52561566143d7ea4081b5c24bcff958d200803c1`（树 SHA `73b4919356b2de5a097c952b4345f807b5d00ab2`）
> - **Stage 1 冻结证据**：[`01-INDEPENDENT-FIRST-IMPRESSION.md`](01-INDEPENDENT-FIRST-IMPRESSION.md)（提交 `79da886`，SHA-256 `ad8fd6e7bb2948b36756501b073d70dd682477f97c4c81feb28ffcafac36784f`，全程未改 1 字节）
> - **零付费 / 零破坏声明**：全程 0 次外部付费 API 调用、0 条真实 QQ 发送、0 改动日用程序或正式数据库；所有原始私人摘录仅存本机隔离目录，未提交 Git。

---

## 一、这个项目目前是什么？（2 分钟）

QX-WhaleLife 是一个基于自主维护版 WhaleLife 桌面宿主构建的**单人 AI 长期陪伴与生活系统（人格名：千星）**，支持桌面 Web 聊天、OneBot v11 QQ 私聊/群聊、SQLite 长期记忆账本、资产/旧信库、生活日程、每日日记和模型热切换。

从源码体量看（Object B 实测）：**65,646 行生产代码 + 15,166 行四分片宿主补丁 + 44,993 行测试/研究脚本 + 92 份文档 ≈ 13 万行级工程**。底层数据持久化与记忆审计账本（`qx_memories` + `qx_memory_changes`）相当扎实，但**核心聊天传输协议、上下文装配与 QQ 历史回放存在多个叠加型 A 级硬缺陷**，导致“底座没坏，聊起来却频繁失忆、机械复读、高延迟烧额度”。

---

## 二、最重要的 6 个实证问题（A 级直接证实，3 分钟）

| 优先级 | 问题 | 直接证据 | Object B (`34a3f38`) 状态 |
|---|---|---|---|
| **P0** | **QQ `recallRefsValid` 滚雪球清空助手历史** | 12/21 QQ 争执中盘中修订偏好 4 次，导致 **17/26（65.4%）千星回复被静默清空**，模型看不到自己刚道过歉而反复套用三段式道歉模板 | **仍然存在** |
| **P0** | **WB 本地代理强制落入 `"quoted"` 历史折叠** | `core/llm.ts` 仅白名单 `api.deepseek.com`；桌面与 QQ 多轮历史全部被压成 1 条 `user` JSON（**0 条历史 `assistant`**）。3,000 轮原始线体实证原生多轮缓存命中 **93–95%**，`"quoted"` 暴跌至 **27–58%**（日用桌面首轮中位 **0.0%**），且污染了此前全部 3,900 轮语言惯性实验 | **仍然存在** |
| **P0** | **千星生日等个人史被 `matchesClaim` 默认过滤** | `migration/recall.mjs:218` 默认只放行 `owner/joint` 与 `identity`，真实库中千星生日（`kind='history', subject='persona'`）等 3/11 自动记忆默认不可召回；PR #39 测试靠显式传 `criteria` 绕过了该 Bug | **仍然存在** |
| **P0** | **QQ 语义整理队列永久积压** | `private-native.ts:100` 硬编码 `semanticQueue('web', 12)` 永不排空 `'qq'`，致真实库 **24/35（68.6%）QQ 语义回执永久 `pending`** | **仍然存在** |
| **P1** | **DSML 泄漏 + 改 1 标点清空 QQ 历史** | `onebot.mjs` 正则漏前导空白导致 12/21 QQ #5 原始标签直发真人 QQ；`qq-turn` 用 `sha256(qx.md)` 做 `scope` 导致改 1 标点清零全部 QQ 历史 | **仍然存在** |
| **P1** | **桌面重脚手架 + 双引擎割裂 + 日记断链** | 桌面单轮 ~6,700 tok 脚手架、7 工具常驻致 `qx_life_plan` 误触 390 次、平均 2.24 请求/轮、首字 p90 7.25s；桌面↔QQ 对话割裂；日记 4 次仅成 1 次且不读 `qx.md`/QQ；24/24 诊断行因跨进程 `AsyncLocalStorage` 断裂而 `recall=null` | **仍然存在** |

> **独立百分制评分**：旧日用基线 Object A = **46.4 / 100**；最新主干 Object B = **51.4 / 100**（PR #38/#40/#41 在安全、UI 失败态、WB 目录和窄窗裁剪上带来明确 +5.0 分进步，但 5 个核心 P0/P1 聊天断点一项未修，**当前不建议直接推日用版**）。

---

## 三、哪些结论尚未确定？（2 分钟）

1. 修复上述 A 级工程根因后，真实 `deepseek-v4.1-flash` 的聊天自然度能提升到何种程度（仍受基模自身在批评场景下的防御/奉承惯性影响，须真模最小对照验证）。
2. PR #39 删除 QQ 固定短句提示（“日常回一两句就好”）在真实模型上是更自然还是更啰嗦（离线未验证）。
3. 1,000,000 窗口数月后自然触发宿主压缩是否复现 16k 压力测试中出现的排程失忆。
4. WB 本地代理 `127.0.0.1:8788/v1` 在原生 `user/assistant` 多轮 + 带 `tools` 且不带历史 `reasoning_content` 时是否返回 HTTP 200（需 2 轮轻量探针确认）。

---

## 四、接下来最值得做什么？（3 分钟）

**推荐路线：先方案 A 外科修复 → 极小真模验证（14–24 次 Flash，< ¥2）→ 升级日用 → 方案 B 减法收口；明确否决方案 C 全量重写。**

1. **立即执行方案 A（2–3 天，~200–350 行生产改动，零 schema 风险）**：
   - 删除 `seenHistoryRefs` 滚雪球、`recallRefsValid` 仅拦截撤回隐私不拦正常修订；
   - 2 轮 WB 探针后打通 `native` 多轮历史协议（彻底恢复原生 `assistant` 角色与 80%+ KV 缓存）；
   - `matchesClaim` 默认放行 `subject='persona'` 真实记忆；
   - `semanticQueue` 统一排空 `'web'` 与 `'qq'` 并取消后台 1024 思考硬帽；
   - 修补 `onebot.mjs` DSML 空白正则 + 解耦 QQ `scope` 与 `sha256(qx.md)`；
   - 桌面同步去重 `meaningFrame`、关闭 <500 条同步云端 Rerank（29.4% 超时）与 `qq-tide` 虚假情绪注入。
2. **随后执行方案 B（2–3 周，做减法）**：合并自主维护宿主取消 15,166 行 patch 层 → 统一 wire 诊断 → 桌面闲聊隐藏非必要工具并打通日记读 QQ/`qx.md` → 统一桌面/QQ 私聊编排并清理遗留空库与膨胀测试。

---

## 五、完整报告导航

| 文件 | 核心内容 |
|---|---|
| [`01-INDEPENDENT-FIRST-IMPRESSION.md`](01-INDEPENDENT-FIRST-IMPRESSION.md) | **Stage 1 冻结初判**（无历史偏见，SHA-256 锁定） |
| [`02-ACTUAL-ARCHITECTURE.md`](02-ACTUAL-ARCHITECTURE.md) | Stage 2 真实三进程架构、14 模块矩阵与 A–E 五条完整调用链 |
| [`03-MODEL-REQUEST-TRACE.md`](03-MODEL-REQUEST-TRACE.md) | Stage 2 真实 83 条遥测 + 线体来源追踪表 |
| [`04-PERSONA-AND-CONTINUITY.md`](04-PERSONA-AND-CONTINUITY.md) | Stage 3 人格六层来源、九大表达影响因子与九维连续性 |
| [`05-MEMORY-LIFECYCLE.md`](05-MEMORY-LIFECYCLE.md) | Stage 4 记忆完整生命周期与 16 个 SQLite 库只读审计 |
| [`06-REAL-EXPERIENCE-AUDIT.md`](06-REAL-EXPERIENCE-AUDIT.md) | Stage 5 12/21 真实 QQ/桌面/日记只读体验审计（脱敏） |
| [`07-EXTERNAL-RESEARCH.md`](07-EXTERNAL-RESEARCH.md) | Stage 6 外部论文与官方文档核验（DeepSeek/Anthropic/ICLR/COLM） |
| [`08-PREVIOUS-STUDIES-REVIEW.md`](08-PREVIOUS-STUDIES-REVIEW.md) | Stage 7 四大既有研究离线复算与“阅读前后判断变化”对照 |
| [`09-MAINTAINABILITY.md`](09-MAINTAINABILITY.md) | Stage 8 软件工程审查、A/B/C/D 技术债分类与删增论证 |
| [`10-ROOT-CAUSES.md`](10-ROOT-CAUSES.md) | Stage 9 统一格式根因总表（`RC-01`–`RC-14`）与因果边界 |
| [`11-RECOMMENDED-ROADMAP.md`](11-RECOMMENDED-ROADMAP.md) | Stage 9 方案 A/B/C 13 维度对比与最小真模验证计划 |
| [`13-MAINLINE-DELTA-REVIEW.md`](13-MAINLINE-DELTA-REVIEW.md) | **追加专项**：6 PR 12 问审查、旧新对照表、15 场景线体 A/B 与 12 场景五层连续性 |
| [`14-RELEASE-READINESS.md`](14-RELEASE-READINESS.md) | **追加专项**：15 子系统持续开发基础与日用发布就绪评估 |
| [`15-INDEPENDENT-SCORE.md`](15-INDEPENDENT-SCORE.md) | **追加专项**：预设权重 100 分独立评分（Object A vs B + 四视角） |
| [`CODEX-FINAL-REVIEW.md`](CODEX-FINAL-REVIEW.md) | **Codex 终审交接总报告**（全 18 项 + 5 个最值得推翻的结论） |
