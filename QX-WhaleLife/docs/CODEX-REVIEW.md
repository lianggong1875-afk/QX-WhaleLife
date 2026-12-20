# Codex 独立复审交接：QX-WhaleLife 0.14.0

> 本分支仅供独立复审，不合并、不发布、不更新日用。下文分列续修候选与此前各阶段的证据。

- 审查原点：`347b7e8cb36c07ff303f48a4aa448cc8eacf6a98`。
- 开发起点：`0324cf70148266bb941b44432d48e66b0f7490f4`，较审查原点仅新增许可说明和许可文本，无产品逻辑改动。
- 配对宿主：`f80f6b17af2feb4ebc73c76a6f103d69a82adb03`，树 `6cdd04ec65c2685c36bbc0861964d4ee6344805f`。本轮不改主干、不更换日用。

## QQ 日程 P1 续修

在此前草稿 `a175bd1` 上，真实 Windows 配对宿主接收合成 OneBot 消息：结构完整的模型提案把否定、小说转述及同轮收回都实际写进 World；用记忆整理误判「我没说取消」还会把确实存在的日程改成取消。数据库写入都在重启后保留，不能靠工具格式或状态回执判断意图。

- 日程拟稿与实际操作分开。QQ 模型只拟现有命令，回复显示「还没改动日程」；绑定主人从 QQ 私聊单独发送明确命令，才走原 World 事务。已有功能保留：创建、改期、取消、同名拒绝、防重，以及半点等完整时间。拟稿和明确命令共用同一目标口径，同名自动回顾、自主计划不算普通约定。执行明确命令不发模型请求。
- QQ 记忆整理不再顺带写 World。仍有关联有效日程的记忆不作为本轮可修改目标，其余正常记忆整理保留。桌面工具和千星的自主念头、调度不改动。
- 独立 Windows 还复现了候选中普通记忆取消已经成功、回复却被旧引用检查拦掉的问题；只有无效目标且属于受保护日程的拒绝才给固定说明，成功整理继续原有续轮与撤回保护。明确取消确认落库后，从同一条可信原话同步唯一关联的承诺，仍不发模型请求。无法唯一关联时保留记忆；不会用相似标题改多条。此前零额度取消留下旧承诺的行为也由此覆盖。 同轮若既处理普通记忆又拟日期，纯本地草案不依赖已失效的旧召回；与旧资料相关的模型正文仍执行原来的撤回检查。
- 从自然语言到拟稿仍由模型判断；测试故意提供错误模型提案。这只能证明误判不落库，不能证明模型不会理解错。未连接真实 QQ、未调用真实或付费供应商。不增加依赖、数据库、配置开关、配对宿主或发布渠道。

- 与此前草稿相比：JS/TS 生产代码 39,425 → 39,483 行，195 个生产文件不变；循环复杂度总数 21,575 → 21,591，长函数数量不变，静态环仍为 0。删除模型日程直写、QQ 语义到 World 的写入旁路及其无需再运行的续轮；新增只读拟稿与真实已存在日程的关联筛选。

- 程序候选 `f63c55a846ae2c701f6acf253c655f695b778687`，树 `895d034534cdd40deee6994c9a4a131b5b561c9d`，本报告提交只更改说明与验收记录。配对宿主仍是 `f80f6b17af2feb4ebc73c76a6f103d69a82adb03`。
- Linux Node 24.24.0：QX 回归 712 通过 / 0 失败 / 24 跳过 / 0 TODO。真宿主 QQ `--owner-read` 113 个回环请求、51 帧合成 OneBot；同轮实际取消普通记忆加拟日程仍成功回复，旧召回不会在下一轮重现。宿主锚点、TypeScript、文档链接和空白检查通过。产品没有独立 lint 配置。
- 这批修改 QQ 策略、World 现有查询与测试；不改目录、生产依赖、锁文件或宿主补丁。无需再次授权配对离线验证；真实 QQ 和模型体验未验证，合并、发布和日用升级不在本轮。
- 配对真宿主专项 3/3，全链路 7/7。跨渠道 53 次模型回环 / 27 帧合成 OneBot，明确取消 0 次模型请求，重启后 World 与语义账本仍显示取消。合成七天 300/300 轮，333 次回环（含 20 次压缩），重启两次，空回复和落盘正文差异均为 0。
- Windows 同一程序候选的真实宿主独立复验 6/6：主矩阵、并行同脚本旧红新绿、零额度及重启、日程专项 16/16（无 TODO）、QQ 回环 113 请求 / 51 帧及 100 条留存、实际 Edge 159.0.4402.55 的 15 条合成投递。主矩阵验证否定、小说、同轮收回及故意误提案都不写；复制实际草案新发整条命令只写一次且没有模型请求。零额度明确取消的 World 和关联记忆在重启后仍一致，实际发给模型的自动召回不含旧计划，按需读取返回已取消。

