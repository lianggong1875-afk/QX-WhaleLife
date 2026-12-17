# 千星的实际接口与数据归属

> **历史接口基线说明**：本文从 0.13.1 维护候选的快照延续而来，文中固定宿主 `1e68207`、源码行号、旧测量和旧启动接线不代表当前实现。当前已是自主宿主零热替换架构（配对见 [desktop-release.json](desktop-release.json)），现行入口见 [HOST-INTEGRATION](docs/HOST-INTEGRATION.md)、[DATA-OWNERSHIP](docs/DATA-OWNERSHIP.md) 与 [ARCHITECTURE](ARCHITECTURE.md)；实际行号与注册点以源码为准。

历史接口基线为 0.13.1，后续变化见文末；旧测量不代表当前开销。当前用法见 [README](README.md)，维护原则见 [MAINTENANCE](MAINTENANCE.md)。

**判断标准：一个业务动作只有一个权威实现。** 同一个实现可以被 UI、聊天或 CLI 调用。多个不同职责的数据库不是天然重复；多个模块分别决定同一动作能不能做、写什么、何时重试，才是要拆除的重复。

- **桌面**：浏览器 → WhaleLife 鉴权与同源转发 → 隔离的 qx-life 插件 → 已有业务入口。插件向宿主查当前会话等走现有 RPC。没有必要再建一层 QX 通用网关。根目录的旧 `gateway.mjs` 是独立诊断入口，不在普通桌面聊天请求中。
- **聊天**：WhaleLife 当前会话 → 已安装的连续性桥与用户生效策略 → 构建本轮相关上下文 → 本轮选择的模型。QQ／群、工程记录和私聊不共用同一个读取许可。
- **数据**：本机资料按哈希去重，资产库拥有原件和批次；普通聊天数据库保存原话，记忆账本负责事实有效性，向量和页面卡片只是可重建投影；日程由对应的本机调度器负责。已经撤回的数据不能被摘要、索引、另一个读口重新启用。

## 入口清单：默认宿主、搬家试验和旧试验台

历史基线：维护候选 0.13.1（不含独立星图分支），当时 WhaleLife 固定提交 `1e68207c3e7322013bb1d575ffbcf9e8471091aa`。当前宿主与自主化迁移见 [HOST-INTEGRATION](docs/HOST-INTEGRATION.md)。以下仍以当时的**可达注册点 → 唯一状态写入者**为准；某些老路由仍注册，不能因为没有日常按钮就当成已删除；共用数据库也不代表各表的状态可以互相覆盖。下表 `D`＝由启动器指定的原生数据根，`H=D/host`；路径从项目根算，原生插件 URL 省去 `/plugins/qx-life/`。

**原生宿主。** `npm start` / Windows 桌面壳 → `native-runtime/start.mjs:235–381` → 固定上游 `core/index.ts:boot` → `native-life/index.ts:apply`。日常聊天 `/#chat`、登录 `POST /api/login`、`GET /api/status`、`WS /ws/chat`、会话、媒体、原生模型／人格／历史／事实／插件设置都由上游 `core/web.ts`、`session.ts`、`memory*.ts`、`model-config.ts` 等负责；不经 QX 自制网关、不双写聊天。上游 `core/plugin-web.ts:24–56` 按方法与路径唯一注册、请求中断或卸载失效，`core/web.ts:916–921` 决定 `page=GET`、`api=POST`。QX 自有宿主边界：`GET /__qx_native_ready` 探测就绪实例；`POST /api/console/access` 拒绝原地改访问配置；上游 `/api/host-update{,/check,/apply}` 由 `start.mjs:205–233` 注入的禁用实现接管，不能升级宿主。搬家试验另外屏蔽原生插件安装修改和原始诊断等部分 POST。

