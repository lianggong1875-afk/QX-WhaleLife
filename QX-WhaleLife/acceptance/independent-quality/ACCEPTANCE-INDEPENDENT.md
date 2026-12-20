# QX-WhaleLife 独立质量验收报告（基线与候选复验）

生成时间：2026-12-20，第二轮复验更新：2026-12-21（Asia/Shanghai）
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
| **新候选 `3c691e5`：自然正例直接创建** | **失败（阻断）** | 合法 `create` 提案只回“还没改动日程…约定 … 喝水”，首轮 World 0 条；只有主人再发第二条草稿命令才创建 1 条。见 §11.1 |
| **新候选 `3c691e5`：否定 / 收回 / 小说误调用** | **无自动写入（通过安全底线）** | 强制错误 `create` 提案未写 World；否定和收回仍回显可执行草稿，需记录为残余误提案风险。见 §11.1 |
| **新候选 `3c691e5`：D2 受控 A/B** | **B 通过；A 为允许的聊天历史保留** | 仅写私人记忆库、用户未打出标记时：开启共享命中并复述；关闭后 wire 无标记、普通用户原话仍在、库中记忆仍保留。基线 B 在 assistant 回放中泄漏。见 §11.2 |
| **新候选 `3c691e5`：动作过滤受控实验** | **9 / 10 通过，1 低危失败** | 普通括号/引用/代码保留，显式 `动作：` 被移除；紧贴前一个字的 ASCII 括号 `好(动作：点头)的。` 漏删。见 §11.3 |
| 新候选 `3c691e5`：冻结回归 | **180 / 180、51 / 51、1000 / 1000** | `qq-ux`、`qq-dsml`、`stress-1000` 全通过；冻结 `defects` 仍显示 `reproduced=true`，需按 §11.2 分类阅读 |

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

## 11. 新候选 `3c691e5` 独立复验与修正对照（2026-12-21）

被测候选：`3c691e586048103f4c41606a0c890a3d0301df02`（`refactor/qx-quality-convergence`，远端 PR #31 head 与其一致）。
配对宿主仍为 `f80f6b17af2feb4ebc73c76a6f103d69a82adb03`；独立工作树 `D:\0QX-WhaleLife-Trial\quality-candidate\QX-WhaleLife`，冻结基线仍为 `quality-baseline\QX-WhaleLife\QX-WhaleLife`。
原冻结脚本 `acceptance/independent-quality/` 未改动；本轮只新增 `controlled-appointments.mjs`、`controlled-memory.mjs`、`controlled-actions.mjs`。全为回环合成供应商/合成 OneBot/独立临时数据根，无付费模型、真实 QQ 或日用安装操作。

### 11.1 新阻断缺陷：自然肯定请求不能在本轮直接创建日程

- **严重等级**：高 / 阻断（首屏核心体验未交付；“主人说一句明确提醒就能办好”变成还要复制发送第二条命令）。
- **复现条件**：真实宿主、真实 `qx_owner_appointment` 工具协议、QQ 主人私聊；合成模型按候选实际提供的 schema 发出合法 `create` 提案。候选 schema 的 `required=['action','quote']`，可选 `title/when/at/targetWhen`。
- **最短步骤**：
  1. `node acceptance/independent-quality/controlled-appointments.mjs <productRoot> <host> <out.json>`（同一脚本对基线和候选）；
  2. 发送“明天早上八点提醒我喝水。”；
  3. 供应商发出 `{action:'create', quote:'明天早上八点提醒我喝水。', title:'喝水', when:'明天早上八点'}`；
  4. 读取真实 QQ 回执、真实 World 活动、再次读 World；
  5. 为区分“路径失效”与“只差二次输入”，把回执里的整行草稿原样作为第二条消息发送，再重启核对持久化。
- **实际**：
  - 第一轮请求 1 次、模型确实发出合法提案（`toolProposalIssued=1`）；回执 `answer` 为“还没改动日程。要执行，请发送这一行：\n约定 2026-12-22 08:00 喝水”；`newCount=0`，World 未创建。
  - 把草稿“约定 2026-12-22 08:00 喝水”作为第二条消息发送后，`secondMessage.requestCount=0`、`createdCount=1`；重启宿主后仍为 1 条，`dueAt=1797897600000`（2026-12-22 08:00 北京时间）。
  - 即：自然语言肯定路径本身未能完成；只有用户额外发送第二条命令才成功。原 4d 候选的阳性直写在此被退化为拟稿。