## 已复现、应独立重跑

- 信匣持久设置：在真桌面 WS 说「不要再读信是个奇怪的说法」，再问能否看信；旧版误存持久拒绝。修复后完整的直接指令才修改已有持久状态；谈论、条件、问句、仅本轮指令不改变持久状态。显式拒绝跨重启，不能被其他窗解除。旧持久文档、原话与单封稳定标识保持。
- 记忆撤销契约：取消操作多带新的正文旧版仍撤销；现拒绝整批而保留原话，同一证据可用契约内的作用域重提。日程状态及语义事实分别读各自权威，不加另一份记忆库。
- 自动召回：文本里出现技术词不再等价于工程事件，始终以可信角色与渠道隔离。贴进来的结构化日志、代码、明确拒绝仍按原入口处理；直接工具检索题名不再被寒暄同形过滤。自动问候的既有成本门保留。
- QQ 潮汐：旧版把开头「（点头）是我们的信号」改成「是我们的信号」。现在仅剥离明确标记的动作，保留未标记括号、引用与代码。互动评分仍有旧启发式，未宣称全部语义判定退役。
- 减法：删确定未被宿主或项目调用的附件会话谓词；合并导入格式表、读侧写入证据判定；移除样本固定契约的不可达补位、相同内容反复扫描和多余词特征缓存形状。其余动态导出不能凭静态报告删除。

## 证据解释

在只使用合成资料、固定配对宿主和本机回环的条件下，证据覆盖程序入口和实际请求，不证明真实模型的自然语言准确性、云端速率或真实渠道投递。对照阶段以同环境的端到端结果和实际存储断言为准。

### 基线及局部对照

固定基线在 Linux / Node 24.24.0 为 QX 705 通过、0 失败、24 条确实跳过；原有七项真宿主回环全通过。七天链路 300/300 回合双端正文一致，启动三次（重启两次）、333 个本机假供应商请求（300 首轮、13 续轮、20 压缩）；实机稳定性与真实供应商另验。宿主 TypeScript 通过，云环境宿主全套两次均 1477 通过、29 失败、8 跳过，29 个场景被 Linux 抽象 Unix socket 的 `listen EPERM` 阻挡，不能报成通过。

隔离版已验证的桌面三个宿主 flow（记忆、信匣、失败重试）：同一吐司问题有、无「构建日志」各 1 次送给本机模型，实发引用都带更订后的偏好；旧版只有无技术词的那组命中。词法「早安」修正前纯模块漏掉记录，修正后实发工具的响应带回资料、2 次生成。信匣 24 个阶段／43 次回环，仍不自动预读；必要回退和原话保留。不新增载入模型的外部服务或模型分类调用。

固定 Node 的 10K 合成记录基准（每臂 3 轮，每轮 15 次）：当前搜索中位约 0.914→0.814 ms、历史搜索 16.213→11.449 ms、海马体召回 12.154→11.416 ms；冷首读 0.787→0.947 ms、混合读写 11.411→14.988 ms，并有波动重叠。96 次主题排序 p50 15.651→15.353 ms、p95 22.776→22.414 ms，48 查询的前 10 顺序一致。不能据这批数据承诺整体加速或真实模型响应更快。

### QQ 首轮历史复审重点（不含上方日程续修）

