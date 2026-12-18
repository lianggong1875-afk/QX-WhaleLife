# 旧 DSH QQ → 千星生活历史迁移器

`legacy-qq-import.mjs` 只读旧 DSH v4 会话和本地附件，把**主人私聊、群聊、出站候选、撤回分支与媒体关联**写成独立 SQLite 证据档案。它是本地历史资料，不是第二套长期记忆；不联网、不调用 OneBot、不调用模型、不改变旧库或旧进程。

## 环境

- Node.js ≥ 24（内置 `node:sqlite` 与 `node:zlib` zstd，无新增 npm 依赖）。
- 只读取 `--data-root`；写目标只能是显式 `--out` 指定的归档文件。原始日志、附件、私人会话文本都不入 Git。
- 测试只用 `os.tmpdir()` 下的合成语音/图片与会话。

## 命令

```powershell
# 只读预检：只打印聚合数字、哈希和 ID 类型，不写归档
node native-life/migration/legacy-qq-import.mjs preflight --data-root 'C:\path\to\dsh-data'

# 首导：原子创建新归档；已有目标会拒绝，不覆盖
node native-life/migration/legacy-qq-import.mjs import --data-root 'C:\path\to\dsh-data' --out 'C:\path\to\archive\legacy-qq.sqlite'

# 增量：只重扫压缩字节 SHA 变化的日志；每 session 事务替换，幂等
node native-life/migration/legacy-qq-import.mjs incremental --data-root 'C:\path\to\dsh-data' --out 'C:\path\to\archive\legacy-qq.sqlite'

# 核对 SQLite、平台 ID 唯一、标签和附件实际 SHA-256；有错非零
node native-life/migration/legacy-qq-import.mjs verify --out 'C:\path\to\archive\legacy-qq.sqlite'

# 最近主人私聊（按 occurred_at 升序，供新会话续聊的有限上下文）
node native-life/migration/legacy-qq-import.mjs recent --out 'C:\path\to\archive\legacy-qq.sqlite' --limit 12

# 按需查原文；默认只查主人私聊，也可显式查群或别的主联系人
node native-life/migration/legacy-qq-import.mjs history --out 'C:\path\to\archive\legacy-qq.sqlite' --query '关键词' --limit 30
node native-life/migration/legacy-qq-import.mjs history --out 'C:\path\to\archive\legacy-qq.sqlite' --type group --conversation '群号' --limit 30

# 为现有统一记忆生成去重/冲突复核计划；不写任何记忆库
node native-life/migration/legacy-qq-import.mjs memory-plan --out 'C:\path\to\archive\legacy-qq.sqlite' --existing 'C:\path\to\unified-memory-export.jsonl' --plan-out 'C:\path\to\archive\memory-plan.json'
```

`recent` 只输出有限条主人私聊，不把全部历史灌入系统提示。新家接管后，将 `recent` 结果（或其中尾部数条）作为历史连续性资料加载到自己的短期上下文/统一记忆检索，而不是继续使用旧工程提示词。

## 迁移语义

- **身份**：仅 `user/message.source.kind=user` 且 `identity.channel=qq` 是 QQ 入站。`speakerId`、`conversationType`、`conversationId`、`accountId` 全从结构字段来，正文首要来源头仅作展示剥离。
- **时间**：保留 `source.sentAt` 为 `sent_at`，事件时间统一 ISO UTC 为 `occurred_at`；保留 `sourceSeq`、`activeSeq`、`turnId`、`sessionId`、DSH message id。
- **平台重复**：`in:<accountId>:<type>:<conversationId>:<platformMessageId>` 为入站唯一键，同 ID 重复不产生第二条。正文相同但平台 ID 不同不删，只计入预检重复候选。
- **rewind**：只把 `user/message.source.kind=dsh-rewind` 的 `surfaceOp.replace` 当撤回/分支控制；developer/system 压缩替换不处理。被覆盖原消息保留证据并标 `rewound`；后续同文 generic-user 副本归并回原平台消息，`replayed=1`、最终 `status=delivered`、`branch_status=active_branch`，不新增入站。旧分支 assistant 被覆盖的排除出最终回复候选。
- **assistant**：只做 completed QQ turn 的最后一条非空文本候选；`delivery_status=legacy_generated_candidate_unconfirmed`。没有 OneBot 平台回执，绝不声称已送达。error/interrupted/无最终文本不入。
- **旧出站图**：`qq_send_image` 按 callId→result 关联；结果明确“已发到”才标 `legacy_claimed_sent`；失败/未确认只留审计。兼容外部绝对路径、`room` 相对路径、`room/表情` 下省略扩展名的表情。
- **入站附件**：recall 上下文按 `forMessageId` → 入站 DSH id，`sha256` 原件必须实际存在、长度与哈希一致。原始引用块保留为 `quote_json`；无闭环的引用不伪造被引消息。
- **压缩**：不迁旧系统/工程提示词、开发者控制、工具回执全文和后台事件。旧日志保持原样，允许以后有证据时扩展解析。

## 表与证据

- `messages`：规范消息，包含角色、方向、来源类型、身份、正文、平台/DSH ID、双时间、session/turn/seq、状态与撤回分支、引用 JSON、交付标签。
- `attachments` / `message_attachments`：唯一 SHA、方向、原件绝对路径、字节数、媒体类型、核对状态；消息↔附件按位置关联。
- `sources`：每个日志的相对路径、压缩 SHA-256、帧数、事件数、更新时间（增量游标）。不使用派生库 `nextSeq`。
- `sync_audit` / `meta`：导入/增量时间与变化行数，schema 版本和主人 ID。没有长期人格、记忆文本、工具状态表。

## 与统一记忆的衔接

`memory-plan` 仅把主人 private 活跃入站文本作为**候选证据**：

1. 规范化后与导出已有统一记忆完全等同：`skip_duplicate`，只引用已有 ID。
2. 与已有条目高度近似或出现喜欢/不喜欢等对立表达：`review_conflict`，带旧/新文本供复核，绝不自动覆盖旧记忆。
3. 其余：`suggest_distill`，交现有统一记忆导入/蒸馏流程决定是否归档、以及归到哪个人格/生活档案；本模块不写第二套长期记忆。

附件、全历史原文留在证据档案中按需查询，不直接变成记忆。记忆候选去重不是对事实真实性的最终裁决；冲突必须由统一记忆流程结合来源时间复核。

## 失败恢复与核对

首导以 `.tmp-<uuid>` 写入，COMMIT 后 rename；任何异常删除临时文件，原目标不受影响。增量在 `BEGIN IMMEDIATE` 事务中完成，异常 `ROLLBACK`。`verify` 检查 SQLite 完整性、外键、消息唯一键、候选标签、每个关联附件的实际 SHA 和字节数。失败时旧归档可用；修复源或环境后重跑增量即可。正式切换流程见 [部署与切换](../../docs/QQ-DEPLOYMENT-SWITCH.md)。
