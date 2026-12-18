# 千星生活 QQ 正式切换与回退

> 本文是维护窗口的操作模板。公开快照与自动验收**没有执行正式切换**，未连接真实 QQ 账号或发送真实消息，也未调用付费模型。命令中的盘符路径、完整 SHA 和主人 QQ 号均为占位，须按实际环境替换；任何令牌、聊天正文和凭据不写入仓库。

## 0. 最终切换前（开发者已可完成）

1. 评审者确认最终 SHA；本地/远端回读一致，工作树干净。不要用分支名代替完整提交号。
2. 主人在已安装的千星维护工具先备份现有日用资料（菜单 8，备份不打包模型密钥；记住原程序 SHA/备份 SHA）。
3. 在候选源码目录运行只读准备；`Prepare` 检查 Node、干净 HEAD、跑迁移合成回归并生成聚合预检，不改 QQ：

```powershell
pwsh -NoProfile -File scripts/Deploy-QQProduction.ps1 -Action Prepare `
  -Repository 'C:\path\to\QX-WhaleLife' `
  -DataRoot 'C:\path\to\qx-data' -ExpectedSha '<验收确认的完整40位SHA>'
```

4. 先导到仓库外、尚不存在的暂存归档（不影响日用库/DSH）：

```powershell
pwsh -NoProfile -File scripts/Deploy-QQProduction.ps1 -Action StageArchive `
  -Repository 'C:\path\to\QX-WhaleLife' `
  -DataRoot 'C:\path\to\qx-data' -Owner '<主人QQ号>' `
  -Archive 'C:\path\to\qx-archive\legacy-qq.sqlite'
pwsh -NoProfile -File scripts/Deploy-QQProduction.ps1 -Action Verify `
  -Repository 'C:\path\to\QX-WhaleLife' `
  -DataRoot 'C:\path\to\qx-data' -Archive 'C:\path\to\qx-archive\legacy-qq.sqlite'
```

`Verify.ok=true` 才继续；核对入站、主人私聊、群聊数、`rewound`/`replayed`、附件实测 SHA 与最近入站时间。`Recent` 只供主人在本机查看最近连续性，不写日志、不入 Git。

## 1. 冻结旧回复者（正式切换当场）

目标不是关闭 DSH，而是让旧 DSH **不再作为 QQ 实际回复者**：

1. 新千星生活尚未启用自动回复：保持观察模式/未连接，先不要让它和旧 DSH 同时 reply。
2. 在旧 DSH QQ 窗口点暂停或断开 QQ 通道；若旧版只有停止插件入口，则仅停 QQ 插件，保持 DSH 窗口和数据原样开着。不要停止 SnowCat/OneBot 服务，不删令牌，不改旧日志。
3. 在旧窗口确认状态为暂停/已断开；主人先用本机只读方式确认没有旧 DSH QQ 出站在途。不要在双回复者可能同时在线时做“试发一条看看”。

这一步之后、启用新回复之前，是允许的唯一静默间隙；旧 DSH 进程和原聊天档案都保留。

## 2. 最后一次增量同步与核对

旧回复者暂停后立刻运行（`FinalSync` 缺少 `-OldResponderStopped` 会拒绝，以防在双方都可能回复时误操作）：

```powershell
pwsh -NoProfile -File scripts/Deploy-QQProduction.ps1 -Action FinalSync `
  -Repository 'C:\path\to\QX-WhaleLife' `
  -DataRoot 'C:\path\to\qx-data' -Owner '<主人QQ号>' `
  -Archive 'C:\path\to\qx-archive\legacy-qq.sqlite' -OldResponderStopped
```

它只做变化日志的幂等增量 + SQLite/附件核对。成功后确认 `ok=true`、`missingAttachments=0`，并再查看 `recent --limit 12`：最后几条主人原文与回复候选必须对应旧窗口刚刚的对话，不能有重复入站，也不能出现旧分支回复。随后把核对过的归档放到新日用数据根之外受保护的私人目录（例如 `C:\path\to\private-archive\legacy-qq.sqlite`），不要放进 Git checkout 或程序安装目录。

