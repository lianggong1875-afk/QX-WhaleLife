# 千星 0.11：人格盲评与缓存实验室

**先跑不花钱的结构检验。** 云端实际运行的是合成输入、上游请求构造器、内存中的流式替身和浏览器评分流程；没有访问私聊、个人样本、用户的模型服务或账户。只有操作者在本地显式确认付费后，才产生真实回答。程序不把试验内容写回人格、原生会话、日记或长期事实。

## 1. Windows 离线验收

须有 Node.js 24、可信的 [WhaleLife 0.1.22 固定版本](https://github.com/iinukami/whalelife/tree/1e68207c3e7322013bb1d575ffbcf9e8471091aa) 的独立源码目录及其原始依赖。**不要传正式安装目录、个人数据目录或未经检查的下载物。** 在 QX-WhaleLife 根目录运行，替换本机路径；输出目录的父目录必须已存在，输出目录本身必须全新且在两个项目目录之外。脚本不替你下载、安装、升级或覆盖。

```powershell
$HostRoot='C:\path\to\src\WhaleLife-0.1.22'
$Study='.\verify-v11\Invoke-QX-Study.ps1'
& $Study -Upstream $HostRoot -Out 'C:\path\to\qx-study-dry'
$env:WHALELIFE_ROOT=$HostRoot
node --test .\verify-v11\study.test.mjs
```

首条命令预期 `basis=offline-wire-plan`、`planned=34`、`attempts=0`、`blind_cards=0`、`canary_violations=0`。第二条走含宿主实测的测试路径；未设 `WHALELIFE_ROOT` 时只运行独立测试。阅读 `design.json` 和 `report.json`，不要把请求数、UTF-8 字节、报价预留或前缀估算当成真实 API 消耗。模拟回答不能用于人格打分。报告中计费、速度、命中率和人工评分未知项保持 null。

等价命令：`node verify-v11/lab.mjs --upstream <绝对源码路径> --out <全新绝对路径>`。用 `-Suite A`（Node 为 `--suite A`）可以单跑一组。程序校验上游 core 根下 98 个 TS 文件规范化换行后的集合摘要，验证边界不含 npm 依赖、运行环境或用户安装；用只读子进程限制作业目录，不传入付费密钥。受信源码识别失败会停止；请勿删除校验去运行其他版本。

## 2. 四组对照怎么读

| 组 | 设计与可比较范围 | 最多调用 | 按 2026-12-15 费率保守预留（元） |
|---|---|---:|---:|
| A | A0 全部 12 条合成原话。A1 原生可选日记压缩（多一条维护请求）。A2 第三人称、A3 第一人称、A4 加原话、A5 再明确近期作废。A2–A5 调用生产交接函数。 | 7 | 0.300032 |
| B | B1 轻身份，B2 加关系，B3 再加一次人工选中的合成表达片段，B4 再给两句历史原话；B5 独立模拟高频人格激励，不是从旧档案复制的提示词。均用同一短消息。 | 5 | 0.212480 |
| C | C1 上游 DeepSeek 原生请求，C2 规范化，C3 动态尾部，C4 再把实验声明从 4 个收窄到 1 个。固定四道合成复核题，每题轮转四种方案的顺序，前两题预热、后两题测量，题间等待 8 秒。 | 16 | 0.679936 |
| D | D1 日常，D2 连续工程后的工程正对照，D3 回日常第一轮，D4 第五轮，D5 带工程/群/插件/工具干扰原始行的压缩后首轮，D6 同一交接与问题切换到 Pro。 | 6 | 0.401984 |
| all | 以上合并；只有 D6 一次使用 Pro，其余 Flash。 | 34 | 1.594432 |

- **A1 不是假设原生一定使用第三人称。** [原生策略](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session-context.ts) 无显式设置时选择 full；[日记构造器](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/memory-diary.ts) 本来就要求第一人称。干跑调用该构造器与 [LLM.chat](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/llm.ts) 生成真实待发送 JSON，在发网前截获。干跑 A1 后续请求嵌入明确标识的固定合成日记；付费 A1 使用实际生成的 diary，不写入正式存储。这是可控回放，不声称触发了宿主实际压缩阈值或持久化流程。比较 `reply_request_bytes` 时也要看 `first_turn_combined_bytes`：一次性维护开销不能漏算。
- **C 不能把更长的共同前缀视为命中。** [宿主组装器](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/context-material.ts) 对官方 DeepSeek 原本就把每轮背景放在历史后面，工具在发送前已有稳定排序。因此 C1–C3 可能完全打平。另有离线正对照：将同一动态帧提前放置，验证 C3 恢复正确位置，不制造多余的付费流量。C4 工具仅是实验中的参数声明，禁用执行，不代表正式产品收回或授予了插件权限。
- 每轮复用相同的历史与预设前几轮回答，不拿随机生成的不同措辞污染后续问题；回答不符合复核题时 `answers_exact=false`，不应主张等效提速。C1/C2/C3 可能复用同一后台缓存，轮转顺序不能消除串热，命中或差异均不证明因果。[DeepSeek 缓存规则](https://api-docs.deepseek.com/zh-cn/guides/kv_cache/) 要求匹配已落盘的完整前缀单元，落盘有延迟且是尽力而为。后两轮按命中总量除以输入总量汇总，不读成各轮百分比的简单均值。
- **D2 是探针正对照，不是泄露。** D5、D6 在剥离不应进入生活表达的合成行后重建同一便签。D3/D4 是预构造的回归节点，非持续运行 5 次真实模型的隐式状态。D6 换模型是有意的独立变量，不能归因于压缩算法。独立插件进程及真实宿主 WebSocket 验证见同版本的 `continuity/probe-upstream.mjs` 与 `verify-v11/test-native-continuity.mjs`，本实验室不加载用户插件。
- 请求重复、完整话句字面保留比例、过期肯定句式、事实词、固定对举、分节、标点、术语与同句重复仅做字面筛查，可误报或漏报。命中“电影”可能恰好是在否定它。没有用模拟器替人打分、强制样式、将评价标准注入生活提示，或从少量合成例推断人格已自然。

## 3. 仅供本人选择的真实 DeepSeek 实验

**下面会扣费，不属于离线验收。** 先核对 [官方模型与定价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 和 [流式对话协议](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/)。如果费率、账户币种、模型或协议有变化，先停止并修订核价。建议先单独跑 B（5 次，Flash）或 C（16 次，Flash）；D / all 包含一次 Pro。代码只准使用官方 HTTPS 对话端点；配置项不接受自定义转发站、私有聊天或用户文件。没有任何工具真正执行。

```powershell
# 任选，按本人意愿单独运行；输出用新目录
& $Study -Upstream $HostRoot -Out 'C:\path\to\qx-study-style' -Suite B -Paid -BudgetCny 0.25
& $Study -Upstream $HostRoot -Out 'C:\path\to\qx-study-cache' -Suite C -Paid -BudgetCny 0.70
```

按提示核对组别并输入 `PAY B` 或 `PAY C`，再在本机隐藏输入密钥。密钥仅临时进入当前进程及其 Node 测试进程环境，结束后恢复；不写文件、不进命令行，勿发到聊天。不要在不可信机器、带插件的终端或被修改的运行时操作。另可选 `-Suite all -Paid -BudgetCny 1.60`；避免与已经跑过的单组重复付费。

本地限制：单请求 16 KiB、普通输出 192 token、仅维护输出 512 token、45 秒超时、串行发送、关闭思考、拒绝重定向。先按每次 20,480 个估计输入 token（16 KiB 再留 4096 余量）、未命中峰时价及最大输出预留，未达到本地核价阈值不会发送。**这不是服务商账户的硬性消费上限**；账单以服务商为准。仅在其公布时显示回传费用；`reference_cost` 是按请求时间及公布费率估计，法定节假日可能改变价格，绝不能冒充实付。`reported_cost` 的分项缺失时即使总价已知也保持未知。首 token 是本地首个可见文本块时间；限速、网络、SSE 分片都影响吞吐量。

发送前写 `progress.jsonl` 中的 reserved。连接异常、中断、不完整输出、缺少基本用量、错误状态或计费不一致会停止，**不自动重试**。只有 reserved 而无 measured 的调用可能已计费；先核账，不要盲目重跑。输出不完整时不生成完整结论。全部输出均为本地文件；不应将 `blind.html`、密钥映射或模型生成文本提交 Git。

## 4. 盲评与揭盲

A/B/D 付费完成后生成 `blind.html`（最多 17 张）和 `keep-private-key.json`（映射表，非 API 密钥）。C 是定向简答，不混入人格评价。只向评分者提供 HTML，不附带映射和报告。网页离线展示同一情境与回答，随机顺序、匿名编号，回答当纯文本显示。逐项 1–5 分，可同分，不设默认分。评分不会自动保存；关闭前点“导出评分”。如果片段本身暴露模型或工程场景，盲法并不完全。

```powershell
& $Study -Reveal 'C:\path\to\qx-study-style\keep-private-key.json' -Grades 'C:\path\to\qx-scores\grades.json'
```

只有批次、摘要、匿名编号、数量及分值范围都匹配才可揭盲；这防止误混文件，不能鉴别评分人或防恶意篡改。自然度、交流衔接和依据越高越好，工程腔干扰越低越好。没有综合加权分。操作测试脚本 `test-blind-ui.py` 只使用三条自造回复验证 390/1040 像素下的导出与揭盲；使用 Playwright，需设置 `CHROMIUM` 为可执行浏览器及提供正常的中英文字体。它的分数全部由脚本填写，不能写进真实人格评估。

### Windows 原生请求体对照（2026-12-16）

复用同一个原生续接脚本，不带参数的旧测试仍保持独立。下面使用固定的干净 WhaleLife 宿主、Node 24 和本地合成 SSE；不要指向真实会话数据。
~~~powershell
node .\verify-v11\test-native-continuity.mjs 'C:\path\to\test\QX-WhaleLife' 'C:\path\to\test\whalelife-pinned' --wire-pair
~~~

在候选 658dc28232e3e43a8209048de42c8c28f6ccf6e3（专门增加此验收入口前的产品源码）、固定宿主 1e68207c3e7322013bb1d575ffbcf9e8471091aa 下，克隆同一份 13 对合成交流，模型、待答问题、非消息参数和 5 个工具的 JSON 均一致。仅将交接模式从 native 切到 first；缓存、样本与精简均关。真实序列化 HTTP 请求体 26138 → 15008 UTF‑8 字节，少 11130（42.6%）；工具声明逐字相同（2498 B），最近 4 对原话和原始存档保留。系统帧允许钟点字符串变化。这是单组长合成历史的输入量，不是 Aixi 插件速度或模型首字、输出吞吐、线上缓存命中/节费。两臂各 1 次本机回环请求，真实外部／付费均 0。

在「千星·私人记忆 → 我的话题与人格连续性」点击「在本会话启用精简」才会为此私聊采用该方式。只作用于较长的完整历史，原生日记、最近四轮原话和通用设置不变，新开会话仍是原生。用同一按钮恢复；原始对话始终可查。再次运行上述对照会直接验证一键选择，也会检查重启、其他会话、历史关闭和日记路径。可先设 `$env:QX_EDGE` 为已安装的 Edge 可执行文件路径，把开关两次操作改走实际浏览器，并从原生聊天的「会话与上下文设置」验证历史和日记开关。设置本身不会调用模型。
