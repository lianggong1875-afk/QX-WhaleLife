# 02. 第二阶段（上）：真实总体架构与全链路调用追踪

> **版本基线**：产品源码 `6bd4486d3040d9ef493d51e8cd7da5941a512716`；配对宿主 `0338acc85de652f22a1083d64990bcd666d2e429`；实测运行数据目录 `D:\0QX-WhaleLife-Trial\native-life`（只读核查）。
> 本文档完全依据实际入口、运行进程、函数调用链与持久化落盘路径绘制，**不依据目录名或理想化文档推断**。

---

## 1. 实际运行拓扑（非理想化视图）

系统在 Windows 上实际以 **3 个协作进程 + 1 个外部 OneBot 进程（NapCat）+ 1 个本地反代（WB `127.0.0.1:8788`）+ 16 个 SQLite 库 + JSONL/JSON 文件集** 运行：

```mermaid
flowchart TB
    subgraph DesktopShell["进程 1：桌面壳 (QX.WhaleLife.Desktop.exe, .NET/WebView2)"]
        WPF["Program.cs / MainWindow.cs / NativeHost.cs"]
        WV["WebView2 UI (连接 http://127.0.0.1:<ephemeral>)"]
    end

    subgraph HostProc["进程 2：宿主+外部劫持层 (node start.mjs --upstream whalelife-pinned --data native-life)"]
        START["QX-WhaleLife/native-runtime/start.mjs"]
        BOOT["whalelife-pinned/core/index.ts:boot()"]
        WEB["core/web.ts (HTTP + /ws/chat + /ws/logs)"]
        SESS["core/session.ts (Sessions.runChat)"]
        MEMENG["core/memory.ts + core/memory-engine.ts"]
        LLM["core/llm.ts + core/model-http.ts"]
        QXBRIDGE["core/qx-bridge.ts (动态 import QX_RUNTIME_ROOT)"]

        subgraph Patches["start.mjs 挂载的 4 层运行时劫持/包装"]
            P1["qx-prompts.mjs (openPromptStudio -> runtime.llm.qxPrompts)"]
            P2["request-audit.mjs (包装 llm.chat + globalThis.fetch)"]
            P3["turn-scope.mjs (包装 sessions.runChat + llm.chat, AsyncLocalStorage)"]
            P4["handoff-host.mjs + native-bridge-session.mjs (Proxy 包装 memoryEngine / readConversationPage)"]
        end
    end

    subgraph PluginProc["进程 3：隔离插件子进程 (node plugin-process-relay.ts -> host/plugins/qx-life)"]
        QXIDX["native-life/index.ts:apply()"]
        PRIV["private-native.ts + private-context.mjs + private-tools.mjs + agent-tools.mjs"]
        QQ["qq-native.ts + onebot.mjs + qq-turn.mjs + qq-tide.mjs"]
        THOUGHT["thought-native.ts + thoughts.mjs + initiative.mjs"]
        CYCLE["life/private-cycle.mjs (每日日记) + hippocampus-run.mjs (后台语义抽取)"]
        WORLD["world.mjs + planner-native.ts + assets-native.ts + connections.ts"]
        CLOUD["memory/cloud.mjs (SiliconFlow 向量/重排)"]
        ARBITER["continuity/arbiter.mjs (独立打开 qx-memory.sqlite)"]
    end

    subgraph External["外部与本地服务"]
        WB["WB 本地反代 (http://127.0.0.1:8788/v1 -> deepseek-v4.1-flash)"]
        SF["SiliconFlow (https://api.siliconflow.cn/v1 -> Qwen3 Embed/Rerank)"]
        NAPCAT["本机 OneBot/NapCat (ws://127.0.0.1:3303/)"]
    end

    subgraph Storage["持久化存储 (D:\0QX-WhaleLife-Trial\native-life)"]
        S_HOST["host/memory/sessions/*.jsonl + index.json + personas/qx.md"]
        S_MEM["qx-memory.sqlite (38表: 记忆/语义/缓存指标/日记/策略)"]
        S_QQ["qx-qq-receipts.sqlite (qq_bodies/qq_receipts) + qx-qq-tide-*.json"]
        S_ASSET["qx-assets.sqlite (458 MB: 信匣/手记/画廊/小屋)"]
        S_WORLD["host/qx-world-v06.sqlite (日程/念头/联系限流)"]
        S_CLOUD["qx-cloud-memory/qx-semantic.sqlite (68向量缓存)"]
        S_DEAD["host/ 下其余 10 个几乎全空的遗留 SQLite 库"]
    end

    WPF -->|启动+stdin/stdout控制| START
    WV <-->|HTTP & /ws/chat| WEB
    START --> BOOT --> WEB
    WEB --> P3 --> SESS
    SESS <-->|Proxy| P4
    SESS <-->|IPC/RPC| PRIV
    SESS --> P3 --> P2 --> LLM --> WB
    SESS <--> S_HOST
    P2 --> S_MEM
    P4 <--> S_MEM
    QXBRIDGE -.-> SESS

    NAPCAT <-->|OneBot WS| QQ
    QQ <--> S_QQ
    QQ -->|IPC/RPC ctx.llm.chat| P1 --> P2 --> LLM
    THOUGHT -->|60s轮询| QQ
    THOUGHT -->|IPC/RPC ctx.llm.chat| P2
    CYCLE -->|60s轮询| P2
    PRIV <--> ARBITER <--> S_MEM
    PRIV <--> CLOUD <--> SF
    CLOUD <--> S_CLOUD
    WORLD <--> S_WORLD
    WORLD <--> S_ASSET
```