| GET 路径组 | 唯一注册点、调用者与状态 |
|---|---|
| `life.html`、`life.js`、`life.css`、`private-ui.js`、`registry-ui.js`、`continuity-ui.js`、`continuity-tools-ui.js` | `native-life/index.ts:120–127`；「千星生活」主导航，日常/搬家皆登记。 |
| `assets.html`、`assets.js`、`assets.css`、`gallery-ui.js`；`gallery.css` | `native-life/assets-native.ts:162–169`；样式单独由 `assets/gallery.mjs:152–156`；「千星·生活资产」导航，普通私聊。 |
| `room-v07/{room.html,room.css,room.bundle.js}` | `native-life/native-v07.ts:171–178`；生活主面板的 3D iframe，不是写入实现，不等同「生活资产」里的小屋差异编辑。 |
| `home-v10/{home.html,home.js,home.css}` | 「千星生活 → 想做的事」与原深链复用同一界面和 `home-v10/state`；不在侧栏另列，不复制已有清单。 |

| POST 路径 | 选择器（实际 action 或方法） | 注册点 → 唯一实现／写入归属；日常、备用及费用 |
|---|---|---|
| `world` | `read, plan, reschedule, cancel, complete, policy, review, withdraw` | `native-life/index.ts:172–220` → `world-v06.mjs:createLifeEngine`（`H/qx-world-v06.sqlite`）。`life.js` 主约定/勿扰/回顾；`complete` 单向登记明确完成凭据到 lifecycle ledger，成功与凭据写入失败分开报告。聊天约定与接受规划也调用同一 `world.schedule/complete`。 |
| `room-snapshot` | 无，读取 `now/timeZone/state/nextAt/due` | `native-v07.ts:180–187` → 同一 World 状态，只读；3D 画面不持久化、不改状态。 |
| `memory` | `locate, read, candidate, approve, reject, forget, forgetEvidence` | `index.ts:128–170` → 旧的已审记忆 `memory-v05/store.mjs`（`H/qx-reviewed-memory.sqlite`）和证据 `memory-v06/store.mjs`（`H/qx-evidence-v06.sqlite`）。旧面板与回退仍用；撤回也做本机向量失效，不是删除当代私人记忆。 |
| `semantic` | `locate, read, configure, index, search` | `semantic-native-v07.ts:62–100` → `memory-v07/{hybrid,index,providers}.mjs`，`H/qx-semantic-preferences-v07.sqlite` + `H/qx-vectors-v07.sqlite`。旧资料的本机环回向量/排序，未绑定走词法；不使用 `private` 的外部同步设置。 |
| `private` | `read, preview, import, retract, search, review`; `lifeSettings, diaryNow`; `configure, sync, revoke` | `private-native.ts:83–163`，`private-ui.js` 调用。证据/事实由 `continuity/arbiter.mjs` 持久化；预览是短期会话内暂存。`life/private-cycle.mjs` 独占主动日记设置、余额和正文（与私人记忆共用 `D/qx-memory.sqlite`，表不同）；`memory/cloud.mjs` 独占云端授权/配额/索引（`D/qx-cloud-memory/qx-semantic.sqlite`）。日记和外部嵌入均有独立授权，禁用时不调用；不把本机 ASR、旧向量或旧日记改接到这里。 |
| `continuity` | 政策/样本：`read, setup, refresh, importExamples, retractExamples, select, removeSample, preview`；工程原话：`importQuoteArchive, quoteSessions, quote, revokeQuote`；记忆整理：`hipRead, hipRun, hipExplain, hipRevise, hipReflect, hipConfig, hipModels, hipPlan`；缓存：`cacheView, cachePolicy`；交接/修订：`revokeHandoff, restoreHandoff, recordHistory, correct, retire, restore` | `continuity-native.ts:10–12,42–192` → `continuity/{settings,extract,samples,quote,handoff,hippocampus,cache-dashboard,arbiter}.mjs`（`D/qx-memory.sqlite`）。`continuity-ui.js`、`continuity-tools-ui.js`、`private-ui.js` 调用。正式事实 `hipRevise` 与 `correct/retire/restore` 最终是同一 Arbiter；派生判断只归 hippocampus，不当事实。工程引文需明确选择授权档案与会话。`hipPlan` 是唯一显式整理模型入口，仅允许本机环回或指定官方 DeepSeek Flash，选定指纹、逐次确认和额度；本地 `hipRun` 不等于模型整理。 |
| `local-quote` | `quote, revokeQuote` | `continuity/native-bridge.mjs:69–103` → 同一 `quote.mjs` 索引/撤回，底层来源是**当前未绑定外部渠道的原生 WhaleLife 会话**而非导入工程档案。准确原话/撤回由同一模块掌握；原始上游记录不被改写。此路由由默认受管宿主挂载，自定义插件和搬家试验无此挂钩。 |
| `specialties` | `locate, read, switches, lookup, addTerm, termPackPreview, termPackImport, reading, planArt, simulateArt, previewArt, createHandoff, returnHandoff` | `index.ts:222–264` → `runtime-tools/index.mjs`（`H/qx-specialties-v06.sqlite`），`life.js` 资料与作品。词/阅读手录/色块测试图是本地；`createHandoff/returnHandoff` 是同库文本回执，未查见当前界面调用，不派发，不等同 DSH 工单。 |
| `connections` | `locate, read, biliGrant, biliConfigure, biliMetadata, biliSearch, startRunner, stopRunner, dispatchView, dispatch, submit, status, cancel, markUncertain` | `native-v07.ts:214–279`；B 站仅 `life/public-lookup.mjs` 授权/配额（`H/qx-planner-models-v07.sqlite` 中独立表）→ `services-v07/bili.mjs` 公开匿名读；前台明确授权或持续授权 + 会话开关，无后台抓取。工单由 `services-v07/task-exchange.mjs`（`H/qx-task-exchange-v07.sqlite`）唯一入队/结算。临时通道开启时才提供 `qx_dsh_handoff` 起草和回读工具，桌面核对工作区和权限后确认定向派遣。 |
| `planner` | `locate, read, configure, run[plan/diary], review[accept/reject], scheduleAccepted` | `native-v07.ts:280–327` → `planner/index.mjs`（`H/qx-planner-{models-v07,v07}.sqlite`），只允许确认的环回模型；结果是提案。接受后明确点安排才落同一 World。自动仅明确选择托盘、可用且启用，受 `planner/scheduler.mjs` 调度/预算；不等于主动日记。 |
| `novel-art` | `locate, preview` | `novel-native-v08.ts:14–32` → `services-v08/novel-protocol.mjs:previewNovelArt`。桌面仅预览，不领密钥、不计费、不提交。下述独立操作者 CLI 才有实图路径。 |
| `assets-state` | `read, begin, seal, confirm, cancel, retract`; `world/worldWrite`; `notebook/notebookSources/notebookWrite/inherit`; `rhythmWrite` | `assets-native.ts:84–138`，`assets.js`。批次唯一写入 `assets/vault.mjs`；小屋只写 `assets/world-import.mjs` 的差异；私人念头/愿望/信件/日记只写 `assets/notebook.mjs`；作息只写 `assets/rhythm.mjs`。同属 `D/qx-assets.sqlite`，不覆写旧源、主约定、模型日记或事实。信件「分享」仅预览。 |
| `assets-file` | 二进制 POST，使用会话、批次和文件名头；无 action | `assets-native.ts:139–161` → 同一 `vault.append`，只暂存；提交可见性要走 `assets-state/confirm`。 |
| `gallery` | `locate, list, get, save, links, media` | `assets/gallery.mjs:157–194`；`gallery-ui.js`；相册元数据写入 gallery 的 SQLite 表，原始图片/音频是同一 Vault 只读字节。没有公开发布、实况语音或生成入口。 |
| `home-v10/state` | `locate, read, pause, add, plan, unplan, archive, complete` | `home-v10/mount.mjs:10` → `native-api.mjs:11–50` → `ledger.mjs:write`（`H/qx-home-v10.sqlite`）。作者报告完成与新资产作息不同；新资产只读部分旧待办标题，不同步状态。 |
| `registry` | `locate, read, install, upgrade, enable, pause, disable, uninstall, grant, revoke, invoke` | `native-life/registry-v10.ts:14–38` → `registry-v10/store.mjs:180–193/sdk.mjs`（`H/qx-registry-v10.sqlite`）。是声明式能力与授权/回执，不装第三方可执行 WhaleLife 插件、无任意文件/命令/联网；与上游插件管理不同。 |
| `move-status` | 普通模式只 `locate`；搬家试验 `locate, read, archive` | `move-native-v10.ts:6–39` → `move-v10/ledger.mjs`，核对隔离绑定和授权批次；不执行迁移与重挂提醒，这些不通过桌面日常 API。 |
| `data` | `read, status, add, edit, delete` | `index.ts:265–287` → `native-life/world.mjs:createWorld`（`H/qx-life.sqlite`，独立旧扁平列表）。仍注册供历史验收；当前主面板走 `world`，未查见日常 JS 调用。不能误当成可删除空账本。 |

