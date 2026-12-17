# 版本目录迁移计划

目标：把现役运行模块从 `memory-v05`、`memory-v08`、`services-v07`、`home-v10` 这类历史版本命名，逐步迁到按职责命名的稳定路径；同时保留记忆召回、生命周期、语义检索、自动召回、工具、规划、房间、传输、NovelAI、注册表、搬家等实际功能及所有旧资料兼容性。

本页是计划，不在本次文档整理中移动运行代码。执行时每个切片单独提交、单独回退，不改变业务行为，不新增通用框架或长期兼容层。

## 约束

- **数据标识不改**：`memory-v05` 等目录名不是数据格式。SQLite 文件名/application ID、作用域键、`providerId`（例如 `qx-memory-v05`）、受管插件数据根、迁移账本版本、World Room 资产标识保持原值；只有格式契约明确升级时才另行迁移。
- **一个事实写入方不变**：`memory-v05` 仍是基础存储/过滤，`v06` 管生命周期，`v07` 管语义，`v08` 管门控；不得借改名合并账本或增加第二套记忆。
- **不改历史证据**：`verify-v05` … `verify-v13`、`docs/archive/`、`native-runtime/qx-life-v*-files.json` 是历史发布/验收命名，不随现役代码重命名。旧基线文件继续按旧路径识别旧部署。
- **发货清单唯一来源**：任何受管文件移动都在同一提交更新 `native-runtime/program-integrity.mjs` 的 `managedProgramFiles`；只改源码不改清单不算完成。
- **不搬运私人历史**：只在公开产品仓做可审计提交，不引入私人仓提交历史、真实数据或未公开运行路径。

## 目标布局

“目标”是稳定职责名，不新增 `v2` 或适配层。现有 `memory/` 下的 `cloud.mjs` 保留；新子目录承载基础层。

| 现路径（受管/现役部分） | 目标路径 | 主要调用者/连带更新 |
| --- | --- | --- |
| `memory-v05/select.mjs`、`store.mjs` | `memory/core/select.mjs`、`store.mjs` | `memory-v06`、`v07`、`v08` 内部 import，`native-life/index.ts`、`gateway.mjs`、`continuity/native-bridge.mjs`、`memory/cloud.mjs` 相关路径、基准与测试。 |
| `memory-v06/lifecycle.mjs`、`store.mjs` | `memory/lifecycle/lifecycle.mjs`、`store.mjs` | `memory-v07/hybrid.mjs`、`native-life/index.ts`、迁移/诊断验证。 |
| `memory-v07/hybrid.mjs`、`index.mjs`、`providers.mjs` | `memory/hybrid/hybrid.mjs`、`index.mjs`、`providers.mjs` | `memory/cloud.mjs`、`native-life/semantic-native-v07.ts`、`private-native.ts` 间接依赖、`continuity/native-bridge.mjs`、基准。 |
| `memory-v08/auto-recall.mjs` | `memory/auto-recall.mjs` | `native-life/private-native.ts`、`continuity/native-bridge.mjs`。 |
| 已完成：`tools-v06/` | `runtime-tools/` | 现役调用与插件清单同步，仓库开发工具仍在 `tools/`。 |
| 已完成：`planner-v07/` | `planner/` | 插件发货清单、测试及现役引用同步调整；数据库与旧指纹保留。 |
| `room-v07/room.html`、`room.css`、`room.bundle.js`、来源许可/完整性清单 | `room/…` | `native-life/native-v07.ts` 页面 URL/读取、`rebuild.mjs`、`bundle-integrity.json`、浏览器验收 URL。 |
| `services-v07/bili.mjs`、`runner-http.mjs`、`task-exchange.mjs` | `services/bili.mjs`、`services/tasks/runner-http.mjs`、`task-exchange.mjs` | `life/public-lookup.mjs`、`native-life/native-v07.ts`、`services/verify-dsh*.mjs`、相关测试/CLI 引用。其余测试适配器同批归位或按生命周期冻结。 |
| `services-v08/novel-protocol.mjs`、`novel-library.mjs` 及独立操作器/图库导出/PowerShell/凭据脚本 | `services/novel/…`（公共协议与库）及 `services/novel/operator/…`（独立操作器） | `native-life/novel-native-v08.ts` 的固定路径、`desktop/NovelOperator.cs` 的脚本路径、`continuity/native-bridge.mjs`、`services-v08/novel-art.test.mjs`、`verify-v13/art-readback-edge.mjs`、`novel-operator-desktop.mjs` 与 `NOVELAI.md`。 |
| `home-v10/{mount,ledger,native-api}.mjs` 与页面资源 | `home/…` | `native-life/index.ts`、`native-life/home-v10` 入口名、URL `/plugins/qx-life/home-v10/home.html`、浏览器夹具和文档。目标目录稳定后 URL 可同步改为 `/home/`，但旧数据文件位置不变。 |
| `registry-v10/sdk.mjs`、`store.mjs`、`package.mjs`；`registry-v10.ts`、`registry-ui.js` | `registry/…`；`registry-native.ts`、`registry-ui.js` | `native-life/index.ts`、`registry-ui`/页面资源、示例包校验与测试。 |
| `move-v10/reference.mjs`、`trial-gate.mjs`、`ledger.mjs`、`format.mjs`；`move-native-v10.ts` | `move/…`；`move-native.ts` | `native-life/index.ts`、`move-v10/trial-transport.mjs` 等迁移驱动、账本测试；账本文件路径/格式不改。 |
| `language-v08/`（离线审计）、`memory-bench-v10/`（基准）、`context-audit-v10/`（审计） | `tools/language-audit/`、`benchmarks/memory/`、`tools/context-audit/` | 只影响开发者命令与文档；可最后做，不与运行链耦合。 |

