# Windows 0.8 候选验收

安装器继续使用现有原生 V1 数据格式、同一 Git checkout 与旧版启动路径。由本机操作者确认固定 SHA 后执行。先使用独立试验根，并明确加 -NoShortcut；试验不能替换现有共享桌面快捷方式。除非明确加 -Apply，安装只预检。

~~~powershell
pwsh -NoProfile -NonInteractive -File .\install-v08\Install-QX.ps1 -Root 'D:\QX-验收' -Commit '<完整SHA>' -NoShortcut
pwsh -NoProfile -NonInteractive -File .\install-v08\Install-QX.ps1 -Root 'D:\QX-验收' -Commit '<完整SHA>' -NoShortcut -Apply
pwsh -NoProfile -NonInteractive -File .\install-v05\Test-QX-Desktop.ps1 -Root 'D:\QX-验收'
pwsh -NoProfile -NonInteractive -File .\install-v08\Test-QX-TrayLifecycle.ps1 -Root 'D:\QX-验收' 
~~~

## 默认关闭即退出；托盘须明确开启

普通快捷方式或 Start-QX.ps1 不开启托盘。关闭窗口即请求原生宿主正常退出；遇到超时不会强杀进程，也不假称关闭成功。

~~~powershell
pwsh -NoProfile -File .\install-v08\Start-QX.ps1 -Root 'D:\QX-验收' -Tray
pwsh -NoProfile -File .\install-v08\Stop-QX.ps1 -Root 'D:\QX-验收'
~~~

- -Tray 仅在这次真正启动实例时生效，不写设置、不加密钥、不注册自启动。已有同根实例时，新启动只唤回窗口，不改变原模式。
- 首次仍显示窗口。最小化或点关闭时隐藏到托盘；停止桌面轮询并请求 WebView2 挂起，不重启 Node。原生本地宿主收到 background/foreground 状态变化，及仍启用的生活工作继续运行；不会因为隐藏授予新增工具权限，也不代表任何真实外部联系。
- 双击图标或选「打开千星」恢复同一窗口。「退出千星并停止后台」和 Stop-QX.ps1 都是明确退出；先请求已验证的子进程正常关闭，再释放桌面互斥锁。超时可等待并重试；程序不强行杀其他 Node、WebView2 或 DSH。
- Windows 控件在云端交叉构建不等于 Windows 实测。用隔离数据根逐项验证：默认关闭后桌面与本机宿主退出；托盘模式隐藏时 PID 不变且不另开窗口，恢复仍为同一实例；退出托盘后原生端点、子进程和锁清理。资源工具输出的是采样而非保证，另外在本机比较前台与托盘的进程、CPU、内存（含 WebView2 子进程）。首次延迟停机与重试仍需 Windows 端到端验收。

云端可用 C# + Node 假宿主验证启动前不默认后台、后台/前台控制去重、同一子进程复用和最后明确 stop；Windows 托盘/图形与安装仍单列验证。运行：dotnet run --project desktop/tests/GatewaySmoke.csproj -- --visibility <Node绝对路径>。

## 本轮实机预检

本机 0.5.0；Node 24.19.0、.NET 10.0.404 / Windows Desktop 10.0.15、WebView2 158.0.4370.61、PowerShell 7.6.11 已核实。当前连接只读，未执行 Windows 安装、托盘或停机测试。云端验收只涵盖原生宿主和程序事务。