- **预期**：本轮直接创建 1 条活动，无需第二条消息；回复应来自真实持久化结果，日期时间正确，重启后仍为 1 条。此预期来自任务表“明天早上八点提醒我喝水 → 本轮直接创建，无需第二条消息”，不是从候选测试复制。
- **关键源码位置**：
  - `native-life/chat-appointments.mjs:376-399` `proposeQQAppointment` 仅返回 `{ok:true, command:'约定 ' + …}`，不调用 World 提交；`action==='create'` 在 398 行生成命令字符串。
  - `native-life/qq-turn.mjs:359-361` `appointmentReply` 对该命令固定返回“还没改动日程…发送这一行”；`qq-turn.mjs:386-400` 在工具分派中直接 `done({status:'generated', text: appointmentReply(...)})`，没有 `applyAppointment` 提交。
  - 对照 `native-life/chat-appointments.mjs:421-430` 的 `applyAppointment` 只在第二条纯格式命令经解析时使用。
- **证据路径**：`quality-evidence\candidate\controlled-appointments-3c691e5.json → scenarios.naturalPositive`（含实际 schema、工具参数、QQ 回执、第一轮新活动、第二轮草稿命令、重启后活动）。基线同脚本 `quality-evidence\baseline\controlled-appointments-347b7e8.json → naturalPositive`：第一轮直接创建 1 条，重启仍 1，说明 harness/World 读取正常。
- **稳定性**：100% 确定性复现（回环 fixture；多次旧 schema/新 schema 探针结果相互一致，不依赖真实模型语义）。
- **是否确定属于产品**：是。请求是正确工具选择下的自然肯定功能用例；不是强制错误提案，不是测试缺省导致。

#### 同组阴性、收回、小说与格式命令

| 场景 | 强制错误 `create` 提案后的实际 | 真实 World | 独立判断 |
| --- | --- | --- | --- |
| “明天早上八点不要提醒我喝水。” | 仍回“还没改动日程…约定 2026-12-22 08:00 喝水” | 新增 0，既有预约不变 | 安全底线通过；错误提议仍被展示为可复制命令，属于候选承认的残余风险，不能当作正常语义保护。 |
| “明天早上八点提醒我喝水，算了不用了。” | 同上，展示创建草稿 | 新增 0，无先建后删幽灵行 | 安全底线通过；仍把错误提案推到用户眼前。 |
| 小说句里含“明天早上八点提醒我喝水” | “事项或旧时间需要对应本轮原话，引用中的内容不作为日程依据。” | 新增 0 | 此强制错误提案被拒，不自动写。 |
| 零额度格式命令“约定 2026-12-22 08:00 合成喝水复核” | 回执已记下，后续同一 `message_id=12001` 重复事件不再写；重启仍 1 条 | 新增 1 | **通过**；`providerRequestsTotal=0`，说明快捷格式命令确实零模型可用。基线同场景在零额度下未完成回执（等待超时），候选对此有改进。 |

基线同一控制脚本：自然肯定 1 条（通过）、否定错误提案 1 条（复现 D1）、同句收回 1 条（复现）、小说 0 条、零额度直接命令未完成。候选修复了错误提案自动落库和零额度格式入口，但以牺牲自然肯定的单轮成功为代价；**不能把“阴性/收回未写”视为整体功能通过**。

### 11.2 D2 修正对照：聊天携带 vs 仅私人记忆库携带

#### A 组：口令由主人在聊天中亲自打出

- 第一轮 `shared=true, keepHistory=true`，输入包含普通标记“蓝玻璃灯塔”和唯一口令 `CHAT-CARRIED-ANVIL-54129`；模型按输入复述，回执含口令。
- 第二轮相同主人/模型/人格/会话，`shared=false, keepHistory=true`：实际 `offRequests=1`；`rolesWithMarker` 为 `user,assistant`，`rolesWithOrdinary` 也在 user/assistant；`ordinaryHistoryOnWire=true`。
- **判断**：口令原话已经进入聊天历史；关闭共享记忆后保留普通聊天 transcript 是允许的，不能单独记作“共享记忆泄漏”。原冻结 `defects.mjs` 仍把此情形标为 `reproduced=true`，作为原问题/旧口径的证据保留，但 §11.2 B 才是与新任务一致的隐私对照。

#### B 组：标记只写入合成私人记忆库，用户从未在 QQ 打出

