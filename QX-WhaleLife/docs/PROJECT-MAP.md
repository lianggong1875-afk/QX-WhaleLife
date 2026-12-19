# 千星项目地图

本页回答“东西在哪、先读什么、改哪一层”。目录名保留历史版本后缀的地方，以 [模块生命周期](MODULE-LIFECYCLE.md) 和 [版本目录迁移计划](VERSION-DIRECTORY-MIGRATION.md) 为准；不要仅凭 `-v05`、`-v10` 推断它已过期。

## 先读哪几份

| 想知道 | 先读 |
| --- | --- |
| 产品是什么、怎么独立构建 | 根 [README](../../README.md)、[构建指南](BUILDING.md) |
| 当前架构与宿主边界 | [HOST-INTEGRATION.md](HOST-INTEGRATION.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) |
| 怎么改、怎么验、哪些不能做 | [DEVELOPMENT-GUIDE.md](DEVELOPMENT-GUIDE.md)、[DEVELOPMENT-PRINCIPLES.md](DEVELOPMENT-PRINCIPLES.md) |
| 数据在哪、谁是唯一写入方 | [DATA-OWNERSHIP.md](DATA-OWNERSHIP.md)、[INTERFACES.md](../INTERFACES.md) |
| 出故障从哪查 | [TROUBLESHOOTING.md](../TROUBLESHOOTING.md)、[DIAGNOSTICS.md](DIAGNOSTICS.md) |
| 以前的版本做了什么 | [CHANGELOG](../../CHANGELOG.md)；细节从相应 Git 提交查 |

## 仓库两层

```text
QX-WhaleLife（公开仓根）
├─ README.md / CONTRIBUTING.md / CHANGELOG.md   对外入口、协作与版本说明
├─ .github/                                    Issue 表单与 PR 模板
├─ host/                                       受管 WhaleLife 宿主源码补丁、许可与来源声明
└─ QX-WhaleLife/                               QX 产品代码、安装器、测试与文档
   ├─ native-runtime/                          启动、宿主校验、插件部署与盘点工具
   ├─ native-life/                             qx-life 插件的入口、页面、渠道与生活能力接线
   ├─ continuity/                              连续性、上下文、缓存、交接与记忆桥接
   ├─ memory* / services* / planner / ...     已按能力拆分、仍带历史版本名的模块
   ├─ installer/                               当前 Windows 安装、启停与验收脚本
   ├─ verify-v*/、tests/                       合成夹具验收、回归驱动与证据
   └─ docs/                                    活跃文档
```

公开仓不包含运行中的宿主检出、`node_modules`、真实数据根、会话数据库、桌面构建输出或私人 Git 历史。

## 运行时主链

```text
Windows 桌面壳 / 命令行
  → native-runtime/start.mjs（校验 pin、依赖与数据根，部署受管插件）
  → 受管 WhaleLife 宿主 core/index.ts:boot（唯一聊天回合与通用界面事实源）
      ├─ 原生会话、模型、记忆、停止／重试、附件与控制台
      └─ core/qx-bridge.ts（仅设置 QX_RUNTIME_ROOT 时加载 QX 策略模块）
  → qx-life 插件 native-life/index.ts
      ├─ 连续性、生活引擎、日程、工具、资产、注册表、搬家等能力
      └─ 按需调用 memory-* / planner / room / services-* 等模块
```

当前是**自主宿主零热替换**：启动时不会用字符串替换改写宿主源码，也没有旧的启动覆盖模块。宿主与 QX 的配对只认 `desktop-release.json` 的 `whaleLifeCommit`；桥接与受管文件边界见 [HOST-INTEGRATION.md](HOST-INTEGRATION.md)。

## 目录职责

### 入口与运行支撑

| 路径 | 职责 | 改动注意 |
| --- | --- | --- |
| `native-runtime/start.mjs` | 校验宿主、数据根，调用 `core.boot`，处理就绪与正常停止 | 不重新引入源码改写或第二套聊天服务。 |
| `native-runtime/program-integrity.mjs` | `managedProgramFiles` 与文件指纹 | 这是插件发货清单唯一来源；新程序文件必须登记。 |
| `native-runtime/plugin-deploy.mjs`、`host-release.mjs` | 受管复制、回退基线与宿主版本校验 | 程序与个人数据分根；不覆盖未知文件。 |
| `native-life/index.ts` | 插件单一挂载点；连接页面、渠道、工具和生活能力 | 新增能力优先放在已有挂载点后，不堆进启动器。 |
| `continuity/`、`assets/`、`capabilities/`、`life/`、`diagnostics/` | 连续性、文件资产、能力包、生活循环与诊断 | 私人作用域、撤回与暂停语义不可绕过。 |

