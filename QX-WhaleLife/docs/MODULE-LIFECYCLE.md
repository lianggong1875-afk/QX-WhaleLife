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
| `memory/core/` | `store.mjs` 分域审核记忆库；`select.mjs` 授权过滤与选择（原 `memory-v05/`） | **现役基础层**。`memory/lifecycle`、`memory/hybrid`、`memory/auto-recall.mjs`、`gateway.mjs`、`continuity/native-bridge.mjs`、`native-life` 均依赖。 |
| `memory/lifecycle/` | `lifecycle.mjs` 生命周期/取代替换；`store.mjs` 账本（原 `memory-v06/`） | 被 `memory/hybrid` 与 `native-life` 使用。 |
| `memory/hybrid/` | `providers.mjs`、`index.mjs`、`hybrid.mjs` 语义与混合召回（原 `memory-v07/`） | 被 `memory/cloud.mjs`、`native-life/semantic-native-v07.ts` 等使用。 |
| `memory/auto-recall.mjs` | 原生私人自动召回门控（原 `memory-v08/auto-recall.mjs`） | 被 `native-life/private-native.ts` 与 `continuity/native-bridge.mjs` 使用。 |
| `memory/`、`migration/` 的受管文件 | 云端记忆辅助（含 `cloud-format.mjs`）；旧资料导入、信件解析（`letter-access.mjs`）与记录整理 | `migration/` 同时是当前导入器，不与归档目录混淆。 |
| `runtime-tools/` | `index.mjs` 及本地百科等插件工具 | 仍由 `native-life/index.ts` 打开；不是仓库开发 `tools/`。 |
| `planner/` | 本地日程/草案与闹钟调度、预算 | 被 `native-life/native-v07.ts` 使用；输出是建议，不自行执行现实动作。 |
| `room/` | World Room 适配页面、`room.bundle.js`、样式与来源许可 | 页面资源随插件交付；改生成物时按其 `rebuild.mjs` 和完整性校验处理。 |
| `services/tasks/` 的受管三文件 | `bili.mjs`、`runner-http.mjs`、`task-exchange.mjs`：受限 B 站匿名读取与任务交换/传输（原 `services-v07/`） | 其余 `runner-cli.mjs`、`fake-runner.mjs` 与测试/旧 DSH 适配用于验证，不是同一发货层。 |
| `services/novel/` | `novel-protocol.mjs`、`novel-library.mjs` 随插件；`novel-art.mjs`、`novel-operator.mjs`、`gallery-export.mjs`、PowerShell 操作器供独立 NovelAI 出图/图库流程（原 `services-v08/`） | 桌面壳直接调用 `Invoke-NovelArt.ps1`；凭据只走独立 DPAPI 操作器，不进模型/插件/群聊。 |
| `home/`、`registry/`、`move/` 的受管子集 | 想做的事账本（原 `home-v10/`）、受限数据包注册 SDK（原 `registry-v10/`）、隔离搬家账目/门控（原 `move-v10/`） | CLI/测试/fixture 不全发货；SQLite 文件名与 URL 保持历史兼容。 |
| `native-life/native-v07.ts`、`semantic-native-v07.ts`、`novel-native-v08.ts`、`move-native-v10.ts`、`registry-v10.ts` | 各能力的插件挂载文件 | 与业务目录一起迁移命名，不能只改目录不改这些入口。 |

## 现役：开发、诊断与发布工具

