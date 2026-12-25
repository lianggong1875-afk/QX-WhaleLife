# 模块生命周期清单

本清单区分“当前运行依赖”“当前操作/验证工具”“历史兼容或冻结材料”和“待退休候选”。判定依据是实际 import、[program-integrity.mjs](../native-runtime/program-integrity.mjs) 的 `managedProgramFiles`、桌面调用、测试入口与当前文档，不按目录名年份猜。

## 状态定义

- **现役**：当前运行、部署或验收仍在用；改动必须跟相关测试、部署清单和文档。
- **历史兼容／冻结**：不接当前运行链，但升级、回滚、旧资料读取或证据追溯仍需要；只修阻断性问题，不加新功能，不随重命名迁移。
- **待退休**：已有替代且不再被当前链需要；必须先验证依赖为零、保留回退证据，再单独移除。当前没有“立即删除”的版本目录。

## 现役：随受管插件交付

下表列的是受管路径族；逐文件精确清单以 `managedProgramFiles` 为准，目录内的测试、基准、README 和旧适配器并不全部发货。

| 模块／目录 | 当前职责 | 依赖与约束 |
| --- | --- | --- |
| `native-runtime/` | 启动、pin 校验、数据根检查、受管部署、完整性、盘点 | 启动器与部署工具，不是热替换层；`start.mjs` 不能再出现旧改写标记。 |
| `native-life/`（清单中裸文件名及页面资源） | `qx-life` 插件入口、页面、QQ/私人/生活/资产/注册表/搬家接线 | 单一挂载点；新增运行文件必须登记清单。 |
| `continuity/` 的受管子集 | 缓存、预算交接、上下文、对话实报、连续性、撤回、仲裁与语义记忆 | 私人作用域与“一个事实写入方”是硬约束。 |
| `assets/`、`capabilities/`、`life/`、`diagnostics/` | 图库/笔记/壁纸等资产、书签能力样例、生活循环、记忆证据诊断 | 只按清单发货；程序与个人数据分根。 |
| `memory/core/` | `store.mjs` 分域审核记忆库；`select.mjs` 授权过滤与选择（原 `memory-v05/`） | **现役基础层**。`memory/lifecycle`、`memory/hybrid`、`memory/auto-recall.mjs`、`continuity/native-bridge.mjs`、`native-life` 均依赖。 |
| `memory/lifecycle/` | `lifecycle.mjs` 生命周期/取代替换；`store.mjs` 账本（原 `memory-v06/`） | 被 `memory/hybrid` 与 `native-life` 使用。 |
| `memory/hybrid/` | `providers.mjs`、`index.mjs`、`hybrid.mjs` 语义与混合召回（原 `memory-v07/`） | 被 `memory/cloud.mjs`、`native-life/semantic-native.ts` 等使用。 |
| `memory/auto-recall.mjs` | 原生私人自动召回门控（原 `memory-v08/auto-recall.mjs`） | 被 `native-life/private-native.ts` 与 `continuity/native-bridge.mjs` 使用。 |
| `memory/`、`migration/` 的受管文件 | 云端记忆辅助（含 `cloud-format.mjs`）；旧资料导入、信件解析（`letter-access.mjs`）与记录整理 | `migration/` 同时是当前导入器，不与归档目录混淆。 |
| `runtime-tools/` | `index.mjs` 及本地百科等插件工具 | 仍由 `native-life/index.ts` 打开；不是仓库开发 `tools/`。 |
| `planner/` | 本地日程/草案与闹钟调度、预算 | 被 `native-life/planner-native.ts` 使用；输出是建议，不自行执行现实动作。 |
| `room/` | World Room 适配页面、`room.bundle.js`、样式与来源许可 | 页面资源随插件交付；改生成物时按其 `rebuild.mjs` 和完整性校验处理。 |
| `services/dsh-adapter/` | DSH 工程命令插件；`runner-client.mjs` 也被本机 `services/tasks/runner-cli.mjs` 调用 | 不随 QX 生活插件交付，按 DSH 的已授权工程入口安装。 |
| `services/tasks/` 的受管三文件 | `bili.mjs`、`runner-http.mjs`、`task-exchange.mjs`：受限 B 站匿名读取与任务交换/传输（原 `services-v07/`） | 其余 `runner-cli.mjs`、`fake-runner.mjs` 与测试/旧 DSH 适配用于验证，不是同一发货层。 |
| `services/novel/` | `novel-protocol.mjs`、`novel-library.mjs` 随插件；`novel-art.mjs`、`novel-operator.mjs`、`gallery-export.mjs`、PowerShell 操作器供独立 NovelAI 出图/图库流程（原 `services-v08/`） | 桌面壳直接调用 `Invoke-NovelArt.ps1`；凭据只走独立 DPAPI 操作器，不进模型/插件/群聊。 |
| `home/`、`registry/`、`move/` 的受管子集 | 想做的事账本（原 `home-v10/`）、受限数据包注册 SDK（原 `registry-v10/`）、隔离搬家账目/门控（原 `move-v10/`） | CLI/测试/fixture 不全发货；SQLite 文件名与 URL 保持历史兼容。 |
| `native-life/planner-native.ts`、`semantic-native.ts`、`novel-native.ts`、`move-native.ts`、`registry-native.ts` | 各能力的插件挂载文件 | 与业务目录一起迁移命名，不能只改目录不改这些入口。 |

