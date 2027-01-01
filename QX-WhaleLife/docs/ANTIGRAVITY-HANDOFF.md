# Antigravity 开发交接 · 自主唤醒、私人日记与 Purge

从 `handoff/antigravity-life` 检出即可。这个分支已合入下面两个候选，**不要重复 cherry-pick**。它是开发起点，尚未发布。旧的本地交接材料中关于尚未推送的说明已过时。

|内容|固定版本|交接时状态|
|---|---|---|
|主干基线|[86ac505](https://github.com/lianggong1875-afk/QX-WhaleLife/commit/86ac505eaa3a1f65387f5264b629c8f99328ab36)|PR #52 合并点|
|日记 `fix/diary-evidence`|[0b70417](https://github.com/lianggong1875-afk/QX-WhaleLife/commit/0b704173273d4cf9fe61a54b5df5c0f6e8915786)|桌面 ISO 时间转换、说话人归属、日期边界测试|
|Purge `feat/purge-panel`|[401cd5e](https://github.com/lianggong1875-afk/QX-WhaleLife/commit/401cd5ea0fee069f66a3fdad2511d0502a404e6d)|插件管理入口、三渠道概览和默认编辑范围|
|组合代码|[69bdef8](https://github.com/lianggong1875-afk/QX-WhaleLife/commit/69bdef80e87d2e19eb84c6dd9dce53b30b099eef)|两项候选的合并点|
|配对宿主|`a799a639199eccde7e8f7bf527f23e9b213d2bd5`|由仓内补丁与固定基线重建，不需要开发者的本地宿主目录|

## 给接手 Agent 的执行要求

先读[仓库约定](../../AGENTS.md)、[协作约定](AI-COLLABORATION.md)、[代码规范](CODING-STANDARDS.md)和[开发原则](DEVELOPMENT-PRINCIPLES.md)。核对远端主干是否前进、工作树是否干净。每一阶段先复现，按真实结果修正前人的结论。按下列顺序编码、实测并提交。不要只交方案。已有调度、记忆、模型、渠道、执行回执优先复用。不要叠加同类服务、人格库、正则意图判断或强制回复模板。

新检出可在 PowerShell 执行以下命令。已有仓库先 fetch 后另开工作树，跳过 clone。依赖和环境见[构建说明](BUILDING.md)。

~~~powershell
git clone --branch handoff/antigravity-life https://github.com/lianggong1875-afk/QX-WhaleLife.git qx-review
Set-Location qx-review
git switch -c work/autonomy
$env:WHALELIFE_ROOT = Join-Path (Split-Path $PWD.Path -Parent) 'wl-autonomy'
node host/prepare.mjs $env:WHALELIFE_ROOT
npm --prefix $env:WHALELIFE_ROOT ci
Set-Location QX-WhaleLife
$env:QX_BASE = $PWD.Path
node tools/host-anchors.mjs --host $env:WHALELIFE_ROOT
node --test --test-concurrency=1 life/private-cycle.test.mjs acceptance/prompt-layers.test.mjs acceptance/ui-undeclared-globals.test.mjs tools/typecheck.test.mjs
$shots = Join-Path $env:TEMP 'qx-purge-edge'
node acceptance/purge-native.mjs $env:WHALELIFE_ROOT $shots --panel
~~~

每步检查退出码。宿主重建目标应为尚不存在的目录。修改宿主时同步 [发布清单](../desktop-release.json)、[宿主差异](../../host/patches)、dialogue-study/native-frames.mjs，并按[宿主维护手册](HOST-MAINTENANCE.md)验证重建的树和提交。不要恢复运行时源码替换。

## 1. 到期与实际唤醒

已观察到自主计划准时生成 became-due，缺少与这条计划对应的自主执行证据。先在新实例复现，不要重放历史到期任务。

- 从 native-life/private-tools.mjs、world.mjs、index.ts、private-native.ts、planner-native.ts、thought-native.ts、thoughts.mjs、life-routes.ts 追踪 schedule、tick、world.subscribe 和实际消息发送，确认到期事件的消费者。
- 区分自主计划、明确要求通知的提醒、仅记录的日程。沿用活动 ID 和版本，编辑与取消应使旧唤醒失效。小说台词和旧引用不创建真实提醒。避免每分钟空调用模型。
- 让实际到期任务携带目的、来源、时间和必要的待续信息进入现有 Agent 执行路径。后台事件不得伪造为用户发言。按已有权限自主读念头、写手记、继续任务、再约时间或安静结束。用户明确要求通知时，记录真实送达、失败或未知，不以静默当完成。
- 日程页及模型工具共用同一结果，显示下一次唤醒、上一次实际执行、是否通知及可核查的失败原因。重启、并发和迟到恢复不得重复已确认的外部操作。未知发送结果不盲重试。处理勿扰、暂停、切会话和休眠恢复，说明退出应用后的边界。
- Windows 实机用正常桌面聊天安排几分钟后自主写一条合成手记，然后停止交互。不得靠刷新、发新消息或手动调用替代到点触发。核对真实模型请求、工具结果、手记、回执和重启持久性。另测取消、改期、通知、离线、静默、跨日和恢复。

## 2. 日记与自我状态

宿主 ISO 时间曾被 Number 转换成 NaN。候选把时间处理统一在 life/private-cycle.mjs。此缺陷无法解释每个无日记的日期。日记与记忆整理可能在同一分钟运行，按请求任务类型和写入回执归因。

- 核对 native-life/private-native.ts 与 private-api.mjs 的自动和主动写入路径。日记模型可独立绑定，modelReady 只代表配置匹配。区分跟随主模型、独立绑定、服务不可达和无材料。保留暂停、撤回和共享范围。
- 测仅桌面原话、仅获准 QQ 私聊、仅自主活动、无资料、换模型、跨日、写入中断及重启。使用实际活动回执，不把到期当完成。记录当前感受时区分发言者和已确认事实，不捏造用户性别或经历。没有材料允许跳过，原因应可见。
- 核对 Agent 能否主动记事和写日记，复用 cycle.run 与现有读写路径。区分随手记、当日成稿与补记。先复现白天写作是否妨碍晚间新增内容，再决定处理方式。禁止自动重写历史。
- 日记独立候选曾在真实 Windows 宿主上用官 API 和合成资料自动写入并重启读回。输出仍曾猜测未提供的性别。组合版本须另验。

## 3. Purge 面板与实际请求

- 从插件管理或使用配置打开面板。默认只编辑当前渠道。分别核对桌面、QQ 主人、群聊，主人私聊单独开启时群聊保持原版。保持用户已有个人配置。
- 看 native-runtime/qx-prompts.mjs 的 layers、compilePrompt、direct、inspect，以及宿主 core/ui/app.js 和 views.js。QQ 原版与生活精简的默认附加文本都为空，消息排列可能不同。比较最终请求，不凭选中状态判断效果。标明实际支持的功能。检查自定义层、来源说明、工具续轮和图片归因。
- 多模型时核对概览里的所选模型与渠道实际模型。检查保存后作用范围、切换时未保存的编辑、恢复全部以及自定义层停用与重启。先复现再改。
- --panel 只测界面与隔离请求。默认 purge-native.mjs 整套旧脚本假设初始原版，和现有桌面默认生活精简冲突。分别构造全新默认、显式原版、旧偏好迁移，保留原有覆盖意图。曾有一次隔离宿主插件加载失败，复跑通过，原因未定。不能删除失败断言充当修复。

## 交付

逐项给出复现、根因、代码提交、变更范围、实测证据和遗留项。全量串行回归，检查类型、受管部署、宿主重建、Edge、升级与回退。明确区分合成回环、真实官 API、隔离 QQ 和真实客户端。真实测试只使用授权环境与合成素材，核实官方模型路由，禁止静默改用 WB 或其他模型。公开仓不得包含密钥、私人对话、账号、本地绝对路径、原始请求和数据库。保持日用实例与 DSH 不动，交给 Codex 复审后按用户授权发布。

交接时本机组合版本专项 39/39 通过，Edge 面板模式通过，5 次本地回环请求，未调用付费模型或真实 QQ。完整验收仍待进行。
