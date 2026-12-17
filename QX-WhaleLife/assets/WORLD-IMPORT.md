# 从旧屋接着过：World 存档与时间兼容说明

**边界**：核对公开的固定 [DSH World v0.8.10](https://github.com/chenkezhen480/dsh-world/tree/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2)、[v0.8.11](https://github.com/chenkezhen480/dsh-world/tree/5f22b9b75b9e548d435b5c0b095978d6a971c127) 与 [dsh-world-room 0.1.0](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/packages/dsh-world-room/package.json#L1-L16)。两版的小屋状态、菜圃算法、地形与位置文件相同；相册 v1 的 SQLite 结构相同。只使用合成资料，不代表真实番茄或其它个人数据已搬入。

## 给接手者的最短路径

1. 在隔离数据根使用生活资产页，或者运行 `node assets/import-cli.mjs --help`。仅选择经授权的旧世界目录，优先从一致且静止的来源开始。通常是 `worlds/<worldId>/`，**不是只有里面的 room/ 文件夹**。保留文件之间的相对层级。包含 SQLite 时使用目录 CLI 的一致性导出，不要单独上传数据库主文件。
2. 预览、勾选和核对筛除原因后再确认。增量迁入要沿用同一来源和相同目录根；浏览器使用相同的资料别名，CLI 按原目录标识。不同来源不按相同种子擅自合并；切换入口、改别名或改根目录意味着新的来源。
3. 打开“小屋与菜圃”，检查地点、种植时间、累计有水生长小时、天气、厨房和历史。替换版本后如果看到“另一个小屋版本有本机改动”，说明来自新版的基底不同。先查旧批次，确认是否撤回新批次，不要重种。没有存档时不自动创建小屋，源文件不兼容时不静默初始化。显式创建的本机屋不冒充旧屋。
4. 核对历史时区、当前状态和待复核提醒。旧计划和正在投递的唤醒**不会重放**。真正需要继续的安排，由本人核对后在新日程里重新决定。批次撤回只影响新环境，原始资料不动；撤回替换批次可恢复前一可见版本。

## 源码证据与落地范围

| 上游事实（固定提交） | QX 处理 |
|---|---|
| [世界根与默认目录](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/index.ts#L162-L219)：世界根下有 room、diary 等；可配置 diaryDir。 | 按同一 owner、来源 ID、相对世界目录分组。Windows 路径统一为斜杠并按 NFC 和不区分大小写识别，来源字段保留所选相对名称。外置自定义日记目录必须显式选取，不能猜测或自动读取其他盘。 |
| [小屋存盘入口](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/cottage/index.ts#L30-L53) 和 [状态结构与校验](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/cottage/life.ts#L9-L85)：cottage.json 为根对象，含 seed、generator、at、since、changes，另可有 crop、weather、pot、laundry。 | 只接受已知生成器及 15 个真实地点；保留开始时刻和累计时间、可识别的区块增删与变体。缺省天气为晴；未知生成器、错误日期、损坏数据只报告，不套用示例小屋。 |
| [Room 地点](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/packages/dsh-world-room/js/places.js#L16-L49)、[生成器及区块](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/packages/dsh-world-room/js/world.js#L155-L225)、[庭院增量合成](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/packages/dsh-world-room/js/state.js#L30-L46)。 | 输出真实 place ID、位置、原种子和 changes。集成测试把投影送入现存 Room 模块的 yardChanges 和地形生成器，验证菜圃、晾衣与庭院增删。此项验证数据兼容，不等同于已经把所有动作、贴图、原角色或路径动画接入三维渲染。 |
| [生长和天气](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/cottage/life.ts#L89-L123)、[地点动作](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/cottage/life.ts#L139-L222)、[控制台视图](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/cottage/life.ts#L307-L318)。 | 按原规则计算浇水、干旱、下雨、烹饪、晾晒；支持收菜、播种、吃饭、晾衣、收衣和走动。保留原花丛变化；未实现上游的自动路径动画。 |
| v0.8.10 的 Crop 只有 name 和四项时间/生长数据，CottageState **没有独立品种字段、通用库存数量或可移动家具清单**。 | 植物名称原样保留；不从名称推断品种或库存。未知安全字段按受理规则留在来源对象，不当作已理解的状态。收获增加一件库存、收入/取用与按名称摆放或移动家具是 **QX 新功能**，不是旧房记录。 |
| [LifeState、PendingWake、ActivityRecord](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/types.ts#L1-L35)、[投递确认](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/runtime.ts#L147-L166)、[无备注的后备晨间闹钟](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/runtime.ts#L236-L244)。 | Life v1 恢复明示计划、默认唤醒、复盘、安静检查、问候、结果不明投递以及 spend.turns 中明确未结束的时间。所有均为 review-only，scheduled=false。投递记录不是任务完成证明。计划备注只是供本人查看的文本，旧指令、权限、插件配置和会话不挂载到新调度器。 |
| [v0.8.11 每日安排](https://github.com/chenkezhen480/dsh-world/blob/5f22b9b75b9e548d435b5c0b095978d6a971c127/src/life/dayPlan.ts#L14-L47) 与 [确认投递](https://github.com/chenkezhen480/dsh-world/blob/5f22b9b75b9e548d435b5c0b095978d6a971c127/src/life/runtime.ts#L155-L165)。 | 小版本仍用 Life v1；另继承 `dayPlan` 的原日期、安排和 `delivered` 唤醒回执。不继承原计时器，不推断节点完成、失效或当时的覆盖决定。`delivering.job.dayPlan` 的旧回执结果不确定，始终只待复核。 |
| [生活历史写入](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/lifeStore.ts#L78-L115)、[日志含义](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/journal.ts#L9-L22)。 | life/wakes.jsonl 记录计划时间、实际送达、来源、延迟；activity/YYYY-MM-DD.jsonl 按记录内 time（含偏移）排序，保留 gapBefore、outside、status，缺 status 标记 unknown。不解析 compactions 为生活经历。这两种日志中无效 JSON 或 UTF-8 损坏行置空以保留可核实行的原行号，标记 `recovered-jsonl`，不保存损坏行字节；并非逐字档案。普通 JSONL 和凭据规则不因此放宽。 |
| [日记读取](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/diary.ts#L6-L23)、[记忆目录文件名](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/diaryMemory.ts#L1-L21)、[相册存储](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/photos.ts#L26-L59)。 | diary/YYYY-MM-DD.md 或 .txt 仅作日历日期和引用，不伪造午夜的发生时间，不自动加载正文。相册原位置 photos/album.sqlite，兼容旧 photos/index.json 和关联图片；交由统一资产库与相册模块，不在小屋内另建图库。 |
| [world.json 的开关定义](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/worldSwitch.ts#L11-L78)、[上游本地时间格式](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/timeContext.ts#L4-L12)。 | 仅展示可识别的非敏感偏好，applied=false；resumeAt 按毫秒，HH:mm 没有来源时区时不自动排期。不复制旧机器的执行权限或启动状态。 |

## 时间与番茄对账

- 读取时需要明确 Z 或时区偏移的完整秒级 ISO 时间；拒绝不存在的日历日期、无时区时间、未知偏移 -00:00 和超出支持范围的日期。展示用 Asia/Shanghai 时区，与 Node 进程所在时区无关。历史时刻保留原文、UTC、北京时间。旧日记只有日期，不参与时间换算。
- **株龄不等于累计有效生长**。非雨天截止时刻为 min(当前时刻, wateredUntil)，下雨时为当前时刻。有效小时 = min(48, 已记 growth + max(0, 截止时刻 - countedAt) / 3600000)。8 小时开始生长，48 小时成熟；没有水时停，不自动补浇。上次浇水有效 24 小时。雨停时先按旧天气结算，未成熟植株再获 24 小时水分；湿衣还需 3 小时。锅里的菜判断 readyAt，到点可吃，不代表已经吃过。
- **可重跑例子**：2026-12-13T19:00:00.125Z 播种，翌日同刻已累计 24 小时，同时浇水至 15 日同刻。迁移读取时，北京时间为 16 日 03:00:00.125，株龄和累计生长皆为 48 小时。重复导入同一来源仍只显示原株；收获后重启不会重新长出。对照测试中，另一株在 7.5 有效小时后缺水，即使离线一年也不因墙钟走过两天就成熟。
- **实时时钟复验**：对两个固定源码目录分别运行 `node assets/tests/world-upstream.mjs <源码根>`。脚本校验所用源码，生成一株株龄已过 48 小时但有效生长不足 48 小时的合成番茄、一份带断行的活动和由上游写入的相册，走真正的 CLI。以实际等待后增长而不是只调测试时钟来复核，检查复导、撤回及源文件摘要；不是运行两天或接入真实世界。
- 读取按需推导，既不改变档案，也不创建定时器、模型调用或后台渲染。视图的 storedGrowth 与 storedCountedAt 是上一次实存值，growth 与 countedAt 是截至查询时的投影。系统时钟若落后于已保存状态，暂停写操作并报告 clock-behind。无法从一份快照知道未记录的停机期天气变化，不推断新天气。

## 实现、回退与限制

- 可信宿主调用 `readWorld(vault,{worldId?,now?,offset?,limit?})`。返回 worlds、worldId、revision、source、places、cottage、inventory、furniture、settings、life、diaries、history、issues。字段来源包含资产 ID、受理后内容哈希、相对路径、JSON 指针或受理后按 1 起算的 JSONL 行号；不声称净化后字节与原始输入逐字节相同。凭据、会话标识和旧权限按资产库规则剔除；无法识别但允许留存的字段不启用。
- `writeWorld(vault,{worldId,revision,action,value?})` 只能在当前有效来源上修改，使用服务端时钟和乐观版本令牌。空库新建为 `{action:'create',revision:0}`。动作 go、weather、sow、cook、store、use、decorate 有 value，water、harvest、eat、hang、collect 无 value。地点遵循菜圃 garden、厨房 kitchen、用餐 kitchen/table、晾晒 line。没有从旧文件自动执行这些动作的通路。
- 与资产库共用 SQLite：qx_cottage_local 仅存显式新建的种子与起始时间；qx_cottage_delta 存放本机改动；qx_cottage_event 保留同笔事务的本机动作回执。无第二个数据库、调度器或镜像目录。读与写以当前有效资产为准；源文件撤回时，依赖该文件的变化不再显示。**撤回不等于销毁**：本机动作与改动保留在私有库，同一来源再次获准并恢复同一存档可重新关联；若要永久清除，必须另行明确，不能用撤回当作安全擦除。
- 不接受旧版未知形状的自动升级。每个状态文件投影上限 2 MiB；历史为受理文件总计 16 MiB、20,000 行、单行 65,536 字符以内。整份 JSONL 有语法损坏（含断尾）时资产入口拒绝该文件，先在独立副本核实，不把坏行当成有效生活记录。已受理文件投影超限或字段错误时保留来源并给出提示，默认返回最近 100 条（每页最多 500），问题只显示前 100 条及总数。投影不承诺自动合并并行修改的两个世界，也不校准已损坏的生长时钟。多个设备各自写过的版本应由本人选择，并保留各自来源。

## 验收

在 QX-WhaleLife 根目录运行 Node 24：

```sh
node --test assets/tests/world-import.test.mjs
node assets/tests/world-upstream.mjs /path/to/dsh-world-v0.8.10
```

第二条是可选差分测试。须提供独立获取且使用 LF 的 v0.8.10 原版源码。先核对四个纯数据与逻辑文件的 SHA-256，再与实际上游 cottageView、cropNow 和 15 个地点逐项比对。它不安装 DSH、调用插件或连接真实用户。既有 Room 许可见 [MIT 文本](../room-v07/LICENSE-WORLD-ROOM.txt)；本次状态解释依据同作者 [v0.8.10 的 MIT 许可](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/LICENSE)。