### 关键架构实情（源码直接核实）

1. **双进程 + 跨进程状态断层**：`qx-life` 由 `core/runtime.ts:load(..., isolated=true)` 派生到独立子进程（`plugin-process-relay.ts`），与主进程通过 `PluginRPC` 通信；而 `start.mjs` 在**主进程**内通过 `installContinuity`、`installRequestAudit`、`openPromptStudio` 包装宿主核心对象。
   - **直接证实的跨进程缺陷（A 级证据）**：`private-context.mjs` 运行在插件子进程，但它导入并调用 `continuity/turn-scope.mjs:noteTurnEvidence()`，而 `turn-scope.mjs` 的 `AsyncLocalStorage` 仅在主进程内激活。实测 `qx_cache_metrics` 中带 `diagnostics` 的 **24/24 条记录（100%）** 全部呈现 `recall.executed=null`、`stageStates.recall="unknown"`。
   - **双连接写同一 SQLite**：主进程（`start.mjs` → `openContinuitySettings` + `openArbiter` + `openCacheDashboard`）和子进程（`native-life/index.ts` → `openArbiter` + `openPrivateCycle` + `openContinuityStore`）各自独立打开 `qx-memory.sqlite`，仅靠 `PRAGMA busy_timeout` 和短事务协调。
2. **两条完全割裂的对话引擎**：
   - **桌面私聊**：走宿主 `Sessions.runChat()`，对话存 `host/memory/sessions/web_*.jsonl`，上下文经 `contextFrame` + `SessionContextProviders` 拼装，工具由宿主 `Tools` 注册表驱动，支持无限轮工具循环。
   - **QQ 私聊**：完全绕开宿主 `Sessions`，由 `qx-life` 子进程里的 `qq-turn.mjs` 独立实现对话状态机，对话存 `qx-qq-receipts.sqlite`，自行拼装 `messages[]` 与 5 个专用工具，经 `ctx.llm.chat`（RPC）直连 `core/llm.ts`，最多只允许 1 轮工具续写。
3. **宿主与产品层边界高度缠绕**：虽然存在 `host/patches/` 补丁导出机制，但 `whalelife-pinned/core/` 已深度硬编码 QX 专用分支（`p.id === "qx"` 在 `session.ts` 出现 15+ 处，`runtime.ts:325` 硬编码 `id === "qx-life" && value.qxPrompts`，`core/qx-bridge.ts` 通过 `QX_RUNTIME_ROOT` 反向 import `QX-WhaleLife/continuity/*`）。

---

## 2. 模块实际职责与健康度审查矩阵

