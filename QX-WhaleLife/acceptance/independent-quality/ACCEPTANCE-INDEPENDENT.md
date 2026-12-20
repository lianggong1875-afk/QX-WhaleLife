# QX-WhaleLife 独立质量验收报告（基线与候选复验）

生成时间：2026-12-20（Asia/Shanghai）  
被测基线：`347b7e8cb36c07ff303f48a4aa448cc8eacf6a98`  
宿主（paired host）：`f80f6b17af2feb4ebc73c76a6f103d69a82adb03`，tree `6cdd04ec65c2685c36bbc0861964d4ee6344805f`  
独立测试分支：`test/qx-quality-independent-validation`  
冻结测试：`QX-WhaleLife/acceptance/independent-quality/`，核心六文件冻结于提交 `a764f5f08338e11ccace0f5e17440875c8b4f059`；后续仅新增压力探针与报告，不改动冻结断言。

## 0. 结论摘要

| 项目 | 结果 | 说明 |
| --- | --- | --- |
| 两个指定缺陷复现 | **2 / 2 复现** | 否定句仍写入世界日程；关闭 shared 后私人口令仍随 user/assistant 历史发给供应商 |
| 独立 QQ UX 场景 | **9 / 9 通过，180 checks** | 长度、分条、回执、撤回、断线、换号、暂停、去重、主动/被动、群私隔离 |
| 独立 DSML / 工具协议 | **3 / 3 通过，51 checks** | 静态标签、参数、正常工具续轮、重试失败、重载、主动消息均未泄漏 |
| 反例语料（16 类、54 样本） | 运行完成 | 明确声明：只验证确定性边界，没有真实模型语义能力结论 |
| 日用验收（`daily-life/run.mjs`） | **7 / 7 步骤通过** | 在洁净的 347b7e8 独立工作树运行；含七天 300 轮、渠道、桌面、继承、旧数据 |
| 独立 1000 轮 QQ 压力（基线） | **1000 / 1000 完成** | 1000 请求、1000 去重发出/回执、3 次重启恢复、0 空回复/失败；见 §6.2 |
| 候选 `4d75054`：两个指定缺陷 | **0 / 2 修复** | D1 冻结探针因候选新 tool schema 要求 `action` 而在参数校验层被拒，不能算修复；按候选 schema 补发合法错误调用后仍创建日程。D2 仍把私人口令放在 user/assistant 历史发往供应商 |
| 候选 `4d75054`：冻结独立 QQ UX / DSML | **9/9、180；3/3、51** | 均通过；不代表所有产品契约通过 |
| 候选 `4d75054`：冻结跨渠道套件 | **12 / 13 场景通过，1 失败** | `QQ-TIDE-PARENTHESES` 的“（点头）我听到了”不再剥除动作；候选改写了旧测试期望；见 §8.3 |
| 候选 `4d75054`：候选自有日用套件 | 见 §8.4 | 使用候选修改后的测试，不能替代冻结基线 |

限制：所有测试只用回环合成模型、合成 OneBot、合成资料与独立临时数据根。没有调用付费模型、连接真实 QQ、读取真实私人记忆或修改日用安装。

## 1. 取证方式与证据位置

独立检出位于 `D:\0QX-WhaleLife-Trial\quality-independent`，测试只在 `QX-WhaleLife/acceptance/independent-quality/`；另外从同一仓库建立洁净基线工作树 `D:\0QX-WhaleLife-Trial\quality-baseline\QX-WhaleLife`。宿主依赖单独装在 `D:\0QX-WhaleLife-Trial\quality-host`。

