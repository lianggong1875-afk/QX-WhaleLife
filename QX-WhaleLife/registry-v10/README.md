# 千星生活能力注册 SDK 1

本目录是**受限数据包注册表**而非新的通用 JavaScript 插件平台。它通过真实 WhaleLife 插件机制挂载一个桌面用户界面 API，允许不修改 QX-Life 源码即可安装、启用、授予单会话权限、调用和卸载一个独立的本机数据包。它没有默认提权、自动授权、执行文件、模型、网络、聊天发送或后台轮询入口。

## 开发及使用

1. 复制 `example.json`，更换标识和名称。ID 和能力名走固定格式；版本使用三段整数，`host` 必须为 `whalelife-1e68207`、`schema` 必须为 1。若依赖其他本机包，填写 `dependencies: [{"id":"包名","version":"x.y.z"}]`，启用之前验证其已经启用且版本完全相同。停用或升级被其他已启用包依赖的包前，先停用依赖方。
2. 当前 SDK 有 `text-count`（输入 `{"text":"文本"}`，返回 Unicode 字符数与非空行数）及 `text-literal-find`（输入 `{"query":"关键词"}`，从清单中的至多 100 项字面查找）。能力只允许 `private-manual`、`free`、`autonomous:false`。配置是显式数据 `config.entries`，禁止路径、命令或可执行表达式。UI 通过能力描述中的 `inputSchema` 生成字段，不依赖每个包的程序路径。不要在示例包录入私人材料。
3. `node registry-v10/registry-cli.mjs check registry-v10/example.json` 检查兼容性；`pack MANIFEST NEW_PACKAGE` 产生规范化内容校验的包，`verify PACKAGE` 验证，`unpack PACKAGE NEW_MANIFEST` 解包为元数据。哈希检测内容是否变化，**不是插件签名或发布者授权**。仅处理常规小型 JSON 文件，不覆盖旧文件。
4. 生活控制台的能力管理入口导入已审阅的包；新包总是停用。确认启用后，还必须给当前千星会话授予所需能力。若多个提供者已经获准，必须选定一个。暂停/停用/卸载/升级撤销全部会话授权、路由不可调用；恢复后重授。卸载只将注册项置为 tombstone，不删除能力产生的作品回执或目标实例的文件。版本升级先禁用模块；带来数据版本变化仅支持明确声明 `retain-v1` 的连续升级，旧配置和历史回执以原样留档，不运行迁移脚本、不允许静默降级。
5. 每个文本操作严格限制单次元素和字节，统一事务校验和记入零费用账；无长任务，取消信号可在进入/提交前中止。已执行结果按作用域 + 去重键保存，复用同一键要求相同提供者、能力和输入指纹；错误/取消回执不重跑。升级后旧回执可以在所属会话查阅，不作为新版本运行。这个版本不能依赖检查后异步或执行时超时去约束未知程序：它根本没有任意代码执行分支。
6. 更新或卸载前通过标准宿主备份机制保护 SQLite。状态、授予、回执和最小事件共同使用 `qx-registry-v10.sqlite`（插件程序目录外）；不从已有项目删除文件、不迁移外部插件数据。管理事件包含 UUID、宿主时间、会话作用域和来源包标识，没有消费事件后调用下一插件的机制，因此也没有循环事件调度。旧版本清单保存于数据库供事故检查，当前未提供将版本号回滚或重新启用旧包的一键入口；可按维护方案恢复经核对的快照。

### 原生桥接协议

`POST /plugins/qx-life/registry` 已由 WhaleLife 登录及本机 Web 边界保护。请求 JSON，不允许自选访问会话；`locate` 返回当前 `session`，其他动作必须回送此值。注册表为本机用户全局维护目录，授权和回执按会话隔离。

- `read` 返回 `modules,grants,receipts,events`。
- `install` 传 `confirm:true` 和 `manifest` 或 `bundle`；如重新安装原 tombstone 则须带上其 `rev`。
- `upgrade` 同上并带当前 `rev`。生命周期动作 `enable,pause,disable,uninstall` 传 `module,rev,confirm:true`。
- `grant/revoke` 另带 `capability`。确认字段仅由受保护的桌面界面在用户操作之后发送，不由聊天填充。
- `invoke` 传 `capability,provider?,key,input`。回执对象在 `result`。

## 宿主能力核对

核对固定 WhaleLife 提交 `1e68207c3e7322013bb1d575ffbcf9e8471091aa`：`core/runtime.ts` 负责扫描、验证插件清单、服务依赖和生命周期；`core/plugin-process.ts` 与 `core/plugin-worker.ts` 提供执行进程及 RPC 管理；不能把“进程不同”当成“不可信插件可以随意执行的 OS 沙箱”。`core/plugin-web.ts` 只允许插件注册自己的路由前缀并随插件生命周期回收路由。受信提供方可通过宿主 optional service 机制消费可选服务（见 `core/optional-services.ts`）；这不是一个隔离第三方任意工具代码的细粒度权限沙箱。QX 用管辖明确的数据协议连接未关联扩展，真正可执行的第三方插件仍须走宿主的已审查安装路径，QX 不转给聊天读写权限。

未将现有各个 QX 能力实现迁拆成独立进程，未允许运行未经审查的社区 TypeScript 或托管插件内容，未接入付费/通讯/命令操作。此注册测试与这些产品级迁移边界分开。

### 验收

```sh
node --test registry-v10/registry.test.mjs
QX_BASE=/absolute/QX-WhaleLife WHALELIFE_ROOT=/absolute/pinned/whalelife node --test registry-v10/native-registry.test.mjs
```

后者为真实固定宿主 + 临时合成用户目录 + 本机 HTTP，不配置真实模型或外部账号。