| 模块 | 实际职责 | 输入来源 | 输出对象 | 直接影响模型 | 持久化数据 | 同类职责重叠模块 | 产品必需 | 过度耦合 | 独立可测 | 清晰退出 | 定位难度 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 桌面壳 (`desktop/`, `.qx-desktop`) | WebView2 容器、单实例互斥、托盘驻留、拉起 `start.mjs` | 快捷方式参数、`install.json`、`native-runtime.json` | WebView2 窗口、`start.mjs` stdin/stdout、`qx-desktop-lifecycle.jsonl` | 否 | `qx-desktop-lifecycle.jsonl`、`webview-profile/` | 无 | 是 | 低 | 中 | 是（`StopAsync` + 互斥锁校验） | 低 |
| 启动与劫持外壳 (`native-runtime/start.mjs`, `plugin-deploy.mjs`) | 校验宿主 SHA、原子锁、把 `native-life` 拷入 `host/plugins/qx-life`、调用 `core.boot()` 并挂 4 层包装 | CLI 参数、宿主源码、产品源码 | 运行中宿主、`native-runtime.json`、`host/plugins/qx-life/` | **是**（挂 `qxPrompts`/`continuity`/`request-audit`） | 锁/格式标记文件、部署副本 | 与 `whalelife-pinned/core/host-supervisor.ts` 重叠 | 是（形态可大幅简化） | **极高** | 中 | 是（事务回滚 + `cleanup()`） | 高 |
| 自主维护宿主 (`whalelife-pinned/core/*`) | Web/WS 服务、Cordis 插件子进程隔离、会话锁与队列、`Sessions` 组装、LLM SSE 传输、模型配置、原生记忆引擎 | `config.json`、HTTP/WS、`qx-life` RPC、`qx-bridge.ts` | 模型 HTTP 请求、SSE 流、`host/memory/`、日志 | **是** | `host/memory/*`、`host/config/*`、`host/logs/*` | 其内置 `MemoryEngine`/`facts.md`/插件商店与 `qx-life` 大量重叠且被屏蔽 | 核心引擎必需；插件商店/多租户/内置事实可裁 | **高**（硬编码 `qx` 分支 + 反向 import `QX_RUNTIME_ROOT`） | 中 | 是（`runtime.close()`） | 高 |
| 提示词工作室 (`native-runtime/qx-prompts.mjs`) | 编译桌面 `life`/`original`/`engineering`/`custom` 预设；为 QQ `ctx.llm.chat` 重排动态 system 与超窗裁剪 | 宿主常量、`qx_prompt_settings`、`qx.md` | `qxPrompt` 计划、`messages[0]`、`describeWire` 观测 | **是** | `qx_prompt_settings`（当前 0 行） | 与 `core/persona.ts`、`core/context-material.ts`、`qq-turn.mjs` 规则分散 | 是（应统一收口） | 高（紧耦 `promptDefaults` 行拆分） | 高 | 是 | 中 |
| 请求审计与缓存看板 (`request-audit.mjs`, `cache.mjs`, `cache-dashboard.mjs`) | 包装 `llm.chat` 和 `globalThis.fetch` 统计 token 分桶、前缀匹配、缓存命中、TTFT 与耗时 | 序列化前/后请求体、SSE 首包时间、provider `usage` | `qx_cache_metrics`、`qxContextSnapshot`、控制台缓存页 | 轻微（`cache.mjs` 在 `cache=1` 时规整 tool schema 与时钟） | `qx_cache_metrics`(83)、`qx_cache_config`(1) | 与宿主 `core/diagnostics.ts`、`core/cache-diagnostics.ts` 部分重叠 | 观测很有用；`stableRequest` 等价物可内置 | 高（全局劫持 `globalThis.fetch`） | 高 | 是 | 中 |
| 连续性桥接与交接 (`continuity/native-bridge*.mjs`, `handoff*.mjs`, `turn-scope.mjs`, `samples.mjs`) | `AsyncLocalStorage` 私聊门禁、快捷指令本地拦截、Proxy 替换 `memoryEngine` 隐藏撤回/重投影日记、跨会话与风格样本注入 | `sessions.runChat` 参数、`qx_continuity_policy`、`qx_dialogue_rows`、`qx_expression` | 修改后的 `memoryEngine`/`messages`、本地视图、`qx_dialogue_rows`(113) | **是** | `qx_continuity_*`、`qx_dialogue_*`、`qx_expression`(0)、`qx_handoffs`(1) | 与宿主 `memory-diary.ts` 及 `private-context.mjs` 高度重叠 | 仅极少部分必需（大部分过重或未用） | **极高**（多级 Proxy + SHA-256 提示词指纹） | 低-中 | 中（析构还原猴子补丁） | **极高** |
| 私聊中枢与上下文 (`native-life/private-native.ts`, `private-context.mjs`, `self-cognition.mjs`) | 桌面私聊上下文提供者（自我目录+自动召回+信匣/工作区/约定/日记）、当轮 `meaningFrame`、`qqRecall`、`ownerRead` | `SessionContextInput`、`qx-memory.sqlite`、`qx-assets.sqlite`、`qx-world-v06.sqlite`、SiliconFlow | `【本轮插件参考资料】` JSON（上限 1024 字符）、`meaningFrame`、60s 后台定时器 | **是** | 共享 `qx-memory.sqlite` | 与宿主 `memory-engine.ts`、QQ `qq-turn.mjs` 分裂 | 是 | 高（经 RPC 跨进程调用，且 `noteTurnEvidence` 失效） | 中 | 是（`ctx.effect`） | 高 |
| 记忆仲裁与海马体 (`continuity/arbiter*.mjs`, `semantic-memory.mjs`, `hippocampus*.mjs`) | 权威结构化记忆读写、语义主张协议校验、热度衰减、词法+语义召回、日/周/月整理与后台批量语义抽取 | `qx_semantic_receipts`、聊天原话、工具调用参数 | `qx_memories`(97)、`qx_memory_changes`(118)、`qx_hip_*` | **是**（`meaningFrame` + 召回结果） | `qx-memory.sqlite` 核心表 | 与 `memory/core/store.mjs`、`memory/lifecycle/store.mjs`、`host/qx-reviewed-memory.sqlite`、`host/qx-evidence-v06.sqlite` 历史多代重叠 | 仲裁账本必需；海马体周/月推断与多套旧库非必需 | 中-高 | 高 | 是 | 中 |
| 云端语义索引 (`memory/cloud.mjs`, `native-life/semantic-native.ts`) | 调用 SiliconFlow Embedding + Rerank，同步可重建向量表，桌面/QQ 检索 | `memory.indexable()`、查询文本、DPAPI 加密密钥 | `qx-cloud-memory/qx-semantic.sqlite`(68向量)、排序 ID | **是**（影响召回排序） | `qx-semantic.sqlite` | 与 `host/qx-vectors-v07.sqlite`(0行)、`memory/hybrid/*` 重叠 | 可选（97条记忆规模下并非强必需） | 低-中（但 355ms 硬超时导致高失败率） | 高 | 是 | 低 |
| QQ 桥接与对话运行时 (`native-life/qq-native.ts`, `onebot.mjs`, `qq-turn.mjs`, `qq-tide.mjs`) | OneBot WS 连接、去重回执、QQ 私聊/群聊完整对话轮次、情绪潮汐状态机、QQ 专属工具分派 | OneBot WS 事件、`qx.md`、`qx-qq-settings.json`、`qx-qq-tide-*.json` | OneBot 发送动作、`qx-qq-receipts.sqlite`、`ctx.llm.chat` | **是** | `qx-qq-receipts.sqlite`(39回执/35正文)、`qx-qq-tide-*.json` | **与宿主 `Sessions` 完全重复实现了一套聊天引擎** | QQ 渠道接入必需；独立重写一套对话引擎非必需 | **高**（`voiceId` 哈希锁死 `qx.md`） | 中 | 是（`close()` 断 WS） | 高 |
| 生活/日程/主动联系 (`world.mjs`, `thoughts.mjs`, `thought-native.ts`, `initiative.mjs`, `life/private-cycle.mjs`, `planner-native.ts`) | 安静时段与日程管理、随手念头账本、主动发起交流限流与模型决策、每日 20:30 私人日记、小屋规划器 | 60s 定时器、`channel/message`、桌面/QQ 工具调用 | `qx-world-v06.sqlite`、`qx_private_diary`(4)、主动 QQ/桌面消息 | **是**（日记/主动联系/预约工具） | `qx-world-v06.sqlite`、`qx_private_diary`、`qx-planner-*.sqlite`(近空) | `qx-life.sqlite`(0行)、`qx-home-v10.sqlite`(0行)、`qx-planner-v07.sqlite`(0行) 均为空遗留库 | 核心生活/日记/主动联系必需；规划器与多套旧世界库高度冗余 | 中-高 | 高 | 是 | 中 |
| 资产/小屋/星图/前端 (`assets-native.ts`, `room/`, `starmap/`, `*-ui.js`) | 458 MB 资产库（信件/画廊/手记/声音/小屋）、3D/2D 小屋页面、记忆星图、NovelAI 协议草案、各种插件管理页 | HTTP/WebSocket、用户导入 | `qx-assets.sqlite`、Web UI 页面 | 间接（仅当按需查信/手记/画廊或 `self-cognition` 计数） | `qx-assets.sqlite` (458 MB) | 前端同时分散在 `whalelife-pinned/core/ui/` 与 `native-life/*-ui.js` | 资产存取必需；部分可视化与历史兼容页非必需 | 中 | 中 | 是 | 低-中 |
| 工具/技能/工程委派 (`private-tools.mjs`, `agent-tools.mjs`, `agent-skills.mjs`, `connections.ts`, `services/dsh-adapter/`) | 注册桌面 9 个工具（查记忆、整理记忆、念头、日程、DSH 交接、审候选、技能库、公开联网、个人空间文件） | 模型 `tool_calls`、`native-life/skills/*.md` | 工具回执、本地文件读写、`qx-task-exchange-v07.sqlite`(0行) | **是**（3,174–3,581 tok 工具定义常驻每轮请求） | `native-life/skills/`、`personal-space/`、`qx-task-exchange-v07.sqlite` | `qx_read_local_memory` vs QQ `qx_read_shared_memory` + `qx_read_owner_life`；`qx_life_plan` vs QQ `qx_owner_appointment` | 核心查记忆/技能/联网/工程交接必需；重复定义与过密 schema 需瘦身 | 中 | 高 | 是 | 低-中 |
| 安装与恢复体系 (`installer/*.ps1`, `migration/`, `move/`) | PowerShell 安装/升级/回滚/备份、历史数据迁移、孤立试迁门禁 | 仓库源码、备份归档 | `.qx-desktop/`、迁移后 SQLite | 仅试迁模式 (`moveMode`) 包装 `llm.chat` 与 `fetch` | `update-committed.json`、试迁标记 | `move/` 在日用正常模式不生效但代码常驻启动链 | 安装回滚必需；试迁完成后 `move/` 可评估清理 | 低-中 | 高 | 是 | 低 |

