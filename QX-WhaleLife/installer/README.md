# 在 Windows 上使用千星

> 适用边界：本文是安装、更新与恢复工具的维护手册，路径均已改为通用示例。首次在公开仓独立检出、构建和验收，请直接从[项目首页](../README.md)开始，不需要运行安装器。安装器中的渠道、分支和远端地址是既有发布约定，以 `Common.ps1` 为准；独立开发或离线验收不依赖它们。

**日常聊天**：双击桌面的「千星 WhaleLife」。原生聊天、原生模型和私人的「千星生活」共用这个入口。不要运行旧的试迁脚本。在「设置与管理 → 窗口与后台」可选择关闭到托盘或登录 Windows 后在后台启动；两项默认关闭。

**更新只认已验收的完整 SHA**。当前公开单一主干 `Stable` / `Candidate` 均对应 `main`（历史兼容来源渠道 `fix/qx-013-stability`、`feat/qx-whalelife-acceptance` 仅作受支持的旧版升级源，不作为新发布目标）。维护菜单 2 沿用现装渠道或迁至 `main`；命令行默认走 `main`。跨宿主版本升级会先在独立目录重建并校验候选宿主，不原地覆盖旧宿主。先用[项目首页的离线命令](../README.md)及独立 Windows 根验收，再决定是否更新日用安装。

**日常更新**：在已核对的新版安装工具中双击 `QianXing.cmd`，核对第一行安装目录，按 **2** 并粘贴已验收的 SHA。或者从工具目录运行下方命令。更新会先用空库构建和试启动，再检查现装插件、正常关闭旧程序并交换程序。它不会导入资产、改模型设置或接触 DSH。仍使用原来的快捷方式，不需要先 pull 或重新 clone 日用仓库。

**搬家召回和工作区接入**见[维护说明](../migration/WORKSPACE-NOTES.md)。

**从已安装的 0.13.10 更新**：原程序为 `f1185b97c49a92789333bc72e0977942b2d551c4`（`fix/qx-long-stability`）。先确认最终验收 SHA 已进入同一候选渠道并可从该原 SHA 快进；仅在开发分支上通过验收还不能安装。用新版工具指定 `-Channel Candidate -NoShortcut -Commit <完整 SHA>`；不带 `-Apply` 仅做本机预检，不证实远端已接收。确认最终验收后才加 `-Apply`，无需再次导入资料。

更新前先用 7 正常退出窗口和托盘，再用旧版工具按 8 备份一份，用 9 核对 SHA256 后直接回车（不恢复）。记下原程序 SHA 和包 SHA，不另存整套仓库或个人库。更新中断且未提交用 4；已提交若有故障，优先发布经验证的前向修复。只有在必须读取旧包时才用原版本工具，解到新目录验证；不要把旧数据库覆盖回日用根。

**从 0.13.5 升到 0.13.6**：现装基线是固定提交 bcd895e1039763608a52baff6dac93cca9ec49c0。先省略 Apply 检查本机安装，再用验收报告中的完整 SHA 更新。无需再次导入资料，也不需要 PromoteFrom012。

~~~powershell
pwsh -NoProfile -File .\Install-QX.ps1 -Root 'C:\path\to\QX-WhaleLife-Trial' -Channel Candidate -ExpectedVersion 0.13.6 -Commit '<验收报告的完整 SHA>' -NoShortcut -Apply
~~~

用 verify-v13/Test-QX-LifeAssets.ps1 的 Baseline0135 参数复验固定基线、升级回退和重启；Invoke-QX-Acceptance.ps1 则运行全仓回归。程序更新中断时使用 QianXing.ps1 -Action Recover；已完成的安装不会被该入口降级。

**从现用 0.12.0 更新**：用已验收提交附带的**新**安装工具，不要运行旧仓库的安装器。正式 0.12.0 须仍在 `feat/qx-whalelife-acceptance` 的 `fdd25b62872c9a058ccfd267ae28888378aab6f5`。先结束正在处理的工作，明确选渠道后运行一个命令：

~~~powershell
# 只有稳定渠道已经包含该已验收 SHA，才选 Stable。
pwsh -NoProfile -File .\QianXing.ps1 -Action Update -PromoteFrom012 -Channel Stable -Commit '<已验收的完整 SHA>'
# 候选尚未进入稳定渠道时，只有明确决定使用该候选才改为 -Channel Candidate。
~~~

