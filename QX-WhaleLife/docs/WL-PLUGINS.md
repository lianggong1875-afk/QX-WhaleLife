# 千星与四个 WhaleLife 插件的配对验收

基线为 WL 商店快照 `d5ee98d`、千星配对宿主 `640372a` 和 Windows x64。四个包的插件 API 均为 `1.0.0`。商店对家要求宿主至少 0.1.27，对另外三包要求至少 0.1.40。千星保留宿主 0.1.22 标识和原有商店版本检查。下面是本地候选包的实测范围，商店安装计划仍见[兼容矩阵](WL-0142-COMPAT.md)。

## 接口与分工

| 插件及源码 | 依赖与实际调用 | 千星处理 |
| --- | --- | --- |
| [家 0.66.49](https://github.com/51921hk/whalelife-plugin-home/tree/2af809ce23eb3f9d6a0ce6378c6402dded623080) | 声明 web、tools、sessions、memory、models、llm、personas。房屋用 web.page/api、config.read/save、effect 和 on。交互用 sessions.current/enqueue/enqueueTransient。社交扩展依赖可选 qq、qqgroup、personas.list 和 llm.chat。 | [空间补丁](../tools/wl-plugins/home.patch)保留布置、住户与场景动作，关闭后台推进、睡前回合、群聊扩展、生活和日记工具。主住户日程跳到千星生活，原主住户日程只允许读取与场景 pulse。场景作息供动画使用，不会把动作记成千星完成的约定。未做 World 到人物动作的实时映射。 |
| [鲸语 0.19.2](https://github.com/xueheyezi/whalelife-plugin-whale-call/tree/b0306685d168e8da80949a61a24c83b0d3f6bbae) | 设置用 web、config、personas.list 和 sessions.list。按需调用 sessions.context/appendContext/enqueueTransient/runTransient、memory.readSession/readDocument/saveDocument/recordExperience、tools.registerTransient/list/call。 | 原包复用。设置页可选千星人格和当前会话。新实例通话、聊天邀请、工具桥、记忆和回写默认关闭，近期对话读取为零。用户可改这些选项，开启后会改变数据边界。未提供语音密钥，未验证真实通话、外部服务或记忆回写。 |
| [无头代理 0.6.10](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/tree/2e7dce54af96a18123e31e67e3d8589ef347ffe5) | 父插件用 web.page、tools.register 和本地台账。子插件另用 web.api、config、signal 和本机执行器。上游收尾会尝试调用独立唤醒服务。 | [代理补丁](../tools/wl-plugins/agents.patch)保留 agents_status 和 agents_ack，仅查本地记录与额度快照，收尾记账并关闭独立唤醒。移除 DSH 子目录和注册项，沿用[千星委派](../native-life/connections.ts)的 qx_dsh_handoff、授权、进度与回执。五个其他执行器随包保留，宿主 PluginState 初始停用，未派发任务。 |
| [自诊 0.2.6](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-selfcare/tree/639a0b898ece18187d9797fd2b302317c9a23d7c) | web.page/api、tools.register、logger，另经 /api/login 和 /api/status 读取宿主。旧宿主没有 /api/plugin-hibernation。 | [巡检补丁](../tools/wl-plugins/selfcare.patch)从 native-runtime.json 核对父进程及本机回环地址，拒绝重定向。只提供 selfcare_snapshot 与观察巡检，跳过休眠查询，禁用自动修复、修复工具与修复请求。定时巡检沿用上游默认 15 分钟。无独立唤醒和迭代子插件。 |

## 复验

使用 Node 24.24、Git 和已准备好依赖的千星配对宿主。在单独目录放入商店中对应的四个 Windows x64 原始发行包，将文件依次命名为 `home.gz`、`whale-call.gz`、`agents.gz` 和 `selfcare.gz`。家约 1.41 GB。原始二进制和本地实例均不入库。

从 QX-WhaleLife 目录执行，`WHALELIFE_ROOT` 指向配对宿主，`WL_PACKAGE_DIR` 指向原包目录。设置 `QX_TEST_EDGE` 为 Edge 可执行文件路径可追加浏览器验收。最后一个可选参数指定全新的候选输出目录。

```powershell
node tools/wl-plugins/verify.mjs $env:WL_PACKAGE_DIR
node tools/wl-plugins/verify.mjs $env:WL_PACKAGE_DIR ./candidate
```

[构建脚本](../tools/wl-plugins/stage.mjs)复用宿主的发行包 SHA-256、清单及文件校验，在临时目录应用补丁。[验收脚本](../tools/wl-plugins/verify.mjs)新建临时实例，检查插件状态、工具注册、房屋保存与版本冲突、旧日程写入拒绝、通话设置、巡检与修复拒绝。临时工具探针只进入验收实例。可选的[浏览器验收](../tools/wl-plugins/browser.mjs)通过首次引导、等待 3D 就绪并点击日程入口。

输出是本地测试候选，包含 plugins 和配套的 config/plugins.json。单独拷贝 plugins 会丢失五个执行器的停用设置。不要覆盖日用实例的配置。三份本地修改见对应补丁，升级发行包时应重新审阅接口和校验值。
