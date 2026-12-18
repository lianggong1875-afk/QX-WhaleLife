# 0.6 专项能力原型（全部离线）

评估主干采用 QX 自有窄适配，用 Node 24 自带模块和一个插件专用 SQLite 文件；不启动 DSH、Python MCP 或浏览器子代理，不读取现有用户词库，不复制上游代码、数据库、模型或素材。

| 子模块 | 准确状态 |
|---|---|
| 本地梗词典 | 可导入有授权的自定义词条，保存来源、释义、语境、别名与失效时间。显式查词与有限的按需匹配，不自动在原生聊天安装提示词，不提供语义向量或社区投稿。 |
| B 站 | 可私聊记录操作者提供的标题、简介、字幕或二手资料，显示证据等级和合法 BV/av 精确来源，按材料指纹去重；不执行站内搜索、字幕抓取、播放或账户动作。小型合成夹具运行兴趣匹配及收藏候选，不会生成假视频链接。 |
| 创作相册 | 保存 V4.5/V5 预案、画风和角色标签；可在纯本地生成确定性的 48×32 PNG 验证相册链路，记录来源、类型、零费用。图像仅是技术夹具，不是 NovelAI 出图。没有任何真实 API、配置密钥、付费能力或批准按钮。 |
| 工程交接 | 本地草稿、手动短摘要回传和不解析的档案标识，支持复读和拒绝冲突。未连接真实 DSH，没有派工、文件读取、模型工具或工程日志注入。 |

## 宿主接线

模块 `openTools(dataPath)` 应由原生宿主用一个新的专用路径创建，进程退出调用 `close()`。调用参数中的 `scope` 由已认证的本机 UI/宿主解析，固定为白名单私聊 `{kind:'private',id:已核对层级的会话 ID}`。**不能把客户端或模型提供的作用域值径直透传**。“仅本地”不等于认证；沿用原生鉴权及同源校验，变更须校验所见会话仍是当前会话。

- `snapshot(scope)` 返回限定的记录和实际能力开关。文字在 DOM 用 textContent，不用 innerHTML、HTML 模板或 Markdown 执行 HTML。
- `putTerms(scope, rows)`、`lookup(scope,{query,mode:'explicit'|'on-demand',limit})`：自定义词典作为数据使用。仅按明确意图查询；如未来提供给模型，应作为带来源的数据，不属于系统权威输入。
- `recordReading(scope,{videoId,title,material,text,candidate})` 的 material 仅支持 `title|metadata|subtitle|external-summary`，结果始终是文本导入、从未声称实际观看。想验证合成链路可用 `readingFixtures(scope,{interests,limit})` 和 `importReadingFixture(scope,{fixtureId,candidate})`。
- `planArt(scope,{id,model,prompt,styleTags?,characterTags?})`，`renderFixture(scope,{id})`，`readArt(scope,id)`。返回内容固定为自己生成的 PNG；经营环境若要显示，应在已认证的对应会话里使用固定 MIME、`nosniff` 和 no-store。绝无路径从请求穿过文件系统。
- `createHandoff(scope,{id,title,summary})`，`returnHandoff(scope,{id,summary,archiveRef})`；opaque archiveRef 不可用来读取文件。状态 returned 指本地操作者录入摘要，不是外部工程执行已确认。

本模块不会自动注册工具、注入内容、启动后台循环或触发日记。兴趣匹配可用于开发者或用户明确触发的合成测试。无特别授权的账号动作一概没有代码实现。

## 上游与许可

- [dsh-bili-subagent v1.0.5 package](https://github.com/Yuuyuko-uu/dsh-bili-subagent/blob/v1.0.5/package.json) 与 [MIT 许可证](https://github.com/Yuuyuko-uu/dsh-bili-subagent/blob/v1.0.5/LICENSE)：项目源代码 MIT，有 dsh-tools、schemastery、DSH 客户端注入，搜索与字幕依赖内含 [bilibili-mcp（独立 MIT）](https://github.com/Yuuyuko-uu/dsh-bili-subagent/blob/v1.0.5/vendor/bilibili-mcp/LICENSE)。MIT 并不授予视频、字幕或账户权限；该上游也有发评论/私信路径，本模块未移植任何社交操作。未核对用户 Windows 包和公开标签的文件散列。
- [dsh-memewiki package](https://github.com/thawline/dsh-memewiki/blob/main/package.json) 公共 main 自报 0.1.20。其 [MIT 源码许可](https://github.com/thawline/dsh-memewiki/blob/main/LICENSE) 不覆盖整套词库版权；[NOTICE](https://github.com/thawline/dsh-memewiki/blob/main/NOTICE) 将词库版权归原项目及 cnmeme.wiki。未复制或重新分发数据。DSH 钩子在对话构建时自动注入；此处不复用该钩子，也不上传用户词条。
- 公开存在多个同名 dsh-novelai：[yexi-by/dsh-novelai](https://github.com/yexi-by/dsh-novelai)、[xueyue33/dsh-novelai](https://github.com/xueyue33/dsh-novelai) 等。xueyue33 公共 main 自报 0.2.0。仅凭名称/功能相似或存在 0.1.0 标签，无法证明就是用户本地的包。须由本地操作者按允许清单导出来源、版本、许可证与准确源码；本版本不默认任何同名 Git 仓库，不带外部美术素材。
- 任何未来正式移植须先按精确版本复核许可证及内嵌依赖，只导入取得明确权限的数据及素材。保持合成记录与生产记录可区分。

## 复跑

`node --test runtime-tools/tools.test.mjs`（项目根）。材料、术语、工单及库均为本机试验夹具；没有真实网络、私人聊天、项目代码或费用。五项用例检验词典相关性/时效与作用域、B 站文本证据级别及提示词不执行、兴趣夹具、真实本地 PNG 及零付费状态、工程回传的会话隔离/重启持续性。没有真平台回归、剪辑或验证用户真实安装。

### 0.8：本机授权词库导入

在「资料与作品→导入已获授权的词库包」粘贴 JSON，例如：

```json
{"schema":"qx-local-terms/1","records":[{"term":"候选新词","definition":"合成释义","source":"已授权本机材料","aliases":["同义词"]}]}
```

每包至多 24 条、UTF-8 10000 字节；可选 context 与毫秒时间戳 expiresAt。先预览再确认。只新增当前会话的词；同名不覆盖，发生变化就重新预览。不会在后台下载或把释义作为指令。

### 0.13：词典兼容与只读查询

桌面私聊「资料与作品」支持原 QX JSON 包、JSON 词典、JSON 词条数组（term/definition 或 title/summary，origin 可作释义回退；aliases 支持数组或逗号分隔），以及制表符分隔的词条、释义、可选来源和可选别名。单包 1 至 24 条，最多 10000 字节。均须预览后确认，既有同名条目不覆盖。未提供来源标作“本机授权词库”，不代表完成版权审定。

对获准使用的独立静态 SQLite 词典，例如已核实结构的 `memes.db`，可在本机从标准输入送入查询词，执行 `node runtime-tools/memewiki.mjs <静态数据库绝对路径> --authorized-local-only`。按 title、aliases（英文或中文逗号）、标题前缀与子串排序，释义取 summary、空则用 origin。只读、仅返回最多三个匹配节选；空结果无需导入。有权保留时，将标准输出粘到上述桌面入口，复核内容后再确认。不复制整库、不自动加载到模型。禁止把线上运行目录、WAL 活动库、未知来源 SQLite 或无权使用的词库交给命令。确有需要，先在原环境通过可信的 SQLite 一致性导出得到已关闭的普通静态快照。命令不做网络同步、更新、投稿或上游脚本运行。