---

## 3. 五条核心单轮生命周期全链路追踪

### 路径 A：桌面私聊（实际运行路径）

```mermaid
sequenceDiagram
    participant UI as WebView2/浏览器
    participant Web as core/web.ts (/ws/chat)
    participant Gate as turn-scope.mjs (runChat包装)
    participant Sess as core/session.ts (Sessions.runChat)
    participant Plug as qx-life子进程 (private-context / semantic)
    participant LLMWrap as turn-scope + request-audit + core/llm.ts
    participant Prov as WB本地反代 (127.0.0.1:8788)

    UI->>Web: WS JSON {session, text, expectedSession, documents?, images?}
    Web->>Web: TurnInput包装 + 校验session/persona/文档/图片上传
    Web->>Gate: channels.web() -> sessions.chat() -> 排队 -> wrapped runChat()
    Gate->>Gate: 1) recognizeLocal() 正则拦截原话/NovelAI快捷指令?<br/>2) 校验 web_* 无渠道绑定 + persona=='qx'<br/>3) AsyncLocalStorage turns.run() 建 turn 上下文<br/>4) begin(turn) + decorateSession() 包两层 Proxy (sessionDecorator -> handoffDecorator)
    Gate->>Sess: original.runChat(budgetFacade(proxiedSessions, turn))
    Sess->>Sess: persona('qx') 读 qx.md -> 存 userRow 到 sessions/web_*.jsonl (触发 channel/message)
    Sess->>Sess: 过滤掉宿主内置事实/recall工具 -> qxPrompts.desktop() 选默认 'life' 预设
    Sess->>Sess: thinkingHistoryProtocol(wb-deepseek) == 'quoted' && tools>0 => historyReference = true!
    Sess->>Sess: contextFrame() 把全部历史 renderHistory(..., reference=true) 压成单条 user JSON
    Sess->>Plug: RPC contextProviders.collect() [500ms硬超时] -> buildPrivateContext()
    Plug->>Plug: evaluateAutoRecall -> 355ms超时查 SiliconFlow -> hip.recall -> 拼 self-cognition+记忆 (上限1024字符)
    Plug-->>Sess: 返回 JSON 字符串 -> contextReference() 包装为 user 消息【本轮插件参考资料】
    Sess->>Plug: RPC qxMeaningProvider [350ms硬超时] -> semantic.webPrompt() -> meaningFrame()
    Plug-->>Sess: 返回【当轮记忆整理】系统提示 -> 插入 system 消息并追加 qx_organize_memory 工具
    Sess->>LLMWrap: llm.chat(req, toolOrder)
    LLMWrap->>LLMWrap: 1) turn-scope: prepare() 可注入样本/交接 + stableRequest(C3) 规整工具schema<br/>2) request-audit: summarizeRequest() 记分桶<br/>3) core/llm.ts: reasoningLanguageMessages('zh') 追加中文思考指令到 messages[0]<br/>4) model-http.ts -> auditedFetch: 测 prefix_bytes/first_changed_message -> POST /chat/completions
    LLMWrap->>Prov: HTTP POST (SSE stream, include_usage=true)
    Prov-->>LLMWrap: SSE deltas (reasoning_content + content / tool_calls + usage)
    LLMWrap-->>UI: 实时推送 WS reasoning / chunk
    LLMWrap->>LLMWrap: request-audit 写 qx_cache_metrics (1条/轮次)
    Sess->>Sess: 若有 toolCalls -> 执行工具循环 (见路径E); 否则写 assistantRow 到 JSONL (触发 channel/reply)
    Sess-->>Gate: 返回 final 文本
    Gate->>Gate: finish(turn): dialogue.ingest() 写入 qx_dialogue_rows -> 发布 private-turn 审计
    Web-->>UI: WS {type: "done", messageId}
    Note over Plug: 异步事件监听: channel/message -> admitOwnerTurn -> stage() 入 qx_semantic_receipts(pending)
```