| 路径 | 用途 | 是否随日常插件发货 |
| --- | --- | --- |
| `tools/arch-audit.mjs`、`tools/check-docs.mjs`、`tools/host-anchors.mjs`、`tools/language-audit/`、`tools/context-audit/`、`benchmarks/memory/` | 架构盘点、文档链接、零热替换/pin 检查、语言/上下文审计、记忆基准与回放 | 否，仓库开发/审计工具。 |
| `migration-v07/`、`migration-v10/`、`move/` CLI | 只读预演、Windows 导出盘点、隔离搬家 | 仅受管运行时子集随插件；CLI 为操作工具。 |
| `installer/` 与根 `Open-QX-Desktop.ps1`、`Start-QX-Trial.ps1`、`Update-QX.ps1` | 当前 Windows 安装、启停、验收辅助与显式更新入口 | 否；默认路径与验证边界见其 README，不在本轮文档改动中重写安装器。 |
| `verify-v10/` … `verify-v13/` | 各轮真实宿主、浏览器、长期记忆、渠道、隔离升级等验收驱动/证据 | 否。被当前 `package.json`、脚本或文档使用的继续维护；未接入的旧套件冻结。 |
| `tests/` 与共置 `*.test.mjs` | 单元、回环、部署、契约回归 | 否。测试清单由 `package.json` 与各套件入口决定。 |

## 历史兼容／冻结

| 材料 | 保留原因 | 处置 |
| --- | --- | --- |
| `install-v05/`、`install-v06/`（已移出当前工作树） | 旧安装器、迁移与验收记录 | 仅从 Git 历史追溯，不纳入当前发布。 |
| `native-runtime/qx-life-v*-files.json` | 识别历史上部署过的受管文件指纹，支撑升级冲突检测与回退 | 视为历史基线，不跟随源码重命名批量改写；只新增当前版本的基线。 |
| `memory-v05/README.md` 等版本目录说明与历史来源许可 | 解释来源、兼容契约与第三方许可证 | 随代码移动时保留；许可和署名不可删。 |
| Git 标签与固定提交 | 历史审计与旧版本验收溯源 | 变更摘要只留 [CHANGELOG](../../CHANGELOG.md)，不把历史材料再复制进现行树。 |
| `services/verify-dsh*.mjs`、`services/dsh-adapter/` | 旧 DSH 验证适配、受控实验或历史对照 | 未接当前主链时仅为验证/兼容材料；不作为新产品依赖，待确认无入口后可归档。 |

旧版架构审计的生成快照保留在固定 Git 提交中：[基线 JSON](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/0e6a16fdfb24ea40b9e4b13c8a21067a9041233c/QX-WhaleLife/audit/architecture-baseline.json) · [改造后 JSON](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/0e6a16fdfb24ea40b9e4b13c8a21067a9041233c/QX-WhaleLife/audit/architecture-after.json)。当前审计按需生成，不再提交这两个历史生成物。

`installer/restore-reviewed-notes.mjs` 会从操作者给出的旧项目检出读取 `memory-v05/store.mjs` 旧布局；这属于升级兼容知识。迁移当前目录时不能假定旧安装目录已改名，应在迁移计划中显式保留旧版本读取路径或提示操作者使用对应旧版工具。

## 待退休候选（当前不删除）

1. 已退役的启动覆盖模块：`qx-memory-authority.mjs`、`qx-tool-activity.mjs`、`qx-shell-console.mjs`、`qx-prompt-console.mjs`、`qx-archive-console.mjs`。它们已不在当前交付中，由宿主源码与 QX 窄桥取代；[host-anchors.mjs](../tools/host-anchors.mjs) 持续检查其不得回潮。
2. 版本目录内没有进入 `managedProgramFiles`、也没有被当前测试/脚本/文档引用的旧驱动、重复夹具与实验分支：先列引用证据，再单独删除；不得与目录重命名混在一批。
3. 旧 `verify-v*` 套件：只有在其验证职责被当前套件覆盖、历史证据不再被引用时才退休；在此之前冻结保留。

**结论**：`room/`、`planner/`、`runtime-tools/` 已稳定命名；`memory-v05` 至 `memory-v08` 及多数 `services-v*` 受管文件仍在运行，只迁路径，不删功能。步骤见 [版本目录迁移计划](VERSION-DIRECTORY-MIGRATION.md)。
