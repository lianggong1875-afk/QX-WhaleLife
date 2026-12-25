# QX-WhaleLife 独立技术研究与架构审查（进行中检查点：已完成 Stage 1–4）

> **当前状态**：已完成 **环境核实 + 第一至第四阶段**（全部基于实际源码、配置、只读数据库元统计与同版本离线重建，**尚未阅读任何真实私人聊天原文或既有研究报告**），因 5 小时额度将尽先行收尾冻结进度。下次会话可直接读取 [`PROGRESS.json`](./PROGRESS.json) 从 **Stage 5（真实用户体验只读研究）** 无缝续跑。

## 研究基线与分支信息

- **独立研究工作树**：`D:\0QX-WhaleLife-Trial\gemini-independent-wl-audit`
- **独立研究分支**：`research/gemini-independent-wl-audit`（自 `6bd4486d3040d9ef493d51e8cd7da5941a512716` 切出）
- **本地日用产品 SHA**：`6bd4486d3040d9ef493d51e8cd7da5941a512716`（已核实与当前运行进程 PID `33932`/`34432`/`34616` 及 `.qx-desktop` 一致）
- **GitHub 远端 `origin/main` SHA**：`8f598330a39f0e6d8760dcf8ba75086458b65485`（与本地日用基线不同，尚未拉取或混合）
- **配对宿主 SHA**：`0338acc85de652f22a1083d64990bcd666d2e429`（`D:\0QX-WhaleLife-Trial\whalelife-pinned`，工作树干净）
- **Stage 1 冻结证据**：提交 `79da886df8e5aeca13a7fee8e0983b7f04c34bd0`，`01-INDEPENDENT-FIRST-IMPRESSION.md` SHA-256 = `ad8fd6e7bb2948b36756501b073d70dd682477f97c4c81feb28ffcafac36784f`
- **私有证据目录（不入 Git）**：`D:\0噢鲸鲸！？\缓存\gemini-independent-wl-audit-private`（预建空目录，供 Stage 5 使用）

## 已完成交付物清单

| 文件 | 阶段 | 核心内容 |
|---|---|---|
| [`01-INDEPENDENT-FIRST-IMPRESSION.md`](./01-INDEPENDENT-FIRST-IMPRESSION.md) | Stage 1（已冻结） | 无历史结论的 12 项独立源码审查判断（禁止回改） |
| [`02-ACTUAL-ARCHITECTURE.md`](./02-ACTUAL-ARCHITECTURE.md) | Stage 2 | 真实 3 进程架构图、14 模块健康度矩阵、A–E 五条单轮全链路追踪 |
| [`03-MODEL-REQUEST-TRACE.md`](./03-MODEL-REQUEST-TRACE.md) | Stage 2 | 83 次真实请求实测遥测 + 隔离同版本 wire 重建 + 完整请求来源追踪表 |
| [`04-PERSONA-AND-CONTINUITY.md`](./04-PERSONA-AND-CONTINUITY.md) | Stage 3 | 人格 6 层来源图谱、9 项表达影响因素独立评估、9 维人格连续性矩阵 |
| [`05-MEMORY-LIFECYCLE.md`](./05-MEMORY-LIFECYCLE.md) | Stage 4 | 记忆全生命周期追踪、16 库全景审计、10 项核心记忆问题独立判断 |
| [`scripts/`](./scripts/) | Stage 1–4 | `index-codebase.mjs`、`analyze-telemetry.mjs`、`reconstruct-wire-requests.mjs`、`analyze-memory-stats.mjs` |
| [`results/`](./results/) | Stage 1–4 | 脱敏统计与重建 JSON（`stage1-freeze.json`、`stage1-inventory.json`、`stage2-telemetry.json`、`stage2-wire-reconstruction.json`、`stage34-memory-stats.json`） |

## 阶段性核心发现速览（Stage 1–4 已证伪/证实，待 Stage 5–7 交叉验证）

