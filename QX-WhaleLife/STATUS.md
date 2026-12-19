# 开发状态 · 2026-12-19

[五阶段开发目标与验收条件](docs/ROADMAP.md)

**当前公开快照**：自主宿主零热替换架构（`0` 处源码热替换）。[desktop-release.json](desktop-release.json) 配对宿主 `11691643c4245ccbd449306a20c36e118c5aed28`，公开仓通过 [host/whalelife.patch](../host/whalelife.patch) 重建该提交。当前单一公开主干为 `main`，历史开发与研究分支已清理。

## 主干进展与当前实证摘要

当前主干已包含：P0 长聊阻断修复（300/300 七日合成宿主长测通过）、宿主草稿迟到确认隔离（`11691643`，Edge 6 项矩阵通过）、World `life6_origin` 伴生来源绑定（主表 `life6_activity` 保持 9 列兼容旧版回退）、`changeById` 幂等取消与严格来源校验（移除同时间误取消兜底）、桌面/QQ 双渠道可溯源预约工具、生产代码零反向依赖 `verify-*`、全仓 `≥ 240` 行生产巨型函数清零（含 `starmap.js` 解除外层 IIFE），以及 `install-v05/v06`、`verify-v05/v08` 历史目录清理。详细进展与已知待修项见 [DEVELOPMENT-PROGRESS.md](docs/DEVELOPMENT-PROGRESS.md)，编码规范见 [CODING-STANDARDS.md](docs/CODING-STANDARDS.md)。

## 交接快照已完成

- **文档导航与去重**：重写根 [README.md](../README.md)、[项目 README](README.md)、[HOST-INTEGRATION.md](docs/HOST-INTEGRATION.md)、[HOST-MAINTENANCE.md](docs/HOST-MAINTENANCE.md)、[ARCHITECTURE.md](ARCHITECTURE.md) 与本文；新增 [docs/README.md](docs/README.md) 活跃文档索引。过期的私有分支、旧宿主 pin、已删除的覆盖模块和“202 个操作/接口”的读取方式改为当前事实或明确标作历史。
- **公开仓治理**：新增根 [贡献指南](../CONTRIBUTING.md)、[变更记录](../CHANGELOG.md)、GitHub 协作模板，以及 [项目地图](docs/PROJECT-MAP.md)、[开发指南](docs/DEVELOPMENT-GUIDE.md)、[构建说明](docs/BUILDING.md)、[版本规则](docs/VERSIONING.md)、[模块生命周期](docs/MODULE-LIFECYCLE.md) 与 [版本目录迁移方案](docs/VERSION-DIRECTORY-MIGRATION.md)。现役受管模块、历史安装器和待退休目录分开记录，迁移方案只做规划，未改运行布局。
- **归档**：26 份旧版本、旧验收、旧交接与专项评审文档保留在 [docs/archive/README.md](docs/archive/README.md) 索引下；归档只用于溯源，不代表当前行为。归档中失效的相对链接和外部读者示例路径已修正。
- **文档检查工具**：[tools/check-docs.mjs](tools/check-docs.mjs) 检查全仓 Markdown 的相对链接、图片和引用定义；`--json` 可给出结构化结果。
- **公开示例脱敏**：活跃文档、辅助说明和归档里的个人盘符路径改为 `C:\path\to\...` 等占位路径；旧 NovelAI 令牌导入必须显式传 `-Source`，插件源导出必须显式传 `-ToolsRoot` / `-InstalledRoot`，独立测试不再内置个人 PowerShell 路径。模型、人格、聊天、账号文件不在公开仓内。旧安装器仍保留产品默认根 `D:\0QX-WhaleLife-Trial` 作为安装兼容值，不含个人用户名或真实资料。
- **宿主盘点工具修复**：[tools/host-anchors.mjs](tools/host-anchors.mjs) 改用 `fileURLToPath` 计算项目根，修复中文或含空格路径下的 `ENOENT`；失败退出条件保持不变。

## 独立复核 · 2026-12-18

本次以公开候选为准。宿主审计已改为检查配对提交和指定文件，缺失、错配或残留改写标记时，文本与 JSON 模式均返回失败。已测试正常、错误提交、宿主不存在、旧模块恢复及启动辅助脚本重新引入改写。静态扫描不能证明任意动态执行路径都没有变换。

