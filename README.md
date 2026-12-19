# QX-WhaleLife · 千星生活

[五阶段开发目标与验收条件](QX-WhaleLife/docs/ROADMAP.md)

基于 [WhaleLife](https://github.com/iinukami/whalelife) 的个人桌面助手，包含自主宿主、生活记忆与档案、私聊增强、QQ 接入和 Windows 桌面壳。本公开仓按 2026-12-18 的可交付工作树整理；原工作区、私人资料、账号凭据和原仓提交历史未随附。

[项目说明](QX-WhaleLife/README.md) · [项目地图](QX-WhaleLife/docs/PROJECT-MAP.md) · [编码规范](QX-WhaleLife/docs/CODING-STANDARDS.md) · [开发进度](QX-WhaleLife/docs/DEVELOPMENT-PROGRESS.md) · [贡献指南](CONTRIBUTING.md) · [开发指南](QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md) · [构建指南](QX-WhaleLife/docs/BUILDING.md) · [版本规范](QX-WhaleLife/docs/VERSIONING.md) · [变更记录](CHANGELOG.md) · [自主宿主维护](QX-WhaleLife/docs/HOST-MAINTENANCE.md) · [排障](QX-WhaleLife/TROUBLESHOOTING.md) · [归档索引](QX-WhaleLife/docs/archive/README.md)

## 当前状态

- **自主宿主零热替换**：`desktop-release.json` 配对宿主 `87bb70bd38fae55991f2c57177ac2293dbcc8f8d`（源码树 `639a864419dd2d4c8296125643b457a1951ef66c`）；原生入口直接调用宿主源码，不再在启动时改写文件。`node tools/host-anchors.mjs` 检查配对版本及旧改写标记。
- **新接手必读入口**：先读 [AGENTS.md](AGENTS.md) → [CODING-STANDARDS.md](QX-WhaleLife/docs/CODING-STANDARDS.md) → [ARCHITECTURE.md](QX-WhaleLife/ARCHITECTURE.md) → [DEVELOPMENT-PROGRESS.md](QX-WhaleLife/docs/DEVELOPMENT-PROGRESS.md)。
- **独立插件扩展**：新增独立功能应作为 WhaleLife 隔离插件放于 `<data>/host/plugins/<plugin-id>/`（`plugin.yaml` + `index.ts`），与主控解耦、删除目录即可彻底卸载；不要继续往 `native-life/index.ts` 里硬塞新业务模块。
- 宿主以可读的源码补丁交付。`host/prepare.mjs` 从公开基线重建，并核对源码树和配对提交。详细来源及许可见 [host/NOTICE.md](host/NOTICE.md)。
- 公开自动化验收只使用合成资料、临时目录与本机回环；不包含真实 QQ 账号、付费模型或正式日用数据切换。正式切换与回退步骤见 [QQ 正式切换](QX-WhaleLife/docs/QQ-DEPLOYMENT-SWITCH.md)。

## 独立检出与构建

在仓库根目录用 PowerShell。需要 Node.js 24、Git；Windows 桌面壳还兼容 .NET 10 SDK、WebView2 Runtime 与 PowerShell 7.4+。先把宿主检出到仓库同级目录：

```powershell
node .\host\prepare.mjs (Join-Path (Split-Path $PWD.Path -Parent) 'whalelife-qx')
npm --prefix ..\whalelife-qx ci
$env:WHALELIFE_ROOT = (Resolve-Path ..\whalelife-qx).Path
node .\QX-WhaleLife\tools\host-anchors.mjs --host $env:WHALELIFE_ROOT --json
```

需要本地改宿主或运行回归时，从配对提交建本地工作分支再提交；不要依赖不存在的远端分支名，也不要让 QX 指向另一份宿主。QX 的 TypeScript 检查与测试由宿主依赖和 Node 内置测试运行器提供：

```powershell
Set-Location QX-WhaleLife
$env:QX_BASE = (Resolve-Path .).Path
node tools/check-docs.mjs --root ..
npm test
```

Windows 桌面发布（输出不提交 Git；没有桌面运行环境的机器只能验证构建产物，不能声称完成图形实机验收）：

```powershell
Set-Location QX-WhaleLife
dotnet publish .\desktop\QX.WhaleLife.Desktop.csproj -c Release -r win-x64 --self-contained false -o .\desktop\publish
```

原生宿主独立启动、零热替换验证、受管插件和维护流程见 [自主宿主维护手册](QX-WhaleLife/docs/HOST-MAINTENANCE.md)；数据归属见 [宿主机接入](QX-WhaleLife/docs/HOST-INTEGRATION.md)。

## 参与和边界

从 `main` 新建分支后提交 PR，附问题、复现步骤、验证命令与结果；分支命名、Issue 表单与评审要求见 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [.github](.github/pull_request_template.md)。请只提交合成夹具，不提交本机配置、聊天、密钥、账号凭据或私人附件。文档按主题放在 [QX-WhaleLife/docs](QX-WhaleLife/docs/README.md)；现役／兼容模块边界与版本目录改名步骤见 [模块生命周期](QX-WhaleLife/docs/MODULE-LIFECYCLE.md) 与 [迁移计划](QX-WhaleLife/docs/VERSION-DIRECTORY-MIGRATION.md)；历史版本只在 [docs/archive](QX-WhaleLife/docs/archive/README.md) 溯源，不代表当前行为。

宿主沿用 [原作者声明](host/NOTICE.md)、[AGPL-3.0](host/LICENSE)、[附加条款](host/LICENSE-ADDITIONAL) 和 [第三方声明](host/THIRD_PARTY_NOTICES.md)。各组件保留其原有许可。