1. **[A 级证实] `"quoted"` 历史折叠协议在当前主力配置下全面生效**：`wb-deepseek-v4.1-flash` 走 `127.0.0.1:8788/v1`（非 `api.deepseek.com` 白名单）触发 `thinkingHistoryProtocol() === "quoted"`，导致桌面（34/34 首轮实测 `message_count <= 6`，84.2% 在第 2 条 `replace`，首轮缓存命中中位数 **0.0%**）与 QQ 私聊均把全部多轮对话压进单条 `role: "user"` JSON 字符串，请求中 **0 条 `assistant` 历史消息**。
2. **[A 级证实] 桌面单轮框架与工具开销极高**：用户发言 p50 仅 **23 tokens**，但系统固定叠加 `system`(2,672) + `toolDefinitions`(3,174–3,581) + `pluginReference`(860) ≈ **6,700+ tokens**，且 34 轮桌面私聊触发 55 次工具调用（含 `qx_read_local_memory` 32 次）与 42 次续轮（平均 2.24 次 LLM/消息），输出 token 中位 **62.5%** 消耗在思考链，首可见延迟 p50 2.92s / p90 7.25s。
3. **[A 级证实] 跨进程边界令召回诊断 100% 静默失效**：`private-context.mjs` 在插件子进程调用 `noteTurnEvidence()`，而 `AsyncLocalStorage` 仅在宿主进程激活，24/24 条诊断记录 `recall` 全为 `unknown/null`。
4. **[A 级证实] 记忆规模极小却背负重型易超时云端 RAG + 多个真实断层**：全部活跃长期记忆仅 **75 条、5,049 字**，却对远端 SiliconFlow 设 **355ms 硬超时**（实测 34 轮出现 **10 次失败**）；后台语义队列硬编码只消费 `channel='web'`，导致 **24 条 QQ 原话（68.6%）永久滞留 `pending`**；`matchesClaim()` 默认屏蔽 `persona`（非 identity）和 `creative`/`virtual`（已隐藏 3/11 活跃语义记忆）；每日日记 4 次仅成功 1 次且不带 `qx.md`、不读 QQ 原话；`host/` 下堆积 10 个几乎全空的遗留 SQLite 库。
5. **[A 级代码证实] 跨渠道彻底割裂与 QQ 历史脆弱性**：桌面（`sessions/*.jsonl`）与 QQ（`qx-qq-receipts.sqlite`）完全独立实现且不共享对话流；QQ `privateHistory()` 将 `qx.md` 全文 SHA-256 编入历史 `scope`，修改 `qx.md` 任意字符会静默丢弃全部 QQ 历史；`qq-turn.mjs` 每轮发送 6 条 `system` 消息（含放错位置击穿缓存的 `相关往事`、每 2 小时爬升的 `潮汐`、精确到分钟时间、以及紧贴用户输入的 500–1,000 字 `【当轮记忆整理】` 表单协议）。

## 下一阶段续跑入口

- **立即从 Stage 5 开始**：只读研究 `qx-qq-receipts.sqlite`（重点 2026-12-21 19:31–19:56 主人私聊）、`qx-memory.sqlite`、日记与回执，将含原文的私有证据写入 `D:\0噢鲸鲸！？\缓存\gemini-independent-wl-audit-private\`（绝不入 Git），脱敏统计与定性分析写入 `06-REAL-EXPERIENCE-AUDIT.md`。
- 随后依次完成：Stage 6（外部论文与官方文档验证 → `07-EXTERNAL-RESEARCH.md`）→ Stage 7（既有研究独立复核与离线复算 → `08-PREVIOUS-STUDIES-REVIEW.md`）→ Stage 8（软件工程可维护性审查 → `09-MAINTAINABILITY.md`）→ Stage 9（根因清单、三套方案设计、正式 `README.md` 与 `12-CODEX-HANDOFF.md`）。
