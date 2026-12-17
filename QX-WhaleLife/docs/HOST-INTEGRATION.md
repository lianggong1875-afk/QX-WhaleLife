# WhaleLife 宿主接入清单（固定版本 5bd86346）

`desktop-release.json` 锁定 `whaleLifeCommit=5bd86346aeaa93957298c38fc0720bf7f2de3afb`、版本 `0.13.10`。`native-runtime/start.mjs` 启动前检查上游提交等于该值、已安装依赖且工作树干净。不要用日常安装目录做试验。

## 仍存在的源码覆盖

`native-runtime/qx-memory-authority.mjs` 通过 `module.registerHooks` 在导入阶段改写宿主源码；`rewrite(source, edits, file)` 对每个锚点要求“恰好出现一次”，否则抛出 `Pinned WhaleLife entry changed`。`hostEditGroups()` 是生产覆盖与盘点工具共用的唯一分组来源：同文件按该数组顺序拼接 edits，`prepareMemoryAuthority` 再按文件顺序改写。归类为下列八个覆盖模块：

| 覆盖模块 | 负责的宿主面 | 锚点数（`tools/host-anchors.mjs` 实测） |
| --- | --- | ---: |
| `qx-memory-authority` | 人格入口说明、上下文时钟、日记预算/压缩标记、会话/记忆/管理端核心接线与浏览器展示 | 102 |
| `qx-chat-documents` | 聊天文档/附件在浏览器、会话、服务端的挂接 | 25 |
| `qx-chat-rewind` | 回退：浏览器、记忆、引擎、管理端、Web | 19 |
| `qx-model-host` | 回复、传输、会话的模型接线 | 19 |
| `qx-prompt-host` | 上下文、会话、插件、Web 的提示词接线 | 16 |
| `qx-tool-activity` | 工具活动输入、会话、Web、浏览器展示 | 12 |
| `qx-shell-console` | 浏览器命令控制页 | 7 |
| `qx-prompt-console` | 浏览器提示词控制台 | 2 |

2026-12-17 合并最新聊天提交（含 `persona.ts` 记忆入口措辞修正）后，对固定宿主 `5bd86346` 实跑 `node tools/host-anchors.mjs --host <pinned-checkout>`：**202 条替换操作全部应用成功（202 applied / 0 failed / 0 not attempted）**，分布在 8 个模块、32 个 `hostEditGroups` 分组，涉及 15 个宿主文件；按来源 classify 为 externalExportedEdits 100、internalDefinedEdits 91、dynamicGeneratedEdits 11。原始字符串去重后 194 条，按应用时唯一性统计 192 条；报告的 duplicateAnchors 4、orderDependencies 10、sharedOriginalPositions 4 是诊断项，不等同于失败。该次摘要存于本机审计证据（`audit/evidence/host-anchors-after-merge.json`，未随公开快照附带）。另有 `archiveConsole`、`contextConsole`、样式字符串等整段注入，未被计入操作数。无 `--host` 时请设置 `WHALELIFE_ROOT`，否则工具只能报告目标文件不可读，不应把那种“not attempted”当锚点缺失。

### 风险判断

- 每个数组虽单独计数，但同一宿主文件的改写会在 `qx-memory-authority.mjs` 的组合处相互依赖；改一个按钮/输入栏可能挪动另一个模块的 `from` 字符串。日用环境已经出现过“宿主加停止按钮导致附件记忆挂接失效”。
- 这 202 条操作并非都适合改成原生插件：有的属于宿主核心回合/落盘顺序（停止、回退、工具活动），需要宿主正式 Hook；纯观感按钮（CSS/静态文案）可以留在覆盖层。
- 本轮没有改 WhaleLife 宿主分支，没有提交匹配的宿主候选 SHA；只完成盘点工具与说明。任何后续宿主改动必须同时在独立宿主分支产出 SHA，并在 QX 里记录配套关系。

## 方案比较

| 方案 | 维护/升级 | 主要代价 | 本轮结论 |
| --- | --- | --- | --- |
| 保持现行源码覆盖 | 宿主每次改同文件都要重对锚点；失败是启动即抛错，不会静默带病运行 | 锚点多、维护集中 | 现状；不得再往同一文件堆无关功能 |
| 全部改用原生插件接口 | 宿主升级最省心 | 停止/回退/附件/上下文等核心链路缺少对应 Hook，遮不住 | 只适用于纯插件能力（本轮的收藏夹样例） |
| 自维护宿主分支加少量正式 Hook | 长期最优；Hook 稳定后 QX 覆盖减少 | 需维护宿主分支并提交匹配 SHA、可重复构建 | **推荐方向**；优先输入栏、气泡操作区、停止、附件、回退、工具状态、本轮详情 |
| 把稳定修改合入宿主分支 | 适合已长期稳定的按钮/展示 | 上游每次升级合并成本；不能塞入整个上游 | 对稳定纯前端修改逐项评估，禁止整仓复制 |

## 固定版本与插件部署

- `native-runtime/program-integrity.mjs` 的 `managedProgramFiles` 是唯一插件发货清单；`native-runtime/plugin-deploy.mjs` 按它从项目复制到宿主 `plugins/qx-life`，同时验证回退目录属于已知基线。新增裸名文件在 `native-life/`，带子目录的相对项目根。
- 因此新能力文件若不入清单，源码测试能过、真实部署会缺文件。本轮已把三个 capability 文件加入清单，并通过 `assets/tests/vault.test.mjs` 的部署路径回归。
- 插件升级失败时会保留无法验证的目录，不覆盖主人自改文件；数据放在数据根，不在插件程序目录。

## 本轮新增能力对宿主耦合的影响

收藏夹样例走原生 `ctx.tools.registerTransient` + `capabilities/` 模块；**不改任何宿主文件、不新增锚点**，只改 `native-life/index.ts` 挂载、`managedProgramFiles` 清单和独立能力文件。默认不开启环境变量时不注册，所以正常日用工具表不变。
