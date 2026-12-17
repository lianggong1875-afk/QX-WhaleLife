# 千星 Windows 桌面入口

Windows x64，Node.js 24，.NET 10 Desktop Runtime 和 Microsoft Edge WebView2 Evergreen。开发与部署还需 .NET 10 SDK、Git 和 PowerShell 7.4+。桌面程序没有自制日常聊天页面：它启动独立的千星原生宿主，验证由自身启动的 Node 进程回报的 PID、随机会话号及本机 HTTP 响应，再用 WebView2 直接打开 WhaleLife 的 `/#chat`。无密码时使用上游原生登录接口取得会话并直接进入对话；配置有密码则仍需通过上游原生访问窗口验证。

原生壳标题为「千星」，正常连接时不额外显示工具栏。短暂的故障说明和重连按钮只在无法显示网页时出现。默认安装入口是已有的「千星 WhaleLife」快捷方式，直启 WinExe、无控制台；同一 Windows 用户会话和同一数据根下重复启动尽量唤醒现有窗口。默认关闭窗口时向本程序创建的 Node 进程请求正常结束，不按进程名终止其他 Node 或 DSH。主程序异常退出时，已启动的 Node 收到管道 EOF；如果停驻或锁无法验证，部署脚本不强杀、不删除锁。

详见 [部署与恢复](../installer/README.md)。原生访问配置、模型和历史持久化由 WhaleLife 负责，不由桌面壳写入。WebView2 自己的用户档案在该试验的 D 盘数据根下；首次端口改变时源相关的浏览器偏好（例如页面端缓存）不一定随端口迁移，服务端历史保留。

## 窗口与后台

- 在「设置与管理 → 窗口与后台」或托盘右键菜单选择关闭或最小化时是否留在托盘，修改立即保存。维护菜单的 `--tray` 仅让这次启动进入托盘模式，不替你更改下次选择。双击图标或再次打开桌面快捷方式会恢复原会话；「退出千星并停止后台」结束本实例。
- 「登录 Windows 后在后台启动」默认关闭，勾选后在当前用户的启动文件夹创建本安装专用快捷方式（`--background`）。它不需要 DSH、云服务器或本地模型，不会抢已运行实例的焦点。登录时只开本机宿主和托盘，第一次打开窗口才创建 WebView2。用 `--config` 隔离试验时，快捷方式只写到该配置旁的 `Startup` 子目录。
- 隐藏窗口会请求挂起 WebView2 而不是销毁页面，以便保留草稿。后台定时器和已连接的 QQ 不随窗口隐藏而断开；完全退出后重启不自动重连 QQ。断网时顶栏显示「云端离线」，仍可查本机资料；该提示来自浏览器联网状态，不代表供应商健康检查。
- 睡眠或关机不是托盘常驻。恢复后按原有生活规则结算时间差，不因缺席逐轮补调模型或补发消息。

## 构建与验证
从 `QX-WhaleLife/` 执行：

~~~powershell
dotnet publish .\desktop\QX.WhaleLife.Desktop.csproj -c Release -r win-x64 --self-contained false -o .\desktop\publish
dotnet run --project .\desktop\tests\GatewaySmoke.csproj
dotnet run --project .\desktop\tests\GatewaySmoke.csproj -- --host-lifecycle (Get-Command node).Source
dotnet run --project .\desktop\tests\GatewaySmoke.csproj -- --diagnostics
pwsh -NoProfile -File .\installer\Test-QX-TrayLifecycle.ps1 -Upstream <固定上游绝对路径>
~~~