可预先将 `QianXing.ps1` 换为 `Install-QX.ps1`、去掉 `-Action Update`，运行只读本机预检。预检不联网，不证明 SHA 已进入所选远端渠道。成功换版后仍在原根使用程序与个人资料；旧验收分支引用不会被推进。目标本地分支已存在时只有在能快进、未被别的工作树使用时才切换。未提交的改动不会自动暂存，被 Git 忽略的本地文件也不会被覆盖；若 Git 报冲突，保留文件，在核对后再重试。稳定与候选之间手动切换同样要明确指定渠道、SHA，并满足快进。

适用已有原生安装或已准备好同样 Git 布局的机器，不是免依赖安装包。默认沿用脚本内置的试装目录（可用 `-Root` 指向自己的位置），**目录名不决定运行模式**。其中 `qx-workspace` 是唯一千星 Git 工作区，`whalelife-pinned` 是已装依赖的固定宿主，`.qx-desktop\app` 是桌面程序，`native-life` 是主数据目录。运行所需 PowerShell 7.4+、Node 24 x64、.NET 10 SDK / Desktop Runtime、WebView2 Evergreen、Git，以及对安装器所配置远端的访问权限。安装器只从所配置的验收渠道、固定宿主和 NuGet 获取程序，不发送个人资料。第一次准备全新隔离测试机见[Windows 验收](../verify-v10/windows-acceptance/README.md)。

## 一个维护菜单

| 操作 | 作用 |
|---|---|
| 1 打开 | 启动或唤回现有千星。 |
| 2 更新 | 核对仓库、当前版本、格式和选定 SHA；构建并用空库试启动；只读核对现装插件；然后才停旧程序、切换或快进、换版。保留已有同名快捷方式，不创建第二个。 |
| 3 本机诊断 | 显示 Git 和运行依赖、程序是否完整、格式、锁和恢复状态，不输出模型凭据、私人路径清单、聊天或日志正文；不调用模型。 |
| 4 恢复 | 已提交的更新只补做清理；未提交的更新回到原 Git 版本和程序，并核验字节指纹。旧版本没有事务记录的遗留目录不会擅自删除。 |
| 5 清缓存 | 先退出千星。只清本安装 WebView2 的六类可重建显示缓存，不清登录状态、网站存储、模型、聊天、日记、数据库或记忆。 |
| 6 托盘 / 7 退出 | 6 仅本次启动选择托盘模式，已在运行时唤回原窗口。7 明确退出本机实例并停止后台。 |
| 8 备份 / 9 验包与恢复资料 | 本机离线备份，恢复到尚未存在的新目录，不覆盖日用资料。 |

自定义根不能替换主快捷方式。脚本自动从 `<Root>\qx-workspace\QX-WhaleLife\installer` 推导根；从别处启动会使用默认根。若默认盘符并非实际安装位置，明确给 `-Root`。以下命令从本目录运行：

~~~powershell
pwsh -NoProfile -File .\QianXing.ps1 -Action Diagnose -Root 'C:\path\to\qx-workspace'
pwsh -NoProfile -File .\QianXing.ps1 -Action Update -Root 'C:\path\to\qx-workspace' -NoShortcut -Commit '<40 位完整 SHA>'
~~~

诊断失败先核对依赖、Git 登录与分支，不要把私密配置复制到工单。更新前置条件不合格不会强停或重置用户自己的改动。中断恢复只认本事务记录的原分支、目标分支与提交；安全切回时不覆盖 Git 忽略的文件。程序文件、分支或待恢复程序出现意外修改、进程锁仍在、指纹无法核对时，会保留原件和现场；此时不要删除 `previous`、`stage`、锁或事务记录。桌面异常退出可本机查看 `native-life/qx-desktop-lifecycle.jsonl` 内有限的事件类别和时间，无需导出模型或会话内容。

更新程序返回码：0 成功，10 更新未生效，11 需选择恢复或人工核对，12 已安装但清理或快捷方式待查。程序一旦完成交换并以新版本启动过，其插件目录或数据库可能已经被新版本正常使用。此时不能把「恢复上次中断」当成降级；如需降级，先在独立根验证旧程序兼容性，绝不以旧 SQLite 覆盖现有资料。成功清理后只留当前程序和小型状态记录，不长期复制数据或仓库。还原个人记忆使用千星生活中的批次撤回，不使用程序回退。

## 已成功启动后退回上次程序

只按已核对的上次成功更新记录退回，版本号和资料格式必须一致，以完整 SHA 区分。若程序已交换但清理中断，先用菜单 4 完成清理；之后的更新失败不会覆盖这份记录。退出千星和托盘，从**新版维护工具**运行：

