# 0.13 功能插件审查与交接

基线为 0.12.0 `fdd25b62872c9a058ccfd267ae28888378aab6f5`。下面的“可用”限于所述入口和测试环境。源码存在、宿主实际注册、离线测试、网络服务可达、本机已经上线是五件不同的事。此轮没有接触用户电脑、账号、素材或付费接口。

## 能力与证据

| 功能 | 0.12 实际状态 | 0.13 的可执行路径 | 仍未完成或未经验证 |
|---|---|---|---|
| QX-MemeWiki | `runtime-tools/index.mjs` 已有真正的本机 SQLite 增、查、别名、过期和分会话预览导入，不是联网百科。 | [桌面说明](../runtime-tools/README.md)：原事务兼容词典、数组和 TSV。独立 [只读查询器](../runtime-tools/memewiki.mjs) 可查获准使用的静态 MemeWiki 数据库，返回少量可复核的兼容包。 | 没有用户私有 memewiki-local 的精确版本、额外字段或授权词库。未同步社区数据、无自动注入或投稿。静态库要求普通 memes 表、四个字段、≤96 MiB 且 ≤50000 行，不读活动 WAL。 |
| QX-Bilibili | 既有固定 HTTPS 匿名元数据/搜索后端、一次或持续授权、每日额度；另有手动资料和仿真样本。不是自动观看。 | [reader](../services/tasks/bili.mjs) 严格提取完整站内链接中的 BV/av 编号，丢弃分享参数；过滤限制标记，展示公开简介和最多 24 个分集标题；只保存经选择的文本节选。既有 [授权与预算](../life/public-lookup.mjs) 继续生效。 | 本轮无账号单次示例 BV1xx411c7mD 实测返回 `network-or-timeout`，没有重试。不能声称本轮公网成功；匿名搜索也未获实证。无短链、登录、付费资料、视频理解、自动收藏或后台兴趣爬取。 |
| QX-NovelAI | 桌面实际仅预览。V5 只是旧草稿模型值；本机色块不是生图。独立 [操作者](../services/novel/novel-operator.mjs) 已有 V4.5 单张预览、固定草案哈希、一次确认、预算预留、HTTPS 请求、结果校验、账本与 PNG 读取。 | [新增导出](../services/novel/gallery-export.mjs) 独立校验原图哈希、去掉 PNG 文本等附加块，导出图与 qx-art/1 侧车。相册通过原资产预览、确认、去重、撤回接收；合成图只作夹具草稿。操作步骤见 [NOVELAI.md](../services/novel/NOVELAI.md)。 | 合成 ZIP 测通到相册，不是实际扣费出图。未取得用户原插件精确版，未验证供应商现行协议、计费、V5、参考图、多角色或流式响应。无自动将令牌传给 WhaleLife 的入口。保留原像素不能证明移除水印或所有隐写信息。 |
| QX-QQ | `gateway.mjs` + `onebot.mjs` 是独立诊断网关和真实 WebSocket 客户端，不是 WhaleLife 原生私聊或 QQ 官方通道。 | 延续 [独立验收](../QQ-TRIAL.md)：固定账号、好友/群白名单、结构化 @、只观察、错账号拒绝、未知投递不重发。按账号、频道类型、会话对端分区；未导入私聊资料至群聊。本轮重新验证。 | 不是已登录 QQ。没有用户在用独立插件的发布包、授权规则和身份映射；未实现完整账号迁移、图音消息、同一私人人格的真人跨端校验或个人频道生产切换。不能将网关演练等同于安全上线。 |
| QX-DSH | 既有 HTTP/SQLite 本机认领和回执、独立 CLI 与人工交接记录，不等于已安装的 DSH 插件。 | [dsh-qx-handoff](../services/dsh-adapter/README.md) 是可 npm 打包的独立适配器。真实 Cordis + DSH commands 0.3.0-rc.2 注册一条手工命令，要求显式启用、绑定特定工程会话。与 CLI 共用固定环回客户端。只返回必要任务号和状态，绝不自动执行。 | 只验证临时 npm 安装目录、真实命令包、合成会话及真实环回，未启动 DSH 桌面/装载用户配置。命令名在启用实例内全局可见，会话匹配不等于真人身份认证，不能挂到共享或外部消息实例。没有通用远程执行能力。 |
| QX-Room 与兴趣 | 原 0.12 已有房间渲染、生活调度和演练记录，不等于个人世界数据已恢复。 | 本轮接入 [世界字段](world-schema.mjs)、[历史导入](world-import.mjs)、[生活节奏](rhythm.mjs) 与资产库；读取的历史、待恢复的活动与实际新回执分别处理。 | 以合成样本为准。不能推断真实房间文件均可导入，也没有在用户机器后台运行或凭空生成一次外部阅读记录。 |
| 语音 | 0.12 没有可验证的实际语音服务接入。 | [相册媒体](gallery-media.mjs) 按授权引用读取音频。[离线语音接口](../services/voice.mjs) 支持分别选定 TTS/ASR 回调，默认禁用，要求每次确认、只允许本地零费用及预置合成声音。ASR 只读当下有效的音频引用并重新校验，结果只作参考。 | 只有回调合同和合成测试，无预装语音引擎、录音、声音训练、真人仿声、付费供应商或语音外发。接口为可信宿主调用，不是已接通的桌面朗读/转写按钮。 |

## 独立启停与数据边界