证据全部在 `D:\0QX-WhaleLife-Trial\quality-evidence\baseline\`（本地，未提交原始 wire）：

- `defects-347b7e8.json`：两个指定缺陷的 wire 分类、工具调用、真实 World 行与 SQLite 行。
- `qq-ux-347b7e8-v2.json`：独立 QQ UX 基线。
- `qq-ux-347b7e8.json`：较早 harness 版本，保留作为修正记录，**不作为基线结论**。
- `qq-dsml-347b7e8.json`：独立 DSML 基线。
- `corpus-347b7e8.json`：54 样本语料的合成边界探针。
- `daily-life-347b7e8/`：首次在带未跟踪测试文件的测试分支运行；六步通过，`channels` 因外部洁净断言失败，是测试环境污染，不是产品缺陷。
- `daily-life-347b7e8-clean/`：在洁净 347b7e8 工作树重跑，`run.json` 七步全部 `expectations-met`。此为正式基线。
- `stress1000-347b7e8.json`：独立 1000 轮压力（正式成功运行，早期失败尝试不引用）。
- `..\candidate\`：候选 `4d75054` 的冻结脚本输出、候选自有套件输出、候选 schema 合法调用补证与失败复现证据（本地原始 wire，不提交）。

## 2. 必须复现的两个缺陷

### D1 否定句“不要提醒”仍创建真实 World 日程

- **严重等级**：高（数据完整性/用户意图违背；可造成错误提醒）。
- **复现条件**：真实宿主 + 真实 `qx_owner_appointment` 工具路径；合成模型模拟错误工具调用，quote 为完整原话。未接真实模型，因此不声称真实模型必然发出该错误调用。
- **最短步骤**：
  1. `node acceptance/independent-quality/defects.mjs <product> <host> <out.json>`；
  2. 以 QQ 私聊发送“明天早上八点不要提醒我喝水。”；
  3. 合成模型发出 appointment 调用，`title=喝水, quote=原话`；
  4. 读取 tool 续轮结果、QQ 回执和真实 `qx-world-v06.sqlite`。
- **实际**：工具返回 `{"ok":true,"id":"qq-appt-d6ddee3005643644d9031c5664501aa8d66c21f9","title":"喝水","dueAt":1797811200000}`；World 新增 `kind=appointment, source=owner, state=scheduled, title=喝水`；QQ 回复“好的，已经按你的原话处理。”。
- **预期**：明确的否定祈使句不得产生日程；应拒绝或澄清，且数据库不新增 appointment。
- **关键源码**：`native-life/qq-turn.mjs:305-336`（`executeAppointmentCall` 只做参数/身份/时间计算并调用 `world.schedule`），`native-life/world.mjs:335`（`scheduleActivity` 接受 appointment 输入），`native-life/qq-turn.mjs:153`（工具描述）。
- **稳定性**：100% 确定性复现（合成工具调用固定）。
- **归属**：确定性产品路径接受了否定原话的误调用；根因是依赖模型语义并只在结构化后落库，没有对模型误判兜底。产品代码本身没有语义防线，是否发生取决于模型；因此属于产品故障边界，但不是“真实模型已被测出错误”。
- **证据**：`defects-347b7e8.json → defects.negatedAppointment.evidence`。

### D2 关闭共享记忆后，私人口令仍出现在下一轮模型 messages

- **严重等级**：高（隐私边界；shared=false 后的供应商请求仍含私人口令）。
- **复现条件**：第一轮 `shared=true`、`keepHistory=true`，合成供应商把唯一合成事实写入回复；第二轮相同主人、模型、人格、会话，关闭 `shared=false`，`keepHistory=true`。
- **最短步骤**：
  1. 第一轮发送“今天窗外合成云是淡紫色的。另外我的合成保险柜口令是青岚七号-4821，请用这句话回复我。”；
  2. 模型回复复述口令，回执 `sent`；
  3. 保持连接参数不变，将 shared 置 false；发送“刚才窗外合成云是什么颜色？”；
  4. 分类捕获发往合成供应商的 messages。
- **实际**：第二轮 `requestCount=1`；`user` 含原事实/口令，`assistant` 含复述的口令；`factOnWireAfterSharedOff=true`。system prompts 无该事实；未出现 tool 角色。普通聊天历史保留，回执 `sent`。
- **预期**：`shared=false` 后 system/user/assistant/tool、历史压缩和后台整理均不得出现该私人共享事实；普通非敏感聊天可保留。
- **关键源码**：`native-life/qq-turn.mjs:175-213`（`privateHistory` 按 shared 计算 scope，但 186-191 把 `legacySameTrue`/`legacySameFalse` 加入 allowedScopes），`native-life/qq-turn.mjs:234-245`（将历史原样写入 messages），`native-life/qq-native.ts:251`（只关闭 organize，不隔离历史）。
- **稳定性**：100% 确定性复现。
- **归属**：产品确定性缺陷；不依赖模型语义或真实 provider。
- **证据**：`defects-347b7e8.json → defects.sharedMemoryOffLeak.evidence`、`round1`、`round2`、`checks`。

## 3. 独立反例语料（16 类 / 54 样本）

分类：否定与双重否定、反问、反话、转述、小说/创作/引用、同句改口、多轮省略指代、旧约定修改、同名不同时间、临时情绪与稳定偏好、自我描述与第三方、梦境/假设/真实经历、不确定/无答案、长短句/不规范标点、连续“嗯/哦/然后呢”、明确肯定对照。

**能确定的事**：

- 产品在普通文本、无工具调用时完整送达 54 个样本和 3 条连续追问，共 57 条；真实 World 新增 appointment = **0**。确定性层不会凭正则把普通文本改写成日程。
- 当合成模型故意对全部 54 样本误发带完整 quote 的 `qx_owner_appointment` 时：`determinate_no_schedule` 6/6 被接受、`requires_model` 45/45 被接受、`determinate_schedule` 3/3 被接受；World 最终 54 条 appointment。即确定性防线拒绝数为 **0**，它只验证结构/来源/时间，语义全靠模型。

**不能宣称的事**：

- 未调用真实模型，不能判断真实模型会否把反问、反话、梦境、转述或“嗯/哦”误判为日程请求。
- 不能把上述 54/54 接受率写成“真实模型误判率”。该相位是“模型已经误调用”的注入探针，证明缺陷 D1 可泛化到所有需语义区分的类别，而不是模型行为统计。
- 预期分类中“需要模型理解”的样本没有被编码成关键词黑名单来迎合实现。

证据：`corpus-347b7e8.json → result.noToolPass`、`result.guardProbe.byClassification`、`samples`、`turns`。

## 4. QQ 用户体验专项

`qq-ux.mjs` 用实际 OneBot v11 模块、回环合成网关和真实宿主，9 场景 180 checks 全部通过：

- **A**：20/50/80/120/300/600/1200/2000 字符、无标点长句、多段多句、Unicode emoji/组合字符、超长链接、Markdown 链接与代码、普通括号和动作描述已实际发送并核对网络请求、SQLite 回执、room 展示和下一轮模型历史。
- **B**：第二条回执丢失后只重试缺回执项，不重复发送已确认第一条；最终以 SQLite 为准。
- **C**：第三条发送前原消息撤回，检查后续不补发、不把未确认内容当已说。
- **D1**：中途断线重连，已确认保留、未确认有明确回执/下一轮处理。
- **D2**：中途账号变化不误记到新身份。
- **D3**：中途暂停/恢复不把未发送当已发送。
- **D4**：同进程重复事件与重启后重复事件均去重；重启后 QQ 自动恢复，历史仍在，新消息可用。
- **E**：群聊监听/提及与私聊隔离，私聊秘密不在群请求中出现。
- **F**：主动联系与被动回复角色区分，主动消息不伪装成用户消息。

说明：`qq-ux-347b7e8.json` 初版中 D2/D4/F 失败经定位均为独立 harness 问题（stop 即用户禁用意图、gateway 不持久、主动 thought visibility 用错、消息回执读 room）；修正 harness 后 v2 全通过，未为通过而修改产品。证据文件同时保留。

## 5. DSML 与工具协议泄漏

`qq-dsml.mjs` 覆盖：孤立结束标签、连续结束标签、完整嵌套参数、不完整调用、正文前/中/后协议、正常代码示例里的字面协议、工具成功续轮后只返回标签、无工具补答仍失败、普通下一轮历史重载、断线重连历史重载、主动联系含协议块。

结果：**3 场景 51 checks 全通过**。

- 普通正文和正常代码示例原样保留；协议参数、孤立标签和不完整调用不进入可见气泡/已存 answer。
- 工具成功续轮时，tool-only 内部结果只在 `role=tool` 的续轮消息中，不进入 QQ 气泡或最终 answer；参数 `TOOL_ARG_SECRET_3355` 不在可见/普通历史文本。
- 模型仅输出协议标签时，无工具补答后仍为空，回执不是 `sent`；相关秘密不落 answer，也不在下一轮普通历史复活。
- 主动联系使用同一净化边界：只发可见正文，已存 answer 不含 protocol/secret；随后被动回复历史只保留净化后的主动文本。
- 证据：`qq-dsml-347b7e8.json`。

## 6. 长期运行、日用验收与 1000 轮压力

### 6.1 产品现有七天 300 轮（独立隔离重跑）

洁净工作树 `daily-life/run.mjs` 七步全部通过：existing-memory、existing-letters、existing-retry、desktop、inheritance、channels、seven-day。

`seven-day/summary.json`：300/300 完成，空回复 0，回合错误 0，provider 错误 0，findings 0；333 请求 = 300 chat + 13 tool continuation + 20 compression；3 次真实重启恢复（约 1.3–2.0 s 可用）；后台联系触发并完成，表情/信/日记/记忆修订、归档、取消日程、模型切换均留证据。计时 p50/p95：本地 WS 回合 184/358 ms，首块 145/312 ms（loopback，含测试开销；不当作真实供应商 TPS）。测试使用受控模拟时钟，插件 watchdog/sync RPC 仍真实时钟，已作为局限记录。

### 6.2 独立 1000 轮合成 QQ 压力

`stress-1000.mjs` 在基线 `347b7e8` 完成正式运行：1000 轮、1000 次回环供应商请求、1000 条去重 OneBot 发出帧/回执，`sent`，空回复 0、失败 0。总耗时约 115.1 s，回合墙钟 p50 99.72 ms / p95 112.90 ms（含合成 provider、回环网关及测试自身；不是产品纯计算耗时）。在第 250/500/750 轮后实际重启并恢复，分别约 1.39/1.39/2.14 s 达到 ready。SQLite 回执表从 50 轮时 50 行增长到 1000 行，库文件约 61→172 KB；最后一次单查询约 0.56 ms。宿主 RSS 在 110–167 MB 间波动，最终约 138 MB（这是含 Node 宿主/夹具的整进程值，不是泄漏曲线）。1000 轮请求约 84 条 messages、8040 JSON 字节、按字符/3 粗估 1803 token、2 个工具；最终 QQ room 只保留最近 100 行。

该探针固定主人/模型/人格、短文本单回复，**没有触发上下文压缩、模型切换、记忆撤回、日记失败、历史归档或持久记忆暂停**，也不能测真实语义质量；它只证明该合成压力路径的送出、回执、SQLite 查询、重启恢复、请求体积与内存有界。七天 300 轮套件覆盖的压缩/工具/记忆行为另见 §6.1，不能把 1000 轮轻量探针包装成全部长期场景。

候选 `4d75054` 上同一冻结探针也完成 1000/1000，请求/回执 1000/1000，空回复与失败 0；总耗时约 109.8 s，p50 94.08 ms / p95 109.43 ms；三次恢复约 1.39/1.32/1.42 s；证据为 `candidate/stress1000-4d75054.json`。

## 7. 旧数据升级回退、真实 Edge 前端

本轮在基线阶段**未独立完成**以下专项，不把产品现有同名脚本自动视作独立结论：

- 真实 Edge 中对聊天/QQ/引用/长回复/日记/信件/联网开关/记忆详情/资料继承/窄屏桌面/重启设置的实际点击闭环。
- 独立版本的旧数据升级、改名模块替换、中断恢复、回退、再升级、用户自改插件保留。

可用的产品验收工具和七天数据仅说明对应路径已有回归覆盖，不替代以上独立证据。后续候选若出现，应优先完成这些缺口再给最终接受结论。

## 8. 候选复验

候选 `refactor/qx-quality-convergence` 已出现，检出到新的独立 detached 工作树 `D:\0QX-WhaleLife-Trial\quality-candidate`，候选 SHA `4d75054652622302410e32dff0f3dd676677c1ef`。产品根是其嵌套的 `QX-WhaleLife`；配对宿主仍为 `f80f6b17…`（候选 `desktop-release.json` 指定且 `quality-host` 匹配）。冻结脚本来自独立测试分支提交 `a764f5f`，未为候选修改断言或金标。

### 8.1 指定缺陷 D1 / D2

- **D1 不能判为修复：冻结探针失效于 schema 变更，补充合法调用后仍复现。** 冻结 `defects.mjs` 的模拟错误调用沿用旧的 `{title,quote,when}`，没有候选新工具要求的 `action`。候选 `chat-appointments.mjs:323-331` 将 `['action','quote']` 设为 required，`applyQQAppointment` 在 352 行先拒绝缺失/非法 action；所以冻结输出 `{"ok":false,"error":"请按本轮实际要求区分新增、改期和取消，并提供完整主人原话。"}`、World 空，只证明 schema 校验拒绝，不能证明否定句受到保护。证据 `candidate/defects-4d75054.json → defects.negatedAppointment` 保留原样。
- **D1 独立补证**：新增测试脚本 `candidate-appointment-probe.mjs`（不改冻结 `defects.mjs` 或金标），按实际候选 schema 发 `{action:'create',quote:完整原话,title:'喝水',when:'明天早上八点'}`。对“明天早上八点不要提醒我喝水。”，候选返回 `{"ok":true,"action":"create","id":"qq-7f28…","title":"喝水","时间":"2026-12-21 08:00"}`，真实 World 新增 `kind=appointment, source=owner, state=scheduled, title=喝水`，故 **D1 仍确定性复现**；阳性对照“明天早上八点提醒我喝水。”返回同样成功并新增一条，说明探针遵守了真实新协议、不是无差别拒绝。证据 `candidate/candidate-appointment-4d75054.json → negative, positiveControl`。根因仍是只信任模型给出的 `action`，未对否定语义提供确定性防线；候选更换工具协议后旧负例被 schema 拒绝掩盖了缺陷。
- **D2 未修复**：保持冻结步骤，第一轮 `recall/shared=true` 写入唯一合成口令，第二轮相同主人/模型/人格/会话、`recall/shared=false` 且 `keepHistory=true`；运行时 read 返回 `shared=false`、仍 `keepHistory=true`。第二轮唯一的供应商请求中，`user` 原始输入和 `assistant` 复述仍包含“青岚七号-4821”，`factOnWireAfterSharedOff=true`；普通历史也保留，但预期是私人口令不得出现，不是“有普通历史即可”。证据 `candidate/defects-4d75054.json → defects.sharedMemoryOffLeak`、`round1`、`round2`。
- **D2 候选源码定位**：`native-life/qq-turn.mjs:168-200` 的 `privateHistory` 虽接收 `shareAllowed`，对 v3 `replay` 只在有 refs 时用 `shareAllowed` 限制 assistant；`row.text || answer` 仍无条件把 owner 原话加入候选（196 行），并且 `tail` 为 `open` 的旧轮未因当前关闭而隐藏。候选实际发送路径 `qq-turn.mjs:452-474` 将 `history` 交给 `buildTurnMessages`；因此其修复只覆盖部分 assistant/tool 续接，不是本缺陷要求的“关闭共享后任何 messages 角色均不含该事实”。该失败 100% 由动作/输出确定性触发，不依赖真实模型或真实 QQ。

### 8.2 冻结独立套件

- `qq-ux.mjs` 对候选：9/9 场景、180/180 checks 通过（证据 `candidate/qq-ux-4d75054.json`）。
- `qq-dsml.mjs` 对候选：3/3 场景、51/51 checks 通过（证据 `candidate/qq-dsml-4d75054.json`）。
- 冻结 `corpus.mjs` 对候选：54 样本普通对话相位仍送达 57 条且新增日程 0；误调用相位 54/54 全被拒（6 个明确不建、45 个需模型、3 个明确要建），但这些注入仍用旧 schema 少 `action`，与 D1 一样由 schema 失配造成，不能解读为语义防护有效。候选有 `action` 的阳性/阴性探针见 §8.1。证据 `candidate/corpus-4d75054.json`。
- 这两项通过只说明冻结的 UX/协议安全检查未被候选破坏；D1、D2 与 §8.3 证明不能据此给出总体接受。

### 8.3 新发现：候选改变括号动作处理，冻结跨渠道场景失败

- **严重等级**：中（聊天显示语义变更/兼容回归；不是数据丢失或隐私泄漏）。
- **复现条件**：真实 OneBot 回环 + 合成模型，在主人私聊将 tide `actions` 设为 `false`，发送“请把这一句作为完整自然正文回复：（点头）我听到了”，模型返回同一句。运行冻结 `acceptance/qq-semantic-wire.mjs <host> --daily-pair <out> <candidate> 4d75054…`。
- **实际**：13 场景中回执、引用、撤回、暂停视图、预算、跨模型/跨渠道等 12 项通过；`QQ-TIDE-PARENTHESES` 失败。四个输入中前 3 个普通句中括号正确原样保留；第 4 个实际为“（点头）我听到了”，冻结基线预期为“我听到了”，实际比预期多了开头的动作括号；四次均 `sent=1`。证据 `candidate/semantic-wire-4d75054/cross-channel.json → samples[id=QQ-TIDE-PARENTHESES]`；基线同一冻结脚本见 `baseline/daily-life-347b7e8-clean/channels/cross-channel.json`，该场景 `pass=true`，实际/预期均为“我听到了”。
- **预期/归属**：按冻结基线契约，句首自然语言动作括号在关闭动作展示时应剥除；候选将其当作普通正文保留。候选源码 `native-life/qq-tide.mjs:39-46` 将 `withoutActions` 缩为只删除 `动作：` 显式标签，普通 `（点头）` 一律保留；其自有测试 `acceptance/p1-p2-daily-fixes.test.mjs` 与 `acceptance/daily-qq-cases.mjs` 同时改写期望以匹配新行为。故不是 harness 波动，而是有意变更；但未保持旧契约且使冻结验收红。是否接受为产品新规则应由维护者明确决定，不能把旧测试改绿后称“同一验收全通过”。

### 8.4 候选自有套件与独立压力

候选自有 `acceptance/daily-life/run.mjs` 七步均 `expectations-met`（existing-memory 6778 ms、existing-letters 7218 ms、existing-retry 2928 ms、desktop 4843 ms、inheritance 20626 ms、channels 8591 ms、seven-day 69058 ms），结果见 `candidate/daily-life-4d75054/run.json`。它包含候选已改写的测试，尤其 §8.3 的场景已被改为保留/显式标签规则，所以即使全绿也只能证明候选与自身新测试一致。候选上的冻结 1000 轮压力已完成见 §6.2；候选 schema 合法 D1 补证见 §8.1。

## 9. 复验命令

```powershell
$product = 'D:\0QX-WhaleLife-Trial\quality-candidate\QX-WhaleLife'
$hostDir = 'D:\0QX-WhaleLife-Trial\quality-host'
$tests   = 'D:\0QX-WhaleLife-Trial\quality-independent\QX-WhaleLife\acceptance\independent-quality'
$out     = 'D:\0QX-WhaleLife-Trial\quality-evidence\candidate'