~~~powershell
pwsh -NoProfile -File .\QianXing.ps1 -Action RestorePrevious -Root 'C:\path\to\qx-workspace' -Commit f1185b97c49a92789333bc72e0977942b2d551c4 -RestoreTo 'C:\path\to\previous-qx'
~~~

使用本机 NuGet 缓存中的 WebView2 1.0.2903.40，在全新目录生成包含升级后新增资料的即时备份、旧程序和恢复副本。只复用原安装的固定宿主，不切换原 Git、程序、资料或快捷方式。退出码 0 且旧版桌面试启动和插件核验成功后，使用返回的 desktop 路径打开。两份资料此后各自写入，不自动同步；保留原安装和 snapshot 下的 ZIP。

模型账号不复制。记忆 → 工作区重新选择原笔记目录和读取方式，外部文件留在原处。f1185b9 保留新待办和执行事件，但没有新版的自动回顾操作与结果栏。已撤回的旧补记不再召回。有来源标记的相关回复及能按原生轮次确认的相邻完整复述会从旧副本的模型上下文中排除；聊天原话、备份、其他会话照常保留。旧版无来源标记的历史不能精确归因；如果不想让这些原话进入模型，可在相关旧会话中关闭历史，或继续使用新版。无法核对补记对应关系时不启动旧版，可用当前版恢复冷备份。不同版本的恢复仍需分别验证。

在候选源码目录运行离线演练（固定 Git HEAD、本机依赖、仅临时合成资料，不拉取或改动发布渠道）：

~~~powershell
node .\verify-v13\profile-backup-windows.mjs 'C:\path\to\whalelife-pinned' pwsh --activated
~~~

## f1185b9 本机潮汐版的升级与退回

旧安装的程序回执、仓库 HEAD 与磁盘插件可能不是同一版。识别按受管插件的完整内容，不按版本字符串。实际交付的 `5a1a086` 与公开提交 `ba37fbb` 的 124 个插件文件相同；完整产品克隆可用 `node --test --test-name-pattern="installed 5a1a086" plugin-deploy.test.mjs` 验证：一字节非换行改动会被保留不覆盖，升级中断后可精确恢复。

候选识别官方 f1185b9 和已核对附件潮汐版的完整受管插件树，包括实装的两处精确混合换行。其他文件、额外插件程序或同名未知编辑不被覆盖。本机潮汐的 Git 工作树仍保持原样，普通原地升级不会清空未提交改动。准备一个独立、干净且固定在 f1185b9 的安装根；先安装同版外壳但不首次启动，便能保留上一版程序的回退记录。用**新版**维护工具冷备份原根并验包，把 ZIP 恢复到新根下尚未创建的 `native-life`。然后在干净根按正常流程更新到已验收 SHA（不建立快捷方式）。原安装仍可使用，外部笔记目录无需复制，只在新实例中重新关联；模型与 QQ 连接凭据需重新接入。

用 `legacy-tide-source.mjs <完整 f1185b9 SHA> <旧版本地 QX-WhaleLife 源码目录>` 只读确认附件版。需要退回并保留旧潮汐界面时，给上面的 `RestorePrevious` 命令追加 `-PreviousTideCheckout 'C:\path\to\old-qx\qx-workspace\QX-WhaleLife'`。该选项仅从已核对旧工作树复制九份程序文件到新建的旧版副本；不修改原工作树、不下载原补丁。若旧源码不在手、内容不符或有其他改动，可用固定官方原版恢复，潮汐资料仍留在备份。恢复的便携副本不是可变的发布工作树；再次升级可在独立干净安装根恢复其 ZIP，或继续使用已验证的候选根。

Windows 独立演练可追加 `--tide-patch 'C:\path\to\attachments\QQ-Tide.patch'`；补丁仅应用到临时 f1185b9，尺寸很小的合成潮汐记录、其他合成资料和本地依赖用于实机验证。不要将附件、第三方程序、私人备份上传 Git。

## 备份与恢复私人资料

退出窗口和托盘后台后，在维护菜单按 **8** 备份，按 **9** 验包并恢复到新目录。**4 是程序更新恢复，不是资料恢复。** 在 9 的目录提示直接回车仅验包；已有任何同名恢复目录时拒绝，不覆盖。 默认在安装根的 .qx-desktop/profile-backups 保留最新一份。命令可用 -BackupDirectory 另选本机盘，并用 -KeepCopies 2 保留两份。新包回读校验通过才换掉旧包，显示文件数、原始与压缩大小、SHA256。没有定时任务、网页文件接口或模型调用。备份包含私人原文且 ZIP 不加密；请存本机私人目录，不放共享或自动同步文件夹。

