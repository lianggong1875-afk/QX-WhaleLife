# 千星 × WhaleLife

[五阶段开发目标与验收条件](docs/ROADMAP.md)

千星是在本机运行的个人桌面助手。聊天、模型设置、人格与会话页面沿用 WhaleLife；千星自己的生活记忆、旧信与资料、日程、作品和 QQ 连接以插件与薄桥接接入。默认只使用本机资料和你明确配置的服务，未开启的付费服务不会被自动调用。

> **当前已是自主宿主零热替换架构（`0` 处源码热替换）。** 宿主维护在配套的 `91d4f7b3ea93b715a1c5a4e1dcff3eb0e3b8d87e`；`native-runtime/start.mjs` 直接启动宿主 `core/index.ts:boot`，不再安装 `registerHooks`、不再于启动时替换宿主源码。`desktop-release.json` 是唯一配对来源。

## 当前能力

- **原生聊天与设置**：WhaleLife 负责模型、密钥、人格与会话落盘。选中千星时，侧栏「记忆管理」进入千星自己的统一事实账本；原生旧会话、原生事实与日记保留原样，不自动混入千星记忆。
- **记忆与连续**：原始消息、候选、当前事实、旧版本和索引分开；事实经统一仲裁写入并支持纠正、撤回。聊天参考、日记与审核回执区分“已准备”和“已发给模型”。
- **人格自主权**：在受信的千星桌面私人会话中，默认「完全权限」允许按需查询生活资料并管理自己的念头与计划；可在「千星生活」切回「工作区」范围。明确拒绝、暂停、撤回与会话隔离始终有效，详见 [人格自主权与生活权限](docs/PERSONA-AUTONOMY.md)。
- **桌面与回复体验**：支持已发消息回退后重发、TXT／Markdown／CSV／JSON 附件、逐轮请求与实报模型查看、会话上下文和后台记录。附件只在发送时随当前消息保存，不转成长期记忆。
- **生活与资产**：小屋、菜圃、念头、约定、日记、旧信、相册、画作与作息沿用现有本机存储；继承旧世界前先预览并确认，原档不改，撤回和备份保留原规则。
- **QQ**：使用独立、带令牌的本机 OneBot v11 环回连接，默认只听；主人私聊才可按授权回复，群聊与其他来源默认隔离。正式切换步骤见 [QQ 正式切换与回退](docs/QQ-DEPLOYMENT-SWITCH.md)，该手册是维护窗口步骤，公开快照没有执行真实切换。
- **Windows 桌面**：`desktop/` 是 WebView2 原生壳，启动独立原生宿主并直接打开 WhaleLife `/#chat`；没有自制聊天页面。构建与发布见 [desktop/README.md](desktop/README.md)。

## 文档导航

**最新核心入口**

- [项目地图](docs/PROJECT-MAP.md)：先查目录职责、运行时主链和该改宿主还是 QX。
- [开发指南](docs/DEVELOPMENT-GUIDE.md) · [构建指南](docs/BUILDING.md)：环境、改动流程、独立验证与常见构建问题。
- [参与贡献](../CONTRIBUTING.md) · [版本与发布规范](docs/VERSIONING.md) · [变更记录](../CHANGELOG.md)。
- [自主宿主维护手册](docs/HOST-MAINTENANCE.md)：怎样修改配对宿主、验证启动链、判断回归与回退。
- [开发原则](docs/DEVELOPMENT-PRINCIPLES.md)：自主宿主的边界、每批改动节奏、质量红线与验收范围。
- [人格自主权与生活权限](docs/PERSONA-AUTONOMY.md)：两种生活权限、按需工具、拒绝／暂停边界和继承预检。
- [QQ 正式切换与回退](docs/QQ-DEPLOYMENT-SWITCH.md)：冻结旧回复者、最后一次增量同步、启用新家和回退步骤。
- [历史文档归档索引](docs/archive/README.md)：按架构演进、验收记录、历史交接、专项评审分类；归档不是现状。
- [模块生命周期](docs/MODULE-LIFECYCLE.md) · [版本目录迁移计划](docs/VERSION-DIRECTORY-MIGRATION.md)：区分现役、历史兼容与待退休，规划消除 `memory-v05` 等旧命名。