内嵌选择器：`assets-state.worldWrite.change.action` → `world-import.mjs:197–272` 的 `create,go,weather,sow,water,harvest,cook,eat,hang,collect,store,use,decorate`；`notebookWrite.change.action` → `notebook.mjs:31–42,178–240` 的 `create,edit,delete`，念头 `defer,recall,complete,abandon`，愿望 `discuss,adopt,defer,recall`，信件 `archive,recall,share,diary`；`rhythmWrite.change.action` → `rhythm.mjs:106–187` 的 `configure,cue,interest,retire,plan,resume,start,continue,pause,finish,cancel,rest`。

**非 HTTP 的原生入口。** `channel/message` 两位消费者：`index.ts:51–59 → chat-appointments.mjs`（只处理明确约定；试迁时跳过），`private-native.ts:53–63 → hippocampus.ingest/arbiter`（仅启用相应私人记忆）。`index.ts:108–119` 每种运行模式只有一个 ContextProvider：普通为私聊本机/授权检索及旧层回落，搬家为绑定投影。宿主 `continuity/native-bridge.mjs → turn-scope.mjs` 仅在受管普通模式为原生私聊提供原话直答、语境/历史/缓存准入；不上 QQ 和工程运行器。后台唯一主约定计时器是 `world-v06.mjs:createLifeScheduler`；`private-native.ts:64–81` 的 60 秒节拍驱动独立本地作息、获准日记、整理，`assets/rhythm.mjs` 自身无计时器或发送能力；托盘规划另有提案计时器但不动约定。没有新的模型工具由 `qx-life` 注册。