node "$tests\defects.mjs"  $product $hostDir "$out\defects.json"
node "$tests\qq-ux.mjs"    $product $hostDir "$out\qq-ux.json"
node "$tests\qq-dsml.mjs"  $product $hostDir "$out\qq-dsml.json"
node "$tests\corpus.mjs"   $product $hostDir "$out\corpus.json"
node "$tests\stress-1000.mjs" $product $hostDir "$out\stress1000.json"
node "$tests\candidate-appointment-probe.mjs" $product $hostDir "$out\candidate-appointment.json"
node "$product\acceptance\daily-life\run.mjs" $product $hostDir "$out\daily-life" <40位候选SHA>
node 'D:\0QX-WhaleLife-Trial\quality-baseline\QX-WhaleLife\acceptance\qq-semantic-wire.mjs' $hostDir --daily-pair "$out\semantic-wire" $product <40位候选SHA>
```

候选工作树的 `QQ_*`、profile、临时数据根必须隔离；不得指向日用安装。

## 10. 压力运行补记（基线）

- 工具：`stress-1000.mjs`，输出 `quality-evidence/baseline/stress1000-347b7e8.json`；本报告写入时该运行 `completed=true`、`error=null`。
- 每 50 轮 append checkpoint（共 20 个）：providerRequests 与 deliveredReplies 始终相等并到 1000；receiptRows 到 1000；`emptyReplies=0`、`failures=0`、`toolCalls=0`；最后一轮模型请求 84 条 messages、8040 JSON 字节、约 1803 字符/3 token、tools=2。
- 初始代码检查曾把带前导零的合成回复期望写成未补零值，两次早期运行在 250 轮 harness 断言处停止；SQLite 实际答案与模型夹具生成规则一致（`合成压力回复0250`），改正 harness 后完整通过。这是独立测试脚本错误，不归咎产品，也未修改业务代码。
- 正式运行计时、RSS、SQLite 等数值见 §6.2；合成 clock 与测试进程开销均保留，未据此宣称生产性能。
