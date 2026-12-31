# 千星与四个 WhaleLife 插件的配对验收

基线为 WL 商店快照 `d5ee98d`、千星配对宿主 `640372a` 和 Windows x64。四个包的插件 API 均为 `1.0.0`。商店对家要求宿主至少 0.1.27，对另外三包要求至少 0.1.40。千星保留宿主 0.1.22 标识和原有商店版本检查。下面是本地候选包的实测范围，商店安装计划仍见[兼容矩阵](WL-0142-COMPAT.md)。

## 接口与分工

| 插件及源码 | 依赖与实际调用 | 千星处理 |
| --- | --- | --- |
| [家 0.66.49](https://github.com/51921hk/whalelife-plugin-home/tree/2af809ce23eb3f9d6a0ce6378c6402dded623080) | 声明 web、tools、sessions、memory、models、llm、personas。房屋用 web.page/api、config.read/save、effect 和 on。交互用 sessions.current/enqueue/enqueueTransient。社交扩展依赖可选 qq、qqgroup、personas.list 和 llm.chat。 | [空间补丁](../tools/wl-plugins/home.patch)复用房屋、布置、寻路、手动控制和同住者。主住户由千星现有 World 驱动，撤下上游主住户生活进程、独立作息、日记和工具。 |
| [鲸语 0.19.2](https://github.com/xueheyezi/whalelife-plugin-whale-call/tree/b0306685d168e8da80949a61a24c83b0d3f6bbae) | 设置用 web、config、personas.list 和 sessions.list。按需调用 sessions.context/appendContext/enqueueTransient/runTransient、memory.readSession/readDocument/saveDocument/recordExperience、tools.registerTransient/list/call。 | 原包复用。设置页可选千星人格和当前会话。新实例通话、聊天邀请、工具桥、记忆和回写默认关闭，近期对话读取为零。用户可改这些选项，开启后会改变数据边界。未提供语音密钥，未验证真实通话、外部服务或记忆回写。 |
| [无头代理 0.6.10](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-agents/tree/2e7dce54af96a18123e31e67e3d8589ef347ffe5) | 父插件用 web.page、tools.register 和本地台账。子插件另用 web.api、config、signal 和本机执行器。上游收尾会尝试调用独立唤醒服务。 | [代理补丁](../tools/wl-plugins/agents.patch)保留 agents_status 和 agents_ack，仅查本地记录与额度快照，收尾记账并关闭独立唤醒。移除 DSH 子目录和注册项，沿用[千星委派](../native-life/connections.ts)的 qx_dsh_handoff、授权、进度与回执。五个其他执行器随包保留，宿主 PluginState 初始停用，未派发任务。 |
| [自诊 0.2.6](https://github.com/SSSSmallSlimeSmile/whalelife-plugin-selfcare/tree/639a0b898ece18187d9797fd2b302317c9a23d7c) | web.page/api、tools.register、logger，另经 /api/login 和 /api/status 读取宿主。旧宿主没有 /api/plugin-hibernation。 | [巡检补丁](../tools/wl-plugins/selfcare.patch)从 native-runtime.json 核对父进程及本机回环地址，拒绝重定向。只提供 selfcare_snapshot 与观察巡检，跳过休眠查询，禁用自动修复、修复工具与修复请求。定时巡检沿用上游默认 15 分钟。无独立唤醒和迭代子插件。 |

## 家与千星生活

启用候选版家后，千星生活的「家」直接进入完整 3D 房间。资产页保留菜圃、历史和原有存档，可只读查看收获的物品及旧家具，隐藏旧小屋场景、旧天气和家具操作。停用家后恢复原来的小屋。两套家具格式没有自动转写，原有资料不删除。

主住户复用房间的前台刷新与寻路。页面通过已登录的同源连接向 [room-snapshot](../native-life/planner-native.ts) 提交 `{ "view": "home" }`。仅千星私人会话可以读取。快照包含 World 状态、是否到期、下次约定时间和时区、今天是否确认过完成、今天是否有有效日记、记忆召回是否暂停，以及[已有生活节律](../assets/rhythm.mjs)中的休息或未完活动状态。房间只读状态，不运行节律调度，也不读取活动标题和进度。不传约定标题、日记原文、私聊、记忆条目或凭据 ID。

[动作映射](../tools/wl-plugins/room.mjs)按下表从上到下选择一个展示目标。手动移动、编辑和陪看有优先权。安静时段只表示勿扰，不能推断千星已经睡着。

| 千星现有状态 | 住户展示 |
| --- | --- |
| 暂停 | 客厅待机 |
| 安静时段 | 沙发休息 |
| 节律休息中 | 在沙发休息，保留到期提示 |
| 约定到期 | 到书桌等待确认 |
| 阅读进行中 | 在书桌阅读，禁用键盘动作 |
| 生活活动已开始或到时间 | 在书桌显示进行中或到时提醒 |
| 正在做饭或饭菜已好 | 在厨房料理或到餐桌等待，需手动确认用餐 |
| 生活活动暂停 | 在沙发等待继续 |
| 已计划生活活动 | 窗边等待 |
| 唯一存档的作物缺水或成熟 | 前往庭院查看菜圃，不自动浇水或收获 |
| 今天有有效回顾 | 在窗边回顾 |
| 今天已确认完成约定 | 在沙发放松 |
| 尚有未来约定 | 在窗边等待，显示下次时间 |
| 暂无安排 | 客厅空闲 |

房间里的生活日程、日记和记忆打开千星对应页面。「生活活动」回到生活资产页，可使用原有的开始、暂停、继续、完成和休息操作。「回家」通过生活页检查插件状态，进入房间后浏览器返回可直接回到资产页。完成约定仍通过[原有确认流程](../native-life/life-routes.ts)写入活动凭据和记忆，动画不能触发完成或创建主住户生活记录。页面断开后清除自动动作，重连时重新读取。家仍负责模型、家具、同住者及场景交互。升级时须一起更新千星受管插件和家候选包。

### 菜圃与私聊凭据

「菜圃」在房间内打开千星原有资产页的菜圃面板。只有家工作室允许嵌入同源页面。房间快照提供生长阶段、累计有效生长分钟、缺水和烹饪状态，不含作物名、菜名或阅读进度。多个存档、时钟异常或没有可用菜圃时不选择目标。可在面板内选择存档。操作走原有的 `worldWrite`，按当前桌面私聊、存档和版本校验。旧小屋场景不会在面板中启动。

播种、浇水或收获前可单次勾选记入当前私聊，默认关闭。存档提交后才调用约定完成使用的凭据接口，记录虚拟菜圃的操作种类和时间，不复制名称或旧档内容。可从记忆页撤回。记忆保存失败不回滚菜圃，页面提示单独核对。进入庭院、手动移动、查看面板和自动刷新都不会写入记忆。

### 庭院植物与家具

「菜圃 → 查看庭院」定位到种植箱。植株复用家的 Three.js 和庭院叶片图集，沿用 World 的浇水、生长及成熟判定。三株共用一份菜圃状态，表示一块地，不改变实际产量。缺水时垂叶，成熟后结果，收获后只留空箱。没有可用的唯一存档时不显示种植箱。

浏览模式下，点选配套布局里的灶台、半岛台或餐桌，打开「做饭与用餐」。通过已有厨房操作前往厨房、做菜、用餐，保留原有 25 分钟出锅时间和存档版本检查。书桌或笔记本的「阅读与进度」调用生活活动的开始、暂停、继续和完成流程。休息中或已有未完成活动时不能新开阅读。沙发上的「休息与继续」使用原有六小时休息和提前结束操作，结束休息后仍要自行继续暂停的活动。

播种时可为任意名称选用番茄、辣椒、青椒、茄子、黄瓜、生菜、胡萝卜、樱桃萝卜、草莓、向日葵或香草的外观。自动匹配使用品种名和别名，旧档同样生效，未知名称显示为通用草本。房间只接收形态、颜色、比例和生长状态。

在家开启编辑，选中单件家具，通过「互动类型」指定阅读、做饭、用餐、休息或电视。同款素材的各件可分别设置，选择自动识别可恢复家的分类规则。住户优先前往指定家具，坐下仍需满足家的尺寸及寻路条件。家具选择和寻路不写入生活记录。

## 复验

使用 Node 24.24、Git 和已准备好依赖的千星配对宿主。在单独目录放入商店中对应的四个 Windows x64 原始发行包，将文件依次命名为 `home.gz`、`whale-call.gz`、`agents.gz` 和 `selfcare.gz`。家约 1.41 GB。原始二进制和本地实例均不入库。

从 QX-WhaleLife 目录执行，`WHALELIFE_ROOT` 指向配对宿主，`WL_PACKAGE_DIR` 指向原包目录。设置 `QX_TEST_EDGE` 为 Edge 可执行文件路径可追加浏览器验收。最后一个可选参数指定全新的候选输出目录。

```powershell
node tools/wl-plugins/verify.mjs $env:WL_PACKAGE_DIR
node tools/wl-plugins/verify.mjs $env:WL_PACKAGE_DIR ./candidate
```

[构建脚本](../tools/wl-plugins/stage.mjs)复用宿主的发行包 SHA-256、清单及文件校验，在临时目录应用补丁。[验收脚本](../tools/wl-plugins/verify.mjs)新建临时实例，检查插件状态、工具注册、房屋保存与版本冲突、旧日程写入拒绝、通话设置、巡检与修复拒绝。临时工具探针只进入验收实例。可选的[浏览器验收](../tools/wl-plugins/browser.mjs)覆盖资产页、首次引导、3D 就绪、合成约定、活动与休息、暂停与恢复、确认凭据、记忆召回开关、庭院寻路、收获入库、单次记忆授权、跨会话拒绝、撤回及跨页跳转。

输出是本地测试候选，包含 plugins 和配套的 config/plugins.json。单独拷贝 plugins 会丢失五个执行器的停用设置。不要覆盖日用实例的配置。三份本地修改见对应补丁，升级发行包时应重新审阅接口和校验值。
