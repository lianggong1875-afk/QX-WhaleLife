# 个人资产继承：本机操作和核验

本工具不会连接云端或付费模型，也不会把内容注入记忆、聊天和工程环境。以下命令从**固定提交的完整项目源码根目录 QX-WhaleLife** 运行，需 Node.js 24。CLI 随源码交付，不是网页 API、安装器或可自动调用的插件。只处理自己有权保留的内容，不要选择整个账号目录。源和目标必须是两个互不包含的本机目录。

## 先选通道，再选资料

- **只有普通文件**：桌面私聊选千星 → 千星·生活资产 → 搬家与继承。选旧家资料夹、查看文件和跳过数，确认所选条目。中断可以重选同一目录继续同一批次，不传完整资料包。浏览器目录选择器不等于系统路径检查，不能核验 NTFS 链接，也不能对活动的 SQLite 做一致快照。
- **包含数据库或需要严格路径检查**：统一走下面的本地 CLI。旧 DSH 如果可以，先正常停止写入以获得跨文件一致的目录视图；不要手工拿走 WAL 或删锁。CLI 支持活跃且配套完整的 WAL，但不同文件不承诺同一时刻。**目标 QX 先正常退出**，打开着的目标或异常锁一律不绕过。
- 同一来源建议始终用同一路径、同一入口。浏览器按资料别名，CLI 按所选绝对目录算来源摘要；不同别名或入口算不同来源，可共用相同字节但仍保留不同原始位置。重新导入只增补新增、变更条目，不根据源里消失的文件自动删除旧记录。不同旧家不要套用同一别名。
- 旧源和未确认内容不被覆盖。预览会将**通过过滤**的内容先暂存到目标的本地库，未确认的内容不会进入可见资产集。它不是纯内存扫描，也不是加密保险箱。能读取该用户目录或运行同权限程序的人可能读到内容；不要把库、源、预览 JSON、真实文件名提交 Git。

## 先用合成目录验收（PowerShell 示例）

示例为占位路径，确认前先替换为**隔离目录**。新建的独立目标只用于工具验证，不能直接当作 WhaleLife 主数据根。在目标机验收后如需集成，先由 0.13 以独立数据目录初始化、再正常退出，在人工核对过的 `--data` 目录（有 `native-runtime.format`，不是 `host`、程序目录或旧 DSH 目录）执行同样流程。不要碰正在验收的 0.12 数据根。

```powershell
$src = 'C:\path\to\drills\legacy-home'
$dst = 'C:\path\to\drills\assets-vault'
$cli = '.\assets\import-cli.mjs'
$p = node $cli preview --source $src --target $dst | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '预览失败，不确认' }
$p.summary | ConvertTo-Json -Depth 8
$p.skipped
$p.items | Format-Table kind,size,warning,name
```

预览可能包含相对文件名，不公开转发。`skipped` 按原因汇总，不把可疑文件名写入错误报告。`filtered-fields` 代表过滤字段或配置白名单投影，`projected-tables` 代表逻辑表导出，`recovered-jsonl` 表示仅继承 World 活动／唤醒日志中未损坏的行，均需核对。原始损坏行不复制，原文件不改动。`sqlite-incomplete-sidecars`、`sqlite-journal-active`、`sqlite-unavailable` 等表示没有获得可核验的数据库导出，不能算已迁入。未知表、超大文本、损坏相册都需要留原件复核。若选择性迁入旧相册，记得选图片**和**同目录索引；选择小屋时连同状态与活动文件一起选。

```powershell
# 仅示例：挑选两种文件类型。按本次实际需要筛选，也可回到桌面逐条勾选。
$chosen = @($p.items | Where-Object { $_.kind -in @('markdown','text') })
if ($chosen.Count -eq 0) { throw '未选择内容' }
$ids = $chosen.id -join ','
node $cli confirm --target $dst --batch $p.batchId --digest $p.digest --ids $ids
# 已逐项核对、全部有权保留时，可用 --all 替代上方 --ids $ids；二者必须且只能选一个。
if ($LASTEXITCODE -ne 0) { throw '没有完成确认' }
node $cli report --target $dst --batch $p.batchId
node $cli audit --target $dst
```

`verified:true` 只表示选中的**暂存版本**已按内容摘要重读核验后提交；源在预览后有变动，仍提交当时看到的版本。`report` 是历史回执，不是本次健康检查；`audit` 重新核验所有当前活跃的唯一内容。选择损坏、状态过期、并发覆盖、确认摘要不符会失败，不会部分发布。超长 ID 列表可能受 Windows 命令行长度约束，改用桌面逐项勾选或分小目录演练，勿为绕过长度限制盲目全选。

## 中断、撤回与清理

