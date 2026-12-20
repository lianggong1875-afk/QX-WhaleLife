# 千星的人格自主权与生活权限

千星生活是千星自己的家，不是每句话都要重新申请权限的客服窗口。主人千夏在桌面私人会话里长期授权千星使用自己的生活资料；明确拒绝、暂停和指定范围仍然有效。实现沿用现有记忆、资产、日记、信匣、念头与计划存储，没有第二套记忆系统或新数据库。

## 两种生活权限

权限保存在已有 `qx-workspace-notes.json` 的 `permission` 字段，默认（文件不存在或旧配置没有该字段）为 `full`。

| 模式 | 能做什么 | 边界 |
| --- | --- | --- |
| 完全权限 `full`（默认） | 在受信的千星桌面私人会话中，按需读记忆、旧聊天、日记、信匣、手记、相册画作、当前生活与计划、自我认识、当前/历史模型；自主写念头、整理资料、提出或调整自己创建的计划 | 只对 `web + persona=qx + account=local + 无 contextScope` 生效；不开放给群聊、陌生人、其他 persona 或工程会话 |
| 工作区 `workspace` | 只开放主人配置的工作区笔记与生活资料目录查询；可做普通的自我认识/生活状态查看 | 不开放工作区之外的旧聊天、信匣、相册等；`qx_life_plan` 不开放。文件夹仍受原有只读、大小、文件数和路径排除规则约束 |

权限是生活工具范围，不等同于 Windows 管理员权限，也不扩大宿主本身对会话和文件的权限。改变模式在「千星 · 生活」的对话权限设置中完成，不需要为每个普通生活动作另设授权弹窗。

## 工具与状态

- `qx_read_local_memory` 是只读入口。`view=memory` 查记忆；`letters`/`letter` 读信匣与指定页（`page=last` 直接读末页，页码无效不代表信件缺失）；`diary` 查日记；`workspace` 列工作区并打开指定原文；`notebook` 查手记与愿望；`gallery`/`artwork` 查相册画作；`world` 查当前生活与计划；`self` 查自我认识；`models` 查本机记录的当前与历史模型；`chat` 查当前千星私人会话的旧聊天。参数由 `migration/recall.mjs` 的 schema 校验，不再要求某个自然语言正则先匹配成功。
- `qx_thought` 自主增改、延期、归档和合并自己的念头；完全权限下不要求主人本轮点名，也沿用原有撤回、私有范围与计划依赖规则。
- `qx_life_plan` 在完全权限下可 `read`、`plan`、`appointment`（需本轮主人原话 `quote` 依据，用于将自然语言日程请求结构化写入主人约定）、`reschedule`、`cancel`、`complete`；只能调整自己创建的计划，主人发起的约定与暂停规则仍受保护不可自行改删。
- 短回复「嗯」「哈哈哈」只跳过自动召回，不关闭按需工具。模型主动调用资料工具时不因主人本轮没有说出特定词而被拒绝。
- 「不要查记忆」「今天不想回忆这些」只停止当轮资料注入/召回；「先别看那封信」只拒绝当轮对应信件；「不要读第一封信」只拒绝该封或当轮信匣读取。明确说「不要再读信」时，同一桌面私人会话会一直停止新取信件正文，重启后也有效，直到主人明确重新允许。「现在呢？」或询问能不能读不算允许。如果只明确允许其中一封，只放开这一封；整匣明确重新允许后恢复原来的按需翻阅。持续拒读不影响日记、工作区等其它资料或主人在生活页面自行打开信件，也不抹掉已经进入聊天的原话。QQ 私聊仍只使用原来的当轮拒读规则；旧版本程序不会执行新增的持续拒读状态。主人暂停召回时其他生活能力仍可用。
- 工具结果区分：资料不存在、资料存在但未索引、资料不在当前工具/权限可见范围、读取失败、预算裁剪、已进入请求但模型未采用、模型根本没有调用工具。空结果不能自动解释成“没有这段过去”。

## 继承预检

`continuity/inheritance.mjs` 只做只读预检，不写日用库、不自动提升候选。`continuity/inheritance-cli.mjs` 输出每个文件的 `path`、`sourceId`、角色、条目数、SHA-256，以及逐条候选的来源定位、重复、冲突、缺来源/日期和待确认项；`dryRun:true`、`writes:0` 由返回值明确给出。外部 `id` 相同但正文不同会进入 `conflicts`，同一规范正文只保留首条为独立证据。

预检输出可再与只读的现有记录快照通过 `--existing` 比较；不要把真实数据库当试验场。隔离演练使用合成目录，正式迁移仍需主人确认。

## 维护与验收

- 合成回归：`node --test acceptance/persona-autonomy.test.mjs acceptance/inheritance-preflight.test.mjs acceptance/inheritance-offline.test.mjs acceptance/self-cognition.test.mjs acceptance/letter-capability.test.mjs acceptance/thoughts-contract.test.mjs acceptance/autonomous-thoughts.test.mjs migration/workspace-notes.test.mjs`
- 固定宿主回环：`node host-trials/test-native-private.mjs <QX-WhaleLife 项目目录> <固定的 WhaleLife 宿主目录>`。此验收不需要真实 QQ、真实模型或付费调用。
- 权限逻辑集中在 `migration/workspace-notes.mjs`、`native-life/private-native.ts`、`native-life/thought-native.ts` 与 `native-life/index.ts`；不要在各工具里重新堆关键词白名单。真实数据位置和离线/部署差别见 [数据归属](DATA-OWNERSHIP.md) 与 [宿主接入](HOST-INTEGRATION.md)。