**桌面路径的关键隐式行为（容易遗漏）**：
1. **双重 `channel/message` 副作用**：`memory.appendEvent(userRow)` 在模型调用**之前**就触发 `channel/message`，`qx-life` 监听到后立即执行两件事：(a) 尝试 `readAppointment` 直接写入世界日程；(b) `stage(admitted)` 把原话写入 `qx_semantic_receipts(state='pending')` 等待整理（同时又在几毫秒后经 `qxMeaningProvider` 塞进当轮 `meaningFrame`）。
2. **`session.ts` 屏蔽宿主原生记忆，但保留宿主原生压缩通路**：所有 `p.id !== "qx"` 判断绕开了 `facts.md`、`localFacts`、`engine.search`，但 `diaryContext`/`prepareDiaryAndWindow` 仍受 `handoff-host.mjs` Proxy 拦截。
3. **本机 RPC 超时叠加**：宿主给整个 `contextProviders.collect()` 设 `500ms` 截止时间（`session-context-provider.ts:50`），插件内部 `runCloudSearch` 给 SiliconFlow 设 `355ms–385ms` 超时（`private-context.mjs:23-27`），而 `qxMeaningProvider` 仅给 `350ms` 超时（`session.ts:806`）。

---

### 路径 B：主人 QQ 私聊（完全独立的平行路径）

