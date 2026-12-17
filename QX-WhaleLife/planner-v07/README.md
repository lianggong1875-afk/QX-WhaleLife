# World 自主规划与日记草稿（0.7 验收子模块）

这不是“已经执行”的工作流。由经过授权的本机宿主提供模型回调，输出经严格 JSON 契约校验，存为一个可以接受或拒绝的建议。此模块没有账户、联网、文件读取、命令和执行活动的权限。现有 World 的计划、实际收据和传统日记仍分别负责自己的权威状态。

## 宿主接线

- `createLocalPlanner(absoluteDbPath,{invoke,now,timeoutMs,dailyCalls,monthlyCalls})` 默认每 UTC 日最多 2 次、每 UTC 月最多 20 次，包含未确认、取消及非法输出，不是供应商账单。所有宿主会话共用 SQLite 同一预算，任意时点只准一张在途收据。每项最多按 384 输出 token 请求模型，传输层还需实际限制输出大小、连接时长和重定向。原始模型响应、用户内容或来源网址不记入错误日志。
- `settings(scope)` 返回 `{enabled,rev}`；用户明确同意后才可提交 `{enabled,rev}`。`scope` 必须来自当前已认证的私人会话，不允许模型、任意用户输入或其他会话选择。模型能力由宿主在自己的可信配置里固定，模块不接受来自调用数据的网络 endpoint 或密钥。
- `run({scope,kind,windowKey,evidence,signal})` 使用每作用域、每日或每时间段稳定窗口。输入 `kind` 为 `plan | diary`；`evidence` 是宿主从 World 获取的真实事件 `{id,kind,at}`，不是浏览器提交的宣称。支持 `owner-completed | became-due | became-missed | local-review | owner-scheduled`，最后一类不能直接作为日记证据。过去七天最多提供十二条；模型只见化名、时间和类别，真实记录 ID、标题、文本、网址、设备、群组与工程信息不出现在模型输入。
- 回调收到 `{scope,purpose,system,input,maxOutputTokens,signal}`；scope 只给宿主查绑定，`input` 才是模型数据。调用队列和预算提前持久化，收据状态 `pending | uncertain | discarded | invalid | proposed | accepted | rejected`。发生异常超时、宿主退出或租约失效后，不自动重发相同窗口；也不退款。时钟回拨不会恢复已用额度。极端时钟回拨可以让在途锁保持到时钟赶上，默认宁不继续发。
- 成功规划是 `{type:'local-plan-draft',actions:[{kind,title,delayMinutes}]}`，只允许本机事先列出的四类低风险候选，5 分钟到 24 小时内的建议，不执行。成功日志是 `{type:'diary-review-draft',receipts:[{id,kind,at}],modelReflection}`。事实字段来自真实收据；模型只选择可见收据，并附**不作为事实**的想法。禁止自动把文本回写长期记忆、日记或另一次模型输入，也不允许执行标题/想法。前端用 `textContent`。
- `list(scope)` 只列当前作用域近 20 张。 `review(scope,{id,revision,action:'accept'|'reject'})` 用版本保护处理态，只改变草稿状态，不是自动授权模型执行。应用拆为实际执行与草稿拒绝时，不能把 `accepted` 当 `completed`。
- `createPlannerScheduler(planner,{next,now,timers,onResult,onError})` 由可信宿主用 `next(now)` 判定是否有一个可用、非勿扰、会话明确且低优先级的世界唤醒，返回 `{scope,kind,windowKey,dueAt,evidence}` 或空。更新设置、进入/退出作业和确定会话变化时调用 `.arm()`。退出顺序先定时器 `.close()` 再 planner `.close()`。任何已保存收据的调用不能因恢复、睡眠或唤醒再发。程序不运行时没有系统级后台唤醒。

## 直接复用和测试

实际移植 MIT DSH World 0.8.10 固定提交的 `alarmTimer.ts` 为 `alarm-timer.mjs`，保留分段计时、壁钟重读和错误退避；版权与 MIT 全文见 `UPSTREAM-MIT.txt`。寿命、预算、数据库、证据权限和每日会话绑定是 QX 新增，本模块没有移植 DSH Agent、工作区访问、模型 SDK、微信或通知。

`node --test planner-v07/planner.test.mjs`。使用合成收据、本机 HTTP 模型替身、可注入时钟和一次实际停止的测试子进程，覆盖授权、隔离、无真实请求、收据式日记、预算、并发、防重发及退出。模拟测试不是人格文风、Windows 托盘、真实模型或计费验收。