```powershell
node $cli list --target $dst
# 将 $id 设为自己核对过的 batchId。根据状态选其中一条，不要整段顺序执行：
# open：重选同一目录，重新检查，已完整暂存的同名同内容自动复用
node $cli preview --source $src --target $dst --resume $id
# preview：重新读取摘要，再按上方流程确认
node $cli show --target $dst --batch $id
# open 或 preview：放弃当前暂存，不再确认
node $cli cancel --target $dst --batch $id
# committed：只撤回此批实际变更，保留更晚修改，恢复可校验的上一个有效版本
node $cli retract --target $dst --batch $id --yes
node $cli audit --target $dst
# 仅回收过期暂存及数据库空闲页，不删当前或可回退对象
node $cli cleanup --target $dst --yes
```

预览开始后标准错误流给出批次号，突然终止也可用 `list` 找到。单个数据库投影整组提交或回滚。CLI 会在封存前复核扫描过的目录和已读取的普通文件；期间发生保存、删除、增添等可观察变化时不封存（`source-changed`）。活跃库仍按各自的 SQLite 读取事务导出，不保证所有文件是同一时刻。重扫时，已暂存文件缺失（`source-changed`）、同名内容或过滤状态改变（`source-conflict`），请恢复原目录和文件后重试，或取消暂存、重新预览。桌面的“预览已上传部分”只封存现有快照，不会重扫目录；封存后不能续传该批次。

同一旧屋有大小写或 Unicode 归一化重名时，资产库保留各自的文件；世界只暂停显示冲突项，不猜选哪个文件。如果冲突的是小屋状态，该屋暂停编辑，也不会显示成可新建的空屋。其他旧屋仍可用。可撤回冲突批次，或在隔离源里整理后再导入。

撤回不删除原始源、回执和另存的本机编辑；相册、信匣等按当前引用判定可见性。见 [相册](gallery.md) 和 [世界导入](WORLD-IMPORT.md)。每个所有者至多 16 个未确认批次、累计 2 GiB 暂存额度；48 小时未活动的暂存在重新打开、开始新批次或清理时过期，无后台定时任务。

## 兼容性、权限与代码入口

- `assets/vault.mjs`：共用 `qx-assets.sqlite`，`ax_*` 表。单一所有者内按 SHA-256 存储，每块不超过 1 MiB。每条来源引用绑定所有者、来源和保留原始拼写的相对路径；旧引用 ID 继续有效，预览摘要覆盖元数据、内容哈希、所见前版和跳过列表。新版本确认前核对上一版；同源同名同内容不会凭空多添版本。撤回一个来源不影响另一来源。先同步提交所有本地引用，再让图库、日记和世界读取。暂存与撤回会使用 SQLite 事务日志，应保留足够临时空间。`db` 句柄供可信主程序内部共用，非沙箱、非公开插件权限。
- `assets/asset-format.mjs`：单批 ≤1 GiB、最多 20,000 项；文件 ≤64 MiB，文本 ≤16 MiB；拒绝链接、保留名、路径穿越、明显凭据、缓存、调试日志和旧可执行选项。JSON/JSONL 覆盖隐藏重复键、过滤敏感字段并重新编码，哈希针对**保留版本**，不承诺原始排版逐字节相同。Markdown、TXT 以 UTF-8 验证。配置只导入允许的平面标量，不执行旧命令。PNG/JPEG/WebP/GIF 需满足特征和尺寸限制（每边 ≤16384，≤2500 万像素）；WAV、MP3、OGG、FLAC、M4A、WebM 检查容器。不是完整解码器，也不是万能隐私识别，无法识别所有自定义字段、画面和录音中的个人信息。不能将迁移确认当作上传、仿声、训练或付费调用许可。
- `assets/sqlite-snapshot.mjs`：命令行只打开本地普通文件。主库与侧文件拒绝链接。存在配套 WAL/SHM 时使用 SQLite 只读连接和单读事务，先 `quick_check` 再投影，未提交写入不计；活动源的 SQLite 自身可能维护共享内存读锁。无侧文件的静态库使用只读 immutable，前后核对文件身份、长度和时间，发现侧文件或变化则丢弃投影。活跃回滚日志或不完整 WAL 配套暂不支持。不复制整个数据库、DDL、触发器、视图、授权表、已删除页，也不向本机恢复旧插件。
- [DSH World 相册 v1](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/photos.ts)：选择包含 `photos` 的上层，`photos/album.sqlite` 逻辑导出为同名前缀下的虚拟图片与 `index.json`，图片逐张验证长度、尺寸、类型与摘要；与已有图库共用内容。普通库仅投影代码中 `safeTables` / `safeColumn` 明确支持的记录、日记、活动等表列为 `qx-sqlite-v1` 数据 JSON；不兼容的 BLOB/模型需另写适配，不把私聊历史默认当作人格记忆。
- `node --test assets/tests/vault.test.mjs verify-v13/independent.test.mjs`：合成资产、选取、双进程断点、双线程竞争、真实 SQLite WAL 读隔离、篡改、中途写失败、源路径、匿名配置与 CLI。`node assets/tests/vault-volume.mjs` 是**独立可选**的 412.7 MiB 合成 PCM 试验，建议至少 1.3 GiB 临时空间，不作为低空间设备的默认步骤。测试不代表已接触真实旧屋、Windows、用户账户或生产更新。