```mermaid
sequenceDiagram
    participant NapCat as OneBot/NapCat (ws://127.0.0.1:3303)
    participant OB as onebot.mjs (qx-life子进程)
    participant QQN as qq-native.ts
    participant QQT as qq-turn.mjs
    participant HostLLM as 宿主 core/runtime.ts -> qxPrompts.direct -> core/llm.ts
    participant Prov as WB本地反代 (127.0.0.1:8788)

    NapCat->>OB: WS message事件 (private, owner)
    OB->>OB: admitMessage(): 事务写 qq_receipts(accepted) + qq_bodies
    OB->>QQN: roomEvent(msg, 'accepted') -> acceptOwnerText()
    QQN->>QQN: 1) thoughts.contact.human() 重置主动联系冷却<br/>2) organize.stageQQ() 入 qx_semantic_receipts<br/>3) readQQAppointment() 正则命中日程则直接 commitQQAppointment()<br/>4) tide.accept(msg.text) 推演并持久化潮汐值到 qx-qq-tide-*.json
    OB->>QQT: 按 room 串行队列调用 runTurn(msg)
    QQT->>QQT: 若已命中正则日程直通 -> 不调模型，直接返回固定模板文案!
    QQT->>QQT: 读磁盘 qx.md (QX_QQ_PERSONA) -> 计算 voiceId = sha256(['qx', voice])
    QQT->>QQT: normal.qqRecall() (仅本地词法，上限230字/2条)
    QQT->>QQT: privateHistory(voice, historyBudget=12000): 仅保留 scope 匹配 voiceId + receiver + recallRefsValid 的历史!
    QQT->>QQT: buildTurnMessages(): 组装 [sys:qx.md, sys:QQ风格, sys?:相关往事, ...历史, sys:潮汐, sys:北京时间, sys:当轮记忆整理, user:原话]
    QQT->>QQT: buildTools(): 最多5个QQ专用工具 (thought, appointment, organize_memory, read_shared_memory, read_owner_life)
    QQT->>HostLLM: IPC RPC ctx.llm.chat({messages, tools, completedDialogue:[start,end], qxPromptChannel:'qq-owner'})
    HostLLM->>HostLLM: 1) runtime.ts:325 projectCompletedDialogue(): thinkingHistory=='quoted' && tools>0 => 整段历史压成单条 user JSON!<br/>2) qxPrompts.direct(): 当前 qx_prompt_settings 为空 => mode='original' (不做规则改写，但若超窗会裁剪旧对)<br/>3) request-audit: privateOnly=true 且非桌面私聊 => **不写入 qx_cache_metrics!**<br/>4) core/llm.ts: reasoningLanguageMessages('zh') 追加中文思考指令
    HostLLM->>Prov: HTTP POST /chat/completions
    Prov-->>HostLLM: SSE 响应 (text / toolCalls)
    HostLLM-->>QQT: 返回结果 (经过 qqVisibleText 去 DSML/工具标记)
    QQT->>QQT: 若有 toolCalls -> handleToolCall() (最多再续写1轮，见路径E)<br/>若正文为空且未达重试上限 -> 注入兜底 system 提示重试1次
    QQT->>QQN: beforeDeliver(): 复核 recallCurrent + 模型版本未变 + 原消息未撤回
    QQN->>OB: 发送 OneBot send_private_msg (8秒超时)
    OB->>NapCat: WS send_private_msg
    OB->>OB: 更新 qq_receipts(sent) + qq_bodies(answer, context={v:3, scope, refs, receipt})
```