## 现役：开发、诊断与发布工具

| 路径 | 用途 | 是否随日常插件发货 |
| --- | --- | --- |
| `tools/arch-audit.mjs`、`tools/check-docs.mjs`、`tools/host-anchors.mjs`、`tools/language-audit/`、`tools/context-audit/`、`benchmarks/memory/` | 架构盘点、文档链接、零热替换/pin 检查、语言/上下文审计、记忆基准与回放 | 否，仓库开发/审计工具。 |
| `migration/`、`migration/windows/`、`move/` CLI | 只读预演、Windows 导出盘点、隔离搬家 | 仅受管运行时子集随插件；CLI 为操作工具。 |
| `installer/` | 当前 Windows 安装、启停、验收辅助与显式更新入口 | 否；默认路径与验证边界见其 README，不在本轮文档改动中重写安装器。 |
| `host-trials/`、`dialogue-study/`、`performance-lab/`、`acceptance/` | 各轮真实宿主、浏览器、长期记忆、渠道、隔离升级等验收驱动/证据 | 否。被当前 `package.json`、脚本或文档使用的继续维护；未接入的旧套件冻结。 |
| `tests/` 与共置 `*.test.mjs` | 单元、回环、部署、契约回归 | 否。测试清单由 `package.json` 与各套件入口决定。 |

## 历史兼容／冻结

| 材料 | 保留原因 | 处置 |
| --- | --- | --- |
| `install-v05/`、`install-v06/`（已移出当前工作树） | 旧安装器、迁移与验收记录 | 仅从 Git 历史追溯，不纳入当前发布。 |
| `memory-v05/README.md` 等版本目录说明与历史来源许可 | 解释来源、兼容契约与第三方许可证 | 随代码移动时保留；许可和署名不可删。 |
| Git 标签与固定提交 | 历史审计与旧版本验收溯源 | 变更摘要只留 [CHANGELOG](../../CHANGELOG.md)，不把历史材料再复制进现行树。 |
| `services/verify-dsh*.mjs` | 旧 DSH 验证适配、受控实验或历史对照 | 未接当前主链时仅为验证/兼容材料；不作为新产品依赖，待确认无入口后可归档。 |

旧版架构审计的生成快照保留在固定 Git 提交中：[基线 JSON](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/0e6a16fdfb24ea40b9e4b13c8a21067a9041233c/QX-WhaleLife/audit/architecture-baseline.json) · [改造后 JSON](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/0e6a16fdfb24ea40b9e4b13c8a21067a9041233c/QX-WhaleLife/audit/architecture-after.json)。当前审计按需生成，不再提交这两个历史生成物。

`installer/restore-reviewed-notes.mjs` 优先使用固定旧程序内的 `memory/core/store.mjs`，早期检出才使用 `memory-v05/store.mjs`；这属于升级兼容知识。迁移当前目录时不能假定旧安装目录已改名，应在迁移计划中显式保留旧版本读取路径或提示操作者使用对应旧版工具。

## 待退休候选（当前不删除）

