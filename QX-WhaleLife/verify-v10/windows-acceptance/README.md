# Windows 实机验收（v0.10 历史脚本说明）

> **历史参考**：本目录为 v0.10 阶段验收脚本，文中提及的 `feat/qx-whalelife-acceptance` 旧分支已退役。当前日用与长聊验收请使用 `refactor/gemini-architecture-consolidation` 分支下的 [verify-v13/daily-life/README.md](../../verify-v13/daily-life/README.md)。

**这不是实测通过声明。** 请在 Windows 上用与候选 SHA 对应的干净源码执行。选一个尚不存在的 D 盘目录，示例如下。不要对正在使用的目录执行验收，不要提供真人资料、密钥、QQ、DSH 或付费模型。

~~~powershell
# 在新版本 QX-WhaleLife 目录运行。此处 git rev-parse 只读；先与交接 SHA 核对。
$sha = (git rev-parse HEAD).Trim()
pwsh -NoProfile -NonInteractive -File .\verify-v10\windows-acceptance\Invoke-QX-WindowsTrial.ps1 -Root 'C:\path\to\qx-win-trial' -Commit $sha -BaselineVersion 0.8.0 -Prepare -Apply
~~~

- 需要 Git 私仓授权、PowerShell 7.4+、Node 24 x64、.NET 10 SDK / Windows Desktop Runtime、WebView2 Evergreen。候选应仍是 `feat/qx-whalelife-acceptance` 的分支头。若分支已更新，不要强制绕过校验。
- `-Prepare -Apply` 只接受**不存在的盘符直属目录**，名称必须为 `QX-Windows-Acceptance-<英文数字或连字符>`。在该新目录准备旧版本源码和固定 WhaleLife 宿主，执行锁文件约束下的 `npm ci --omit=dev --ignore-scripts`；构建会用到 NuGet，不是完全离线命令。不会从现有安装复制个人配置。使用完成后可自行确认并移除该一次性测试目录，避免堆积多个测试环境。
- 已自行准备干净独立试验根的操作者，可省略 `-Prepare`。此根中应有验收分支对应旧 SHA 的 `qx-workspace`、固定宿主 `whalelife-pinned` 和预装依赖，不能有启用过的旧应用或用户数据。省略 `-Apply` 只预检，不安装。
- 可选旧版本：0.5.0（默认，`054c9fa306cd930a5cc05b3e30b246ab31063a44`）、0.8.0（`69bc078e7c83c38af11619278dfb0dc15a2ec202`）、0.9.1（`c831c3149fe4acb624fe98e79a9650c8de7f4f5d`）。固定宿主：`1e68207c3e7322013bb1d575ffbcf9e8471091aa`。
- 验收顺序：合成旧版 V1 空库 → 真实统一升级入口并强制 `-NoShortcut` → 同根和配置哈希 → 普通启动、进程身份和窗口宿主正常停止 → 本机诊断及安全清理 → 临时合成事务回退 → 启动固定原生宿主、使用本机模拟聊天和语义服务测试正式私人路径 → 三轮 WebView2 空库冒烟 → 实际系统托盘恢复和退出 → 已知失效锁 → 快捷方式前后不变。
- 加 `-VerifySleep` 必须采用交互终端并去掉 `-NonInteractive`；由操作者手工睡眠。只有实际系统睡眠及唤醒事件和同一宿主身份均被核实才算通过，脚本不会命令系统睡眠。默认跳过，输出 `not-run`。
- 出错看末尾 JSON 的 `blocked` 阶段。不要把任何未运行项写成通过；不会强杀进程或自动删除用途不明的文件。若需用户视角验收，用同一**合成**根的 `installer/QianXing.ps1 -Action Start -Root <试验根>` 打开界面，确认配置、选目录、预览、一次导入与重启保留。自动的模型边界测试使用独立短生命周期模拟服务，不是已联通真实 SiliconFlow 或 DeepSeek。

## 私聊记忆的窄窗口验收

原生全量验收仍用 32768 合成模型跑完整功能。下方另用两个新建的 8192 私聊，在关闭自动日记的条件下，用同一原记录和同一问题对照有余量和无余量。两次语义检索都收到真实回环 503；只有余量不足时，宿主记录告警，仍能回复，但不把本机命中的摘录送给模型。设置 `QX_EDGE` 会由实际 Edge 发送窄窗口请求；未设置则用同一原生的 WebSocket 入口。日记容量另用 `verify-v11/test-native-continuity.mjs --diary-8k` 验证，不将两种结果混算。所有验收只走合成回环，不改变日用模型或原始聊天。

~~~powershell
$env:QX_EDGE = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$qx = (Get-Location).Path # QX-WhaleLife 仓库内的程序目录
$upstream = 'C:\path\to\qx-win-trial\whalelife-pinned' # 改为已准备好的固定宿主绝对路径
node .\verify-v10\test-native-private.mjs $qx $upstream --budget-probe
~~~
