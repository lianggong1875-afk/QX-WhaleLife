# 第一次真实架构审计（2026-12-17）

基线 `3ab25adb7c32ed0e5861e64abcdf8920ce0674f3`（含 Codex 可观测提交，父提交 `7d93265`），固定宿主 `5bd86346aeaa93957298c38fc0720bf7f2de3afb`。工作分支 `refactor/qx-architecture-maintenance`。统计数据来自本仓库 `tools/arch-audit.mjs`（复用固定宿主的 TypeScript 编译器，无新增依赖）。

## 基线数字

命令：从仓库根 `git archive --format=zip -o <tmp>/baseline-3ab.zip 3ab25ad QX-WhaleLife`，解压到 git 工作树之外，再运行 `node tools/arch-audit.mjs --root <tmp>/QX-WhaleLife --commit 3ab25ad --json audit/architecture-baseline.json`。`--root` 指向的归档不在 git 仓库内，因此快照的 `measured.commit` 是 `3ab25ad` 而不是当前分支 HEAD。

- 文件分类：生产 132、宿主生产 38、测试 81、验收脚本/安装器 164、前端 17、配置 15、清单 20、文档 91、其他 29（合计 587）。
- 行：代码文件 330 个共 72,733 行；全部文件总计 116,307 行；其中代码 69,581；注释 1,462；空行 1,690（只统计代码文件的行分类；全部文件总行含文档/配置等非代码）。
- AST 函数：运行时 7,269（箭头/闭包 6,509、普通函数 2,708、函数表达式 244、方法 1,288；测试/验收夹具 5,395 另计）。
- 超过 120 行的运行时函数：50 个。名单头部含生成/打包文件 `starmap/starmap.js`（1,856 行）与 `room-v07/room.bundle.js`（生成物，不应作为人工代码质量评价）；真正的业务热点是 `continuity/arbiter.mjs`（`openArbiter` 724 行、`extend` 722 行）、`native-life/private-native.ts`（`mountPrivate` 590 行）、`native-life/private-ui.js`（`createPrivatePanel` 540 行）、`continuity/native-bridge.mjs`（`installContinuity` 503 行）、`continuity/hippocampus.mjs`（`openHippocampus` 432 行）、`native-life/native-v07.ts`（`mountV07` 378 行）、`native-life/qq-native.ts`（`openQQ` 336 行）、`native-life/world-v06.mjs`（`createLifeEngine` 335 行）、`continuity/cache-dashboard.mjs`（`openCacheDashboard` 301 行）、`assets/vault.mjs`（`openAssetVault` 280 行）、`native-life/index.ts`（`apply` 279 行）、`memory/cloud.mjs`（`openCloudMemory` 270 行）。
- 生产模块代码行 >400（17 个）：`room-v07/room.bundle.js` 4143、`starmap/starmap.js` 1715（均生成/打包）、`continuity/arbiter.mjs` 895、`continuity/hippocampus.mjs` 616、`native-runtime/qx-memory-authority.mjs` 604、`native-life/private-native.ts` 595、`memory/cloud.mjs` 585、`continuity/extract.mjs` 558、`continuity/native-bridge.mjs` 553、`room-v07/src/upstream/room.js` 492、`continuity/cache-dashboard.mjs` 475、`native-life/qq-native.ts` 457、`native-life/onebot.mjs` 428、`native-life/native-v07.ts` 422、`continuity/handoff.mjs` 411、`native-life/world-v06.mjs` 410、`native-runtime/start.mjs` 403。
- 静态相对 import 依赖图强连通分量：0 个循环（零不代表低耦合：`native-bridge.mjs` 一个入口同时接信件、作品、引文、样本、交接、缓存、后台，是扇入扇出热点）。
- 动态 import：153 个调用节点（字面量目标 85、非字面量目标 68）；大多是迁移/部署/测试按需加载宿主模块，不能按静态引用判定"未使用"。
- 未使用导出启发式：37 个（按标识符是否在其它文件出现，字符串/动态引用可能造成误报，清单在 JSON `unreferencedExports.samples`）。
- 重复实现线索：29 组 6 行连续归一化代码块跨生产文件出现（见 JSON `duplicateBlocks.samples`，需逐组人工确认是真实重复还是必要差异，本轮未自动合并）。
- 宿主源码替换：重跑 `host-anchors.mjs` 对固定宿主实测 **202 条操作**（8 个覆盖模块、32 个分组；外部导出 100、内部定义 91、动态生成 11）；详见 `docs/HOST-INTEGRATION.md`。

## 统计口径与限制

见脚本顶部 `caveats`：逐行分类，行内注释记代码，多行模板字符串覆盖的每一行都记代码；函数按 AST 节点，分成普通函数/箭头或函数表达式（含内部闭包）/方法/测试回调；复杂度只作排序线索；不把生成的 `starmap.js`、打包的 room bundle 当人工业务函数评价；宿主替换字符串不是可解析源代码函数，另用锚点计数。

