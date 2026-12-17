# 本机工程桥的任务取消与未确认状态

继续使用 0.8 既有的隔离 SQLite 任务交换和本机 Runner CLI。Runner 仍只有 `claim` / `complete`，没有执行命令、文件权限、记忆访问或代替 DSH/用户开始工作的能力。接收端拿到 `isReplay:true` 时不得重跑；只能返回已有处理回执或人工核对。不要把此层称作真实 DSH 原生插件。

| 当前状态 | 所属会话允许的动作 | 含义 |
|---|---|---|
| queued | 主人可撤销 | 尚未领取；只有此状态可取消 |
| cancelled | 主人可重复读取/查询 | 已在领取前取消；不会再入队 |
| claimed | 读取；人工确认后可冻结为 uncertain | 已领取，结果未知；即使宿主重启也不会再发给新的领取人 |
| uncertain | 归档查询；不得自动重试 | 报告未能核实，或主人冻结未知状态；不是成功，也不是确保工作已停止 |
| succeeded/failed | 归档查询 | 执行端报告，不是独立证明 |

宿主调用：`exchange.status(scope,id)`、`exchange.cancel(scope,id)`、`exchange.markUncertain(scope,id)`。后两项需要本机权限会话与用户明确操作，不能暴露给窄 Runner token 或自动对话。结果新增 `terminal/outcomeKnown/outcome/canCancel/canMarkUncertain`；`owner-control` 表示取消或主人冻结。若用户冻结未知状态，之后提交的晚到执行回执会返回冲突，不会覆盖其终态；保留执行端独立档案供人工核对。状态即使断开 Runner 也可通过宿主按作用域查询。

升级在 SQLite 单事务内将原状态约束扩展为包含 `cancelled`：保留全部租户、任务、领取键、既有回执和时间；表结构有未知改动直接拒绝。程序回退至 0.8 时仍不会领取已取消行，旧界面可能仅显示状态英文。恢复更旧数据快照则可能重新带回曾取消的任务，必须人工核对，不可直接上线。

验收：`node --test services-v07/services.test.mjs services-v07/task-exchange-owner.test.mjs`。覆盖旧 CLI/本机 HTTP、旧数据库迁移、持久重开、跨会话拒绝、真实两个进程争夺任务且只有一方获胜、新状态见证和 Runner 无主人控制路由。合成数据，不发送真实任务。