### 交接、独立工具和安装（非日常模型能力）

| 对外入口 | 唯一实现、调用者与边界 |
|---|---|
| 临时 Runner POST `/qx/v1/{claim,receive,complete}` | `services-v07/runner-http.mjs` → `task-exchange.mjs` 同一账本。本机、会话专属临时授权。`receive` 等候单次定向派遣；只允许桌面确认当前草稿和本次接收方。超时或不确定不自动重派。 |
| DSH `/qx-handoff receive`、`claim …`、`complete …`；`node services-v07/runner-cli.mjs claim/complete` | [适配器](services/dsh-adapter/README.md) 默认停用，目标 `0.3.0-rc.1/rc.2`。只有 `receive` 收到确认后才调用绑定本地工程会话的 `agent.followup`。沿用 DSH 权限，保留人工 `claim` 与短回执。 |
| 素材 `node assets/import-cli.mjs` | `preview,list,show,confirm,report,cancel,retract,audit,cleanup`（`import-cli.mjs:21–62`），同一 Vault；离线目录/SQLite 快照入口，运行目标必须先停宿主，无联网；与浏览器文件逐条暂存不争所有者。 |
| NovelAI 独立出图 | [Windows 操作器](services-v08/NOVELAI.md) → `novel-operator.mjs` → `novel-art.mjs`。前端只预览草案和带入合法词库；费用确认仍交给本机操作者。生成后的图与说明经 `gallery-export.mjs` 保存至同一相册，不走聊天附件通道；可用 Windows DPAPI 加密保存，临时代理由本次操作者明确选用。 |
| 搬家 `move-v10/Invoke-QX-Move.ps1` / `node move-v10/cli.mjs <action> --spec` | `preview,worldcandidate,review,init,import,status,pauseprojection,resumeprojection,archive,activate,retract`（`cli.mjs:25–75`）。独立试迁账本 `ledger.mjs`；`activate` 只写签名绑定 `trial-gate.mjs`，启动器仅对隔离根开启投影和受限环回传输；不是覆盖原生数据。PowerShell 的 Demo/Inventory 分别转发合成演示和只读盘点。对一批的撤回不回滚后来的记录。 |
| 本地离线检查/打包工具 | `migration-v10/windows/Invoke-QX-Inventory.ps1 → inventory.mjs --spec` 脱敏只读盘点；`continuity/extract-cli.mjs` 明确选择导出才新写 JSONL；`registry-v10/registry-cli.mjs` 的 `check,verify,pack,unpack` 仅验/产声明包；`runtime-tools/memewiki.mjs` 只读现成 Memewiki SQLite（与日常词库分开）。`context-audit-v10/cli.mjs`、`language-v08/cli.mjs`、`continuity/cache-reconcile.mjs` 仅分析本地审计/夹具。无后台挂载。 |
| 本地语音能力库 | `services/voice.mjs:13–77:createSpeechPort` 提供 `status,configure,perform[tts/asr],close`。需受信本地零收费适配器，未随包提供引擎，未注册浏览器/模型/真实频道语音入口；当前相册可播放授权原有音频。 |
| Windows 主安装入口 | `installer/QianXing.cmd → QianXing.ps1:3–6,35–90`：`Menu,Start,Tray,Stop,Update,Diagnose,Recover,CleanCache`。启动/退出由 `installer/{Start-QX,Stop-QX}.ps1`，更新由 `Install-QX.ps1`（预检/明示 Apply、候选验收、同分支快进和程序更换）；`Recovery.ps1` 唯一负责本次中断的事务回退及可重建 WebView2 缓存。仅 `install-v05/06` 保留有旧版参数或专项验收的工具，诊断与验收脚本不走日用更新。 |
| 桌面宿主进程 | `desktop/Program.cs:9–80` 支持正常启动、`--config`、`--tray` 和 `--check/--smoke/--request-stop`；`--url` 只用于旧诊断。桌面程序在代码中使用 `DesktopInstall.cs` 的激活/退出 IPC；它启动 `start.mjs --upstream --data [--life-plugin]`。父进程管道 `stop/foreground/background`（后两项只切换托盘后台标记）及 EOF、信号收尾，不用通用命令执行器、不粘接到别的 Node 进程。 |
| 旧试验台（按需，不属于原生桌面） | `Start-QX-Trial.ps1` / `npm run diagnostics -- <upstream> <trial-data> [profiles]` → `gateway.mjs:197–295`；`Open-QX-Desktop.ps1` 是旧台入口，`Update-QX.ps1 → updater.mjs:137–145` 是旧源码 `check/apply/rollback`，不替代 Windows 原生安装器。使用独立试验格式和数据根。 |