- 用配对宿主与合成 OneBot 复跑既有主人私聊、不同登录账号、群拟稿与频道回执。关闭共享不能只删除检索提示：核出站 `role=assistant`、已知旧回执、模型/接收方切换、重启、重新打开、资料撤回、主动联系、整理 recent 和工具续轮。保留授权范围内的普通聊天和原话；引用私有资料的答复继续留在本机档案，但不作为普通历史重放；重开时从现有有效资料读取。旧回执不能证明是否引用过私人材料时，不把它当普通助手回合。仍使用原 QQ 回执库，非新数据库。
- QQ 日程合并确定性命令与模型触发的 World 落库；要求原话、源日期／时刻、到期时间与目标唯一性，把同一操作与原消息／修订号关联，程序不能从模型给出的日期自行创造脱离原文的提醒。**P1 仍未关闭**：新格式合法且与原话片段一致，不等于原话有创建意图。合成错误模型明确把同一反话误标为 create 时，真实 World 数据库仍多一条。复审请重点评估能否在不新增模型、不铺中文否定词和不要求每次确认的前提下，从现有入口得到独立的正向意图证据。不能把拒绝旧工具形状误报成意图问题根治。
- QQ 输出保留正常代码、引号、URL 和 Unicode；只确认实际投递已确认的气泡。独立比较工具完成后无正文、第二次无正文、发送中断与恢复；不要把工具回执或上游文本直接标为消息已送达。

首轮集成候选 `265a201b2c9e4f9ab057f68468a38e9996fc8fdc` 在真实 Windows 的固定配对宿主全套 1513 过、1 失败、0 跳过。唯一失败是合成本地 HTTP 测试夹具的短包 JSON 解码（`cache-diagnostics-web.test.ts`），不同于 Linux 的 29 个 socket 限制；不得把定向重跑覆盖整套历史。该候选的 Edge（1280/640/320，生活资料/设置/原话/World 读取与撤回）及真实相邻版 WPF 隔离切换从 `347b7e8c` 升到该候选再恢复旧版均完成，源库保持不变且新资料、旧资料、已撤回状态按预期。此处计的是首轮候选，不直接当后续产品字节的实机绿灯。

首轮同一 Windows/Node 单跑宿主红项两次均 1/1；整套数字不会因此改成 1514/1514。首轮真 QQ Edge 用官方隔离底座以 C 盘新合成配置根避开 D 盘已安装的真实 SnowCat，D 盘只存证据；15 次合成投递，14 个 QQ 及 4 个桌面回环生成，通过同账号换模、群隔离、分气泡、附件类型、引用、撤回、授权切换与窄屏；无真实 QQ、模型或 DSH。实际涉及接入的最新提交仍须复跑。

第二轮源码冻结 `731ec9f68f340c0f70d604a1c5bd81bec2657dbc`，源码树 `8f3beb26b18971a10ca325e6652bc84cc31ca400`。独立复审在首轮抓到并在第二轮实测消除的新增风险：

- 裁前端清单误判唯一：World 内实际 129 项时，画面只投影 128 项。旧候选仅在 UI 投影中找到一个同名目标并错取消。现在原事务内读完整有效日程集；同源歧义拒绝也随既有回执保存，移掉一个候选后重放不再取消另一个。
- 时间片段截断：本轮原话是「明天上午八点半」，旧候选拿前缀「明天上午八点」就写 08:00。现在由同一个时钟语法拿原话完整片段；短片段拒绝、原片段确实写到 08:30，库里仅一条。
- QQ 上游结束和费用窗口：独立探针证实 content_filter、aborted、length 各仅发一次；普通 stop 空正文可完成一次已预算内续试。预算 2 的完整工具轮仍能用掉首轮加一次续轮，而已落库的明确格式命令在零额度仍返回本地真回执。共享 ON 的活跃完整 refs 能接着普通对话，关共享或过期／撤回后不能带回；未追溯的工具原文不会伪装成已授权历史。语义 recent 只取已投影的安全主人前文。