**QQ 路径的关键隐式行为与陷阱**：
1. **QQ 请求完全游离于 `qx_cache_metrics` 之外**：`start.mjs` 以 `privateOnly: true` 挂载 `request-audit`，且 `currentPrivateDispatch()` 仅对桌面 `Sessions.runChat` 生效。因此 **QQ 聊天的 token、缓存命中率、延迟、报错没有任何持久化监控**！
2. **`qx.md` 哈希锁死 QQ 历史**：`privateHistory()` 把 `digest(['qx', voice])` 编进历史 `scope`（`qq-turn.mjs:159-163`）。**只要编辑 `qx.md` 中的任意字符，历史 `scope` 立即失配，全部既有 QQ 历史在下一轮被静默丢弃**。
3. **QQ 端不存在云端语义召回（普通首轮）**：`qqRecallOwner()` 仅在 `explicit === true`（模型主动调用查记忆工具）且本地词法 0 命中时才调云端语义（`private-context.mjs:332`）；普通被动聊天的 `qqRecall(..., explicit=false)` 仅走本地词法且硬上限 230 字。

---

### 路径 C：主动发起交流（`thought-native.ts` + `initiative.mjs`）

1. **触发源**：`private-native.ts` 的 60 秒 `setInterval` 调用 `assets.tick(snapshot)` 与 `considerContact()`。
2. **准入链**：优先选择在线 QQ 目标（`qq.owner()`）；否则检查是否有启用主动联系的桌面目标（`desktopTarget()`）。
3. **限流门禁（`initiative.mjs:begin()`）**：依次核验 `enabled` → `pausedUntil` → `world.state() === 'available'` & `!rhythm().resting` → `dailyCap` → `waiting`（上一条主动消息未获回复前禁止再发）→ `warmupMinutes` → 安静时段（23:00–08:00）→ `cooldownMinutes`（距上次主人发言间隔）→ 存在状态为 `open` 且 `visibility === 'share'` 的就绪念头（`life6_thought`）或 15 分钟内的新鲜 `local-review`。
4. **模型请求**：读取磁盘 `qx.md`，拼装 **2 条纯 `system` 消息**（`qx.md` + `生活片刻... 想现在说一句时只输出 {"say":"正文"}... 沉默就输出 {}`），附 1 个工具 `qx_thought`，通过 `ctx.llm.chat`（`qxPromptChannel: 'world'`）发送。
5. **结果落地**：
   - 若返回 `toolCalls`（仅允许单条 `qx_thought`）→ 更新 `life6_thought`，不发消息（`outcome='decided'`）；
   - 若返回严格单字段 JSON `{"say":"..."}` 且长度 `<= 1800` → 再次校验 `active()` & `verify()` 后，经 QQ `ownerTarget.send()`（写入 `life:` 前缀行到 `qq_bodies`）或桌面 `ctx.memory.appendLifeContact()` 投递；
   - 其他任何格式（含非严格 JSON、多了字段、被 Markdown 代码块包裹）均静默丢弃为 `silent`！

---

### 路径 D：后台生活与维护任务（60 秒周期）

