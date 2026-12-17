# WhaleLife 原生档案选择 → 千星私人记忆

固定上游：WhaleLife 1e68207c3e7322013bb1d575ffbcf9e8471091aa。

| 来源（相对原生 memory 根） | 真实作用域 | 本次处理 |
| --- | --- | --- |
| facts.md | 原生全局共享，不能证明属于千星或这一个人 | 不自动读取、不复制、不修改。先从原生档案核对并只挑本人愿意保留的条目。 |
| sessions/<web ID>/knowledge/state.json 中 facts.text | 会话独立事实，原生最多 100 字符；修订、更新者和更新时间有记录，写入时人格没有可信标记 | 仅在用户明确选中、服务端确认当前千星本机私聊后预览。候选，批量确认不会生效。 |
| 同一 state.json 中指定的 summaries.<ID> | 同一会话的派生摘要。原生 summaryState 检查输入修订、排除项及原有投影 | 只读点名的摘要；不查其他会话、不猜测人格、已知外部或插件来源不引入。作为待审历史，不变成事实。 |
| sessions/<同一个 web ID>/summaries/<ID>.md | 旧摘要；归属取原生 summaryPath 转出的固定会话路径 | 只在原生摘要状态允许读取旧档且归属匹配时采用。不读全局 summaries，也不读取其他会话摘要。 |

## 接入既有流程

千星桌面「记忆管理 → 再导入一批记忆 → 查看本会话旧事实」只预览当前本机千星私聊的独立事实，不读共享 facts.md 或其他会话。保存后进入待确认；程序会复核原件及会话是否变化，原生记录不被改写。摘要选择仍是给本机维护者用的离线适配，未接成自动导入。

- 原生插件的可公开接口是 ctx.memory.localFacts(session)。服务端确认当前人格和私聊作用域后，将返回值交给 whaleLifeLocalFactFile(session, snapshot)。它返回现有选中文件形状或空值，不写库；不要接受表单自报的 facts、session 或来源。
- 可以访问固定宿主内部 Memory 和 MemoryEngine 的本地迁移工具用 readWhaleLifeSelection({memory,engine,session,localFacts:true,summaryIds:[…]})。只传用户选定的会话及来源，不把这些能力暴露给网页查询或模型；该接口不会初始化宿主、扫其他会话、读全局 facts、写原件或调用模型。
- 返回的 files 交给已有 memory.preview(files)，显示候选、跳过原因和来源。核对后以同份文件和摘要调用 memory.import(files, preview.digest)。之后仍要在现有候选页逐条保留，才会进入当前记忆；同源修订不会偷偷覆盖已生效条目。
- 撤回该批次用现有 memory.withdraw(batchId)。不改原档、不影响既有 QX 记忆；相同批次重放不重新启用。迁移只转候选，不自动压缩、上传或出款。原始会话、共享资料、历史修订仍留在原地。
- 原生全局事实若确需引入：用户自行挑选本人条目，用现有「私人记忆 → 选择资料 → 预览 → 确认」导入经历 JSON；每一条应写明原始共享出处并显式设 status 为 candidate（例：{"kind":"history","status":"candidate","source":"WhaleLife legacy-global · facts.md 第 3 行","text":"你核对过的原句"}），不要把完整 facts.md 当已确认私人事实导入。

验证：Node 24，在项目根运行 node --test migration/whalelife-import.test.mjs。设置 QX_PINNED_WHALELIFE 指向指定版本源码，可追加固定上游 Memory/MemoryEngine 的实际写入与读取夹具。全部使用合成事实、摘要与临时库，不读日用目录。