`install-v05…09`、`verify-v05…13`、历史文件基线不在移动范围。`move-v10`/`migration-v10` 中不随插件发货的 CLI 与夹具留在原工具目录待最后评估，避免与运行链迁移混批。

## 执行顺序

### 阶段 0：冻结与可回退基线

1. 记录当前 `desktop-release.json`、`package.json`、`managedProgramFiles`、所有 `qx-life-v*-files.json` 的 SHA；列出目标模块的公开导出符号与实际 import 图（`git grep`）。
2. 在配对宿主上跑当前 QX 全量、部署/回退、记忆连续性、语义召回、原生私人对话、规划/房间与 NovelAI 合成测试；记录通过、已知失败、环境跳过。没有基线就不做批量改名。
3. 确认上一发布/回退基线的受管文件部署方式：旧版本目录中的文件如何被识别、备份、删除或保留。若部署器不能安全处理旧路径的“已知未修改文件”，先单独补部署清理与回滚测试，不靠手工 `rm` 或覆盖未知文件。

### 阶段 1：运行时目录（一主题一切片）

建议从叶子与边界清晰的能力开始，降低同时触及多个核心账本的风险；记忆链从底层到上层，每步都全量改调用者：

1. `room-v07` → `room`：页面资源、生成清单、插件挂载 URL、浏览器夹具。
2. 工具和计划已分别迁至 `runtime-tools/` 和 `planner/`。
3. `services-v07` → `services` 稳定子路径；`services-v08` → `services/novel`（先随受管协议/库，再移独立操作器与桌面脚本路径和测试）。
4. 记忆链按依赖顺序：`memory-v05` → `memory/core`；`memory-v06` → `memory/lifecycle`；`memory-v07` → `memory/hybrid`；`memory-v08` → `memory/auto-recall.mjs`。**一次只移一个目录**，同提交更新所有 import、清单、测试和过期注释；不改 SQL、作用域、选择算法、召回门控或数据标识。
5. `home-v10` → `home`、`registry-v10` → `registry`、`move-v10` → `move`（含各自 `*-native` 入口与 URL）。它们各有独立账本与页面，逐项验收，不与记忆链混提交。
6. 最后处理离线工具命名 `language-v08`、`memory-bench-v10`、`context-audit-v10`；它们不影响运行插件，可独立做。

每个切片使用 `git mv` 保留历史，随后只在同一提交做机械路径/import 更新；不夹带业务修复。若发现必须改变行为才能移动，停掉该切片，另开 bug/重构提交并记录原因。不需要在旧路径长期保留 re-export 适配层：公开仓受管插件由同一发布原子升级，所有内部调用者应一次更新；若确有外部公开 API 承诺，先在迁移文档登记并设退出条件，不能悄悄永久保留。

### 阶段 2：部署兼容、升级与回退

- **新装**：全新数据根从当前清单暂存部署，确认实际加载的是新路径文件，无旧目录残留。
- **受管旧版升级**：从上一发布版（旧路径）程序目录升级到新布局。旧文件若与历史基线指纹一致，可由部署器纳入备份后清理；若用户自改或未知，则保留并阻断覆盖，提示人工确认。个人数据目录永不参与清理。
- **回退**：新布局失败时恢复旧程序备份与旧 `desktop-release.json` pin；确认旧代码能读同一数据根且未重复写入。对旧版程序的数据格式兼容是硬验收。
- **审计**：更新 `program-integrity.mjs` 后，保留旧 `qx-life-v*-files.json` 原样；只在发布时生成当前版本新基线。`host-anchors` 仍应报告 `0` 处热替换。

## 每切片验收清单

- [ ] `git grep` 当前源码、清单、桌面脚本、测试、活跃文档不再引用旧路径；历史基线 JSON、archive 与说明迁移历史的文档可保留旧名，需在评审中逐项确认。
- [ ] `node --check` 涉及的 `.mjs`；TypeScript/宿主 `npm run check` 无新增错误。
- [ ] 相关模块测试通过：该目录测试、直接调用者、部署/回退；记忆链额外跑连续性、原生私人对话、语义/自动召回与隔离升级测试。
- [ ] `node tools/host-anchors.mjs`、`node tools/check-docs.mjs` 通过。
- [ ] 受管文件实际暂存/启动加载正确；旧目录升级与回退演练通过，无重复事实、无丢数据、无越权召回。
- [ ] 没有新增通用兼容层、第二写入方、环境变量开关或永久旧路径别名；没有删减原有断言。
- [ ] 相关 README、[PROJECT-MAP.md](PROJECT-MAP.md)、[MODULE-LIFECYCLE.md](MODULE-LIFECYCLE.md)、引导新路径的文档已更新；CHANGELOG 只写用户/部署可见影响。

## 完成标准

当前运行源码、部署清单、插件挂载、桌面调用与活跃文档不再以版本号目录定位现役模块；`memory-v05…v08` 等功能仍原样可用，数据和权限边界不变。旧名只应出现在历史基线、归档、迁移/回退工具对旧安装的读取逻辑与说明历史的文档中，并且每一处都有明确退出条件。