1. 已退役的启动覆盖模块：`qx-memory-authority.mjs`、`qx-tool-activity.mjs`、`qx-shell-console.mjs`、`qx-prompt-console.mjs`、`qx-archive-console.mjs`。它们已不在当前交付中，由宿主源码与 QX 窄桥取代；[host-anchors.mjs](../tools/host-anchors.mjs) 持续检查其不得回潮。
2. 版本目录内没有进入 `managedProgramFiles`、也没有被当前测试/脚本/文档引用的旧驱动、重复夹具与实验分支：先列引用证据，再单独删除；不得与目录重命名混在一批。
3. 旧验收套件：只有在其验证职责被当前套件覆盖、历史证据不再被引用时才退休；在此之前冻结保留。

**结论**：`room/`、`planner/`、`runtime-tools/` 已稳定命名；旧目录名已退出日用代码路径；还在使用的记忆与服务文件按上表维护。历史 SQLite 文件名和回退读取协议不随源码改名。步骤见 [版本目录迁移计划](VERSION-DIRECTORY-MIGRATION.md)。

## 运行期所有权与初始化次序

这些是源码调用关系，不等于独立安装边界。

| 所有者 | 打开与依赖 | 可延迟到执行的绑定 | 释放 |
| --- | --- | --- | --- |
| `native-life/index.ts` | 读取真实配置与数据根；打开仲裁、资产数据面和世界调度；创建私聊与页面；注册宿主能力 | 仅收尾回调 `onIdleCycle` 在私聊循环里调用资产 tick 和主动联系检查；它不持有另一个可空服务引用 | 各打开者用 `ctx.effect` 释放；隔离分支只登记页面和 API，不打开日用数据库 |
| `assets-native.ts` / `assets/gallery.mjs` / `assets/wallpaper.mjs` | `openLifeAssets` 打开金库、节律、快照状态；`openGallery` / `openWallpapers` 接收已打开的存储。`mount*` 只接收可信会话校验和页面依赖 | 路由在请求到来时才读取实时世界、记忆与资产状态 | 资产所有者关数据库；`tick` 在关闭后不写；页面挂载不另关共享数据库 |
| `private-native.ts` | 接收已打开的仲裁；打开日记、连续性和语义桥。`openContinuity` 先打开设置和整理服务；建好语义桥后 `attachContinuityRoutes` 才登记需要 `readMeaning` 的审核路由 | 保存海马体设置后通过 `refreshMeaningTool` 立即注销旧工具说明并登记新说明；模型调用仍只在后台条件满足时发生 | 工具注销、周期停止和数据库关闭分别由对应服务登记，不依赖未赋值的闭包 |
| `world.mjs` 调度器 | 世界引擎提供 `tick`、`nextWake` 与状态快照；调度器独占当前运行态和失败记录 | 忙碌时的一次延后执行不创建第二个任务 | `stop` 取消已排定的定时器并进入 `stopped`；随后启动的新调度器重新取时，不复用旧定时器 |

关闭整个 `qx-life` 会撤销它登记的工具、页面和上下文；`native-bridge` 本地路由由启动器安装，不随受管文件清单卸载。停用一个功能门控（例如日记启用、召回暂停、主动联系关闭、手动 B 站授权）不等于卸载其代码，也不删除已有资料；恢复开关后按原配置继续。新增可选能力先按宿主插件进程边界设计，不依赖这里的进程内对象。

## 内置能力独立性盘点

以下为基线 `acf339f` 配合本轮改动的源码盘点；没有实机逐个停用或卸载回读。数据目录 `H` 指安装数据根的 `host/`。持久化数据除特别说明都在受管插件目录之外，卸程序不会按程序目录删除；重装能否完整回读仍需宿主验收。“上下文”指模型请求，不等于用户打开页面时读取本地库。

