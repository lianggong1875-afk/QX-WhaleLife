# 开发指南

本页是日常改动流程。所有 AI 与人类先读强制的 [AI-COLLABORATION.md](AI-COLLABORATION.md)，编码品味与格式红线必读 [CODING-STANDARDS.md](CODING-STANDARDS.md)，架构取舍读 [DEVELOPMENT-PRINCIPLES.md](DEVELOPMENT-PRINCIPLES.md)，代码位置查 [PROJECT-MAP.md](PROJECT-MAP.md)，完整环境与命令查 [BUILDING.md](BUILDING.md)。工具自带习惯与“改动很小”都不能跳过这些约束。

## 环境

- Node.js 24+、npm 和 Git；Windows 安装与桌面验收另需 Node.js 24.20+ 和 PowerShell 7.4+（`pwsh`）。
- 只在临时目录、合成资料、本机回环上开发与测试。真实 QQ、付费模型、日用宿主数据根与个人凭据不是测试夹具。
- Windows 桌面壳另需 .NET 10 SDK、WebView2 Runtime；Linux/macOS 可跑 Node 回归和真实宿主回环，但不能代替 Windows 安装器、WPF/WebView2、DPAPI 或托盘实测。
- 宿主是独立检出，不是 `npm install` 到 QX 的普通依赖。QX 通过 `WHALELIFE_ROOT` 指到与 `desktop-release.json` 完全配对的宿主；`QX_BASE` 必须指 QX 源目录。

## 首次准备

1. 按 [BUILDING.md](BUILDING.md) 用源码补丁重建独立宿主。
2. 在宿主目录运行 `npm ci`，不要在仓库里提交 `node_modules` 或锁文件改动（除有意升级并评审依赖）。
3. 在 QX 目录运行一次验证命令，记录基线失败与跳过项；不要假设公开快照全绿。
4. 读 [模块生命周期](MODULE-LIFECYCLE.md)，按当前入口、部署清单与测试确定文件职责；别把旧数据名当源码路径。

## 一次改动的流程

1. 从 `main` 新建短分支，参考 [CONTRIBUTING.md](../../CONTRIBUTING.md)。不直接改 `main`，不碰别人未提交的工作。
2. 写清问题与最小范围。修 bug 先保留能复现的合成用例；新能力先判断应属于宿主通用行为、QX 私人策略还是独立能力包。
3. 只改相关模块；跨模块搬运与行为变化分提交。同步改调用者、`managedProgramFiles`、部署 fixture、测试与当前文档。
4. 先跑相关单测，再跑 QX 全量；改宿主则按 [HOST-MAINTENANCE.md](HOST-MAINTENANCE.md) 跑宿主检查、回归与回退核对。
5. 检查 diff：没有真实路径、秘密、数据、构建输出、临时文件；没有削弱断言、扩大超时或跳过有效测试。
6. 按 [PR 模板](../../.github/pull_request_template.md) 填写设计摘要、测试改动、实际验证结果与未验证项；保存正文后用 `node tools/contribution-gate.mjs --body-file <PR_BODY_FILE> --base origin/main --head HEAD` 预检。
7. 交给与主执行者不同的人或不同 AI 运行独立审查当前 Head SHA，沿 Standards 与 Spec 两轴复核；新推送后重跑必检并重新审查。规范、模板、门禁或工作流改动还须仓库主人明确指示。任何阻断项、缺证据或规范违背都禁止合并。

## 编码约定

- **模块格式**：QX Node 代码是 ESM（`.mjs`）；插件入口与需要宿主类型的桥接用 `.ts`，由 Node 24 类型擦除／现有加载链运行。不要引入需要额外编译器的语法，除非构建流程已显式支持。
- **命名**：新模块按能力命名，目录小写短横线；文件 `kebab-case.mjs`，测试与被测文件同名 `*.test.mjs` 或放既有 `tests/`。PowerShell 用既有 `Verb-Noun.ps1` 风格。不要新增 `*-vNN` 目录。
- **依赖**：QX 以 Node 内置模块为主，不随意新增第三方包；确需新增时说明用途、锁定版本、许可证与离线可复现性。宿主依赖归宿主 `package-lock.json`。
- **状态与写入**：一个事实只有一个写入方。记忆、会话、任务、搬家账本各有自己的事务边界；不用第二套数据库、事件总线或“统一上下文对象”掩盖边界。
- **隐私与权限**：scope 来自可信会话/操作者，不从模型输出、正文自述、浏览器参数或群昵称推断。私人内容不写日志、不进错误消息、不跨渠道复用。
- **失败语义**：只在真实恢复、回滚或用户可读错误转换处捕获异常；区分“已落库”“未发送”“重试可能重复”。不吞异常，不把失败转成假成功。
- **兼容**：数据格式、数据库 application ID、provider 标识、历史受管文件基线都有独立兼容含义；改目录名不改数据标识。旧兼容分支只在有明确升级/回退窗口时保留，并在计划中登记退出条件。
- **注释**：解释非显然原因、事务边界、隐私与回退语义；不复述代码。注释和文档只写当前事实，历史解释留在归档或变更记录。