第二轮独立精确配对 `qq-semantic-wire --owner-read`：102 次回环、41 帧合成 OneBot，通过关闭与重开共享、同接收方换模、重启、100 条留存、不同对象、撤回、读信与共享投影。另一检出此专项有两次在驱逐后撤回的等待阶段超时，不能宣称稳定性已完全证明；独立检出已成功复现真实撤回与多来源收敛。未为测试通过扩大等待超时。

### 整体验收与夹具修正

`fb002f29752b4e57a912de4e37665895e800dab0`（树 `4ec1a4f2af882b5cfc7e9e0002aaa1c3f860ffa9`）仅在冻结程序基础上更新两份验收夹具：潮汐同一真实发送路径同时核对「无标记的正常括号保留」和「明确标记的动作移除」；并为回环验收读取正在写的 SQLite 连接设置 1 秒锁等待，不改产品、不扩大业务等待或撤回时限。审计比对的 195 个生产文件与 `731ec9f` 逐字节相同。

| 审计指标 | 审查基线 | 候选 |
| --- | ---: | ---: |
| JS/TS 生产行、文件 | 39,365 / 195 | 39,425 / 195 |
| 生产函数、超过 120 行、超过 240 行 | 5,253 / 26 / 1 | 5,260 / 27 / 1 |
| 循环复杂度合计 | 21,531 | 21,575 |
| 重复线索、静态环、疑似未引用导出 | 74 / 0 / 16 | 73 / 0 / 15 |

结构减法未抵消全部新增业务校验：QQ 续轮仍偏长，时间解析和 World 唯一目标事务承接必要判断。请复审能否让已知回执继续收口，不抽转发层或为指标硬拆。运行期未重新引入源码替换、历史指纹目录、权限库或后台分类模型。

复跑（在已锁依赖的干净、独立检出中设置配对宿主 `WHALELIFE_ROOT`）：

```sh
node tools/check-docs.mjs
node tools/host-anchors.mjs --host "$WHALELIFE_ROOT"
node tools/arch-audit.mjs --base 347b7e8 --head HEAD
npm test
npm run test:host
node acceptance/daily-life/run.mjs "$PWD" "$WHALELIFE_ROOT" "$NEW_EVIDENCE_DIR" "$(git rev-parse HEAD)"
```


## 变更清单与 release gate（此前候选）

正式 Draft PR 的 HEAD 在最后验证的程序树之后只更新本报告。未新增目录结构、生产依赖、数据库或锁文件变更；宿主固定 SHA、其补丁、部署清单的文件集合及更新渠道未变。

- 已验证的 QX 结果：736 项，711 通过，0 意外失败，24 跳过（历史固定安装/回退夹具、现役 CI 平台之外的可选入口），1 已知意图 TODO 仍真实失败；不能写成全部语义通过。
- 真实配对宿主 `npm run test:host` 三项目均通过；宿主 TypeScript、固定 SHA/tree 及启动锚点、文档链接与 whitespace 通过。产品没有独立 lint 脚本，不把 docs/whitespace 当语言 lint。
- 未新增分类模型、外部服务或背景付费路径；新自动空回复恢复最多在正常结束且有现有预算时追加 1 次生成，不重做已写入的日程。计费沿现有供应商报价。本次真实收费调用和新增基础设施成本均为 0；测试不使用生产凭据。
- 为提交 Draft PR 不需额外确认；发布/合并/日用升级不在本轮权限。建议 Codex 独立复审 World 确定性证据和工具续轮、来源回执兼容、信匣前文权限与空回复二次生成。

对比开发起点的已跟踪修改（本报告不计入列表）：

