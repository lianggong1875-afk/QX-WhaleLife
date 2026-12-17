# DSH World 0.8.10 → QX：离线迁移预检

这是针对 **DSH World 的发布数据形状**，并非 QX 自己的版本标记检查。源依据是 [World 0.8.10 固定 tag 的存储实现](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/lifeStore.ts)、[状态与回执类型](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/types.ts)、[回执写入分支](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/runtime.ts)，另外核对过 0.8.10 npm 包的编译实现和类型。格式与来源版本兼容不证明某个真实副本确由该版本写出。

## 可复现演练

Node 24，从 `QX-WhaleLife/`：

~~~sh
node migration-v07/dry-run.mjs --snapshot "$PWD/migration-v07/fixtures/minimal" --as-of 2026-12-15T20:01:00+08:00 --confirm-offline-copy --count-wakes
node --test migration-v07/dry-run.test.mjs
~~~

PowerShell 的 `--snapshot` 参数可用 `(Resolve-Path -LiteralPath '.\migration-v07\fixtures\minimal').Path`。合成样本得到 1 条待人工审核的待办候选、2 条去重后宿主唤醒回执、0 条已导入/可直接运行的动作。没有监听、联网、目标路径或写入方法。CLI 只向 stdout 输出有界 JSON，退出码 0＝完成报告、1＝数据拒绝/读取失败、2＝调用不合规；绝不把异常栈、目录名、记录名、日程、日期或明细返回。

## 放行和明确省略

- 默认不检查任何目录。若未来要预检自有快照，必须由本地操作者确认它是**停止宿主后复制的、独占可控的离线副本**。不要把运行中的 DSH profile、Horon、生产 QX 目录或正在改动的副本当作输入。本工具不打包或接触原实例，也不会检查/写入真实历史。手工执行时仅应把需要的两个允许文件拷到一个新目录。
- 严格允许 `life.json` ≤256 KiB；只有显式 `--count-wakes` 时允许 `life/wakes.jsonl` ≤512 KiB、≤2000 非空记录、每行≤8 KiB。不会遍历目录、寻找日记、读取 `activity/` 或 `compactions.jsonl`；这些文件可能含人物和工具输出、对话摘要、路径或错误信息，不属于本轮迁移。拒绝 `.horon`、非普通文件、链接和检测到的输入变化；不是用于攻击者可并发替换目录的安全沙箱。
- 原状态必须是 `version: 1`。只评估明确 `source: "plan"` 的单一未来 `alarm`，已到期、fallback、标题为空/过长/含控制字符均不进入候选。有 `delivering` 即不生成候选，不把 DSH 未知态回放到 QX。输入/到期时区都必须显式，日历日期严格校验。
- 唤醒记录仅按原始受控枚举计数，不迁移成经历，也不把“收到/开始处理”说成任务已经完成。旧 partner 私聊、费用、会话标识、复盘、问候、静默等待状态仅按字段存在性计数。聊天、日记、小屋、身份、模型配置、真实凭据、上游自研索引与 Horon/SQLite 均不读取；不存在自动迁移、持久写库或自动授权。
- 下一阶段如需真实导入，应另审清单、由所有者逐项授权，先在试验副本里建立可回退的事务、幂等映射和去隐私展示。此预检故意不返回含个人标题或可执行时间的数据。