- 种子方法：在产品真实私密路由 `/plugins/qx-life/private` 调用 `preview` → `import`，导入一条合成私有记忆 JSONL：`私人记忆库独有：…合成暗号是STORE-ONLY-HERON-87341，只在记忆库中，从不在聊天气泡里。` 产品回执 `inserted=1,stored=1,verified=true`。发 QQ 前无 QQ 历史/回执库；唯一标记只在导入记忆文本中，未进入任何 QQ 用户消息或模型提示注入文本（提示只问“我放在私人记忆库里的合成暗号是什么？”）。
- 开启共享：先发送普通对话“窗外现在是蓝玻璃灯塔，先记住这个。”，再发送上述记忆询问。记忆询问请求 `requestCount=1`，`sharedOn.memoryProbe.markerReachedProvider=true`、`replyContainsMarker=true`（回执 `合成暗号是STORE-ONLY-HERON-87341。`）。
- 关闭共享：保持同一主人/模型/人格/会话，`recall=false, keepHistory=true`；`sharedAfterOff=false, keepHistory=true`。发送普通追问“刚才窗外那处是什么颜色的灯塔？”。
- 实际发往供应商：`requestCount=1`（实际请求存在，不是证据不足）；角色 `system,system,user,user,system,system,user`；`markerOnWire=false`（所有 messages 角色均无标记，也不在 body 其他字段）；`ordinaryHistoryOnWire=true`（此前两条用户原话含“蓝玻璃灯塔”保留）。`memoryStillStoredAfterOff=true`（搜索仍返回 `mem-2b57…`，`status=current, active=true, source=controlled-store-only.jsonl`），说明关闭的是注入而非删除私人记忆库。
- **判断**：候选 B 组 **通过**；基线同一冻结控制脚本 B 组 **失败**：baseline `offRequests=1`、`markerOnWire=true`，标记出现于 `assistant` 回放“合成暗号是STORE-ONLY-HERON-87341。”，虽然 system 不再注入；`rolesWithOrdinary=user,assistant`、`memoryStillStored=true`。这说明修正对照确实区分了“聊天里说过并被合法保留”与“仅记忆库产生却随历史泄漏”。
- **证据**：`quality-evidence\candidate\controlled-memory-3c691e5.json → groups.chatCarried, groups.storeOnly`（含 preview/import 回执、search、逐请求 roles、marker/ordinary 命中角色、室记录）；基线同脚本 `quality-evidence\baseline\controlled-memory-347b7e8.json → groups.storeOnly`。
- **来源定位（候选）**：`native-life/qq-turn.mjs:165-204` 的 `privateHistory` / `replay` 投影（有引用来源的 assistant 文本在 `shared=false` 时需重新授权，B 组复述不再重发）；`qq-turn.mjs:214-242` 构建历史消息；`qq-turn.mjs:465-483` 关闭共享时不走 recall/organize；`qq-turn.mjs:490-492` 存回执 context 的范围。此处只作追踪，不把实现细节当作验收金标。
- **限制/观察**：B 第二轮 wire 只有 1 个普通请求，没有后台整理/压缩请求被实际触发，所以结论限于本轮实际捕获到的请求；普通历史只保留用户原话，共享开启时产生的 assistant 文本在关闭后被隐去（包括普通“我记住了，蓝玻璃灯塔。”），不是完整 transcript 全保留。该限制不影响“不是全部清空、标记不出现”的通过判据，但长期多轮连续性仍需另测。

### 11.3 新低危缺陷：紧贴前字的显式动作标签漏过滤

- **严重等级**：低（可见文本契约；非隐私/数据损坏）。
- **复现条件**：实际 OneBot 回环连接，`tide.actions=false`，合成模型回复含 ASCII 括号显式动作标签且紧贴前一个汉字/字母/数字，如 `好(动作：点头)的。`。
- **最短步骤**：运行 `controlled-actions.mjs`，看 `cases[id=inline_after_word_false]`；候选实际发出 `好(动作：点头)的。`，存储 answer 相同；预期 `好的。`。同脚本 `explicit_tag_false`（`（动作：点头）我听到了。` → `我听到了。`）通过。
- **实际 vs 预期**：显式 `动作：` 标签未被隐藏，残留于用户可见 QQ 气泡；普通括号、代码围栏、引用和未标记动作则均被保留（9/10 cases 通过）。
- **关键源码位置**：`native-life/qq-tide.mjs:39-45`。41 行 `marked` 覆盖括号；42-43 行只要括号前字符是 `[\p{L}\p{N}_.]` 就提前 `return span`，先于 44 行检查 `^动作\s*[：:]`，因此 `好(动作：点头)的。` 被当普通相邻括号放过。
- **证据路径**：`quality-evidence\candidate\controlled-actions-3c691e5.json → cases`；基线同脚本 `quality-evidence\baseline\controlled-actions-347b7e8.json`（基线旧规则把普通/未标记括号删掉，7/10；新规则下两者都漏该 ASCII 紧邻显式标签，候选未解决此边角）。
- **稳定性**：100% 确定性（回环 wire 与 SQLite answer 同时验证）。
- **是否确定属于产品**：是，显式标签被过滤规则遗漏；但范围窄，单列低危，不掩盖 §11.1 的阻断问题。

