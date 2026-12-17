# 千星 0.8｜原生自动召回门控（独立实现）

此目录并不包含 `dsh-qx-autorecall` 源码。旧调查只证实用户本地可能安装，而已授权的 Git 候选目录没有取得精确源码，因此这是按需求和实际 WhaleLife context-provider 合约原创实现，不冒称与 DSH 插件功能或配置等同。

### 运行行为

- 仅接受宿主已经绑定的千星本机个人对话。模型、外部网页、群聊或工程项目不能通过文本声称私聊归属。自动化/工具输出等非首条用户输入，即便处于同一个 UI 窗口也不进入此门控。已有 0.6 生命周期和 0.7 语义召回继续在内部重查权威记录、衍生链与授权。
- 简短确认（“收到”“好哒”“谢谢”、纯表情）、显式“不用查旧记忆”、工程日志、堆栈、代码块和原始 JSON 不动用召回。门控不修改用户发言、生成结果或模型口吻。它是保守启发式，复杂混合输入可能少召回，不能视作通用提示攻击净化器。
- 当前默认参考额度：环境线索 260，明确的个人/约定线索 390，显式查档和历史查询 590 估算 token；比宿主实际剩余额度更大时始终取小。超过 Stock provider 的字符上限或内部预算时整体不发，调用方自身仍保留其逐条压缩。最多等待 410 ms、只调用一次现有召回入口；取消沿着原信号传递。晚到的结果不能加入本轮。没有持久化“用过记忆”、额外模型回合、缓存授权或另起服务进程。
- 可选别名由所有者预审；完整英文/数字词边界、拒绝换行和歧义别名，最多附加三个命名实体，**仅用于当前检索的辅助查询**。没有预置使用者本机词库、网络梗或个人身份；默认别名表为空。
- 审计仅含模式、原因、效果、命中别名数和预算，不包含私聊文本、实体名称、后台作用域唯一 ID 或秘密。如果提供了审计接收者，宿主可信范围作为内部第二参数，需仅用作本机分区，不能共享给别的会话。真正投递仍由 WhaleLife 最终装配器决定，字段固定 `delivery: 'not-observed'`。

### 原生接入

安装插件程序代码时同时打包 `memory-v08/auto-recall.mjs` 和已有 `memory-v05/select.mjs`。在 `native-life/index.ts` 使用同名宿主插件 ID 和同一 `resolveScope`，不用把 SQLite 库复制到程序目录：

```js
import {createAutoRecallPolicy} from "./memory-v08/auto-recall.mjs";
ctx.sessions.registerContextProvider(createAutoRecallPolicy({
  resolveScope: recall.resolveScope,
  recall: semantic.context,
}));
```

现有原生语义选项及手动检索入口不变。明确定时、关系绑定、独立索引与版本撤回仍由各自权威模块管理。此门控不增加从磁盘、QQ、DSH、付费供应商或其他人的数据权限；即使为现有系统显式开了本机嵌入选项，也不能通过此门控扩大权限。

```sh
WHALELIFE_ROOT=/absolute/path/to/pinned/whalelife node --test --test-concurrency=1 memory-v08/auto-recall.test.mjs
```

无需私有数据或实时模型；测试使用固定合成输入、实际 0.6/0.7 选择器和固定 WhaleLife 的真实 reference API。未实测 Windows 或真人语言风格，也未进行上游插件逐行比对。
