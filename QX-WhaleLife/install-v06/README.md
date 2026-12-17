# 0.6 Windows 操作手册

只使用验收报告提供的固定 Git SHA；当前宿主继续固定在 WhaleLife 1e68207c3e7322013bb1d575ffbcf9e8471091aa。Windows 以 PowerShell 7.4+、Node 24 x64、.NET 10 SDK/桌面运行时和 WebView2 Evergreen 为前提；可以沿用既有 D 盘 PowerShell。以下脚本不安装依赖，不启动现有 DSH，不访问真实 QQ、NovelAI 或 Horon。

## 先验收，不覆盖 0.5

在独立试验根下准备 qx-workspace 和 whalelife-pinned 两个 checkout。可从审查提交取 install-v06 和 install-v05 两个脚本目录；检查版本后继续。

~~~powershell
# 默认仅离线验证。原生浏览器需已可用的 Python/Playwright；缺失不算通过。
pwsh -NoProfile -NonInteractive -File .\install-v06\Invoke-QX-Acceptance.ps1 -WhaleLife 'C:\path\to\whalelife-pinned' -Python python -Chromium '<Chromium绝对路径>' -ReportDirectory 'C:\path\to\acceptance-reports'

# 先只检查 Git 与依赖；非默认根必须明确 -NoShortcut。
pwsh -NoProfile -NonInteractive -File .\install-v06\Install-QX.ps1 -Root 'C:\path\to\qx-trial' -Commit '<完整候选SHA>' -NoShortcut

# 明确允许安装时加 -Apply；不会改共享快捷方式。
pwsh -NoProfile -NonInteractive -File .\install-v06\Install-QX.ps1 -Root 'C:\path\to\qx-trial' -Commit '<完整候选SHA>' -Apply -NoShortcut

# 被测 checkout 为同一固定 SHA 且无改动时，可以显式选择组合流程：
pwsh -NoProfile -NonInteractive -File .\install-v06\Invoke-QX-Acceptance.ps1 -WhaleLife 'C:\path\to\whalelife-pinned' -Root 'C:\path\to\qx-trial' -InstallAfterPass -Commit '<完整候选SHA>' -ReportDirectory 'C:\path\to\deploy-reports'
~~~

组合流程拒绝生产默认根，始终强制 -NoShortcut。现用安装的正式切换应先确认实际安装版本和数据根、记录原快捷方式、在隔离副本实测回退，再由操作者运行默认根 Install-QX.ps1 -Apply。若保留旧快捷方式，显式加 -NoShortcut。

## 更新与停止重试

原地更新验证 Git 无本地改动、源分支和完整目标 SHA、上游 pin、原生 V1 数据归属；先用空数据构建并执行 WebView2 冒烟，确认候选退出再停止旧程序、快进源码。0.6 不关闭单独运行的 0.4 网关。遇到 0.5 停止不确认，回旧窗口闲时正常关闭后重试；不要强杀进程、删除不确定的锁或改 DSH 数据。一次性受管构建快照和可恢复的旧二进制在安装成功后清理，源码只用原 checkout，失败可留出有限恢复证据。

~~~powershell
dotnet run --project .\desktop\tests\GatewaySmoke.csproj -- --stop-retry
~~~

这个用例在同一 Windows 会话发送两个真实命名 Stop 事件，中间模拟第一次拒绝。它不是慢 Node + 原生窗口剧本。上线前需在隔离根让测试子进程第一次延迟退出，等待第一次请求超时，再发停止，验证桌面和被拥有的 Node 退出、试验锁释放，并核对原桌面快捷方式不变。Linux 返回 77（平台不支持），不计为通过。

启动、停止使用 installer；历史验收仍复用 install-v05 的 Cleanup-QX、Test-QX-Desktop、Test-QX-Offline、Test-QX-Resources、Test-QX-Persona 和 Export-QX-Review。离线子集统一由 Invoke-QX-Acceptance.ps1 的 -Suite World / Memory / LifeSimulation / Plugins 执行。

## 静态迁移检查

Inspect-QX-Migration.ps1 只读取原生格式和归属两个短标记，查看锁是否存在；不读任何配置、日记、消息、数据库或 Horon。退出码：0 标记与无锁条件满足；4 标记不兼容；5 锁仍存在；2 参数或检查失败。它不是数据迁移、完整性证明，也不访问 DSH World 数据库。可将 JSON/Markdown 写到独立报告目录，不传报告路径时只输出 JSON。

## 本地插件源码导出

~~~powershell
# 默认预览：仅出现计数、版本和缺失清单，不写 ZIP。
pwsh -NoProfile -NonInteractive -File .\install-v06\Export-QX-PluginSources.ps1 -ToolsRoot 'C:\path\to\tools' -InstalledRoot 'C:\path\to\dsh\node_modules' -OutputZip 'C:\path\to\acceptance-reports\qx-plugin-sources.zip'
# 实际写 ZIP 明确追加 -Apply，仅接受已有父目录内不存在的目标文件。
~~~

必须用 -ToolsRoot 和 -InstalledRoot 显式指定本机目录，不再内置个人默认路径。只遍历任务书列出的 16 个包、指定源码子目录、源文件类型和少数根级清单。跳过链接、隐藏目录、.horon、数据库、缓存、日志、素材、压缩包，拒绝常见密钥/令牌、认证头字面量或个人绝对路径。每文件附相对来源、字节数和 SHA256；成功返回 0，拒绝或未完成返回 2。绝不会上传、提交或分享。扫描是启发式，可能漏检自定义凭据；本机操作者必须人工复查和批准后再传输。

本轮在 Linux 上实际验证了 .NET 10 的 win-x64 交叉发布、C# 与空库原生 Node 进程协议、PowerShell 语法、插件 ZIP 合成夹具与中文空格路径、SHA 校验。未实际执行 Windows WPF、共享快捷方式改动、0.5 安装覆盖/失败回退或命名 Stop 事件测试，未使用任何真实安装或数据。