```text
M	QX-WhaleLife/ARCHITECTURE.md
M	QX-WhaleLife/INTERFACES.md
M	QX-WhaleLife/QQ-TRIAL.md
M	QX-WhaleLife/STATUS.md
M	QX-WhaleLife/acceptance/daily-qq-cases.mjs
M	QX-WhaleLife/acceptance/memory-recall.test.mjs
M	QX-WhaleLife/acceptance/p1-p2-daily-fixes.test.mjs
M	QX-WhaleLife/acceptance/qq-semantic-wire.mjs
M	QX-WhaleLife/acceptance/qq-tide.test.mjs
M	QX-WhaleLife/acceptance/r85-rectification.test.mjs
M	QX-WhaleLife/acceptance/real-host-letter-flow.mjs
M	QX-WhaleLife/acceptance/real-host-memory-flow.mjs
M	QX-WhaleLife/acceptance/round2-codex-fixes.test.mjs
M	QX-WhaleLife/continuity/arbiter-semantic.mjs
M	QX-WhaleLife/continuity/extract.mjs
M	QX-WhaleLife/continuity/handoff.mjs
M	QX-WhaleLife/continuity/native-bridge-turns.mjs
M	QX-WhaleLife/continuity/semantic-memory.mjs
M	QX-WhaleLife/continuity/tests/extract.test.mjs
M	QX-WhaleLife/continuity/tests/hippocampus.test.mjs
M	QX-WhaleLife/diagnostics/memory-evidence.mjs
M	QX-WhaleLife/docs/DATA-OWNERSHIP.md
M	QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md
M	QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md
M	QX-WhaleLife/docs/MODULE-LIFECYCLE.md
M	QX-WhaleLife/docs/PERSONA-AUTONOMY.md
M	QX-WhaleLife/docs/PROJECT-MAP.md
M	QX-WhaleLife/memory/auto-recall.mjs
M	QX-WhaleLife/memory/auto-recall.test.mjs
M	QX-WhaleLife/migration/letter-access.mjs
M	QX-WhaleLife/migration/recall.mjs
M	QX-WhaleLife/migration/workspace-notes.test.mjs
M	QX-WhaleLife/native-life/chat-appointments.mjs
M	QX-WhaleLife/native-life/chat-appointments.test.mjs
M	QX-WhaleLife/native-life/index.ts
M	QX-WhaleLife/native-life/initiative.mjs
M	QX-WhaleLife/native-life/onebot.mjs
M	QX-WhaleLife/native-life/onebot.test.mjs
M	QX-WhaleLife/native-life/private-context.mjs
M	QX-WhaleLife/native-life/private-native.ts
M	QX-WhaleLife/native-life/qq-native.ts
M	QX-WhaleLife/native-life/qq-tide.mjs
M	QX-WhaleLife/native-life/qq-turn.mjs
M	QX-WhaleLife/native-life/thought-native.ts
M	QX-WhaleLife/native-life/world.mjs
M	QX-WhaleLife/native-runtime/qx-chat-documents.mjs
M	QX-WhaleLife/native-runtime/tests/native-runtime.test.mjs
```

### 最终合成资料长聊

`fb002f2`／配对宿主实际 `acceptance/daily-life/run.mjs` 退出 0、七项全部符合断言：三项宿主链路、桌面、人格继承、跨渠道、七天长聊。跨渠道 55 份模型回环请求、27 帧合成 OneBot，无空白桌面回复；未调用真实 QQ 或付费模型。七天 300/300 原话与回复均落盘，启动三次（重启两次）、333 次模型回环（300 首轮、13 续轮、20 压缩），无空回复、工具回执污染或后台事件冒充主人。时间仅表示本机链路：p50 108.81 ms、p95 321.89 ms，不能据此承诺真实模型 TPS 或长期无泄漏。

原长聊潮汐夹具一条还期待剥掉未标记「（点头）」；已同时保留新正例「（点头）是我们的信号」和明确标记动作必须剥离的负例，不以删断言换绿。只读验收的 SQLite 竞争被明确为夹具问题；1 秒 busy timeout 不进入任何生产路径。

复审核心反例可直接运行 `node --test acceptance/r85-rectification.test.mjs`。已知 TODO「fully formed positive model proposal is not independent proof of intent」不是跳过：实建内存 World，恶意或错误的完整语义提案仍把有效日程行数从 3 改成 4。短时间片段和歧义目标是独立可证并已修的缺陷；不能把修复这两项或更多绿灯解释成自然语言语义完全可证。

