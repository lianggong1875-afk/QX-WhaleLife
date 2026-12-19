# 变更记录

本文件记录公开快照中的用户可见变化、架构变化与验证口径。版本号以根 [desktop-release.json](QX-WhaleLife/desktop-release.json) 与 [package.json](QX-WhaleLife/package.json) 为准；宿主提交是独立配对字段，不等同于 QX 包版本。历史详细验收保留在 [docs/archive/README.md](QX-WhaleLife/docs/archive/README.md)，不把旧数字当现状。

## [Unreleased]

### Added

- 新增公开仓协作与治理文档：贡献指南、项目地图、开发指南、构建指南、版本与发布规范、模块生命周期清单及版本目录迁移计划；GitHub Issue 表单与 PR 模板列出复现、验证和隐私要求。

### Changed

- 活跃文档统一以自主宿主为零热替换基线：唯一配对来自 `desktop-release.json`，不再沿用旧 `5bd86346` pin、启动覆盖层或“202 个接口”的表述。

### Fixed

- 已启用云端语义时，桌面和授权的主人 QQ 私聊的主动记忆查询可用既有向量与重排，不只做本机字面匹配。
- 同一会话在后台刷新历史时保留正在编辑的聊天输入框，避免正在打字时失去焦点，导致回车没发送。
- 私人信匣可以直接读取指定信件的最后一页；查到不存在的页码时明确显示信件仍在；信匣盘点读失败不再显示为 0 封。
- 旧 QQ 离线导入写入失败时先关闭临时数据库并回滚，再清理暂存档案，保留可重试的原资料。
- 修复归档和重构后 Markdown 相对链接；新增只读链接检查工具 `QX-WhaleLife/tools/check-docs.mjs`。
- 修复 `tools/host-anchors.mjs` 在含中文或空格的仓库路径下无法定位项目根的问题。
- 公开文档中的个人盘符示例统一改为 `C:\path\to\...` 等占位路径；NovelAI 令牌导入与插件源导出改由参数显式指定来源，测试移除个人 PowerShell 路径；不保留真实聊天、记忆、账号或凭据。

## [0.13.10] - 2026-12-18

### Added

- 自主宿主接入：`native-runtime/start.mjs` 直接调用宿主 `core/index.ts:boot`，通用聊天/停止/恢复/界面能力进入受管宿主源码；公开仓以 当时的宿主增量包（留在历史提交） 提供从上游 `1e68207` 到 `195f42155ef2e7e4c78bc6ce72dc5a9c904e7710` 的增量。
- 受管插件部署清单、完整性指纹、失败回退以及 `tools/host-anchors.mjs` 盘点工具；盘点结果为 `0` 处源码热替换。
- 简体中文活跃文档导航与四类历史归档索引；活跃文档只保留当前架构、维护、人格、数据和渠道边界说明。

### Changed

- 宿主自动更新退出日用维护路径，升级改为人工对比、移植、验证后更新 `desktop-release.json` 的 `whaleLifeCommit`。
- 历史版本与一次性交接材料移入 `QX-WhaleLife/docs/archive/`，仅作溯源。

### Verified

- 本次公开快照复核使用独立宿主检出、临时目录、合成资料和本机回环。实际通过、失败与跳过数量、环境限制和未验证项统一记录在 [QX-WhaleLife/STATUS.md](QX-WhaleLife/STATUS.md)；不将宿主全量测试表述为全绿，不把桌面编译成功等同于图形交互验收。

### Data formats

- 原生数据根标记：`QX_WHALELIFE_NATIVE_HOST_V1`。
- 试验数据根标记：`QX_WHALELIFE_TRIAL_V2`。
- 数据格式与包版本分开演进；修改格式必须提供迁移、回退和旧资料保护证据。