独立复跑了 39 项专项测试和以下三条本地回环流程。合成供应商按脚本发起工具调用，可以验证能否取回原件，不能评价真实模型选择工具的意愿。请在产品目录中运行，先按构建指南配置 WHALELIFE_ROOT。

~~~powershell
node verify-v13/real-host-memory-flow.mjs $env:WHALELIFE_ROOT
node verify-v13/real-host-letter-flow.mjs $env:WHALELIFE_ROOT
node verify-v13/real-host-failed-retry.mjs $env:WHALELIFE_ROOT
~~~

## 修订前的交付记录 · 2026-12-18


| 检查 | 结果 |
| --- | --- |
| `node tools/host-anchors.mjs --host <配对宿主检出>` | 退出码 `0`；`pinMatchesHost: true`，`ok: true`，`legacyOverlayModules: []`，`startupRewriteTokens: []`。 |
| `node tools/check-docs.mjs` | 退出码 `0`；357 条相对 Markdown 链接，110 个文件，断裂 `0`。 |
| 宿主 `npm run check` 与 `node --check core/ui/app.js` | 退出码均为 `0`。 |
| 宿主 `npm test`（Node 24.19，独立检出 `195f421`） | `1364` 项：`1361` 通过、`3` 失败、`0` 跳过。失败原因仍待同条件基线对照：`console-access-runtime.test.ts:74` 的 LAN listener 用例、`host-update-recovery.test.ts:130` 的失败日志写入用例、`web-error-entered.test.ts:66` 的已提交错误帧用例。本轮未改宿主业务代码，**不把宿主全量标为通过**。 |
| QX `npm test`（同时设置 `WHALELIFE_ROOT` 与 `QX_BASE`） | 退出码 `0`；`641` 项：`619` 通过、`0` 失败、`22` 跳过。跳过的均为测试自身声明依赖旧版本基线或额外夹具的项目，不计作通过。 |
| `node --test --test-concurrency=1 services-v08/novel-art.test.mjs` | 默认降级依赖时 `21` 项全通过；显式启用 Windows 操作器用例后 `24` 项全通过（含 DPAPI、显式来源、原生代理和引用授权）。 |
| `install-v06/Test-QX-PluginSources.ps1` | 使用 PowerShell 7 对合成夹具运行，输出 `ok: true`、`actualUserFilesRead: false`、`manifestHashes: 3`，退出码 `0`。 |
| `node --test verify-v13/independent.test.mjs` | 退出码 `0`；`11` 项全部通过，覆盖显式 PowerShell 查找与无内置个人路径。 |
| Windows 桌面 `dotnet publish -c Release -r win-x64 --self-contained false` | 退出码 `0`，生成 `QX.WhaleLife.Desktop.exe`（162,816 字节）及依赖；本轮未启动 WPF/WebView2 做交互验收。 |

## 当前入口

- [自主宿主维护](docs/HOST-MAINTENANCE.md)：独立检出、零热替换验证、修改配对宿主与回退。
- [开发原则](docs/DEVELOPMENT-PRINCIPLES.md)、[人格自主权](docs/PERSONA-AUTONOMY.md)、[QQ 正式切换与回退](docs/QQ-DEPLOYMENT-SWITCH.md)。
- [实际架构](ARCHITECTURE.md)、[数据归属](docs/DATA-OWNERSHIP.md)、[排查手册](TROUBLESHOOTING.md)、[长期维护约定](MAINTENANCE.md)。

## 未验证与边界

- 公开仓离线单测、七日合成宿主长测与 Edge 浏览器矩阵均在隔离合成资料与本机回环下运行；真实 QQ 群聊、真实付费模型自然度与日用桌面正式切换均独立记录、不混入公开仓离线通过结论。
- Windows 安装器（[installer/README.md](installer/README.md) 与 `installer/{Common,Install-QX,Recovery,ProfileBackup}.ps1`）已升级为 `main` 渠道并支持 `-ExpectedPin` 跨宿主识别及跨 pin 备份恢复；独立检出与离线验收仍无需运行安装器。
