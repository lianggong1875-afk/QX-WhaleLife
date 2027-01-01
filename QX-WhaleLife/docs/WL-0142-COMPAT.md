# WhaleLife 0.1.42 兼容性核对

基于千星 `a6af6ec` 和 [WL 主干 d5ee98d](https://github.com/iinukami/whalelife/commit/d5ee98d1d7fefa4ecd0edded0134738553f73938)，包含 v0.1.42 之后的视听理解清单。千星仍按 0.1.22 接口判断安装兼容性。精确配对见 [发行清单](../desktop-release.json)。

## 这次同步的范围

保留前一轮五项修复，以及千星的 Purge、私人记忆、日记额度、附件、回退和工具活动展示。以下提交按功能回移植，适配了千星的会话记录格式和工具调用路径。

| 领域 | 上游提交 | 变化 |
| --- | --- | --- |
| 插件 | dd85a39、db7fb1c | 单个插件目录出错不影响扫描其他插件，停用父实例时立即撤销旧子实例 |
| 事实与检索 | 65d7a4a | 按本轮人格版本检索历史，模型写事实时校验读取版本，同轮连续写沿用自己提交的版本 |
| 共享记忆 | d2fe088、407a5bf、5801d56、ca104aa | 按来源和正文版本核对目标，分享前可查全文，保存检索设置不重放旧成员列表 |
| 消息回执 | e34b3e2、b13a9ea、9425615 | 保护已确认正文和送达状态，按会话排序通知，重复打开补充消息等待原轮投递 |

千星私人记忆继续使用原先的独立入口。WL 共享记忆修复适用于原生记忆路径。渠道测试覆盖宿主适配器，千星自有 QQ 桥仍需单独验收。保留原有路由索引，未迁入上游分片回执与新版备份格式。未引入 Vue Beta、头像、插件休眠、第二套后台日记或发行包。回退开发配对时同时切回产品 `a6af6ec` 和按该版补丁重建的宿主 `48d046a`，不要只改版本号。

## Windows x64 插件判断

在空目录运行配对宿主的安装计划逻辑。48 项中，23 项选中目录版本，9 项选中旧版，15 项没有兼容版本，1 项仅手动安装。**试用**表示可先独立验证，**配置**需要服务、设备或账号，**整合**表示有安装计划但涉及千星现有职责。未下载或执行插件，未验证真实账号、外部服务和模型调用。

官方新装读取宿主随附清单。社区插件使用[上游目录](https://github.com/iinukami/whalelife/blob/d5ee98d1d7fefa4ecd0edded0134738553f73938/market/catalog.json)与配套父包清单。每行独立预览，实际已有插件会影响依赖选择。例如单装游戏平台选 0.1.15，双人跑团会规划 0.1.16。QQ 群聊可能带入 QQ 0.33.0，不能与千星现有同账号接入并用。

| 建议 | 插件与来源 | 目录版本 | 新装预览 | 使用条件 |
| --- | --- | --- | --- | --- |
| 试用 | [网上冲浪](https://github.com/iinukami/whalelife-plugin-surf) | 0.1.2 | 0.1.2 | 先试公开检索和正文读取 |
| 试用 | [B 站](https://github.com/iinukami/whalelife-plugin-bilibili) | 0.2.11 | 0.2.11 | 需网上冲浪，先读字幕，评论另行配置 |
| 试用 | [图库](https://github.com/iinukami/whalelife-plugin-gallery) | 0.1.6 | 0.1.4 | 本地收藏与检索，先用合成图片核对 |
| 试用 | [提示音](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-chime) | 0.3.1 | 0.3.1 | 按渠道筛选，避免和桌面通知重复 |
| 试用 | [搜索引擎](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-search-engine) | 0.4.3 | 0.4.3 | 有学术检索需求时再加，避免重复搜索 |
| 试用 | [B站合集](https://github.com/ain-ily/whalelife-plugin-bili-collection) | 0.1.0 | 0.1.0 | 查合集顺序与时长 |
| 试用 | [游戏平台](https://github.com/iinukami/whalelife-plugin-games) | 0.1.16 | 0.1.15 | 先检查人格和存档归属 |
| 试用 | [鲸湾商街](https://github.com/iinukami/whalelife-plugin-whale-bay) | 0.9.10 | 0.9.10 | 需游戏平台 |
| 试用 | [三张旧牌](https://github.com/handsomebigboy/whalelife-plugin-three-old-cards) | 0.13.3 | 0.13.3 | 需游戏平台，留意父插件版本 |
| 试用 | [双人跑团](https://github.com/SSSSmallSlimeSmile/whalelife-game-duo-rpg) | 0.2.18 | 0.2.18 | 需游戏平台，先用新存档 |
| 试用 | [小说写作](https://github.com/FelixTaXk/whalelife-community-novel) | 0.5.1 | 0.5.1 | 先独立写作，暂不启用 QQ 操作 |
| 配置 | [视听理解](https://github.com/iinukami/whalelife-plugin-vision) | 0.7.0 | 0.5.0 | 需配置视听模型，先测独立识图，再接千星附件 |
| 配置 | [画室](https://github.com/FelixTaXk/whalelife-community-studio) | 0.2.27 | 0.2.27 | 需绘图后端，部分操作还需要 Python |
| 配置 | [语音模块](https://github.com/FelixTaXk/whalelife-community-voice) | 0.15.0 | 0.15.0 | 需语音引擎和音色 |
| 配置 | [嗓子 · GSV](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-voice-gsv) | 0.8.22 | 0.7.19 | 本地语音引擎，需核对参考音与模型 |
| 配置 | [耳朵](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ear) | 0.1.17 | 0.1.17 | 需要麦克风和识别服务，指定目标会话 |
| 配置 | [看屏](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-peek) | 0.1.11 | 0.1.11 | 先限定抓屏范围，检查截图留存 |
| 配置 | [抖音](https://github.com/FelixTaXk/whalelife-community-douyin) | 0.4.10 | 0.4.10 | 需网上冲浪，登录和互动另行配置 |
| 配置 | [Heybox (小黑盒)](https://github.com/M0yuii/heybox-agent-kit) | 1.0.5 | 1.0.5 | 浏览和账号发帖分开验证 |
| 整合 | [QQ](https://github.com/iinukami/whalelife-plugin-qq) | 0.33.0 | 0.28.0 | 与千星 OneBot 同账号不能双开回复 |
| 整合 | [QQ 空间](https://github.com/iinukami/whalelife-plugin-qzone) | 0.5.3 | 0.5.2 | 依赖官方 QQ，先解决账号连接复用 |
| 整合 | [QQ 群聊](https://github.com/FelixTaXk/whalelife-community-qq-group) | 0.6.10 | 0.6.10 | 会引入官方 QQ，保留千星群只拟稿规则 |
| 整合 | [QQ 官方机器人](https://github.com/YlovexLN/whalelife-plugin-qqbot) | 0.1.0 | 0.1.0 | 独立机器人身份，避免主账号和群路由重复 |
| 整合 | [Discord 文字聊天](https://github.com/Tawake1/whalelife-plugin-discord) | 1.0.3 | 1.0.3 | 先划分私信、频道、人格及记忆可见范围 |
| 整合 | [自主性](https://github.com/iinukami/whalelife-plugin-autonomy) | 0.7.0 | 0.6.3 | 保留现有 World 调度和主动发送回执 |
| 整合 | [日程](https://github.com/FelixTaXk/whalelife-community-schedule) | 0.8.5 | 0.8.5 | 与 Planner 共享日程，防止重复注入 |
| 整合 | [电脑与文件](https://github.com/iinukami/whalelife-plugin-computer) | 0.5.0 | 0.4.0 | 与现有文件授权、工程执行边界对齐 |
| 整合 | [思维空间](https://github.com/SSSSmallSlimeSmile/WhaleLife-thinking-space) | 0.6.11 | 0.6.11 | 核对现有技能、工具权限和重试语义 |
| 整合 | [账本](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-ledger) | 0.3.4 | 0.3.4 | 先对账，避免把统计重复计入洞察面板 |
| 整合 | [Magpie 网关](https://github.com/YlovexLN/whalelife-plugin-magpie) | 0.0.4 | 0.0.4 | 与已有模型路由、MCP 和用量统计去重 |
| 整合 | [无头代理](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents) | 0.6.10 | 0.5.1 | 先用只读任务核对 DSH 委派、取消与回执 |
| 整合 | [鲸语·桌宠](https://github.com/zzs-awa/projects) | 0.16.1 | 0.16.1 | 对齐桌面会话、人格、托盘和自启，另需 Electron |
| 暂缓 | [家](https://github.com/51921hk/whalelife-plugin-home) | 0.66.49 | 要求 0.1.27 | 对齐千星已有 Home 和 World 状态 |
| 暂缓 | [自诊](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-selfcare) | 0.2.6 | 要求 0.1.40 | 先只读巡检，避免与服务重启逻辑冲突 |
| 暂缓 | [自我迭代](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-selfcare-loop) | 0.1.6 | 要求 0.1.40 | 依赖自诊，应复用工程任务进度 |
| 暂缓 | [自我唤醒](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-wake) | 0.2.7 | 要求 0.1.40 | 依赖自诊，不能另起一套唤醒 |
| 暂缓 | [鲸语 · WhaleCall](https://github.com/xueheyezi/whalelife-plugin-whale-call) | 0.19.2 | 要求 0.1.40 | 另需实时语音密钥与通话记忆边界 |
| 暂缓 | [鱼塘来信](https://github.com/xueheyezi/whalelife-plugin-pond-letter) | 0.2.2 | 要求 0.1.25 | 需邮件服务及发件授权 |
| 暂缓 | [MCP 服务器](https://github.com/youning86/whalelife-plugin-mcp) | 0.1.0 | 要求 0.1.26 | 限制能接入的工具和工作区 |
| 暂缓 | [听说读写](https://github.com/youning86/whalelife-plugin-omni) | 0.1.0 | 要求 0.1.28 | 与语音、文件、终端、绘图能力重叠 |
| 暂缓 | [鲸鱼歌声](https://github.com/xueheyezi/whalelife-plugin-whale-song) | 0.4.30 | 要求 0.1.29 | 需额外引擎与模型 |
| 暂缓 | [消息渠道中心](https://github.com/youning86/whalelife-plugin-channels-hub) | 0.1.2 | 要求 0.1.28 | 路由与现有账号管理重叠 |
| 暂缓 | [嗓子 · GSV 翻唱](https://github.com/SSSSmallSlimeSmile/whalelife-community-voice-cover) | 0.3.25 | 要求 0.1.26 | 还需新版 GSV 父插件 |
| 暂缓 | [文字冒险](https://github.com/asd806384376/whalelife-plugin-adventure) | 0.1.5 | 要求 >=0.1.30 &lt;0.2.0 | 需要分开维护游戏存档与生活记忆 |
| 暂缓 | [WL桌面控制台](https://github.com/BF-amazing-elder/whalelife-console) | 0.1.5 | 要求 0.1.39 | 与千星桌面壳重叠 |
| 暂缓 | [人物库](https://github.com/hcy8754939-a11y/whalelife-community-character-db) | 0.1.1 | 要求 0.1.34 | 检查自动附加资料对日常聊天的影响 |
| 暂缓 | [WorkBuddy](https://github.com/ZweiEins/whalelife-aixi-kan) | 0.1.18 | 要求 >=0.1.35 &lt;0.2.0 | 涉及本机账号和自动签到 |
| 手动 | [颜色便签](https://github.com/iinukami/whalelife-community-color-note) | 0.1.0 | 无 | 商店没有审核包计划，仅作示例 |

家、鲸语、无头代理和自诊已另做[本地候选包配对验收](WL-PLUGINS.md)。表内版本与分组保留商店原始判定。

## 复核方法

准备千星配对宿主及其依赖，另将公开上游检出至 `d5ee98d`。从 QX-WhaleLife 目录运行 [检查脚本](../tools/plugin-compat.mjs)。第二个参数仅提供目录和清单数据。脚本不读取日用实例。

```powershell
node tools/plugin-compat.mjs $env:WHALELIFE_ROOT $env:WL_UPSTREAM
```

输出的 `version` 来自上游目录，`install` 是本次计划选中的版本，`steps` 包括父插件，`reason` 给出阻塞原因。安装仍需宿主校验实际包、目录归属和授权。