**架构与接入**

- [当前架构](ARCHITECTURE.md)：一轮私聊的实际调用路径、责任分区和后台核对方式。
- [宿主机接入现状](docs/HOST-INTEGRATION.md)：宿主 pin、零热替换边界、桥接与受管插件部署。
- [接口与数据归属](docs/DATA-OWNERSHIP.md)：每类数据的物理归属、写入方、读取与撤回规则。
- [扩展指南](docs/EXTENSION-GUIDE.md)：新增能力的挂载点、临时工具契约与受管文件清单。
- [诊断说明](docs/DIAGNOSTICS.md)：请求、回合、召回与后台回执的口径和局限。
- [目标架构与验收契约](ARCHITECTURE-TARGET.md)：长期目标，不是当前实现清单。
- [接口清单](INTERFACES.md)：以 0.13.1 为起点的接口与数据归属索引；其中行号和旧测量是历史基线，当前以源码与本页入口为准。

**维护与排障**

- [长期维护约定](MAINTENANCE.md)：日常取舍、减少重复规则与判断修好的标准。
- [从一条回复开始排查](TROUBLESHOOTING.md)：按现象定位本轮详情、记忆、模型与后台记录。
- [安装器说明](installer/README.md)、[Windows 桌面](desktop/README.md)、[原生运行时](native-runtime/README.md)。
- [QQ 验收记录](QQ-TRIAL.md)：独立 OneBot 适配的用户路径、潮汐与合成验收方法。

## 独立构建与验证

公开仓提供 `QX-WhaleLife/` 和宿主源码补丁。独立构建只依赖公开上游，不需要私仓或安装目录。在仓库根目录用 PowerShell：

```powershell
node .\host\prepare.mjs (Join-Path (Split-Path $PWD.Path -Parent) 'whalelife-qx')
npm --prefix ..\whalelife-qx ci
$env:WHALELIFE_ROOT = (Resolve-Path ..\whalelife-qx).Path
Set-Location QX-WhaleLife
node tools/host-anchors.mjs --host $env:WHALELIFE_ROOT --json
```

`host-anchors` 应报告 `pinMatchesHost: true`、`ok: true`、`legacyOverlayModules: []`、`startupRewriteTokens: []`。普通模块回归用 `npm test`；文档链接检查用 `node tools/check-docs.mjs --root ..`。仅用临时目录、合成资料与本机回环；不要在日常数据根上验收。

运行 QX 全量回归时同时设置 `WHALELIFE_ROOT`（宿主检出）和 `QX_BASE`（当前 `QX-WhaleLife` 目录）；缺少它们时，依赖固定宿主或旧基线的集成项会被显式跳过，不能算通过。

独立启动原生宿主（`<HOST_DIR>`、`--data` 都须为绝对路径，数据目录须为空或由该程序创建并标记）：

```powershell
node .\native-runtime\start.mjs --upstream $env:WHALELIFE_ROOT --data C:\path\to\qx-native-data
```

Windows 桌面壳另需 .NET 10 SDK、WebView2 Runtime 和 Node.js 24：

```powershell
dotnet publish .\desktop\QX.WhaleLife.Desktop.csproj -c Release -r win-x64 --self-contained false -o .\desktop\publish
```

## 公开仓与许可

本公开仓按 2026-12-18 的工作树整理；原工作区、个人资料与私有提交历史不在仓内。请从 `main` 新建分支提交 PR，附复现步骤与验证结果；不要提交本机配置、聊天、账号凭据或私人附件。

宿主来源与修改声明见 [host/NOTICE.md](../host/NOTICE.md)、[AGPL-3.0 许可](../host/LICENSE)、[附加条款](../host/LICENSE-ADDITIONAL) 与 [第三方声明](../host/THIRD_PARTY_NOTICES.md)。各组件保留其原有许可。
