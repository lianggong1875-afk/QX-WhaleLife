# 0.11 独立审查：千星发起一次对话时，模型实际收到了什么？

**结论**：不能把 DSH 的角色或压缩机制套在 WhaleLife 上。这个版本的新配置默认**完整历史、不开自动日记**；原生日记已经要求第一人称，旧版短摘要才有反复引用上轮摘要的风险。日常场景可以压短原生工具工作说明，不应整体覆盖人格或改写权限。插件给出的资料、历史背景、共享事实是三个不同入口，关掉其中一个不代表其他两个消失。

审查对象：[WhaleLife v0.1.22，固定提交 1e68207](https://github.com/iinukami/whalelife/tree/1e68207c3e7322013bb1d575ffbcf9e8471091aa)，另对照 QX 0.10 的启动器与本次 0.11 候选代码。下文“实测”指 Linux/Node 24.24.0、真实上游 boot、独立插件子进程和 RPC、真实请求序列化及回环 HTTP/SSE，合成会话与合成应答。没有读取私人档案、使用真实 QQ、Windows 用户目录或调用付费模型。

## 一、输入来源逐项查证

|阶段|固定源码与观测|对开发的约束|
|---|---|---|
|谁在说话|[channels.ts:746–765](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/channels.ts#L746-L765) 的控制台路由是 web / local / peer=会话，来源是 core / web / 控制台。另见 [plugin-services.ts:31–83](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/plugin-services.ts#L31-L83)；插件可以指向同一会话，但来源是 plugin。|当前选中的标签页、输入中的昵称和“我是主人”都不能授权；执行队列出队后按实际路由判定。|
|人格和通用指令|[persona.ts:17–52](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/persona.ts#L17-L52) 每次读取用户人格文件，按 ID 和原文摘要分版本；通用规则声明助手身份、第一人称归属、记忆与提醒边界。QX 新装默认文本见本仓库 [start.mjs 的 bootstrap](../native-runtime/start.mjs)，不等于用户当前文本。|在测试主链未见固定 coding agent / Chief of Staff、强制汇报模板、每轮结尾总结或重复注入人格正文。第三方人格文件和插件可能自带。保留原生[人格读取、编辑与切换](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/web.ts#L544-L555)，包括正文里与宿主标题相同的文字。|
|历史与来源|[session.ts:415–565](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session.ts#L415-L565) 读取有效历史及范围，再追加本次用户记录。可按会话或人格版本筛选。工具、回执、投递确认不是普通私聊。[context-material.ts:11–38](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/context-material.ts#L11-L38) 把持久插件背景编码为有作者、来源和标签的 user 角色资料。|不能只凭 role 抽取原话；不能把生成、执行、已送达混为一谈。未成功的 turn 也可能留下用户输入；归档不等于成对会话。|
|事实、检索与活动|[session.ts:545–599](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session.ts#L545-L599) 区分共享事实、当前会话独立事实、摘要、检索片段。检索排重依靠正文等条件；[memory-engine.ts:747–837](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/memory-engine.ts#L747-L837) 还可能取显式共享空间。QX 正常模式 [private-native.ts](../native-life/private-native.ts) 可按需返回日记、约定、语义/本地检索；搬家试验分支走不同入口。|关闭历史不等于清空事实。压缩后若不检查检索来源，旧原文可能原样回来。QX 不把原生日记、生活日记和 World 回执直接合并为确认事实。|
|时间、语言、任务|[context-material.ts:45–74](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/context-material.ts#L45-L74) 有来源警告、时间语义和一段连续工具操作指导，提到 inspect_execution；还会有工具 schema。历史时间、事件时间和[本轮主干时间](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/time.ts#L52-L80) 用途不同。可选[中文思考偏好](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/reasoning-language.ts#L7-L18) 在发送副本上生效。|未见系统强制最终回复语言或文风。保留事实来源、时间、权限及不虚构执行结果；只在识别到已知工具说明且不是工程内容时精简该段。|
|当轮插件|[session.ts:677–703](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session.ts#L677-L703) 完成历史与日记决策后再收集非临时会话的插件资料。[provider 实现](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session-context-provider.ts#L45-L114) 并行收集、按插件 ID 排序并完全相同文本去重，共用至多 500 ms 单次期限，每项至多 1024 个码点，整体按估算 1024 tokens，超出可整条移除。|实测独立插件只看到 sessionId、personaId、channel、text、signal；不能据此独立证明 sender/owner。此钩子适合补充资料，**已来不及替换前面超窗的历史**。|
|序列化和工具续轮|[session.ts:789–797](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session.ts#L789-L797) 主链传宿主工具顺序对象。[llm.ts:66–115](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/llm.ts#L66-L115) 合并模型参数、兼容编码、排序工具并开启 SSE usage。图片/辅助描述、迟到的同轮输入、assistant 工具调用、工具结果和协议所需 reasoning 也可能进入请求。|不拆 tool_calls 与 tool_call_id，不把过滤 schema 当作执行权限。日记、旧版维护、插件自行发起的模型调用、兼容性和缓存探测都不是这条主链；不能在全局替换所有 llm.chat。|

## 二、压缩的三个原生分支

[配置解析](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session-context.ts#L23-L46) 先看会话，再看全局。同层有 diary_enabled 时优先；旧配置字段也可能触发 legacy。**不要只读某一个 memory_mode 字段。**

1. **full**：新示例设置开启历史、关闭自动日记。按完整有效历史组装；已有有效日记仍可替代其覆盖的记录。超过已知容量拒绝，不自动删除历史或换会话。
2. **diary**：[预算及选择](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/session.ts#L637-L676) 计入输出预留，默认 80% 触发、50% 目标；容量未知不自动整理。按完整旧交流选源，不含本次输入。另发一次[日记请求](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/memory-diary.ts#L51-L99)：中文提示要求助手第一人称，返回 `{"diary":"…"}`；区分执行结果、原话与猜测，不复述参数。不是硬性语言或人称校验。截断、工具调用、无效 JSON、来源变化或未节省空间时不写新日记。按[有效来源核验](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/memory-diary-state.ts#L66-L81) 去掉已覆盖部分的本轮投影，原档仍在。
3. **legacy**：[短期和长期维护](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/memory-lifecycle.ts#L152-L214) 用中文要求 JSON 摘要，目标 120–160 字、上限 200 字；长期还有 cognition/reviews。没有强制第三人称，输入包含旧摘要与新增经历，存在累积偏差。旧式短摘要和原生日记不是同一轮同时启用的两条自动压缩路径；共享事实、检索和外部生活日记仍可能在语义上重复。

**实测**：在 11,000 上下文窗口、512 输出上限的合成配置下，连续两次触发自动日记，各取 10 条源记录。第二次整理未收到第一次日记正文；之后主请求包含两篇日记，早期原话仍能在本机原始会话中查询。关闭自动日记后两篇日记仍在主请求中。测试双重断言请求结构和原档，不以合成模型的语言质量代替盲评。

## 三、实测结构差异与污染反例

实际发送布局见 [contextFrame](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/context-material.ts#L76-L152)。本机回环启用连接优化后，空历史为 `system(稳定规则) → system(动态) → user`；次轮为 `system(同样的规则) → user → assistant → system(动态) → user`。日记可在规则之后另占一个 system。官方 DeepSeek 的非旧模式在此版本已走 stable；代码判断不是官方服务实测。带思考和工具时，历史可能被编码成整条带来源的 user 引文，见 [llm.ts:20–36](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/llm.ts#L20-L36)。Gemini/GLM 又有不同布局；不做跨协议强排。

|独立复现实验|结果|
|---|---|
|相同“晚安”、新会话、同一普通布局、插件与合成模型；比较服务器收到的两个真实 JSON|关闭适配 **6100 B**；开启私人门控、缓存规范化和精简 **5861 B**。去除动态时钟后，已识别的工具说明缩短 **239 UTF-8 字节**。两者均为 system → user（插件资料）→ user（真实输入）；工具数组深比较相同，非 system 消息相同，用户人格中的同名标题完整保留。不能由此换算 token、费用或命中率。|
|插件启用、停用|注册的临时资料不进历史；停用后资料和插件工具消失，但先前 appendContext 写入的有标签背景仍然可见。前后历史不同，这一项不能拿字节数作性能对照。|
|插件临时 task 指向已有 web 会话|原生 task 单独使用仍看见原话、已存插件背景和共享事实。显式 isolated + 空工具列表才不见上述资料，且仍有人格。启用 QX 私人门控后，两种插件直入受保护会话的生成请求都被拒绝，未到达模型。工程任务应使用独立会话。|
|合成渠道 A/B，工具关闭|默认不同 peer 不共用原话。共享事实和独立插件仍可进入两者的请求；**关工具不是关记忆**。|
|合成渠道显式 bind 到 web 会话|原生生成可以看到该会话历史。启用私人门控后，已绑定会话的 web 生成和该渠道的生成均被拒，回环无新增请求；普通非 web 渠道未被改写。绑定动作本身与失败回执仍属宿主管理。|
|独立插件读取与写入|开启私人门控后，独立插件仍可通过原生 readSession 读取本轮合成原话、注册提示、写入标注背景。**这是有意保留的反例，不是沙箱通过。**|

**并发与撤销实测**（另开 --race 组，真实加载 qx-life 和独立插件）：在预算与压缩确定后、主模型调用前，通过另一个上下文回调和第二个 SQLite 连接分别撤销便签、变更策略、暂停召回。三个请求均被拒，回环端没有收到对应的模型请求。恢复后正常生成，原文未删除。另验证相同人设可以按需接续；按人格限定历史时，切换 A → B → A 不带回第一次 A 的话题；停止生活插件停止适配，重新启用可继续衔接。没有测试网络请求已经发出后的撤回。

## 四、接入决策、残余风险与回退

- 本次使用 [turn-scope.mjs](turn-scope.mjs) 的显式开关，在真实分发后检查 web 格式、路由、来源和渠道绑定，给合格的 qx 轮次设置短时作用域；主模型前复核。开关打开会拒绝其他插件直接借用受保护 web ID 生成消息，可能影响原来这么做的插件。关闭全部增量开关恢复宿主行为，不代表撤销已存在的共享空间、绑定、插件背景或原生日记。
- [handoff-host.mjs](handoff-host.mjs) 在预算前通过单轮视图处理合格旧对话。原生日记或旧摘要模式不叠加二次压缩；工具链、资料回执、不确定来源不能被当作连续原话。召回还需限定来源，防止旧段被检索直接拼回。不要用正则删除整段人格或在全局篡改消息历史。
- **信任边界**：上游的[插件进程](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/plugin-process.ts#L30-L54)不等于权限沙箱。[读取会话接口](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/memory-engine.ts#L1225-L1249)、全局事实、显式共享空间、渠道重绑定、插件自身的模型请求和[宿主诊断](https://github.com/iinukami/whalelife/blob/1e68207c3e7322013bb1d575ffbcf9e8471091aa/core/model-http.ts#L66-L80)均超出 QX 单轮视图。上线前核对允许加载的插件和共享空间，不把私聊原文写进全局事实，不合并不同群的会话 ID，未经审查的渠道应在独立数据根和低权限进程运行。若启用原生详细诊断，可能记录请求正文；外发前需单独审查。
- **升级风险**：runChat 参数位置、toolOrder 对象身份和 diaryContext 调用顺序是固定版本内部约定，不是稳定插件 API。升级前固定新版本并重跑探针、主链、工具回合、撤销和回退测试。未知版本不沿用此结论。该实验没有证明工程化语气的因果、真实 QQ 插件安全、真实 DeepSeek 命中、速度或价格。

## 复查

从项目根目录、使用已装依赖的干净上游检出副本（**不是运行数据目录**）：

```powershell
node .\continuity\probe-upstream.mjs "C:\tests\whalelife"
node .\continuity\probe-upstream.mjs "C:\tests\whalelife" --gate
node .\continuity\probe-upstream.mjs "C:\tests\whalelife" --race
```

[探针](probe-upstream.mjs) 校验固定提交和关键源码状态，新建临时数据根与已知测试插件；仅绑定 127.0.0.1，退出清理。基础组每轮 14 次回环请求；加门控组包含基础组和额外对照，每轮共 19 次。[并发与撤销组](probe-races.mjs) 每轮 33 次回环请求。三组各运行至少三次，[结构结果](host-proof.json) 各自相同，故每组仅存一份指标。未保存请求原文。字节量受时区标记和宿主版本等影响，复核应以脚本断言及同条件差值为准。