`startPrivateReview()`（`private-native.ts:323`）每 60 秒串行运行（由 `reviewing` 锁防止重入）：
1. **云端向量同步**（`memory/cloud.mjs`）：若启用 `autoSync` 且距上次同步超 30 分钟或数据有变，异步批量调用 SiliconFlow Embedding 更新 `qx-semantic.sqlite`（日上限 100 次）。
2. **每日私人日记**（`life/private-cycle.mjs`）：北京时间 ≥ `20:30` 且当日无 `saved` 记录、且 `world.state() === 'available'` 时，抢占 SQLite 短租约 `qx_private_diary_leases`，收集当日 `qx_memories` + `world` 事件 + **仅当前桌面会话原话（不含 QQ 原话！）**，发送 **2 条纯 `system` 消息（不含 `qx.md`！）** 到 `ctx.llm.chat`（`qxPromptChannel: 'diary'`），成功后写入 `qx_private_diary` 并注册 `qx_source_links`。
3. **后台语义批量抽取**（`hippocampus-run.mjs:planSemanticReview`）：检查 `qx_semantic_receipts` 中 `state='pending'` 的待整理原话（每次最多 6–12 条，避开失败后暂挂的 `chargeUnknown` 批次），预留日预算后发送 `meaningBatch()`（**2 条纯 `system` 消息**）到 `ctx.llm.chat`（`qxPromptChannel: 'memory'`），校验严格 JSON Schema 后调用 `applySemantics()` 写入 `qx_memories`，并将结果记入 `qx_hip_review` 和 `qx_cache_metrics(activity='memory')`。
4. **海马体日/周/月整理**（`hippocampus-run.mjs:runConsolidation`）：纯本地确定性 SQLite 计算（0 模型调用）：日检冲突、周建主题边与「≥3 条独立证据且跨一周」推断认知、月标冷记忆归档。**实测运行至今 7 次运行产出均为 0 条新认知/0 条归档**。
5. **World 闹钟调度**（`world.mjs:createLifeScheduler`）：独立 `setTimeout` 推进到期日程状态（`scheduled` → `due` → `missed`）。

---

### 路径 E：工具调用后的继续生成（桌面 vs QQ 对比）

| 维度 | 桌面私聊 (`core/session.ts`) | QQ 私聊 (`native-life/qq-turn.mjs`) |
|---|---|---|
| 最大工具轮数 | **无固定上限**（`for (let round = 0; ; round++)`，实测单轮最多 3–4+ 轮） | **最多 1 轮工具调用 + 1 轮续写**（特例：单次读念头后允许第 2 轮发一个改念头调用） |
| `reasoning_content` 回传 | 必须保留本轮思考内容；`reasoning_effort` 且未显式开 `thinking` 时允许补空串 `""`；超预算时 `fitRequest` 优先剥离更早轮次的 `reasoning_content` | 直接回传 `result.reasoning_content`（若为字符串） |
| 历史与工具结果预算回收 | `fitRequest()` 5 级渐进退让：撤 `qxMeaning` → 撤 `reference` → 裁剪早轮历史 → 折叠早轮工具结果 → 半截断当前批次 `<=64KB` 的大工具结果 | 无渐进回收；仅在 `qxPrompts.direct()` 中若整包超 `context_window` 时丢弃最旧问答对 |
| `qx_organize_memory` 特殊处理 | 仅允许成功 1 次；若首轮唯一调用被校验拒绝，允许再修正 1 次；成功后移除该工具并经 RPC 刷新 `reference` | 单独调用时若已有可见正文且未改库则直接结束；若改库则撤 `meaningFrame`、重新 `qqRecall`、无工具续写 1 轮 |
| 日程工具特殊处理 | 正常返回工具结果，继续由模型生成自然语言回复 | **硬短路**：命中 `qx_owner_appointment` 后放弃同批次其他工具，**不调模型续写**，直接返回硬编码模板文案（如「已记下『...』」「这轮没有运行其他查询，请分开问。」） |
| 工具后空回复兜底 | 若 `round > 0` 且仅输出思考或重复调用已消费的 `qx_organize_memory`，设 `tool_choice="none"` + 系统提示强制自然语言回复 1 次 | 若完成但可见正文为空，撤 `meaningFrame`、插系统提示、`tools=[]` 重试 1 次 |
| 工具回执落盘 | 每条工具调用作为 `type: "tool"` 行写入 `sessions/web_*.jsonl`（`transientResult` 工具正文不落盘）；同时记入 `ExecutionArchive` | 不存工具明细；仅把引用记忆 ID (`refs`) 存入 `qq_bodies.context` 的 JSON 中 |
| 实测触发频率 | 实测 34 轮桌面私聊触发 **55 次工具调用、42 次工具续轮**（平均每发 1 句桌面消息消耗 **2.24 次 LLM 请求**） | 未纳入 `qx_cache_metrics` 统计 |
