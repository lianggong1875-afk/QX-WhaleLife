# 私人语义检索

在原生「千星生活 → 设置」配置一次。勾选云端语义检索、填写密钥、保存。默认服务地址是 `https://api.siliconflow.cn/v1`，模型为 `Qwen/Qwen3-Embedding-8B`（4096 维）和 `Qwen/Qwen3-Reranker-8B`。也可更换兼容地址、模型、维度，或关闭重排。仅数字环回 `http://127.0.0.1:端口/…` 可不用 HTTPS；地址更改不沿用旧密钥。

- 自动同步开启时，确认为新文本或检测到失效记录后即可同步；定时检查由宿主执行。关闭自动同步不关闭查询。手动同步只补缺失或损坏的分块；改版、同文多源和位置变化可直接重关联已有向量。「待索引」是去重后尚未就绪的分块数，排队、结果未知与真正缺失分列。
- 首次授权会把符合条件的私人记忆正文送到所选服务。索引来源唯一为 `migration/index.mjs` 的 `indexable()`。不发送身份层、未确认/已取代/无效记录、来源说明、路径、会话标识和整段对话；每段最多 4,000 个 Unicode 字符，一次最多 8 段。旧配置只取首段，之前付费的向量仍可用，明确勾选并保存分段授权后仅补尾段。查询使用当前问题，重排最多额外发送 8 段候选正文，每段不超过 2,000 字符。
- 关闭服务暂停新请求，保留配置和缓存；撤销授权同时删除此分区的密钥、缓存和未结索引占位，保留来源记录与已用额度。已发给服务商的请求不能撤回。停用自动同步期间撤回的记录即刻不能命中，旧缓存会在下次同步或撤销服务时清掉。
- 每日预算按 **UTC 自然日的 HTTP 请求尝试次数** 计，不是金额。一次查询通常占 1 次向量请求，有重排时再占 1 次。发送前持久扣减；超时、失败和重启都不返还。同一批索引在结果不明时不自动重发，明确手动重试可能再次计费。
- 召回先按当前授权和现行文本过滤，再读向量，发起重排前和返回后重新检查。时间紧迫时跳过重排；仅重排超时或服务拒绝时，只采用余弦相似度不低于 0.65 的结果。总超时、召回开关关闭或凭据撤销不采用迟到结果。关键词和身份查询不依赖远程服务；相似度阈值是工程启发值，未做真人质量评测。
- 数据目录内 `qx-cloud-memory/qx-semantic.sqlite` 存模型设置、凭据、向量、匿名来源指纹与版本、分块定位指纹和请求计数，不存记忆正文和查询内容。Windows 使用 DPAPI CurrentUser 处理密钥，密钥经标准输入传递，不写命令行；其他系统依赖 0600 文件权限，不声称加密。向量本身也是私人数据，勿分享整个数据库或上传 Git。Windows 上请使用本人独占的数据目录，其他数据文件沿用系统 ACL。换 Windows 账户后需重新配置密钥。