- 桌面私聊 → 资料与作品 → 此会话的功能开关：词库、B 站资料、绘画草稿/预览分别启停，旧数据保留。沿用当前会话的 SQLite，乐观版本冲突时拒绝保存，重新打开后再试。普通聊天不增加这三套工具定义。只接受千星当前桌面私聊，不能用群号充当私聊。
- B 站桌面用户级持续授权、额度与会话开关相互独立；停用某个会话不撤销其余会话权限，也不撤回对方已收到的请求。需全局撤销时先从 B 站设置关闭持续授权，再停用本会话。已过期、撤回或跨会话的结果不显示。
- 暂停绘画页面不会修改独立操作者的账本或取消已提交的请求。QX 只管理本机预算预留，不能替供应商担保最终费用。停用 DSH 要同时关闭 QX 临时监听和卸载/禁用工程端命令；QQ 单独配置，默认关闭。以上不是“全部集成插件均支持无损热插拔”的承诺。
- 语音接口例：可信宿主以 `createSpeechPort({vault, adapters})` 绑定当前所有者数据。每个预审过的适配器只允许 `{id,localOnly:true,costMicros:0,stockVoiceOnly:true,tts,asr}`，方法可二选一。以 `configure({revision:0,tts:id,asr:null})` 启用，传 null 停用。按每次用户许可调用 `perform({kind:'tts',text,confirmed:true,revision})` 或 `perform({kind:'asr',ref,sha256,confirmed:true,revision})`。切换、关闭和撤回让旧结果失效。适配器是受信任的进程内代码，不是网络沙箱；不得从用户文本或插件包动态加载。适配器必须配合 AbortSignal，不能声称已强制终止不合作的第三方进程。

## 已做专项测试及复查

- Node 24.24.0，设置 WHALELIFE_ROOT 指向已核实的固定 WhaleLife 后执行 `node --test --test-concurrency=1 services-v07/*.test.mjs services-v08/*.test.mjs life/public-lookup.test.mjs runtime-tools/*.test.mjs onebot.test.mjs`：本次 47/47，0 跳过。包含 OneBot 本机模拟端、权限与重放、拒绝跨会话、受限资料、词库异形/重复/有日志侧文件、合成画作与真实资产库组合、语音授权/撤回。
- 设 CHROMIUM 和 WHALELIFE_ROOT 后运行 `python3 services/verify-plugin-ui.py`。实跑固定 WhaleLife、临时空目录和 Chromium/Playwright：原词库预览/确认/保留旧释义，预览出图而拒绝桌面实付，三项禁用后直接请求被拒，仅恢复词库且旧记录可读取，JSON 词典导入。无外站访问。
- `node services/verify-dsh.mjs <固定依赖目录> [解包目录]`。实跑本项目源码、npm pack 解包和临时 npm 安装后的目录。临时安装用 `--offline --ignore-scripts --legacy-peer-deps`，真实 DSH 依赖由另一个固定的 rc2 目录提供，故并未测试自动解析所有 peer 依赖或用户桌面扩展安装器。验证默认关闭、错会话失败、认领、同号重放、人工回执、不记录原文、卸载移除命令。
- 独立复查后修正：即使停用也清除临时令牌变量；交接两端拒绝额外敏感字段；词库重复项不再挤掉其他候选，增加静态库前后文件指纹与侧文件检查；PNG 要求非空图像块。上述测试在修正后执行。

## 缺失源码与最小补充材料

历史导出脚本 `install-v06/Export-QX-PluginSources.ps1` 已随旧版目录清理归档于 Git 历史，如需重放可从历史提交检出并由本机操作者提供本机绝对路径和新的输出路径。默认只预览，明确 `-Apply` 才导出，不自动上传。导出器按固定白名单处理 NovelAI、MemeWiki、Bili、World 等已知目录；不是对未登记的 QQ、语音插件自动扫描。先核对输出清单，再逐个手工筛选最小文件，仅供本机审核。此轮未读取这些本机内容。

- 共通：包名/版本、安装清单和许可、入口、配置键定义、事件/参数类型、用虚构内容重建的样本。不需要运行目录、用户数据、授权值、密钥、Cookie、聊天记录或真实素材。
- NovelAI：预览、预算、请求/回执解析、取消和模型映射；MemeWiki：仅建表语句、别名解析器和空模板；Bili：公开查询、失败码与文本回执结构。
- QQ：独立 adapter 入口、消息段映射、私群区分、受信任账号绑定、引用与去重规则。DSH：正式宿主的版本清单、交接命令挂载条件和凭据传递约定。
- 语音：TTS/ASR 方法签名、调用与取消、媒体流/播放中断、错误码、费用与授权模型，不需要声音样本、声纹、权重或 API Token。

可复查公开来源：[MemeWiki 查询实现](https://github.com/thawline/dsh-memewiki/blob/main/lib/index.js#L527-L551)、[数据权属说明](https://github.com/thawline/dsh-memewiki/blob/main/NOTICE)、[固定命令包](https://registry.npmjs.org/@deepseek-ai/dsh-commands/0.3.0-rc.2) 中 src/index.ts 注册与 command/run、command/done 语义，以及本仓既有 [上游版本记录的历史提交](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/7f014ef4237beeced90465b60e7b56b8ed6d6ab0/QX-WhaleLife/docs/archive/UPSTREAM-0.6.md)。这些公开材料不能证明本机版本和内容一致。