旧试验台的实际 HTTP：`gateway.mjs:197–265` 在独立环回服务挂 **GET** `/、/app.js、/style.css、/api/status、/api/world、/api/jobs、/api/returns、/api/notes`；**POST** `/api/world、/api/admin/stop、/api/chat、/api/notes、/api/notes/review、/api/jobs、/api/jobs/cancel、/api/jobs/return`。仅同源回环，业务路由使用当次控制台授权。`notes.mjs`、`jobs.mjs`、`native-life/world.mjs` 各负责旧试验库；`worker.mjs → plugin/index.ts` 提供隔离会话和本机文本统计工具，不是默认原生插件。旧网关与日用版复用 `native-life/onebot.mjs` 的本机 OneBot v11 传输和账号校验；旧网关的工程 worker、群自动发送及更新端点并非日用能力。

**日用 QQ**：`native-life/qq-native.ts` 挂载 `GET /plugins/qx-life/qq.{html,js,css}` 和 `POST /plugins/qx-life/qq`（locate、connect、read、stop、clear）。可信 OneBot 登录号与在线状态核对后，按照端点、登录号、类型和对端隔离；群仅真 @ 才拟稿。单个 `qx-qq-receipts.sqlite` 持久化去重与送达回执，显式留存才写正文，解绑不续传、不重放。旧程序可继续读原回执表。私聊可选择用 `private-native.ts` 的 `qqRecall`，与工程工具隔离，每次发送按实时模型设置与本轮授权核对。见 [QQ 验收](QQ-TRIAL.md)。

