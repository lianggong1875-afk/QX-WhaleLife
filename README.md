# QX-WhaleLife · 千星生活

**从这里了解项目**　[开发路线图与验收目标](QX-WhaleLife/docs/ROADMAP.md) · [模块责任](QX-WhaleLife/docs/RESPONSIBILITY-MAP.md) · [维护约定](QX-WhaleLife/MAINTENANCE.md)

基于 [WhaleLife](https://github.com/iinukami/whalelife) 的个人桌面助手，包含生活记忆、档案、私聊、QQ 接入和 Windows 桌面端。这份公开开发快照按 2026-12-17 的日用版整理。原工作区、私人数据和原仓库提交历史均未随附。

[项目说明](QX-WhaleLife/README.md) · [架构](QX-WhaleLife/ARCHITECTURE.md) · [维护约定](QX-WhaleLife/MAINTENANCE.md) · [排障](QX-WhaleLife/TROUBLESHOOTING.md)

## 开发环境

在本仓库根目录用 PowerShell 执行。使用 Node.js 24，Windows 桌面构建还需要 .NET 10 SDK 和 WebView2。宿主放在同级目录。随附的 Git 增量包含聊天停止、断线恢复两项宿主修改。

~~~powershell
git clone https://github.com/iinukami/whalelife.git ../whalelife-qx
git -C ../whalelife-qx fetch (Resolve-Path ./host/whalelife.bundle).Path HEAD
git -C ../whalelife-qx switch --detach 5bd86346aeaa93957298c38fc0720bf7f2de3afb
$env:WHALELIFE_ROOT = (Resolve-Path ../whalelife-qx).Path
npm --prefix "$env:WHALELIFE_ROOT" ci
Set-Location QX-WhaleLife
node --test migration/workspace-notes.test.mjs verify-v13/inheritance-offline.test.mjs
~~~

请从 main 新建分支，提交 PR 时写明复现步骤和验证结果。使用合成资料，不提交本机配置、聊天、账号凭据或私人附件。QQ 主动联系回归仍有已知失败。历史文档中的旧分支、提交、安装通道及本机路径仅供参考，公开仓库尚未提供独立的日用升级通道。

宿主沿用 [原作者声明](host/NOTICE.md)、[AGPL-3.0](host/LICENSE)、[附加条款](host/LICENSE-ADDITIONAL) 和 [第三方声明](host/THIRD_PARTY_NOTICES.md)。各组件保留其原有许可。