备份覆盖千星记忆、生活资产/信匣/相册、受支持的本机资料库、原生会话/附件、按 QQ 账号与主人配对保存的本机潮汐状态和原有的人格文字。配置只保留人格名称、相对原文位置和明确设置的历史使用开关和读取范围；旧包未记录范围时沿用原先的会话默认值。恢复不会打开自动日记。不包含模型账户、密钥、DPAPI、浏览器资料、运行/工程日志、缓存、回收站、历史备份、程序或外部工作区。重新打开后需自己连接模型、选择本机工作区；原话中曾写下的敏感信息不会自动删改。程序、资料、截图诊断不是同一种备份。

~~~powershell
pwsh -NoProfile -File .\QianXing.ps1 -Action Backup -Root 'C:\path\to\qx-workspace'
pwsh -NoProfile -File .\QianXing.ps1 -Action InspectBackup -Root 'C:\path\to\qx-workspace' -Archive 'C:\path\to\backups\QX-Profile-current.zip'
pwsh -NoProfile -File .\QianXing.ps1 -Action RestoreBackup -Root 'C:\path\to\qx-workspace' -Archive 'C:\path\to\backups\QX-Profile-current.zip' -RestoreTo 'C:\path\to\restored-qx' -ArchiveSha256 '<验包显示的 SHA256>'
~~~

恢复要求同版本程序。新目录不存在才写入；核对完整清单、各文件校验值和 SQLite 后再一次改名，不交换日用目录、快捷方式或程序。可用现有固定宿主在新目录试开（没有模型配置，不自动联网）：

~~~powershell
node 'C:\path\to\qx-workspace\QX-WhaleLife\native-runtime\start.mjs' --upstream 'C:\path\to\qx-workspace\whalelife-pinned' --data 'C:\path\to\restored-qx'
~~~

验证入口：node verify-v13/profile-backup-windows.mjs '<固定 WhaleLife 目录>'。全部使用合成资料；实测不会改动日用环境。

## 发布审查的本机离线验收

在 **干净、固定提交的** Windows 验收工作树进入 QX-WhaleLife（不是日用目录）。使用 Node 24、PowerShell 7.4+、.NET 10 桌面运行时、本机 Edge/WebView2 与已装 Playwright 的 Python。启用前核对 WhaleLife 与候选清单一致；NuGet 缓存需已有 WebView2 1.0.2903.40（非默认缓存可用 NUGET_PACKAGES 指定本地目录）。无需下载或启动正式应用。

在 PowerShell 中，先把已有隔离基线的绝对路径放进 $baselines 参数表（键沿用本脚本的 Baseline05 至 Baseline01310，含各中间基线；也支持原有 QX*_CHECKOUT）。报告目录用源码、宿主和日用根之外尚不存在的目录。DeepSeek 本机从同一候选工作树运行：

~~~powershell
.\installer\Invoke-QX-Acceptance.ps1 -LifecycleReview -TidePatch 'C:\path\to\handoff\QQ-Tide.patch' -Runs 1 @baselines -Commit '<候选完整 SHA>' -WhaleLife 'C:\path\to\whalelife-pinned' -Python 'C:\path\to\python.exe' -Chromium 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' -ReportDir 'C:\path\to\acceptance-report-new'
~~~

此模式启用现有完整离线验收，追加旧会话补记、原生日记/回传隔离、升级后新增资料与旧版恢复。只在合成临时根演练，不允许 -InstallTrial，不更改日用或发布渠道。若已有 OEM DSH 测试二进制，可同时传入 -DshElectron 与 -DshCoreArchive；未提供则报告跳过，不能算真实 DSH 通过。

上例包含原发布离线验收。如果仅需复跑上一轮发布检查，可换成 `-ReleaseReview` 并去掉 `-TidePatch`；不能把它记成完整生命周期验收通过。完整模式另对账旧精简模式的工具兼容与长对话原话、Purge 最终请求、只读索引与发送前截停、QQ/潮汐的 Edge 和 OneBot 回环，带旧定制的 f1185b9 升级、中断、退回和再次升级，以及念头和主动联系、模型切换认知、Windows 托盘与离线计时。托盘为实际 Windows；关机跨日和断网后的恢复走隔离运行和受控时钟，检查旧机会不会补发，不代表验证了系统休眠或真实断网。Edge 截图在报告的 `purge-ui`、`channels-ui` 子目录。潮汐附件必须是未修改的原件；只在合成临时根使用，不保存进报告或 Git。若默认临时目录盘符根有现用的 `SnowCat.Portable`，把本次 PowerShell 的 `TEMP`、`TMP`、`TMPDIR` 指向另一盘已有的临时目录，不要移动现用连接配置。