## 测试分层

| 层 | 目的 | 例子 |
| --- | --- | --- |
| 单元／模块 | 纯函数、账本、授权过滤、协议解析 | `memory/core/memory.test.mjs`、`services/novel/novel-art.test.mjs` |
| 集成 / 回环 | 真实模块＋临时 SQLite／本机 HTTP／合成 provider | `continuity/tests/*.test.mjs`、`acceptance/e2e-continuity-smoke.test.mjs` |
| 部署与宿主 | 受管清单、真实暂存目录、配对宿主加载 | `native-runtime/plugin-deploy.test.mjs`、`native-runtime/tests/native-runtime.test.mjs`、`host-trials/test-native-private.mjs` |
| 浏览器／桌面 | 真实 Chromium 或 WebView2 界面链 | `*-edge.mjs`、`desktop/tests/GatewaySmoke.csproj`；缺环境时只记为未验证 |

常用定向命令（在 QX 目录，先按构建指南设置 `WHALELIFE_ROOT` 与 `QX_BASE`）：

```powershell
node --test --test-concurrency=1 .\memory\core\memory.test.mjs
node --test --test-concurrency=1 .\continuity\tests\arbiter.test.mjs .\continuity\tests\hippocampus.test.mjs
node --test --test-concurrency=1 .\native-runtime\tests\native-runtime.test.mjs .\native-runtime\plugin-deploy.test.mjs
node --test --test-concurrency=1 .\acceptance\independent.test.mjs
```

宿主回环三条入口是 `npm run test:host`；[日用验收](../acceptance/daily-life/README.md) 还覆盖七天模拟、继承和跨渠道。Windows 隔离安装与回退用 [验收入口](../installer/README.md)，不以构建代替实际启动。

只跑相关套件是开发反馈；发布前仍要跑全量并按“通过数、失败测试名、跳过原因”与基线对比。同数换失败项也是回归。环境缺夹具的跳过不能写成通过。

## 文档约定

- 活跃文档放 `QX-WhaleLife/` 根或 `docs/`，只写当前行为；版本变化写 [CHANGELOG](../../CHANGELOG.md)；旧交接与旧审计只从 Git 历史追溯，不另建现行档案目录。
- 对外示例路径用 `C:\path\to\...`、`<HOST_DIR>`、`<DATA_DIR>`；不要复制个人盘符、用户名、Token、Cookie 或真实会话。
- 相对链接必须能解析。改完运行 `node QX-WhaleLife/tools/check-docs.mjs`（在仓库根）或 `node tools/check-docs.mjs --root ..`（在 QX 目录）。
- 架构、宿主配对、受管清单、数据归属改变时同步更新 [HOST-INTEGRATION.md](HOST-INTEGRATION.md)、[DATA-OWNERSHIP.md](DATA-OWNERSHIP.md)、[PROJECT-MAP.md](PROJECT-MAP.md) 与 [STATUS.md](../STATUS.md)；版本说明写 [CHANGELOG.md](../../CHANGELOG.md)。

## PR 前自检

- [ ] 分支名、提交范围与版本策略符合 [CONTRIBUTING.md](../../CONTRIBUTING.md)、[VERSIONING.md](VERSIONING.md)。
- [ ] 已实际阅读并遵守 [AI-COLLABORATION.md](AI-COLLABORATION.md) 与 [CODING-STANDARDS.md](CODING-STANDARDS.md)；先设计后生成，只做本任务所需的最小改动，并删除被替代的旧路径。
- [ ] `git diff --check`、`git status --short` 干净无杂物；测试夹具不含真实资料。
- [ ] 文档链接检查通过；新增文档已进 [docs/README.md](README.md) 或根导航。
- [ ] 相关测试与全量结果已核对；失败/跳过/未验证如实写明。
- [ ] 部署清单、宿主 pin、许可证、数据迁移和回退说明在需要时已更新。
- [ ] PR 模板全部必填项与自检已完成，`contribution-gate` 与 `verify-pair` 对当前 Head SHA 通过；不同审查者的规范审查、需求审查与独立审查结论分别只填 `PASS`，新推送后重新确认。
- [ ] 已识别并验证触发的前端、真实模型、宿主或 Windows 实机条件硬门槛；未触发项已写明原因，不把合成测试或 CI 绿灯冒充实机通过。