2026-12-17 复核时补了扫描器的一个计数缺陷：早先版本只把多行模板字符串的首行记作代码，其余行落入空行；现在按 token 覆盖范围逐行标记，并用同一版本脚本重算了 `3ab25ad` 归档基线与本分支后快照。此前用旧口径得到的基线和中间快照（例如总行 116,556、代码 61,645）不再用于最终对比。

这是**一次静态快照**，没有验证每条链路的运行时异常路径；不能把"0 循环依赖"写成"架构无技术债"。

## 已核实的真实依赖（本轮阅读范围）

- 桌面回合：WhaleLife Web 输入 → `turn-scope` 当前私聊范围 → `native-bridge.installContinuity` 接管历史/交接/生活工具/本地直答 → 宿主 `llm.chat` → `request-audit` 统计 → 宿主 SSE/落盘；回合失败由宿主和 dashboard 记录。自动召回策略 `memory-v08/auto-recall` 是其中可选包，回执见 `docs/DIAGNOSTICS.md`。
- 后台/生活：`native-life/index.ts:apply` 创建 `qx-life.sqlite`、`qx-world-v06.sqlite`、`qx-reviewed-memory.sqlite`、`qx-evidence-v06.sqlite`、`qx-specialties-v06.sqlite`，并用 `ctx.effect` 关闭；`createLifeScheduler` 的唯一实例在入口，`mountPrivate`、`mountLifeAssets`、`mountThoughts` 等各自挂到同一个 ctx。
- 宿主接线：`native-runtime/start.mjs` 解析参数、验上游、锁定数据目录、bootstrap 宿主配置、安装/更新托管插件，再创建 runtime；`prepareMemoryAuthority` 在宿主导入前装源码覆盖，`installRequestAudit` 包 `llm.chat`。
- 迁移信件：`continuity/native-bridge.mjs` 导入 `migration/workspace-notes.mjs` 的 `inventoryIntent/letterRequest/workspacePermission` 做日常识别；`native-life/assets-native.ts` 与 `mountLifeAssets` 提供信件读取/作品/画廊。迁移逻辑与日用读取仍耦合在一个入口，已列为待拆项。

更完整的 18 条链路（QQ 私聊/群聊、工具调用、自主生活、主动联系、DSH 委派、插件启停、桌面更新等）本轮**没有逐条做完动态取证**，不将它们写成已验证结论；`ARCHITECTURE.md` 与 `TROUBLESHOOTING.md` 记录的是现有证据范围。

## 基线测试（真实结果，不隐藏）

- 环境：Windows，Node v24.19.0，PowerShell 5.1（`pwsh` 7 不在 PATH），固定宿主检出 `whalelife-stop-20261217` 干净。
- 未设 `WHALELIFE_ROOT`：585 tests / 544 pass / 15 fail / 26 skipped。失败全部是测试夹具找 `../wl-validation/upstream` 或找不到 `ws`。
- 设 `WHALELIFE_ROOT` 后：601 tests / 573 pass / 5 fail / 23 skipped（155.4s）。5 个失败：verify-v11 study 1、verify-v12 cache-growth 1、verify-v12 matrix 2（`--permission` 子进程读不到 `native-runtime/host-release.mjs` 与 `desktop-release.json` 等，属于 harness allow-list 与新 import 漂移），verify-v13 independent 1（`spawnSync pwsh ENOENT`）。另 23 skipped 依赖未提供的旧基线/`QX_BASE`/`QX_AUDIT_PROJECT` 等。
- 后续修复：`verify-v11/lab.mjs`、`verify-v12/cache-growth.mjs`、`verify-v12/matrix.mjs` 的临时权限 allow-list 现在同时保留逻辑路径与解析后的真实路径，未扩大权限范围；用本机解压的 PowerShell 7.4.6 加入 PATH 后重跑全量，见下一节。没有删除失败断言、放宽预期或跳过测试。

## 本轮已做 / 未做

已做：审计/锚点脚本、可观测与宿主/数据归属专题文档、收藏夹最小能力样例、宿主动态锚点由真实 edit 数组推导、诊断回执接入真实桌面回合并在本轮详情显示/导出匿名 JSON 与 Markdown、云端检索状态报告、对账后的瞬态工具契约回归、合并聊天窗口提交 `f721a6e` 与 `c565765`（后者含记忆形成连续性、继承格式、常驻自我知识、撤回念头清理），并在最终合并后重跑完整测试（623 tests / 600 pass / 0 fail / 23 skipped）。

仍未做（P1/P2）：拆分 `native-bridge.mjs`/`arbiter.mjs`/`hippocampus.mjs`/`private-native.ts`；宿主正式 Hook 与自主宿主候选；真实信件/继承/故障注入端到端验收；旧版本目录删除；真实 WhaleLife 页面开启样例与真实模型体验；相同条件下的前后性能基准。后续改动与测试证据见 Git 历史、开发状态与版本验收记录。