协议依据：[SiliconFlow Embeddings](https://docs.siliconflow.cn/docs/api/embeddings-post)、[Rerank](https://docs.siliconflow.cn/docs/api/rerank-post)。测试只连本机模拟服务，不触碰真实密钥、记忆或计费接口。

## 复核

`node --test memory/cloud.test.mjs` 验证 4096 维本地 HTTP 数据交换、增量及乱序响应、换源不带旧密钥、并发请求预算、未结请求、撤销和失效、重定向阻断、向量与重排格式、正式迁入后撤回及软超时降级。云端 Linux 未验证 Windows DPAPI 和第三方服务的真实模型质量、时延或费用。

### 本机只读复核

在含提示组装模块的完整集成分支 QX-WhaleLife 目录，使用 Node 24，`$Upstream` 为核验过的 WhaleLife 源码绝对路径（`1e68207`），不是资料目录。

**独立离线自检只运行这一条，不接收资料路径：**

```powershell
node verify-v13/probe-memory-readonly.mjs "$Upstream"
```

自检创建并清理隔离合成库，调用下方同一个 CLI，逐次核对库文件哈希和修改时间、旧授权和手动索引范围、暂停与绑定、损坏行及发送前截停。标准输出是一行 JSON，须同时满足退出码 0 和 `ok:true`。成功回执包含 `readonly:true`、`sqliteFiles:5`、`externalRequests:0`、`wire.stops:7`、`wire.providerCalls:0`。其中 `damaged` 和 `malformed` 是特意破坏合成副本后的检出结果，取消或漏检会使自检失败。

**只读检查指定资料，仅由本机操作者另行执行。** 先关闭千星，`$Data` 指定包含 `qx-memory.sqlite`、`host` 的本机资料目录。不要传入令牌、单个库或聊天正文。

```powershell
node verify-v13/read-only-memory.mjs --upstream "$Upstream" --data "$Data"
```

- 只读事务核对账本、适用的宿主私人会话 JSONL、海马体调度、云端分块和本会话 v07 手动索引。旧云端设置保留首段、每日额度及已用次数，需勾选「补齐长文后续段」再保存才扩大范围。`coverage.missing` 只数已授权、去重后没有向量的分块；`pending` 排队中，`uncertain` 结果未知，`invalid` 向量损坏，`excluded` 按来源排除。v07 未手工选中的笔记不是缺失向量。
- 使用所选私聊的真实人格、检索数、暂停状态及提示预设，抽取各至多 5 条常驻人格片段、条件记忆和排除记录。走现用私聊词法召回、摘录、WhaleLife 组装及 LLM 序列化，在 fetch 入口截停，不向模型发送、不调用付费接口，报告匿名编号、入选、实际进入请求和字节计数。`shortSamples` 标出不足 3 条的类别。关闭召回时不按应命中计。只组装全新单轮，不回放完整既有聊天和工具，不代表 QQ、云端语义排序、整轮历史挤占预算或回答质量通过。
- 退出码 0 且 `ok:true` 表示已检查范围没有发现差异；1 且 `ok:false` 为 `problems` 所列待核对项，2 且 `ok:false` 表示无法完成检查，见 `error`。遇到 `close-profile-first` 或 `snapshot-changed` 时，关闭写入程序后再试，不要删除日志或 WAL。报告不含私聊、路径、账号或令牌；不上传库文件。

### A–H 分层对照（固定合成语料）

Windows / Node 24。在 `QX-WhaleLife` 下运行。`$Baseline` 是干净 `38d899c` 检出的 `QX-WhaleLife` 目录，`$Upstream` 是固定 WhaleLife `1e68207` 的源码目录，`$Capture` 是仓库之外的全新 JSON 路径；都用绝对路径。不是日用资料目录。

```powershell
node verify-v13/semantic-matrix.mjs "$Baseline" "$Upstream" "$Capture"
node verify-v13/semantic-replay.mjs "$Capture" --plan
```

要记录 H，把干净、已固定候选的 `QX-WhaleLife` 路径作为第 4 个参数；走现有记忆整理的真实本机批量入口，由隔离时钟跨两天，不改每日限额。仅比较同轮备用模式时再加 `--foreground`。缺候选则 H 待验。E0 与 E 唯一区别是测量前暂停召回；D→E 还换了宿主适配。实际请求、普通原话、召回、辅助调用、重复和噪声分列。模拟结果只能验证数据流，不证明模型理解、缓存或费用。捕获含完整合成请求，不上传 Git。

`--plan`（默认）无网络。仅本机操作者可对刚生成的合成文件指定已获授权的本机网关、固定模型和最多请求次数；网关可能产生费用。脚本不读取凭据、不运行任何模型工具，遇失败停止，不重试。

```powershell
node verify-v13/semantic-replay.mjs "$Capture" --send "http://127.0.0.1:你的端口/v1/chat/completions" "$Model" $MaxCalls 2 qx-semantic-r1
```

每题各组顺序按种子打乱。把 `observed` 交盲评，`gradeKey` 评分后再揭晓。分开记误认主体、复活旧信息、无依据断言、虚构共同经历和正确接续。账单未知；仅报告网关实报用量与相符的缓存分子/分母。重放固定下游请求不等同于真实模型执行压缩或语义写入。