当时的验收检出 `--owner-read` 原样复跑三次：两次完整通过（均 102 回环请求、41 OneBot 合成帧），一次在「已驱逐原话收到明确撤回」等待阶段超时。独立带只读状态诊断的临时探针三次通过。该专项曾两次通过、一回超时。随后独立定位到真实回执事务故障，见最后一轮去锁验证，不把观察超时当成偶然噪声。

### 第二轮程序的实际 Windows

以冻结程序 `731ec9f`、配对宿主 `f80f6b1`、Node 24.24.0、真实 Windows Edge 159 实测（`fb002f2` 对比它只改测试夹具）。

- QQ 官方 Edge 32.29 秒、退出 0：15 次合成 OneBot 投递，14 次 QQ／4 次桌面回环生成；通过私聊/群、同接收人换模、新接收人授权、窄屏、潮汐、附件与撤回，接入都在隔离合成环境。
- 官方相邻安装模拟用真实 WPF/Edge，从可恢复的基线 `0324cf7` 更新到候选、写新增资料、回退再启动，126.58 秒、退出 0。旧档、新资料、附件、撤回原状、旧程序重启、事务中断及篡改拒绝均实际验证；没有覆盖真实日用。
- 同一 Windows 真实宿主的 QQ 回环（19 帧／48 次生成及各工具交互回包）和桌面记忆链路（15 次回环回包）均退出 0。日程专项仍携带上述 P1 TODO，不把 Node 的成功退出当作该反例已解决。

### 最后一轮：已驱逐 QQ 原话的撤回在短读锁下不能丢失

最后验证的程序提交 `440cc622047b404d7c79c9756d86e77fb7f42d53`，树 `b7a68c5ecad3737bbfaf1ae08b6a786df8650390`。独立复审在配对真实宿主稳定复现：已认证、连接 OPEN 的撤回通知先写现有 QQ 回执，`COMMIT` 受并发读阻塞，原异常是 SQLite BUSY（errcode 5）。回执仍为 sent、原话仍为 evicted-applied，连接进入 storage-error，语义撤回没有机会执行。这不是日期失效，也不是测试读快了。

只改现有 QQ 回执连接：让 SQLite 对短锁等待至多 1 秒。保留当前事务、回执去重、错误时停连；没有补发撤回、重新投递、第二次事务或另一个队列。合成回环把真实归档读连接保持 150 毫秒，期间送一条撤回：旧版本确实超时，新版本 102 次模型回环、41 合成帧，既有两条证据中的已撤回 QQ 原话从统一账本正确失效，其余来源保留。生产统计与表格一致；不改变 SQLite 表结构、既有资料或上游接口。

独立 Linux 真实宿主在同一锁定夹具串行通过 3/3。最后程序还在真实 Windows 上运行同名验收并通过（16.81 秒，102 次回环请求/41 帧），同时过 Windows Edge 官方 QQ 页面（32.67 秒，15 个合成事件，14 QQ/4 桌面回环生成），无真实 QQ、付费模型或个人资料。上述新增 SQLite 等待仅处理本机真实锁竞争，不可用来重放或延长上游模型请求。

最后程序提交 `440cc62` 的 Linux 正式复跑结果：文档、锚点、空白、架构审计、`npm test`、`npm run test:host` 及验收入口全部退出 0。QX 仍是 711 通过 / 0 意外失败 / 24 跳过 / 1 明示 TODO；三条宿主专项 3/3；七项真宿主回环 7/7。跨渠道 55 次本机生成、27 帧合成 OneBot，空白桌面回复 0；七天 300/300、333 次回环、两次重启、20 次压缩。Node 24.24.0 的本地轮次 p50 121.36 ms、p95 326.88 ms，不用于推断真实模型速度。

最后程序的 Windows 相邻更新—合成资料写入—旧版回退也重新构建并完整通过（117.44 秒，退出 0）。固定基线 `0324cf7`、配对宿主 `f80f6b1`；实际 .NET 10 SDK 构建旧版、候选和回退 WPF，再用真实 Edge 查原档、新增资料、撤回、事务中断和未知内容拒绝，源数据字节保持不变。此处不是沿用前一轮升级截图。该证据和仅改报告的最终 Git HEAD 不构成发布批准。