NuGet 依赖固定为 WebView2 1.0.2903.40。请保留发布目录的所有文件。仅完成 Linux 交叉编译并不证明 Windows 图形链能运行。实机由 [Windows 验收入口](../installer/README.md) 使用独立的离线数据目录。托盘脚本需交互式 Windows 和本机 NuGet 缓存，输出一个 JSON，同时核对退出码和 `ok`。它在临时空根实开、隐藏、唤回及退出 WPF，模拟启动快捷方式，检查真实宿主计划和 OneBot 回环。工作集是采样值，WebView2 只含浏览器与直接子进程。23 点至次日 9 点和回拨是模拟钟；不注销系统、不实睡、不连接真实 QQ，睡眠恢复需另行实测。WPF `--smoke` 检验实际 WebView2 页面加载，以及同源的原生脚本入口、样式表与空库登录后的对话视图；它不替代 Playwright 或完整人工交互。

诊断退出码：0 成功，2 参数有误，3 未验证宿主，4 图形加载失败，5 图形超时，6 本地配置或依赖不可用，7 试验实例已被占用或无法激活，8 停止信号无法送达，9 未确认关闭。直接传 `--url` 只保留为旧验收诊断 `--check` / `--smoke`，不是桌面日用启动方法。

## 意外退出时查看什么

新候选在**已有正确格式标记**的数据根写一个 `qx-desktop-lifecycle.jsonl`。最多 32 KiB，到上限后从新段开始；没有定时日志或备份。仅有 UTC 时间、随机启动批次、固定事件和值为整数的状态。聊天、模型请求、异常正文、路径、命令行、凭据和 Node 的原始输出都不进文件。新空根在 Node 初始化前不写；磁盘或权限故障时可能缺记录。

- `DesktopStarted` / `DesktopExit` 标记本次正常可观测的生命周期。仅有前半段并不能证明是崩溃；强制杀进程、断电或磁盘故障可能来不及写最后一行。
- `CloseRequested` 的代码 0 算窗口关闭，1 算托盘退出，2 算本机停止信号；`SessionEnding`、`TrayHidden`、`TrayRestored` 区分系统结束和窗口隐藏；`WebViewSuspend` 的 1 表示此次挂起成功。停止超时不杀后台；下一次仍可请求。命令行确认停止还要求本机宿主锁和端点已释放。
- `NativeExitBeforeReady` / `NativeUnexpectedExit` / `NativeExitAfterStopRequest` 的 `code` 是所启动 Node 的退出码；`NativePipeReleased` 仅表示壳交付管道 EOF，不证明后台已落盘；`NativeExitAfterEof` 表示宽限内观测到子进程退出。退出请求不会自动重试模型或付费动作。
- `WebViewFailure` 的 `code` / `reason` / `detail` 分别是 WebView2 退出码、失败原因枚举和失败类型枚举。主浏览器或渲染器异常可点“重新连接”，只重建显示页，不清除 WebView 用户档案。普通 GPU／辅助进程退出不把聊天页当作已关闭。
- 0.12 的一次意外退出原因仍未知；这里的记录用于定位**候选版本之后**的复现，不能追溯定性。只读查看末尾（`$NativeRoot` 指正确的试验数据根，非资料备份目录）：

~~~powershell
Get-Content -LiteralPath (Join-Path $NativeRoot 'qx-desktop-lifecycle.jsonl') -Tail 25
~~~

## 边界
- 本机环回源受限，允许同源 WebSocket、同源 Blob 及图片数据；其他网页源、弹窗、外部协议、浏览器下载和设备权限仍被阻止。
- 原生上传和预览由宿主提供。WebView2 文件另存、外部来源图片与新网页在本壳受限，别视为已完整验收。
- PID/随机标记避免误连到端口上另一个服务，不是对有相同系统账户权限的软件提供强隔离。
- 接入 DSH 和真实 QQ 不由 Windows 安装器执行。Windows UAC、链接及网络盘不是日常运行要求；默认在用户已有的 D 盘普通目录内工作。

可独立对真实宿主做不带界面的监督器集成测试（自动临时空目录、不用任何已有个人资料）：

~~~powershell
dotnet run --project .\desktop\tests\GatewaySmoke.csproj -- --native (Get-Command node).Source (Resolve-Path .\native-runtime\start.mjs).Path <固定上游绝对路径>
~~~
