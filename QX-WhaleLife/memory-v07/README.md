# 千星扩展：可插拔语义记忆

## 用途与默认边界

本目录提供可运行的混合召回、可选 OpenAI 兼容向量 API / rerank API 和独立 SQLite 派生索引。不包含用户装的 DSH 检索插件源码，不假称能读取其配置、数据库、向量或模型。无需向量供应商便能使用本地词项相关性和生命周期过滤。没有任何后台批量上传、自动建索引、联网模型调用或旧 DB 导入。

1. **先核对范围和谱系**。调用者必须从实际用户会话解析 `scope`，绑定关系须来自受信任的权限表；过滤不同私聊、群、工程、撤回/ superseded、过期和未生效项，再评估关键词或发送任何材料给已批准的模型。衍生链任一来源当前不能读，衍生记录便不能读。检索不会更新来源或强化原文。
2. **分别收集与融合**。本地关键词综合相关性、时效、重要性；可用的向量版本用余弦检索，RRF 融合。可选 rerank 只命中有限的已许可候选，严格校验返回的索引、忽略外部返回的任何文档和指令；失败继续本地召回。采用可信 `readSnapshot(scope)` 时，在异步返回后用当下权限与版本再过滤，避免过期或撤回记录被陈旧结果重新注入。
3. **不暴露文本审计**。默认只有选中量、各召回路径、是否按策略拦截、封装后 token 估算值，不记录私域文本、API 密钥、端点 URL、作用域标识或检索得分。给宿主的短参考提示按上游实际封装计量，不是系统指令；历史档案明确标记。估算不证明上游最终发出资料。
4. **索引不是事实来源**。SQLite 仅存分区键、源记录/修订、可信模型版本哈希、文本匹配摘要和向量 BLOB，**不复制原文**。向量仍然可能包含私人语义，和本地记忆数据库同等敏感，不应上传、共享或提交。1～8192 维可配，默认 4096；同供应商换权重时显式改 `revision`，旧版本缓存不会混用。默认最多 4096 个向量条目，从不自动淘汰已审核记忆。删除向量有版本 tombstone 并开启 SQLite secure_delete，但不保证系统备份或外部服务副本删除。
5. **外部网络要双重许可**。只有调用方显式启用才构造适配器。本机 HTTP 只允许 127.0.0.1 或 [::1]；外部只允许配置中的 HTTPS，不跟随重定向，且额外要求供应商配置 `allowExternal: true` 和当次调用 `allowExternalData: true`。即使选的是本机服务，操作者也应先确认服务的联网行为。只有有权授权这份内容的用户可启用或签发；不要把许可交给模型、外部词条或不可信插件。联网已经发出的内容不能在撤回后从对方服务器收回。

## 集成接口

```js
import {createMemoryProvider} from "./memory-v07/providers.mjs";
import {openScopedVectorIndex} from "./memory-v07/index.mjs";
import {indexDocument, searchHybrid, createHybridContextProvider} from "./memory-v07/hybrid.mjs";

// 只展示操作员明确配置本地服务的方式；未启服务时省略 provider。
const provider = createMemoryProvider({
  enabled: true,
  embedding: {
    url: "http://127.0.0.1:8082/v1/embeddings",
    model: "Qwen3-Embedding-8B",
    dimensions: 4096,
    revision: "local-weights-revision"
  },
  // 如有兼容 rerank API，再由操作者填写独立端点：
  // rerank: {url: "http://127.0.0.1:8083/v1/rerank", model:"Qwen3-Reranker-8B"}
});

// 以下对象由应用自身的可信身份、权限和记忆层提供，不能将 HTTP body 直接传入。
// const index = openScopedVectorIndex(<宿主隔离目录中的新 SQLite 文件>);
// await indexDocument({scope, record, records, grants, provider, index, readSnapshot});
// const {ranked, audit} = await searchHybrid({records, scope, grants, text, provider, index, readSnapshot});
```

- `createHybridContextProvider({resolveScope,readSnapshot,readNativeFacts,recordAudit,provider?,index?,permitExternalData?})` 是原生 WhaleLife 对应接入点。不给 `provider` 或 `index` 则不跑语义向量检索。显式配置 rerank 可独立参与词项候选排序；默认没有 rerank。宿主插件上下文阻塞时间有上限，超时取消优先；延时较高的向量/Rerank 服务不应做无界的原生同步依赖。
- 向量的请求是 OpenAI 型 `POST`，服务应返回 `data:[{index:0,embedding:[...]}]`。某些自托管服务需显式传 `sendDimensions:true`。Rerank 兼容 `documents/query` 请求和 `results:[{index,relevance_score}]`（或同型 `data`）响应，不承诺适配所有 Qwen 服务。密钥由调用者传入进程内配置，不会写入 SQLite、模块日志或命令参数。
- 索引 `forget({scope,id,revision})` 用于权威记忆撤回时下发。关系投影范围扩张、原始数据保留与应用层撤回策略仍由调用者负责。初始化索引只允许空或本模块的 SQLite，不读、写、导入 WhaleLife/0.6/DSH/Horon 的数据库。
- 性能基线是有界的本地精确余弦检索，不是万亿级近似向量服务。未测过现实语义相关性、生产延迟、真 API/计费、Windows 使用细节或第三方服务协议偏差。

## 测试

`node --test --test-concurrency=1 memory-v07/hybrid.test.mjs`

覆盖真实 HTTP 环回假服务、无授权拒绝、缓存重启/撤回、隔离与源修订、RRF、异步撤回、历史以及原生参考封装。远端 HTTP 单测只用内存替身，未向外部域名发出请求。
