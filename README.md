# QX-WhaleLife · 千星生活

千星是一个在你自己的电脑上运行的 AI 桌面伴侣。你可以和她聊天，也可以让她在以后接着聊：上一次说过的话、哪些事已经取消、你们留过的信和生活记录，都可以留在本机，需要时再找回来。

**先试这件事：** 打开千星，聊一两句，关闭再打开同一会话，继续刚才的话题。要让事实长期记住、查回原话或撤回旧记录，可以在「记忆管理」中核对。日常聊天需要你配置的模型服务；默认不会把全部本机资料交给模型。

![千星生活的私人记录页面：愿望、信匣、日记和念头](QX-WhaleLife/docs/images/notebook-demo.png)

*真实 Windows 界面，使用隔离环境和合成资料。*

## 你可以用它做什么

| 能力 | 怎么用 |
| --- | --- |
| **日常聊天和长期记忆** | 本机保存会话、日记与生活资料；支持文本附件、消息回退、换模型后继续会话，以及按需查原话、纠正或撤回记忆。 |
| **生活与作品** | 写日记、读信，保留自己的念头、愿望和约定；相册、小屋与记忆星图不影响聊天主线。 |
| **可选连接** | 按需启用 QQ 私聊、云端语义检索或 DSH 工程派遣。它们分别需要配置，不是独立验证或本机聊天的前提。 |

## 从哪里开始

### 只看源码、跑两组核心测试

需要 Git 和 Node.js 24+；无需 Windows、PowerShell、.NET、WebView2、模型账号或私有资料。在仓库根目录运行：

```sh
node --test --test-concurrency=1 QX-WhaleLife/planner/scheduler.test.mjs QX-WhaleLife/continuity/tests/handoff.test.mjs
```

这两组验证任务调度和对话交接，不代替完整宿主回归。后者需要用 `host/prepare.mjs` 重建与本提交配对的 WhaleLife 宿主，再按 [构建指南](QX-WhaleLife/docs/BUILDING.md) 跑成对检查。

### 想打开完整的 Windows 桌面

先看 [GitHub Releases](https://github.com/lianggong1875-afk/QX-WhaleLife/releases) 的版本说明。只有源码或尚未发布时，先按 [构建指南第 1 节](QX-WhaleLife/docs/BUILDING.md#1-取得配对宿主) 准备配对宿主，再按 [第 4 节](QX-WhaleLife/docs/BUILDING.md#4-构建-windows-桌面壳) 准备可运行的隔离候选与所需 NuGet 包。`dotnet publish` 只构建桌面壳，不等于安装。Windows 桌面构建需要 Node.js 24.20+ 和 .NET 10 SDK，运行需要 .NET 10 Desktop Runtime 与 WebView2；安装脚本使用 PowerShell 7.4+。首次测试使用独立数据目录。

## 源码导航

```text
Windows 桌面壳 / 命令行
  → QX-WhaleLife/native-runtime/start.mjs
  → 配对 WhaleLife 宿主：聊天、模型、会话
  → QX-WhaleLife/native-life/index.ts：千星生活插件
      ├─ continuity / memory：上下文与记忆
      └─ life / planner / assets：生活与作品
```

[项目地图](QX-WhaleLife/docs/PROJECT-MAP.md) 列出运行入口、迁移工具和验收脚本。日用回归从 [acceptance](QX-WhaleLife/acceptance/daily-life/README.md) 开始。[当前架构](QX-WhaleLife/ARCHITECTURE.md) 写已经在跑的代码，[路线图](QX-WhaleLife/docs/ROADMAP.md) 写计划和验收条件。

[参与贡献](CONTRIBUTING.md) · [版本与发布](QX-WhaleLife/docs/VERSIONING.md) · [变更记录](CHANGELOG.md) · [排障](QX-WhaleLife/TROUBLESHOOTING.md)

公开仓只包含产品源码、配对宿主补丁和合成夹具。不会附个人记忆、聊天、凭据或原私人仓的历史。宿主基于 [WhaleLife](https://github.com/iinukami/whalelife)，保留[署名与来源声明](host/NOTICE.md)、[AGPL-3.0](host/LICENSE)及[附加条款](host/LICENSE-ADDITIONAL)。
