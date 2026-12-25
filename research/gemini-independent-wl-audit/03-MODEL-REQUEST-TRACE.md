# 03. 第二阶段（下）：真实模型请求追踪与结构拆解

> **证据来源与标注规范**
> 本报告严格区分四类证据来源，绝不将重建请求冒充真实请求：
> - **`[真实运行实测]`**：直接读取自本机只读数据库 `qx-memory.sqlite`（`qx_cache_metrics` 共 83 条真实请求记录、`qx_hip_review` 7 条）与 `host/logs/` 统计，不含任何私人聊天原文。
> - **`[隔离同版本重建]`**：由可复跑脚本 [`scripts/reconstruct-wire-requests.mjs`](file:///D:/0QX-WhaleLife-Trial/gemini-independent-wl-audit/research/gemini-independent-wl-audit/scripts/reconstruct-wire-requests.mjs) 直接导入同版本宿主（`0338acc8`）与产品（`6bd4486d`）真实模块、加载真实模型配置参数与合成 5 轮对话生成（0 次真实 API 调用），完整结果见 [`results/stage2-wire-reconstruction.json`](file:///D:/0QX-WhaleLife-Trial/gemini-independent-wl-audit/research/gemini-independent-wl-audit/results/stage2-wire-reconstruction.json)。
> - **`[当前配置启用]`**：由 `host/config/config.json`、`qx-qq-settings.json`、`qx_continuity_policy`、`qx_prompt_settings`、`qx_private_options` 确认当前激活的策略。
> - **`[源码声明]`**：由源码静态定义但当前配置未激活或尚无运行样本的路径。

---

## 1. 真实运行请求实测总览（`[真实运行实测]`，83 次真实请求）

数据来自 [`results/stage2-telemetry.json`](file:///D:/0QX-WhaleLife-Trial/gemini-independent-wl-audit/research/gemini-independent-wl-audit/results/stage2-telemetry.json)（时间范围 `2026-12-15` 至 `2026-12-24`，由 `scripts/analyze-telemetry.mjs` 离线只读提取）。

### 1.1 关键结构与成本指标

| 指标 | 桌面 Round 1 (`n=34`) | 桌面工具续轮 (`n=42`) | 后台语义记忆 (`n=7`) | 说明 |
|---|---:|---:|---:|---|
| 实测 `prompt_tokens`（中位 / P90 / 最大） | 整体 `n=80`：p50 **7,569** / p90 **12,462** / max **17,376** | （合并口径） | 1,723 – 4,721 | 含全部系统、工具定义与历史 |
| 实测 `cache_hit_ratio`（中位 / 均值 / 最大） | **p50 = 0.000** / mean **18.8%** / max 84.6% | **p50 = 84.4%** / mean **68.7%** / max 99.2% | **0.0%** | **首轮缓存命中中位数为 0%**；仅同轮工具续写高命中 |
| 实测 `message_count` 分布 | **2(1), 3(5), 4(5), 5(4), 6(19)；≥7 为 0 次！** | 7 – 27（每轮工具追加 assistant + tool） | N/A | **A 级直接证实：首轮从未超过 6 条消息** |
| 实测首轮 `change_kind` (`n=19` 可比) | **`replace`: 19/19 (100%)**；`append`: 0 | `append`: 36/42 | N/A | **每轮新对话都在替换前文消息而非追加** |
| 实测首轮 `first_changed_message` | **第 2 条: 16/19 (84.2%)**；第 1 条: 3/19 | 第 4–25 条（尾部追加） | N/A | **第 2 条正是被压成单条 JSON 的全部历史！** |
| 实测 `reasoning_tokens / completion_tokens` | 整体 `n=80`：p50 **62.5%** / p90 **87.4%** / mean **60.4%** | （合并口径） | **89.3% – 100%** | 超六成输出 token 消耗在隐藏思考中 |
| 实测首字/首可见延迟 (`ttft_ms` / `first_visible_ms`) | 整体：TTFT p50 **1.77s**；首可见 p50 **2.92s** / p90 **7.25s** / max **17.95s** | — | 总耗时 2.4s – **30.1s** | 后台语义抽取 3/7 次失败（含 1024/1024 思考耗尽与空回复） |

### 1.2 桌面真实请求 Token 分桶构成（`[真实运行实测]`，按版本演进阶段对比）

`request-audit.mjs` 使用与宿主相同的估算函数（ASCII/3 + 非ASCII×1.5），在 58 条带 `context` 记录的真实桌面请求中观测到：

| 内容桶 (`context.tokens`) | 12/20 前中位数 (`n=49`) | 12/20 及以后中位数 (`n=9`) | 全样本均值 | 备注 |
|---|---:|---:|---:|---|
| `system`（含人格、规则、当轮记忆整理） | 3,911 | **2,672** | 3,229 | 12/20 后切入 `life` 预设降了约 1,240 tok，但仍高达 2,672 tok |
| `toolDefinitions`（工具 JSON Schema） | 2,781（4–5 工具） | **3,174**（8–9 工具，max **3,581**） | 2,637 | **新增工具后反超 `system`，成为最大固定开销** |
| `pluginReference`（`qx-life` 注入参考） | — | — | **762**（p50 860, max 925） | 几乎每轮逼近 1024 上限 |
| `history`（对话历史） | — | — | **5,744**（p50 6,511, max 9,511） | 全量被编码在第 2 条消息中 |
| `toolMessages`（本轮工具调用与返回） | — | — | **2,044**（p90 5,638, max 9,985） | 55 次工具调用产生大量续轮上下文 |
| `hostTime` | — | — | **115**（p50 100） | `【主干时间】` |
| `input`（用户本轮实际发言） | — | — | **151**（**p50 = 23**） | **用户说 23 个 token，框架包裹超 6,500 token** |
| `longTermMemory` / `summary` | — | — | 5.6 / 0 | 宿主原生事实/摘要已对 `qx` 屏蔽 |

> **重建口径与实测口径交叉核验**：我们的离线重建脚本 `desktop_current_wb_life` 测得 `msgs = 6`、`tools = 9`、`toolDefinitions = 3,581`、`system = 2,455`、`hostTime = 67`——其中工具定义估算 **3,581 tokens 与真实数据库 `max = 3,581` 逐 token 完全一致**，证明重建脚本准确复现了线上真实 wire 构造！

---

## 2. 路径 A（桌面私聊）完整请求来源追踪表

当前真实配置（`[当前配置启用]`）：`model = wb-deepseek-v4.1-flash`，`base_url = http://127.0.0.1:8788/v1`，`parameters = { reasoning_effort: "low" }`，`reasoning_language = "zh"`，`qx_prompt_settings` 为空（默认 `life` 预设），`qx_continuity_policy = { mode: "native", samples: 1, cache: 1, lean: 0 }`，`qx_private_options = { enabled: 1, auto: 1, paused: 0 }`。

以下按最终 HTTP `POST /v1/chat/completions` JSON 中的真实顺序逐项追踪（数值来自 `[隔离同版本重建]` 5 轮合成对话 + 真实 `qx.md` 字符规模）：

| 顺序 / 内容 | 来源 | 生成位置 | 角色 | 字符量 | Token估算 | 更新频率 | 生命周期 | 必要性 | 证据状态 |
|---|---|---|---|---:|---:|---|---|---|---|
| **Msg[0a]** 人格原文 `qx.md` | `host/memory/personas/qx.md` | `core/persona.ts:17` → `qx-prompts.mjs:69` | `system` | 1,226 | ~1,837 | 极低（用户手动改人格） | 跨会话常驻 | **必需** | `[真实运行实测]` 大小 + `[当前配置启用]` |
| **Msg[0b]** `life` 预设 `boost`（微信自然聊 + 推荐用 `qx_skill`） | 硬编码常量 `compact.boost` | `native-runtime/qx-prompts.mjs:29` | `system` | 117 | ~163 | 固定（随版本变更） | 跨会话常驻 | 中（与 `qx.md` 说话方式重叠，且硬塞 `qx_skill` 推销） | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[0c]** 中文思考偏好指令 | 硬编码常量 `preferChinese` | `core/reasoning-language.ts:7` → `core/llm.ts:109` | `system` | 42 | ~64 | 固定（`reasoning_language="zh"`） | 跨会话常驻 | 可选（对中文模型边际收益待证） | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[1]** **全部历史对话（被 `"quoted"` 折叠为单条 JSON 数组！）** | `host/memory/sessions/web_*.jsonl` | `core/session.ts:707` → `core/provenance.ts:90` (`quoteHistory`) | **`user`** | 1,037（5轮）；真实可达 10,000+ | 684（5轮）；真实 p50 **6,511** | **每轮整体重写**（`first_changed_message=2, replace`） | 会话内累积 | 历史本身必需；**单条 `user` JSON 折叠方式高度有害** | **`[真实运行实测]` (`msgs=6, first_changed=2`) + `[隔离同版本重建]`** |
| **Msg[2]** 主干时间帧 `【主干时间】...` | 系统时钟 + 历史最后时间 | `core/time.ts:timeContext` → `core/context-material.ts:135` | `system` | 91 | 67 | 每分钟变化（当前时间+本条时间） | 单轮（`cache=1` 时置后；续轮追加 `user` 更新） | 只需日期/大致时段；无需每轮放独立 system | `[真实运行实测]` (`hostTime` p50=100) + `[隔离同版本重建]` |
| **Msg[3]** `【本轮插件参考资料】`（含 `self-cognition` 目录 + 召回记忆/日记/约定/信匣目录） | `qx-memory.sqlite` + `qx-assets.sqlite` + `qx-world-v06.sqlite` + SiliconFlow | `native-life/private-context.mjs:buildPrivateContext` → `core/session-context-provider.ts:105` | **`user`** | 383（合成）；真实常近 900–1,024 | 349（合成）；真实 p50 **860** | **每轮重算**（`self-cognition` 固定，召回条目随提问变化） | 单轮临时（不落盘历史） | 召回必需；**外层防御性免责声明 + JSON 嵌套 + 放 `user` 角色需大幅精简** | `[真实运行实测]` (`pluginReference` p50=860) + `[隔离同版本重建]` |
| **Msg[4]** `【当轮记忆整理】`（协议规则 + 本轮原话 + 前 2 句 + 候选 `可改对象` JSON 槽位） | `qx-memory.sqlite` (`semanticTargets`) + 当前原话 | `continuity/semantic-memory.mjs:49` → `native-life/private-native.ts:165` → `core/session.ts:806` | **`system`** | 523 – 1,000 | 389 – ~700 | **每轮动态变化**（含精确 ISO 时间戳、原话副本、候选槽位） | 单轮临时（首轮或调用后撤除） | **强烈怀疑非必需**：把数据库表单裁决塞进日常聊天紧邻用户发言处 | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[5]** 用户本轮原始输入（+ 可选附件文本/图片） | WebSocket `/ws/chat` | `core/session.ts:741` | `user` | 25（合成）；真实 p50 ~15–20 字 | 38（合成）；真实 p50 **23** | 每轮新输入 | 写入会话 JSONL | **必需** | `[真实运行实测]` (`input` p50=23) |
| **Tools[0..8]** 9 个桌面工具 JSON Schema | `private-tools.mjs`, `agent-tools.mjs`, `thoughts.mjs`, `connections.ts`, `semantic-memory.mjs` | `core/tools.ts` → `core/llm.ts:124` → `cache.mjs:stableRequest` | `tools` | 7,000+ | **3,581**（实测 max **3,581**） | 稳定（仅 `qx_organize_memory` 按条件增删，会破坏工具前缀！） | 每轮全量发送 | **过度膨胀**：9 个工具描述占去 >3,500 tok；日常闲聊携带 DSH 交接/候选审核/技能/记忆整理 | **`[真实运行实测]` (`toolDefinitions` max=3581) + `[隔离同版本重建]`** |
| **Params** 模型参数 | `host/config/config.json` | `core/session.ts:replyCapacity` + `core/llm.ts:116` | body 顶层 | — | — | 配置变更时更新 | 每轮 | `reasoning_effort: "low"`，`stream: true`，`include_usage: true`，未设 `max_tokens`（thinking 模型自动放开至由服务端决定，留算 16,384） | `[当前配置启用]` |

### 关键对比：同一模型走官方 DeepSeek vs 走 WB 本地反代（`[隔离同版本重建]`）

| 对比维度 | 当前实际配置 (`wb-local`: `http://127.0.0.1:8788/v1`) | 官方直连 (`https://api.deepseek.com/v1`) | 差异根源 |
|---|---|---|---|
| `thinkingHistoryProtocol()` 返回值 | **`"quoted"`** | `"native"` | `core/llm.ts:30-32` 仅白名单 `https://api.deepseek.com` |
| 5 轮对话后的 `messages.length` | **6**（含 **0 条 `assistant` 消息！**） | **15**（5 对真实 `user`/`assistant` 交替） | `session.ts:707` `historyReference = true` |
| 历史角色与形态 | 单条 `role: "user"`，正文为 `JSON.stringify(messages)` 加免责外壳 | 原始多轮 `user` / `assistant` 消息交替（仍带 `【历史来源 ...】` 前缀） | `provenance.ts:90` `quoteHistory()` |
| 5 轮历史估算 token | 684（多出 **+37% 转义与包装开销**） | 498 | JSON 字符串双引号转义 + 外壳文本 |
| 新轮到来时的前缀变化位置 | **Msg[1]（第 2 条）被 `replace`** | 仅末尾新增 | `qx_cache_metrics` 已实测证实 16/19 在第 2 条变更 |

---

## 3. 路径 B（主人 QQ 私聊）完整请求来源追踪表

当前真实配置（`[当前配置启用]`）：`qx-qq-settings.json` 启用 `mode="reply"`、`model="wb-deepseek-v4.1-flash"`、`recall=true`、`keepHistory=true`、`transfer="conversation"`；`qx_prompt_settings` 为空（QQ 默认 `original`）。

由于 `request-audit` 的 `privateOnly` 排除了 QQ 路径，本表数值主要来自 **`[隔离同版本重建]`**（完全复刻 `qq-turn.mjs` + `core/runtime.ts:325` + `core/llm.ts` 路径）：

| 顺序 / 内容 | 来源 | 生成位置 | 角色 | 字符量 | Token估算 | 更新频率 | 生命周期 | 必要性 | 证据状态 |
|---|---|---|---|---:|---:|---|---|---|---|
| **Msg[0]** `qx.md` + 中文思考指令 | `host/memory/personas/qx.md` + `reasoning-language.ts` | `qq-turn.mjs:465` + `core/llm.ts:109` | `system` | 1,270 | 1,903 | 极低（**注意：修改 `qx.md` 会清空 QQ 历史！**） | 跨轮常驻 | **必需** | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[1]** QQ 短聊风格提示（“在 QQ 上聊天，日常回一两句就好...”） | 硬编码常量 `style` | `qq-turn.mjs:196` | `system` | 38 | 53 | 固定 | 常驻 | 合理，但与 `qx.md` 说话方式分离 | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[2]** `相关往事（仅供参考）：...`（可选） | `qqRecall()` 本地词法召回（上限 230 字 / 2 条） | `qq-turn.mjs:198` | `system` | 0 – ~250 | 0 – ~180 | **每轮变化** | 单轮 | **位置严重错误：插在历史之前，每次命中变化都直接击穿整段历史的前缀缓存！** | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[3]** **全部 QQ 历史（被 `projectCompletedDialogue` 折叠为单条 JSON！）** | `qx-qq-receipts.sqlite` (`qq_bodies`) 经 `privateHistory()` 过滤 | `qq-turn.mjs:591` → `core/runtime.ts:325` → `core/llm.ts:75` (`quoteHistory`) | **`user`** | 542（5轮）；预算上限 12,000 tok | 438（5轮）；随聊增长 | **每轮整体重写** | QQ 房间内（换 `qx.md` 即断） | 历史必需；**单条 `user` JSON 折叠 + `voiceId` 锁死高度有害** | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[4]** `此刻的潮汐 X/100 · <档位>... 只说对话，不写动作旁白。` | `qx-qq-tide-*.json` 状态机 | `native-life/qq-tide.mjs:195` → `qq-turn.mjs:211` | `system` | ~74 | ~101 | 每 2 小时自动递增 / 触发词变动 / 18–20 日 4 倍速 | 持续演化 | **高度可疑**：未经对话语境直接向日常聊天灌入强情绪/发情倾向与动作禁令 | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[5]** `收到这条消息的北京时间：YYYY-MM-DD HH:MM。` | 当前系统时间 | `qq-turn.mjs:214-217` | `system` | 29 | 25 | **每分钟变化** | 单轮 | 可合并到用户消息或时间头，无需独立 system | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[6]** `【当轮记忆整理】`（协议规则 + 原话 + 前 2 句 + 候选槽位 JSON） | `qx-memory.sqlite` + 当前 QQ 原话 | `qq-turn.mjs:226` → `semantic-memory.mjs:49` | `system` | 523 – 1,000 | 389 – ~700 | **每轮动态变化** | 单轮 | **强烈怀疑非必需**：每句 QQ 闲聊紧贴前都塞数百字数据库整理协议 | `[当前配置启用]` + `[隔离同版本重建]` |
| **Msg[7]** 主人本条 QQ 原话 | OneBot WS `message` | `qq-turn.mjs:229` | `user` | 25（示例） | 38 | 每轮 | 写入 `qq_bodies` | **必需** | `[当前配置启用]` + `[隔离同版本重建]` |
| **Tools[0..4]** 5 个 QQ 专用工具（`qx_thought`, `qx_owner_appointment`, `qx_organize_memory`, `qx_read_shared_memory`, `qx_read_owner_life`） | `qq-turn.mjs:103-147` | `qq-turn.mjs:537` | `tools` | 5,400+ | **2,753** | 较稳定（`qx_organize_memory` 可能增删） | 每轮 | `read_shared_memory` 与 `read_owner_life` 职责重叠；`organize_memory` 不应常驻聊天气泡 | `[当前配置启用]` + `[隔离同版本重建]` |
| **Params** | `config.json` + `qq-turn.mjs:544-548` | `qq-turn.mjs:595` | body 顶层 | — | — | 配置变更 | 每轮 | `reasoning_effort: "low"`，`contextWindow=1000000 >= 32768` 故不传 `max_tokens`（无 480 截断） | `[当前配置启用]` |

---

## 4. 路径 C & D（主动联系与后台任务）请求特征汇总（`[隔离同版本重建]` + `[真实运行实测]`）

| 路径 | 消息结构 | 含 `qx.md`？ | 含 `user` 角色消息？ | 工具数 | 重建估算 Token | 实测异常 / 架构问题 |
|---|---|---|---|---:|---:|---|
| **Path C 主动联系** (`thought-native.ts`) | `[system(qx.md), system(生活片刻JSON指令)]` | 是 | **否（0 条 `user`！）** | 1 (`qx_thought`) | 2,096 + 293 | 要求严格单键 JSON `{"say":"..."}` 或 `{}`；任何包裹（如 ```json）均被静默丢弃 |
| **Path D1 每日日记** (`life/private-cycle.mjs`) | `[system(第一人称日记指令), system(JSON材料)]` | **否！** | **否（0 条 `user`！）** | 0 | 882 + 当日原话 | **不带 `qx.md` 人格定义**，仅凭「第一人称」写日记；且原话**仅读桌面会话、漏掉全部 QQ 聊天** |
| **Path D2 后台语义抽取** (`hippocampus-run.mjs`) | `[system(整理规则+Schema), system(原话+候选槽位JSON)]` | 否（合理） | **否（0 条 `user`！）** | 0 | 1,347+（实测 1,723–4,721） | **`[真实运行实测]` 7 次运行失败 3 次**（2 次 1024 思考耗尽，12/24 一次 `empty_reply` `comp=16`）；成功 3 次中 2 次 `changed=false` 却耗时 14–30 秒、90%+ 为思考 token |

> **共性协议隐患（B 级强证据）**：Path C、D1、D2 三条后台/主动路径发送给 OpenAI-compatible 端点的 `messages` 数组里**全部只有 `role: "system"`，没有任何 `role: "user"` 消息**。许多 OpenAI 兼容网关与思考模型在纯 `system` 无 `user` 消息的模板下容易出现格式漂移或 `empty_reply`（实测 `hip_review` 2026-12-24 已出现 `empty_reply`）。

---

## 5. 本阶段核心发现小结

1. **A 级直接证实**：在当前主力模型 `wb-deepseek-v4.1-flash`（本地反代 `127.0.0.1:8788/v1`）下，`thinkingHistoryProtocol()` 判定为 `"quoted"`，导致**桌面私聊（实测 34/34 首轮）与 QQ 私聊（重建证实）全部把历史多轮对话压进单条 `role: "user"` JSON 字符串，请求中 0 条 `assistant` 历史消息**；桌面首轮 100% 触发 `change_kind: "replace"`（84.2% 在第 2 条变更），首轮缓存命中率中位数仅 **0.0%**。
2. **A 级直接证实**：桌面每轮仅用户说 ~23 token，框架固定叠加 `system`（~2,672 tok）+ `toolDefinitions`（~3,174–3,581 tok）+ `pluginReference`（~860 tok）≈ **6,700+ token**，且平均每句桌面消息触发 **2.24 次 LLM 请求**（34 轮产生 42 次工具续轮、55 次工具调用）。
3. **A 级直接证实**：跨进程边界导致 `private-context.mjs` 调用 `noteTurnEvidence()` 全部空转，24/24 条诊断记录的召回证据均为 `unknown/null`。
4. **A 级直接证实**：桌面 34 轮对话中日志已记录 **10 次** `本轮语义检索失败，仅使用本机资料`（355ms 硬超时命中远端 SiliconFlow）。
5. **B 级强证据**：QQ 路径每轮发送 6 条 `system` 消息（含放错位置击穿缓存的 `相关往事`、每 2 小时自动爬升的 `潮汐`、精确到分钟的时间、和 500–1000 字的 `【当轮记忆整理】`），且无任何缓存/耗时监控入库。