语义记忆仍由同一次 `-LifecycleReview` 核对：`semanticMemory` 看新增原档、语义提案、撤回及版本生效，`semanticSchedule` 用真实定时器检查一次后台整理及空批零调用，`semanticRecall` 看桌面最终请求的主体、原话、历史与当前呈现，`semanticOwnerRead` 看主人 QQ 回环、滚出原档和显式撤回，`diarySources` 看四种交接对照、原话及失败或中断不推进资料覆盖，`privateDiagnostics` 看普通日志和传输诊断都不留私人整理正文且仍保留用量。`memoryReadonly` 同时核对旧资料的匿名来源预览和合成副本的增量索引演练，不修改真实安装。供应商响应和 QQ 端都是合成回环；这只验应用如何处理可追溯的证据，不评判真实模型是否理解了这些问题。未运行、失败和通过分开报告，旧失败报告不要覆盖。

**本机复验指令**：核对候选完整 SHA、固定宿主和干净隔离旧基线，再运行 `Invoke-QX-Acceptance.ps1 -LifecycleReview`，按上例提供两套源码、基线、原始潮汐附件和新报告目录。只允许合成临时库、固定宿主、Edge/WebView2 和本机回环，不使用日用库、实际 QQ、模型凭据、付费服务或 `-InstallTrial`。报告进程退出码、每个 JSON 阶段的状态、Node 通过及跳过数、截图相对路径和失败证据；未跑的项目标未验，不能用离线数据推断真实理解、成本或缓存命中。只读诊断的真人库用法与此合成套件分开运行，任何私密资料留在本机。

以进程退出码和报告中的阶段结果为准。JSON/Markdown 继续写到原验收文件，失败的新增阶段附本机日志。不要把任何离线结果写成付费模型、真实账号或日用发布通过。

## 合并与风险审查

- **合并**：安装事务、路径校验、启动、停止、托盘测试及相同的离线验收统一在本目录。不再维护 0.7/0.8/0.9 同名转发目录。旧命令改用 `installer/<同名脚本>`；0.7 和 0.8 的安装命令另加 `-ExpectedVersion 0.7.0` 或 `0.8.0`，保持原有版本约束。历史快照未改。
- **保留并后台处理**：源代码快进、仓库来源、固定宿主、V1 数据格式、更新互斥、用户自定义插件不覆盖。用已验证的文本目录与普通 LF/CRLF 等价比较取代对换行差异的误判，二进制和人工改动仍拒绝覆盖。数据目录永远不在构建、预演或清理范围内，除明确选择的可再生浏览器缓存。
- **简化**：日常更新复制交付中的一个 SHA，不挑多个版本安装器、不手动管理目录、不先运行旧版检查。版本兼容由宿主、渠道和存储清单判断；小型磁盘事务辨别未提交更新与已提交待清理。
- **高级设置**：已评审 SHA、隔离测试、要求完整旧基线和浏览器套件仍可由开发者指定；不让一般用户承担检出多个旧版源码的代价。托盘模式不是默认自启动。
- **删除**：按版本复制的启动/停止/托盘测试逻辑，重复的整套验收循环和每次发版新增安装器的必要性。核验未完成的旧恢复程序不并入缓存清理，防止误删唯一副本。

验证入口：`pwsh -NoProfile -File .\Test-UpdateRecovery.ps1` 使用中文/空格路径、合成程序、本地 Git 模拟远端分支和实际文件交换，不联网。它不证明 Windows 原生桌面测试通过；多轮实机套件用 `Invoke-QX-Acceptance.ps1`，可选独立安装 `-InstallTrial -Channel Candidate`，和日用更新相互独立。

`-Baseline01310` 请指向固定 `f1185b97c49a92789333bc72e0977942b2d551c4` 的干净独立检出下的 `QX-WhaleLife` 目录（`core.autocrlf=false`，`git status --porcelain` 应为空），不要指向可能有本机修改的日用 `qx-workspace`。