如果同步失败/中断：增量事务已回滚，旧回复者保持暂停，旧 DSH 档案原样可行；先修权限/磁盘/日志读取错误再重跑。不要删除旧记录来“重来”。

## 3. 启用新家住与唯一回复者

1. 用已验收的新版安装/维护工具把**经过评审确认的完整 SHA**安装到新家（按现行 `installer/README.md` 的更新流程；不在旧 DSH 根目录执行，不覆盖旧 DSH）。本次没有运行安装器。
2. 启动新家，在「QQ → 连接设置」使用已发现的本机接口，选择 `ws://127.0.0.1:3303`（不要选旧 DSH 的 3003；3303 的独立令牌只保存在本机设置/现有凭据里，绝不进入 Git、文档或迁移归档）。若发现卡有“已验证/本机”标记可直接选；没有独立凭据时界面会提示设置，绝不无令牌降级。
3. 保存：连接、主人 QQ 号（从主人现有账号资料/旧窗口核对，不在仓库保存原文）、本轮确认的模型配置。`主人私聊回复`、`保留历史上下文`、`生活资料召回` 开启；群聊默认仅记录或独立配置，不能把群消息混入主人私有记忆。预算默认留空（不限额外调用次数）；主人可在设置中自行设每日/每次预算。
4. 先保存为 `observe` 观察模式启动一次：确认仅连接成功、`get_login_info` 返回机器人与旧窗口一致、断线可重连、设置重启后仍在。观察模式不应产生自动回复、不应消费模型。核对无错误后，再在 UI 把主人私聊模式切为 `reply` 并保存/启动。此时旧 DSH QQ 仍暂停，新家是唯一实际回复者。
5. 首次正式联通由主人或受委托的维护者在真正的切换窗口确认“只收到一条回复”；本次自动化验收没有发真实 QQ，不把合成或观察模式冒充真实发信。若观察到双回复，立刻暂停新家并保持旧家暂停，按故障处理，不要两边继续试发。

任务中的“暂停”只停自动回复/恢复时不重放积压；“手动断开”保持连接配置并停止自动重连，直到用户手动连接。暂停/断开期间旧家不应被自动唤起。桌面生活与 QQ 主人私聊共用同一人格、统一长期记忆和生活资料，短期聊天上下文可分开；工程会话、群聊仍独立，QQ 不再另起一个助手。

## 4. 回退

- **同步失败、尚未启动新回复者**：新家保持观察/未启用，修归档后重试；必要时在旧 DSH 窗口点继续，恢复旧家为唯一回复者，DSH 从未被关闭。
- **新家已启用但尚未产生新日用消息**：先在新家 QQ 设置暂停并手动断开；确认新连接停止后，再在旧 DSH 点继续。不能反过来让两边同时 reply。
- **新家已经聊了一段**：先暂停/断开新家，再恢复旧 DSH 为唯一回复者；保留新家全部日用数据库、归档和日志，不把新库文件覆盖旧库。过渡期新聊可在之后由前向修复导入，不删除任何一边证据。
- 旧聊天档案、旧插件/提示词、SnowCat 数据和旧 DSH 窗口全程保留；不需要同步整套旧插件/提示词，也不自动开启真实回复或付费模型。

## 5. 凭据与验证边界

- 3303 只做只读在线状态/账号核验；`get_status`、`get_login_info` 成功账号一致不等于已发过消息。
- 未实现自动从 3303 补历史；OneBot 只适合接收切换后的增量事件，不能据此声称补全了旧聊天历史。
- 任何密钥/真实 QQ 文本都不进 Git；归档始终是本地文件。报告仅列聚合数字、SHA 和 ID 类型。
