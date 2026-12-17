# 千星搬家：合成验收和本机试迁

当前不是生产迁入。已发布的候选不替换你的安装；不接通旧 DSH 闹钟、不发消息、不调用付费模型。Windows 在用户提供的记录中已运行 0.8.0；本次云端没有读取或更新这台电脑。

## 先跑合成闭环

PowerShell 7.4+、Node 24+，在本项目目录执行，父目录是明确选择的本机固定盘可写目录：

~~~powershell
pwsh -NoProfile -NonInteractive -File .\move-v10\Invoke-QX-Move.ps1 -Action Demo -Spec 'D:\QX-独立试验'
~~~

这条命令不启动宿主、不读私人资料，建立并清理整个一次性合成账本。可用 `verify-v10/test-native-move.mjs` 进一步复跑真实固定 WhaleLife 登录、原生聊天 WebSocket 和本地 SSE 模拟模型。验收工具不打开模型的公网接口。

## 真实本机验收要分两条路线

**程序升级检测**和**人格资料导入**相互独立。程序升级先在全新本机 D 盘试验根运行 [Windows 试验入口](verify-v10/windows-acceptance/README.md)，用准确分支 SHA。分别选择 `-BaselineVersion 0.5.0` 或 `0.8.0`；安装器在隔离试验中固定 `-NoShortcut`。不要向现用安装套用此操作。旧模型配置、源码修改和私人资料都不归清理程序。

**资料盘点**：把运营方明确允许的离线导出放在隔离目录。用 [只读盘点器](migration-v10/windows/README.md)，只报告结构、类型、数量、时间范围和阻塞项。Horon 等没有正式获准导出的来源保持未验证；工具不会打开其数据库。盘点报告建在本机，不提交 Git。

## 隔离验收顺序

全部路径必须是明确选择的绝对普通本机路径，不是符号链接、junction 或共享盘。以下以同一父目录中 `qx-move-native-demo`、`qx-move-trial-demo` 为例，后缀一致；禁止套在现用安装、DSH 或源目录内。

1. 启动空白原生试验根：`node native-runtime/start.mjs --upstream <固定宿主绝对路径> --data D:\QX-独立试验\qx-move-native-demo`。保持命令窗口。用端点输出中的本机 URL 打开原生网页；在当前 QX 私聊查看本机绑定标识（操作者可通过已登录会话的 `POST /api/session/current` 空 JSON 回执取 id）。不要编辑数据库字段。未经绑定时聊天不会向模型发送。
2. 准备独立授权清单、UTF-8 JSONL 和本机 `spec`；合成示例见 [账本说明](move-v10/README.md)。授权清单由人独立核对实际来源与私聊标识，不能从 JSONL 自报的权限产生。需要把已核对的 DSH World 离线计划提为候选时用 `WorldCandidate`；它最多生成一条推测性候选，不迁移闹钟，也不会把计划视为已约定。
3. 方法顺序：`Preview` 列出每条的可选／仅档案／不允许／格式问题；`Review` 把明确选择写为不可覆盖的本机独立清单；`Init` 创建空账本和本机封签回执；`Import` 用原包、审批清单和本机封签导入；`Status` 核对批次与每条去向。一般只需换 `-Action` 和适用确认值，具体字段见下表。
4. 用 `Activate` 指定已填的固定本机模拟服务 `http://127.0.0.1:PORT/v1` 和已审批次，再在桌面/浏览器用两个本机模拟模型分别看首次续接与换模型情况。该回环服务必须是独立核对的离线模拟，不得是通往外部或付费模型的代理。试验根强制只发当前消息和本机批准的资料，不回放宿主旧摘要、历史、图片、工具或系统激励。已撤回的旧模型复述保留在可查历史里，但不会继续进入该试验的模型请求。
5. `Retract` 只撤确切批次；再次核对当前射影为零、原文件不变，后来单独写入的资料不受影响。退出仍用本机控制台的 `stop`。不手动清锁，不把已经接触个人数据的试验根转回普通环境。无外部自动消息、真实提醒调度或正式迁入。

### 操作者本机规格（所有值都是本机选定，不是服务授权）

| Action | spec 所需字段 |
|---|---|
| Inventory | 盘点器的独立 spec；见盘点说明 |
| WorldCandidate | snapshot、asOf（含时区）、source、output；confirm = USE_OFFLINE_WORLD_EXPORT_ONLY |
| Preview | authority、bundle |
| Review | authority、bundle、selected（预览 ID 数组）、review（新文件路径），可选 reviewId |
| Init | authority、bundle、target、sealReceipt（新文件路径）；confirm = CREATE_EMPTY_ISOLATED_TRIAL |
| Import | authority、bundle、review、target、sealReceipt；confirm = IMPORT_REVIEWED_BATCH_ONLY |
| Status | target、sealReceipt |
| Archive | target、sealReceipt、batches、query，可选 limit；confirm = SHOW_PRIVATE_ARCHIVE_ON_THIS_TERMINAL；仅本机显示，勿上传 stdout |
| Activate | nativeData、target、sealReceipt、batches、endpoint；confirm = ATTACH_TO_ISOLATED_LOOPBACK_TRIAL |
| Retract | target、sealReceipt、batchId；confirm = RETRACT_EXACT_BATCH_PRESERVE_LATER_RECORDS |

用 `pwsh -NoProfile -NonInteractive -File .\move-v10\Invoke-QX-Move.ps1 -Action Preview -Spec <实际独立 spec 绝对路径>`。其他步骤同法。工具不会修改同名已存在的操作回执文件。别把 seal、来源标识、模型配置或私人 JSONL 放进 Git。

## 暂停试迁资料，不删除账本

仅作用于已封签的隔离试迁账本，不能用来激活正式目录。用 `Status` 先查看 `projection.revision`；将该数字放入操作规格的 `expectedRevision`，同时保留 `target` 与本机的 `sealReceipt`。

| Action | confirm 字段 |
|---|---|
| PauseProjection | PAUSE_ISOLATED_PROJECTION |
| ResumeProjection | RESUME_ISOLATED_PROJECTION |

暂停后，下一次新组装的试迁请求不再从账本获取资料。手动查档仍可用，原记录及续接上下文并未删除；重启不会自行开回去。恢复只重新显示有效且已核准的资料，已撤回批次不会复活。并发的旧版本操作会被拒绝，请重新运行 Status。已发出的请求无法追回。

第一次切换使隔离账本的数据版本升为 2：旧程序会明确拒绝读取该账本，而不是在降级时误将暂停取消。确需切回旧程序且仍要使用迁移试验，请使用另一个新隔离根按旧版格式重做试验；不要强改数据库版本，也没有必要备份或修改现用 Windows 安装。