**独立探针实测。** Node 24.24.0、真实固定 WhaleLife、两个临时合成数据根，子进程禁止外部 fetch。默认登录后 18 个 QX GET 全 200；18 个 QX POST 中 17 个只读/定位探针 200，二进制上传只验证 MIME 拒绝 415；另验就绪探测与 3 条导航。搬家根 7 个 QX GET、6 个 QX POST 仍可达，其余 23 个返回 404，且只有「千星生活」导航。两宿主正常退出。另用源副本复跑 `gateway.test.mjs`、`onebot.test.mjs`、`services-v07/{dsh-adapter,task-exchange-owner}.test.mjs` 13/13，及 `verify-v08/Test-QX-DshBridge.mjs`（原生宿主 + 真实 CLI + 合成工单，7 项通过）。不将探针计作所有写操作测试，不宣称 Windows、真实账号、DSH/QQ/外部模型/付费或生产迁移通过。
## 结构判断：把重复决策拿掉，不把真实边界拿掉

| 现存路径 | 证据与问题 | 收敛到 A→B；不要再多一层 |
|---|---|---|
| 生活资产首屏与搬家刷新（0.13.1 基线） | [assets-state read](native-life/assets-native.ts) 同包返回批次、小屋、作息、首页计数；[refresh](native-life/assets.js) 不论当前页都跑它。小屋投影会读历史 JSONL（有 16 MiB、20,000 行上限）而首页并不展示历史 | 首页 → 首页投影；小屋标签 → **现有** world 查询；搬家区 → 批次清单。先在现有 action 内由页面声明读什么，不增加“统一数据总线”。确认/撤回已改为只返回持久回执，不为此二次读 World |
| 相册缩略图与日记关联（0.13.1 基线） | [gallery-ui](native-life/gallery-ui.js) 先请求原图再缩成卡片；打开详情可再次读取同一个对象。[assets-native](native-life/assets-native.ts) 组装关联时调用整个 World 投影，仅需要 ID、标题和时间 | 列表 → 元数据和真实小图；详情 → 按 ID 读一次原图。关联校验查已关联的 ID，不拉整份历史；不要拿可见页大小截断永久关系。原件仍只以资产哈希保存 |
| 个人记忆的三种旧入口 | [index.ts](native-life/index.ts) 的 /memory 与旧 review／evidence；[private-native](native-life/private-native.ts) 的 /private 与 arbiter；[continuity-native](native-life/continuity-native.ts) 的 /continuity 兼管原话、证据谱系、表达样本和衔接。名称重叠，权威数据与授权不全相同 | 当前事实由 arbiter 单写；原话按会话／来源追溯，索引只派生。让旧审核和旧索引先作为兼容读入口，对照撤回和旧数据回放通过再退役。不能为“统一”把已撤回事实或群聊内容重新纳入 |
| 人工约定、兴趣作息、历史 World | [world-v06](native-life/world-v06.mjs) 的约定与到期调度、[rhythm](assets/rhythm.mjs) 的本机活动、[world-import](assets/world-import.mjs) 的继承世界分别有角色。旧 3D 面板和父页面却分别重复取相同运行状态 | 同一个真实约定只让 world-v06 决定到期；作息保留主动兴趣，不克隆约定；继承的旧计划只读。只去掉同一个状态的重复轮询，不把原版小屋、旧屋和个人作息误合为一表 |
| 读取/写入授权 | 读面板多个 locate／read；某些 handler 重复读身份和配置。异步解析和付费请求前再次确认的检查有新信息，不能算冗余 | 一个入口解析和绑定会话；写入持久化的乐观版本、用户确认后的实际付费／外发、异步等待后权限失效，才是额外复核点。不要把超时／磁盘错误降级成“成功、跳过、没有命中” |
| 启动和历史版本 | [program-integrity](native-runtime/program-integrity.mjs) 已把部署和换行许可的两份程序清单合为一份。旧 installer 和 v05–v08 模块仍受调用或参与旧升级 | 日常入口只用 installer；锁、指纹和回退保留原义。扩展用已有入口，不另加安装器或后台。旧版本哈希是兼容资料，不是活的第二套程序；保留可验证的退役条件 |

### 按什么顺序动手