| 候选 | 数据归属 | 入口与工具 | 配置、前端与关闭后上下文 | 核心依赖与是否适合独立宿主插件 |
| --- | --- | --- | --- | --- |
| World 作息与活动回顾 | `H/qx-world-v06.sqlite`；完成证据库懒建 | `index.ts` 创建引擎和唯一调度器；不注册模型工具；生活页「今天」「设置」及 `/world` | 策略可暂停/勿扰，不能单卸；只停新唤醒，不删安排；引擎不占上下文，约定/活动被私聊命中或调用计划工具才进入请求 | 状态权威，被私聊、资产、念头、主动联系共同使用；不适合先拆 |
| 私聊上下文 | 宿主会话、`qx-memory.sqlite`、工作区注记；无独占库 | `mountPrivate`，`ctx.sessions.registerContextProvider`；生活页「记忆」「设置」及 `/private` | `recallPaused` 停整条 QX 上下文注入，工具定义仍在；权限和日记开关各自生效 | 依赖仅 `qx-life` 可用的宿主扩展；核心，不独立外迁 |
| 统一长期记忆 | `qx-memory.sqlite`；旧审核库只读兼容 | 仲裁、连续性、海马体；`qx_read_local_memory`、`qx_review_candidates`，条件注册 `qx_organize_memory`；`/memory` `/continuity` | `autoMemory`/`recallPaused`/海马体独立配置；关自动整理不删事实；默认回调和工具目录占上下文 | 一个事实写入方是硬约束；核心权威 |
| 资产、笔记、相册、壁纸、小屋存档 | `qx-assets.sqlite`，与每日产物分表 | `openLifeAssets`，共享金库/节律；无模型工具；`assets.html`、`gallery`、`wallpaper` | 无整模块开关，暂停只停维护；模型只按命中读摘要，不直接注入资产原文 | 共享数据面与回调；核心，纯 UI 子视图以后可按公开读写拆页 |
| 念头与主动联系 | World 库的 `life6_thought` / `life6_contact` | 念头随 World 打开；`qx_thought` 常驻；主动联系由私聊循环和 World 完成事件触发；生活页「念头」 | 主动联系默认关，可按会话暂停；关闭只停后台请求，`qx_thought` 仍占工具目录；念头正文不常驻 | 依赖 World、记忆、QQ、资产作息与宿主写入；暂不拆 |
| QQ / OneBot | `qx-qq-receipts.sqlite`、`qx-qq-settings.json`、潮汐状态；显式留存才进记忆 | `mountQQConsole`，无全局工具，QQ 回合内联工具；独立 `qq.html` | 可停连/暂停/观察；不占桌面私聊上下文，开启后产生独立模型请求；停用不删回执 | 强依赖仅主插件可用的召回、念头和桌面前端；后期才可外迁 |
| AI 日记 | `qx-memory.sqlite` 的选项、当前和撤回档 | `openPrivateDiaryCycle`，私聊循环在条件满足时运行一次；无自有工具，读取委托记忆工具；生活页「日记」 | 模型目标或配置变更后 `modelReady=false`，页面提示重选；暂停召回仍可写后台日记；关新写后旧日记仍可读，短摘录可被召回 | 依赖统一账本证据、World 和宿主预算；中后期才有条件外迁 |
| 本机语义检索 | `H/qx-semantic-preferences-v07.sqlite`、可重建向量库 | `semantic-native.ts` 环回 embedding/rerank；无工具；生活页语义设置及 `/semantic` | 默认停用，ambient 才参与排序；无效配置不改变账本正文，停用保留可重建索引 | 依赖仲裁快照与日记/资料范围；中后期做只读契约后外迁 |
| 云端语义记忆 | `qx-cloud-memory/qx-semantic.sqlite`：设置/DPAPI 密钥、可重建索引 | `openCloudMemory`，回调读统一账本；无工具；生活页语义/云端设置 | 默认关，可单撤密钥；取消/卸载不把取消写成服务故障；只增强候选，仍由账本校验 | 同进程账本回调与凭据边界；先定义索引所有权，不能成第二事实库 |
| 本机模型规划器 | `H/qx-planner-v07.sqlite`、模型绑定库 | `mountPlanner` 懒开，自动模式仍受托盘和 World 可用状态限制；生活页「模型规划」 | 默认关/需确认本机模型；停用后无自动模型请求，路由和文件监听仍随插件；无主对话注入 | 当前与 Room、Connections 同入口；需先分职责，适合以后独立生活规划插件 |
| Room 只读小屋 | 无自有库，读 World 与资产快照 | `mountRoom` 三个页面和快照 API；生活页「小屋」 | 无独立开关，不占上下文 | 纯视图；应并入核心读服务，不单独开进程 |
| 手动 B 站公开查询 | `H/qx-planner-models-v07.sqlite` 授权表；结果不自动成事实 | `mountConnections` 的 `/connections`；生活页 B 站查询；无模型工具 | 全局授权默认关，另有会话 `specialties.bili`；不占上下文、不自动回灌；只停查询不删授权记录 | 依赖较少，适合优先做独立公开检索插件，但授权和共享表须先分家 |
| `qx_web_lookup` | 无独占库；开关在 `H/qx-registry-v10.sqlite`，回执在宿主历史 | `registerAgentTools`，注册表可注销；生活页「聊天工具」及 `/registry` | 默认开，可独立注销，注销后新请求不再含 schema；旧调用按历史保留 | 只依赖通用工具和权限，最适合优先外迁；需移走注册表回调控制 |
| `qx_skill` | 数据根 `skills/*.md` 与 `.retired/` | `mountPrivate` 打开，`registerAgentTools` 注册；无页面 | 无独立开关，retire 仅归档；常驻占工具目录，正文只在调用时进入 | 自包含文件库，适合优先外迁；改用公共或自有权限门控 |
| `qx_dsh_handoff` 工程委派 | `H/qx-task-exchange-v07.sqlite`；执行器和日志不在本机库 | `mountConnections` 注册工具，runner 仅界面启动；生活页工程委托及 `/connections` | 停止 runner 不断工具、不删队列；关闭自动规划不影响它；工具常驻占 schema | 依赖私有原话与经历投影，中期需窄接口；实际执行器已是独立宿主侧能力 |
| NovelAI 预览/资料库 | 数据根 `qx-novel-library-v1/`、`H/qx-specialties-v06.sqlite`；无 token | `mountNovelArt` 无显式关闭，只读资料、预览、本地模拟草稿；`novel-ui.js` 与生活页工作台 | 会话 `specialties.novel` 挡预览/草案；不占上下文、不调付费服务；关后保留资料 | 资料库较适合独立 UI 插件；真实付费出图和 DPAPI operator 已在桌面壳/独立脚本，不要合并密钥职责 |
| 本机词条/阅读资料 | `qx-specialties-v06.sqlite` 的 `qx06_tools` | `openTools` 由 index 懒开，`/specialties` 会话路由；生活页资料检索；无模型工具 | 会话 `specialties.meme/bili/novel` 只隐藏/拒写不删；不占上下文、无后台调用 | 离线资料适合优先独立，但共享表还放草稿/授权/handoff，先拆表职责 |
| 星图 | 无自有库，只读记忆、金库、笔记和小屋 | `mountStarmap`，静态页及只读 API；资产页链接 | 无开关、不占上下文 | 依赖进程内快照；暂保留视图，需公开读服务后才可外迁 |
| 旧 Home 想做的事 | `H/qx-home-v10.sqlite` | `mountHome` 懒开；独立 `home-v10/home.html` 与生活页嵌入，无工具 | 可暂停不卸载；不占上下文、不调模型 | 自有库较易外迁，但与 World/念头重叠且生活页嵌入静态路径错位，先决定保留价值 |
| 声明式 Registry | `H/qx-registry-v10.sqlite` | `mountRegistry` 懒开；能力页 `/registry`；自身无模型工具 | 包可停用/卸载撤销授权，唯一内置开关控制 `qx_web_lookup`；UI 不占上下文 | 非首批，先解除对私有存储和工具注册回调的引用 |

不计入 `qx-life` 内置插件的能力：真实 NovelAI 出图和密钥 operator 属桌面壳与独立脚本；DSH 执行器不在受管包内；`services/voice.mjs` 只有未实例化的端口草稿，不是已接入语音功能；独立 `memewiki.mjs` 是未受管 CLI，不是聊天梗百科工具；示例收藏夹仅在显式环境变量开启。优先候选为 `qx_web_lookup`、`qx_skill`、手动 B 站查询、本地词条资料库；本轮没有扩大拆插件范围，也没有新增第二套生命周期或权限体系。

## 工程检查命令

`npm run typecheck` 使用配对宿主已有的 TypeScript，严格检查 QX `native-life/**/*.ts`（包含星图路由），不把 `.mjs` 或测试算入完成度。负向回归在虚拟文件中传入错误参数类型，要求编译器实际报错；它不是全仓 TypeScript 迁移。`tools/arch-audit.mjs` 的生产代码、测试与文档分别计数，静态循环为零不代表运行期初始化没有顺序，后者以本节和专项生命周期测试为准。
