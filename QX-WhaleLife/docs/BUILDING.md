# 构建与独立验证指南

本页命令只操作新克隆、临时目录与合成数据。它证明源码可以独立取得依赖、通过检查并构建出受管宿主／桌面产物；不等于完成 Windows 图形交互或日用资料切换验收。

## 前置条件

| 用途 | 需要 |
| --- | --- |
| 宿主与 QX Node 检查 | Node.js 24+（含内置 `node:sqlite`、`node:test`）、npm、Git |
| PowerShell 脚本与部分验收 | PowerShell 7.4+（`pwsh`），不是 Windows PowerShell 5.1 |
| Windows 桌面壳构建 | Node.js 24.20.0 或更新的 24.x、.NET 10 SDK、Windows x64；运行已发布壳还需 .NET 10 Desktop Runtime 与 Microsoft Edge WebView2 Evergreen |
| 实机验收 | 可用的 Windows 桌面会话、WebView2、本机回环；不连接真实 QQ 或付费模型 |

Windows 更新恢复不得使用 Node 24.19.0：同一固定宿主在原机重现退出期间的 libuv 断言，换成便携 Node 24.20.0 后原断言通过。修复见 [Node.js 24.20.0 发布说明](https://nodejs.org/en/blog/release/v24.20.0/)。这不要求在验收时更改系统安装或全局 PATH。

## 1. 取得配对宿主

`host/patches` 仅包含经过配对的宿主源码差异，不传递 Git 历史。`host/prepare.mjs` 从清单指定的公开上游基线重建、核对源码树，并得到唯一配对提交。

在公开仓根目录用 PowerShell，检出到仓库同级独立目录：

```powershell
node .\host\prepare.mjs (Join-Path (Split-Path $PWD.Path -Parent) 'whalelife-qx')
npm --prefix ..\whalelife-qx ci
```

准备脚本只有在源码树和配对提交都一致时才成功。需要改宿主时，在这个独立检出里从配对提交建本地分支；不要把它指到上游最新 `main`，也不要复制日用宿主目录。仅在宿主目录跑 `npm ci`，QX 没有单独的第三方安装步骤。

## 2. 检查宿主与零热替换

```powershell
$env:WHALELIFE_ROOT = (Resolve-Path ..\whalelife-qx).Path
Set-Location .\QX-WhaleLife
$env:QX_BASE = (Resolve-Path .).Path

# pin、旧覆盖模块与启动改写标记；退出码 0 才通过
node .\tools\host-anchors.mjs --host $env:WHALELIFE_ROOT --json

# 文档相对链接
node .\tools\check-docs.mjs --root ..

# 宿主静态检查
Push-Location $env:WHALELIFE_ROOT
npm run check
node --check core\ui\app.js
Pop-Location
```

`WHALELIFE_ROOT` 是宿主检出，`QX_BASE` 是待测 QX 源目录，两者不能混用。`host-anchors.mjs` 的 `ok: true` 表示版本和指定文件的静态检查通过，不是业务接口数量；它不能代替行为验收。

## 3. 运行回归

在 QX 目录、两个环境变量都已设置时：

```powershell
npm test
```

在宿主目录、依赖已安装时：

```powershell
Push-Location $env:WHALELIFE_ROOT
npm test
Pop-Location
```

另在 QX 目录运行 `npm run test:host`，串行启动三次配对宿主，验证记忆修订与重启、读信续聊、失败后重试。测试使用临时资料目录和本机合成供应商，可在 Linux 或 Windows 运行；不是 Windows 界面或真实模型验收。不识别的供应商请求会使测试失败。

两条全量命令都是真实测试进程，不是快速 smoke。公开快照最近一次实测数字、失败测试名、跳过原因与未验证项记录在 [STATUS.md](../STATUS.md)，本文不复制旧版本的通过数。判别回归要同时比较通过数、失败名和跳过项；基线已有失败不能写成全部通过。

只跑受影响套件的示例：

```powershell
node --test --test-concurrency=1 .\memory\core\memory.test.mjs .\memory\auto-recall.test.mjs
node --test --test-concurrency=1 .\continuity\tests\arbiter.test.mjs .\continuity\tests\hippocampus.test.mjs .\acceptance\e2e-continuity-smoke.test.mjs
```

0.5 原位升级测试使用两套宿主：`QX05_CHECKOUT` 指向旧 QX 源目录，`QX05_WHALELIFE_ROOT` 指向旧启动器锁定的 WhaleLife `1e68207c3e7322013bb1d575ffbcf9e8471091aa`（依其 lockfile 安装依赖），`WHALELIFE_ROOT` 仍指向新候选。用两个真实启动器操作同一份合成资料，不修改 pin。

部分测试需要旧版本夹具、真实 Windows 交互或外部浏览器；它们会按测试自身条件跳过，不能把跳过计作通过。详细分层见 [DEVELOPMENT-GUIDE.md](DEVELOPMENT-GUIDE.md)。

### Windows 原生聊天换模型与推理强度（仅手动、真实 WB）

在本机工程窗口准备一份独立连接 JSON，只含形如 `{"providers":[…],"models":[…]}` 的两个列表。填入已配置的本机回环 WB 供应商和两条不同 DeepSeek 型号记录；不要使用日用配置、会话或私人记忆。连接文件和新的证据目录放在本机账户的非共享目录，不进 Git。停掉平行验收后，在 QX 目录运行：

```powershell
$env:QX_LIVE_USAGE = 'D:\qa-private\wb\usage.jsonl'
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
node .\acceptance\chat-model-wb.mjs --live-wb $env:WHALELIFE_ROOT $edge 'D:\qa-private\connections.json' 'flash-config' 'pro-config' high 'D:\qa-private\new-proof'
```

把两个配置 ID 和 `high` 换成该服务实际提供的值。脚本启动固定候选宿主，在真实 Edge 中发两轮合成对话、换模型、选择档位；只有明确运行才会产生真实模型费用。它不自动重发；宿主实际的工具续轮另计。最终请求、跨模型记忆的随机纸船名字、页面正文、落盘回复和本轮新增的 WB 用量记录必须对得上。服务未声明档位或无法唯一核对用量时不能判为通过。截图与 `result.json` 留给本机复审；不改日用版，不测 QQ。

## 4. 构建 Windows 桌面壳

在 QX 目录：

```powershell
dotnet publish .\desktop\QX.WhaleLife.Desktop.csproj -c Release -r win-x64 --self-contained false -o C:\path\to\qx-desktop-publish
```

输出放在仓库外或临时目录，别把 `bin/`、`obj/`、`publish/` 提交进仓。参数 `--self-contained false` 依赖已安装的 .NET 10 Desktop Runtime 与 WebView2；构建成功只证明产物可生成。交互界面、托盘、睡眠恢复、DPAPI 凭据链需 Windows 实机另行验收，参考 [desktop/README.md](../desktop/README.md) 与 [installer/README.md](../installer/README.md)。

可选的纯监督器集成测试（使用临时空目录，不需要真实资料）：

```powershell
dotnet run --project .\desktop\tests\GatewaySmoke.csproj -- --host-lifecycle (Get-Command node).Source
```

需要一个可启动的 Windows 候选时，复用同一构建方式：

```powershell
pwsh -NoProfile -File .\installer\Prepare-QXCandidate.ps1 -Commit '<固定产品 SHA>' `
  -WhaleLife 'D:\path\to\whalelife-qx' -Destination 'D:\qx-review-new' `
  -PackageSource 'D:\path\to\local-nuget-feed'
```

目标必须是尚不存在的目录。依赖源为已有本地 NuGet 包源，须包含项目所需的锁定版本。脚本从固定源码出包，用空资料做 WPF/WebView2 冒烟检查，不创建快捷方式、不接私人库、不改现装版。通过后输出候选可执行文件路径；失败保留隔离目录。并列候选回退是重新打开旧安装，不回写旧库、不合并两个本机资料目录。

## 5. 独立启动原生宿主（仅空试验数据根）

构建检查之外，可用合成数据根验证启动契约：

```powershell
# 必须是一个新的空目录或已有正确标记的临时试验根；绝不能指向日用数据
node .\native-runtime\start.mjs --upstream $env:WHALELIFE_ROOT --data C:\path\to\qx-empty-data
```

启动成功后输出 `QX-NATIVE-READY {...}` JSON，并写入数据根 `native-runtime.json` 与本机回环 `/__qx_native_ready`。手工启动时保持 stdin 管道/终端打开，输入 `stop` 或关闭 stdin 触发正常停止；退出码定义见 [native-runtime/README.md](../native-runtime/README.md)。它只监听本机回环、校验配对宿主且不自动更新；不要用日用数据根或真实账号验证。

## 6. 常见失败定位

| 现象 | 检查 |
| --- | --- |
| `host-anchors` 报 `pinMatchesHost: false` | `git -C <HOST> rev-parse HEAD` 是否等于 `desktop-release.json` 的 `whaleLifeCommit`；是否按 `host/patches` 用 `node host/prepare.mjs` 重新重建并核对。 |
| 宿主检查缺模块（如 `undici`、`typescript`、`ws`） | 在宿主目录执行 `npm ci`；QX 自己不提供宿主依赖。 |
| QX 测试找不到宿主或扩展注册失败 | `WHALELIFE_ROOT` 指宿主、`QX_BASE` 指 QX 源目录；两者不是同一个目录。 |
| 中文/空格路径下旧盘点器 `ENOENT` | 使用本快照已改用 `fileURLToPath` 的 `tools/host-anchors.mjs`，不要运行旧副本。 |
| `pwsh` 不可用或 Windows 专用用例跳过 | 安装 PowerShell 7.4+；部分用例仍需 Windows 桌面/Edge/夹具，保留为跳过并如实记录。 |
| `dotnet publish` 找不到 SDK 或 WebView2 包 | 安装 .NET 10 SDK并确保 NuGet 可取得锁定包；仅有 Linux 交叉编译结果不能声称 Windows 图形链通过。 |
| 宿主全量有个别失败 | 先与 [STATUS.md](../STATUS.md) 的基线失败名单比较，再判断是否回归；不要通过删断言或跳过解决。 |

版本号、分支与发布步骤见 [VERSIONING.md](VERSIONING.md)。
