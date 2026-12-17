# 千星 0.12：逐字原话、海马体与缓存诊断

基线：QX 0.11.0 `9c9279171fe10a1d41dbadfbba93693fdf985258`；固定 WhaleLife `1e68207c3e7322013bb1d575ffbcf9e8471091aa`。不更改正式安装、不读取个人原件、不调用付费服务。

## 研究决定

- [Generative Agents](https://dlab.epfl.ch/teaching/spring2024/cs727/papers/park2023generative.pdf) 将近期性、相关和重要性分开，也为反思保留观察依据。采用分离排序和来源链，不把反思自身作为证据，也不做睡眠拟人化式的额外付费唤醒。
- [MemGPT](https://arxiv.org/abs/2310.08560) 的分层管理有用，但千星已有五层逻辑视图。不另装运行器、数据库或另一个摘要调度器。
- [Zep / Graphiti](https://arxiv.org/abs/2501.13956) 说明事件的有效时间与系统得知时间不同。这里只做有界关系与追加修订，重要事实的时效和可信度不会被一次新召回重写。
- [LongMemEval](https://proceedings.iclr.cc/paper_files/paper/2025/hash/d813d324dbf0598bbdc9c8e79740ed01-Abstract-Conference.html) 区分检索、跨会话、时间、知识更新和拒绝瞎答。本轮合成实验借用这些测试维度，没有运行它的标准题集或声称达到基准分数。
- 以只读 Aixi 包为参考，保留 Aixi 和千星的代码边界。见 [Aixi 复核](continuity/AIXI-REVIEW.md)；不安装、执行或分发外部包代码。

## 上下文与缓存事实

[DeepSeek 官方缓存依据](https://api-docs.deepseek.com/zh-cn/guides/kv_cache/)：服务默认启用，准确匹配已经落盘的前缀单元才可命中。单纯 UTF-8 相同不代表实际缓存。官方版本和 [费率页](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 核对日为 2026-12-15；此时 `deepseek-flash` 显示 V4.1-Flash-1214，Pro 显示 V4-Pro-0813。价格有峰谷，不是免费的；后续运行使用时请再核价。响应字段、收据、估价、缺失与本地结构统计分别展示。

固定宿主的官方 DeepSeek 布局本就后置动态尾部。我们保留基础人格和工具权限，将资料限于必要场景；新认知不会重写系统身份。相同话题在缓存上出现模型切换、前缀结构变化、后台数据变化、工具 schema 改动都有不同影响；只能从该项证据判断，不把命中波动全部归罪于某个插件。

**安全取舍**：正式配置不提供按视觉推测的工具删除。声明式能力按需注册可验证，其他可执行插件能力要按真实宿主配置核对。只有经过信任和分区验证的目标才能使用这些能力；真实 QQ、DSH、NovelAI、视频付费或社区插件不会从合成结果外推为全部已接入。