1. **先剪掉读路径的额外往返**。针对首页加载、打开小屋、进记忆、看原图，记请求次数、响应 UTF-8 字节、查询/解析次数和 95 分位耗时。只在相同合成资料与固定宿主上比较；不能从代码阅读推出你电脑上的真实延迟。
2. **再收敛写入责任**。用 UI、聊天、CLI 各跑同一业务的提交→重试→撤回。期望结果分别只有一条持久记录、一次副作用、一次撤回；不能为了去重让用户再确认两遍。确认回执展示已持久化结果，显示刷新故障另报。
3. **最后退役旧入口**。从当前 UI、宿主动态加载、清单、独立运维脚本与已支持的格式逐个查使用者，做现有文档入口替换和真实运行复验。保留兼容窗口内的旧格局，不不断添加“备用管理器”、通用路由层或兜底数据库。
4. **费用约束一并测**：查看闲置时是否产生请求、超时结果不明会不会自动重送、停用后迟到能不能落库；测试用环回，显式授权和预算仍在真实 I/O 前，而不是让下层默默补授权。

独立星图不属于本文基线。历史探针只代表当次合成运行；最新 Windows 验收边界见[开发状态](STATUS.md)和各版本的验收记录。

### 0.13.1 历史基线：异进程重复传输

应用以固定 WhaleLife 的磁盘插件隔离模式运行。普通插件页的路径是 **浏览器 → WhaleLife → 插件进程**；插件查会话等再走宿主 RPC。见固定宿主的 core/runtime.ts、plugin-process.ts、plugin-http-bridge.ts。独立挂在宿主的 `local-quote` 不经过这条插件转发路径。

下列是 Node 24.24、Chromium 140 和固定宿主上的合成记录，统计浏览器可见的 POST 与响应体，不含 HTTP 头、静态资源、IPC、SQLite 物理读写或模型费用。空库字节数也不是日常资料上限。

| 实际点击 | 观察与对应调用 |
|---|---|
| 进入记忆 | 4 POST：`private/read` 780 B、`memory/locate` 96 B、`memory/read` 29 B、`move-status/locate` 15 B（正式根只答 `trial:false`）。 |
| 查看设置 / 日记 | 设置未展开服务：`private/read` 780 B + `connections/locate` 50 B。日记 `private/read` 同样 780 B，界面只需其中的 `life`。 |
| 一条本机表达候选 / 保存样本 | `importExamples → refresh` 240 + 662 B；`select → refresh` 361 + 994 B。后一步重复返回候选，按源码另向宿主取最多 96 条并重新 `ingest`（同原话幂等，不等于没抓取；`native-life/continuity-native.ts:30–39,148–171`）。 |
| 开生活 3D 小屋 | 父页面 `/world/read` 469 B；随后 15.8 秒窗口内子 iframe 两次 `/room-snapshot`，各 94 B。源码父 60 s、子约 15 s，两个路由都读 `world.snapshot()`，取全活动、事件、日记；`/world/read` 又调用 `scheduleWake.arm()`，为 `nextAt` 再读全快照（`native-life/index.ts:214–215`、`native-life/world-v06.mjs:294–304,324–365`）。 |
| 打开/新增旧清单、资产确认 | 旧清单首屏 `locate → read`，新增 `add → read`。单图预览 `begin → file → seal → 全页 read`、确认 `confirm → 全页 read`。刷新批次也返回小屋、节律、旧清单标题、待审核数（`native-life/assets.js:327–338`、`native-life/assets-native.ts:93–96`）。 |
| 画廊：一张可见卡片后点同一图详情 | `locate → list → media → get → media`，5 POST；两个 `media` 各发完整 374,068 B PNG，合计 748,136 B。卡片在浏览器缩至长边 420 px，缓存的是缩略图，详情另请求原件（`native-life/gallery-ui.js:28–62,249–330,379–418`、`assets/gallery.mjs:173–185`）。 |

优先用一条已绑定会话的首读替掉 `locate + read`；不要因此发明通用首屏 API。父页/3D 消费同一约定状态，调度器需要的是 `nextAt`，不是整份日记和事件；只有确认现在所有写入口均会置闹钟之后，才移除读路由的重置。相册先不传原图做卡片；确需缓存也只缓存可重建缩略图，撤回依旧失效。

### 0.13.2：这轮实际改掉的重复读取

同一固定 WhaleLife 与同一合成资料，Chromium 走真实桌面插件页；只统计浏览器到宿主的 POST 和响应体：