### 业务能力及其历史命名

| 路径 | 现在做什么 | 生命周期 |
| --- | --- | --- |
| `memory/core/` | 分域记忆存储、选择与授权过滤（原 `memory-v05/`） | 现役基础层 |
| `memory/lifecycle/` | 生命周期账本、证据与取代／撤回（原 `memory-v06/`） | 现役 |
| `memory/hybrid/` | 混合检索、可插拔向量索引与语义提供者（原 `memory-v07/`） | 现役 |
| `memory/auto-recall.mjs` | 原生私人会话的自动召回门控（原 `memory-v08/auto-recall.mjs`） | 现役 |
| `memory/`、`migration/`、`move/` | 云端记忆辅助、旧资料导入与信件解析、受控搬家账本（原 `move-v10/`） | 现役或受管能力 |
| `runtime-tools/`、`planner/`、`room/` | 插件工具、日程规划、3D 房间页面 | 现役 |
| `services/tasks/`、`services/novel/` | 任务交换／传输／B 站读取（原 `services-v07/`）；NovelAI 协议、图库与独立操作器（原 `services-v08/`） | 现役；并非目录里每个测试/旧适配器都发货 |
| `home/`、`registry/` | “想做的事”账本页面（原 `home-v10/`）、受限能力注册表（原 `registry-v10/`） | 现役 |

现役运行时目录已全部完成语义目录迁移；仅历史验收目录 `verify-v*`、冻结安装器 `install-v05/v06` 与 SQLite 数据文件名保留原名以保障兼容。精确分类见 [模块生命周期](MODULE-LIFECYCLE.md)。

### 离线工具与验收

`gateway.mjs` 与 `npm run diagnostics` 属于旧试验网关。Windows 日用、独立的现代宿主验证都从 `native-runtime/start.mjs` 进入；旧网关继续支持回归和原位切换，不是另一条日用发布线。

| 路径 | 职责 |
| --- | --- |
| `tools/`、`benchmarks/` | 仓库开发工具：`check-docs.mjs`、`host-anchors.mjs`、`arch-audit.mjs`、`language-audit/`、`context-audit/` 与 `benchmarks/memory/`，不是宿主插件。 |
| `migration-v07/`、`migration-v10/`、`move/cli.mjs` | 旧资料盘点／试运行／隔离迁移驱动；不连接真实资料除非操作者明确提供。 |
| `verify-v10/` … `verify-v13/` | 各轮验收脚本、合成夹具与证据摘要；不是通用运行时依赖。旧套件若不接当前 `npm test` 或文档入口，冻结保留。 |
| `tests/`、`*.test.mjs` | 紧邻实现的 Node 内置测试与模拟宿主夹具。 |

### 安装、发布与历史

- `installer/`：当前 Windows 安装、启动、停止、验收与回退脚本；实际路径以脚本参数为准。
- `install-v05/`、`install-v06/`：历史安装器与兼容验证材料，当前启动链不导入。冻结，不继续加功能。
- `native-runtime/qx-life-v*-files.json`：各发布基线的受管文件指纹，用于识别升级与回退，不应当作当代码清单随意改写。
- 旧架构、验收与交接保留在 Git 历史，不进入当前产品树；版本变化看 [CHANGELOG](../../CHANGELOG.md)。

## 该改哪一层

| 需求 | 位置 |
| --- | --- |
| 聊天回合、取消、恢复、通用模型实报、原生界面 | 受管宿主源码；在本地宿主维护分支修改后同步 `host/whalelife.patch` 与 `desktop-release.json` 配对 pin。 |
| 千星专属策略、生活插件、渠道与页面 | QX 对应能力模块；通用能力稳定后再进入宿主。 |
| 新增受管文件 | 同时更新源码、`program-integrity.mjs`、部署测试和迁移/回退说明。 |
| 新能力包 | `capabilities/<name>/` 按现有契约接入，不新建版本号目录。 |
| 文档与链接 | 活跃内容放 `docs/` 或对应主题根文档；历史材料通过版本标签和 Git 提交查阅。 |

无法判断归属时先看 [DEVELOPMENT-PRINCIPLES.md](DEVELOPMENT-PRINCIPLES.md) 的边界，再查实际 import 与部署清单，不要仅凭目录名猜。