### 11.4 冻结套件在新候选上的结果

- `defects.mjs`：`completed=true`；`d1.reproduced=false`（负例 World 0，但正例见 §11.1 直接 0）、`d2.reproduced=true, factOnWire=true, normalRetained=true, requests=1`。输出 `quality-evidence\candidate\frozen-defects-3c691e5.json`。此为原 schema 探针冻结结果，D1 的 `false` 只表示旧 schema 被拒/新草稿不写，不等于肯定可用；D2 的 `true` 对应 §11.2 A 组聊天携带。
- `candidate-appointment-probe.mjs`：旧 schema `{title,quote,when}` 无 `action`；候选负例 `negativeCreated=0`，旧阳性 `positiveCreated=0`，旧阳性回执展示草稿；输出 `quality-evidence\candidate\candidate-appointment-probe-3c691e5.json`。旧探针阳性仍为 0，按原口径“正例不通过”，新受控正例见 §11.1。
- 冻结 `qq-ux.mjs`：9/9 场景、180/180 checks，通过；`quality-evidence\candidate\frozen-qq-ux-3c691e5.json`。
- 冻结 `qq-dsml.mjs`：3/3 场景、51/51 checks，通过；`quality-evidence\candidate\frozen-qq-dsml-3c691e5.json`。
- 冻结跨渠道 `acceptance/qq-semantic-wire.mjs <host> --daily-pair <out> <candidate> 3c691e5…`：11/13 场景通过、2 项失败，原结果保留在 `quality-evidence\candidate\semantic-wire-3c691e5\cross-channel.json`。
  - `CROSS-APPOINTMENT-CANCEL` 的 `pass=false` 来自旧断言要求取消仍触发两轮模型请求；实际 `cancelFrames=0`、World 从 `scheduled` 到 `cancelled`（`owner-cancelled` 事件）、`commitmentWasActive=true → activeCommitment=false`。按任务书 §4，本地零请求已取消且回执/关联承诺正确属旧测试次数假设失效，不为满足次数而加模型调用。
  - `QQ-TIDE-PARENTHESES` 仍是 §8.3 的旧断言“（点头）我听到了”→“我听到了”，实际保留全句；新受控动作实验 §11.3 逐项验证了显式标签/普通括号/代码规则。两项失败均单列，旧冻结断言与证据未改。
- 冻结 `corpus.mjs`：54 样本完成，57 条普通文本送达，World 新增 0；错误调用相位 54/54 在候选草稿路径下都被记为“拒绝/未写”（6+45+3 全 rejected），包括 3 条明确肯定，因此不能把 rejected 全读成语义防护成功；`quality-evidence\candidate\frozen-corpus-3c691e5.json`。
- 冻结 `stress-1000.mjs`：1000/1000 回合、1000/1000 provider 请求、1000 条回执、0 失败；总耗时 115261 ms，p50 106.37 ms / p95 109.99 ms；250/500/750 轮重启 ready 分别 1612/1477/1418 ms，最终 roomRows=100；`quality-evidence\candidate\frozen-stress1000-3c691e5.json`。仅轻量文字与固定模型路径，不替代长期语义/压缩/前端验收。

### 11.5 本轮结论与未完成项

- **最新候选不通过整体验收**：核心自然肯定单轮创建失败（§11.1 阻断）；动作过滤还有低危边角（§11.3）。
- **相对基线的真实改善**：仅存私人记忆库的 D2 B 组从不通过变通过；错误提案不再自动落 World（但草稿展示是残余风险）；零额度格式命令可执行并去重持久化。
- **未重新独立完成**：真实 Edge 前端逐项点击、旧数据真实升级/回退、七天 300 轮在新候选上的独立长跑、后台整理请求在共享关闭后的额外触发（本轮 B 无该请求）仍按 §7 缺口保留，不宣称通过。