| 操作 | 0.13.1 → 0.13.2 候选 |
|---|---|
| 记忆首屏 | 4 → 2 次；约 920 → 381 B。仍在使用前复核会话；延迟发回的 A 房间笔记不会显示在 B。 |
| 设置页 | 2 → 1 次；约 830 → 621 B。 |
| 日记页 | 都是 1 次；约 780 → 45 B（空库夹具），不返回云配置和记忆批次。 |
| 导入／选择／移除／撤回表达样本 | 各 2 → 1 次；选／移样本约 1,337 → 506／496 B，撤回来源约 708 → 305 B。普通变更不重抓宿主近 96 条原话。主动请求刷新和预览仍会核对来源。 |
| 初次打开相册 | 定位＋列表 2 → 列表 1 次。写入仍须匹配视图读到的真实会话。 |
| 已有缩略图 → 打开同图详情 | 追加原件请求 1 → 0。列表仍要第一次读取原件；页内只保留最多 4 MiB 最近已下载原件，进入详情前再次认证并比对资源引用。退出相册就清空。 |

World 房间轮询和定时器从同一引擎读实际所需字段，不再给每次检查展开历史列表。Linux 单进程、SQLite 20,000 条合成事件各取 250 次，房间查询 p95 约 77.9 → 0.07 ms，定时检查约 190.2 → 0.05 ms。是数据层基准，不是 Windows 或端到端延迟。完整来源、费用和原件撤回边界不变。

同一记忆准入函数、同一数据库夹具，10 万条合成历史与 2,000 条失效记忆的两次对照中，中位约 6.65–10.97 → 0.81–0.90 秒；拦截 ID 集完全一致。该数据不计浏览器、模型和用户 Windows。


### 0.13.3 之后：读路径精简（开发分支）

- 暂存、重扫、取消只调用现有 `assets-state/read` 的批次视图，不读取 World、作息或首页资料。确认、撤回仍先返回持久回执，再刷新已变化的视图。
- World 在同一 SQLite 连接的已提交状态只初始化一次。首次初始化若在外部事务中被回滚，下次仍会初始化。
- 相册保存只投影一次目录，直接用同一事务内的新版本生成回执。纯作品关联不读旧屋历史或私人日记；含外部关联时在同一事务读取一次。撤回和写失败继续阻止失效引用进入已保存的结果。
- 约定凭据写入失败时返回“约定已完成、证据未写入记忆”，不泄露 SQLite 错误，不重做完成动作。日记正文保存和记忆关联仍分开。Windows 资产验收清单补回旧 ID/回执回归文件。
- 相册关联查授权历史本身，不拿默认 100 条展示判断长期关联。[资产回归](assets/tests/vault.test.mjs)覆盖第 101 条、原批次撤回和回退；[笔记回归](assets/tests/notebook.test.mjs)验证满额时同一个逻辑档案更新不需另一格。
- **再减少投影**：独立审查测得一次小屋移动在一份存档加一份 JSONL 的夹具上读资产清单 2 次、正文 4 次。保留当前 World 和页码，减少小屋动作的二次投影、首页的全量历史读取。纯本机聊天可避免同步重查；跨模型/云 I/O 后的撤回、停用与会话复核必须保留。

## 宿主插件复用

能力页直接读固定 WhaleLife 的已加载插件状态，安装和配置去其原生商店。QX 不自行再做公开网页或通用文件工具。

- 网上冲浪和电脑与文件各有现成的公开内容工具与工作区授权。优先用原插件，不把额外网络、文件或自动调用权限写入千星人格规则。固定市场源分别是 [surf v0.1.2](https://github.com/iinukami/whalelife-plugin-surf/tree/9ef6af466025e626a8efde44152eb0a177b9f80e)、[computer v0.4.0](https://github.com/iinukami/whalelife-plugin-computer/tree/caca7fb3746d9bba1bd9368d84700287ff78db87)。
- [社区画室](https://github.com/FelixTaXk/whalelife-community-studio/tree/e95e6269b02c473284b0880853c1976611f21672)适合 ComfyUI 等通用后端；本次固定源码未提供 NovelAI。保留既有 NovelAI 法典、作品与逐次确认，不为此另装一个图库。
- [官方自主性](https://github.com/iinukami/whalelife-plugin-autonomy/tree/e9c29f4e903c58cec5e1c309db06a328e0d65f84)有自己的意图和唤醒链路，不能同当前生活计划直接双写。沿用宿主服务时应逐项验迁入、确认和回退。
