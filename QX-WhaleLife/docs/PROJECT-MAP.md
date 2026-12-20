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
   ├─ memory/、services/、planner/ 等              按能力组织的业务模块
   ├─ installer/                               当前 Windows 安装、启停与验收脚本
   ├─ acceptance/、tests/                        合成夹具、验收、回归驱动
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
      └─ 按需调用 memory/、planner/、room/、services/ 等模块
```

当前是**自主宿主零热替换**：启动时不会用字符串替换改写宿主源码，也没有旧的启动覆盖模块。宿主与 QX 的配对只认 `desktop-release.json` 的 `whaleLifeCommit`；桥接与受管文件边界见 [HOST-INTEGRATION.md](HOST-INTEGRATION.md)。

## 目录职责

### 入口与运行支撑

| 路径 | 职责 | 改动注意 |
| --- | --- | --- |
| `native-runtime/start.mjs` | 校验宿主、数据根，启动配对宿主，处理就绪与正常停止 | 不重新引入源码改写或第二套聊天服务。 |
| `native-runtime/program-integrity.mjs` | `managedProgramFiles` 与文件指纹 | 这是插件发货清单唯一来源；新程序文件必须登记。 |
| `native-runtime/plugin-deploy.mjs`、`host-release.mjs` | 受管复制、回退基线与宿主版本校验 | 程序与个人数据分根；不覆盖未知文件。 |
| `native-life/index.ts` | 插件单一挂载点；连接页面、渠道、工具和生活能力 | 只维护现有 qx-life 装配；新增独立功能走宿主插件入口。 |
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
| `services/dsh-adapter/` | DSH 侧独立命令插件；其中的 Runner 客户端也供本机 `services/tasks/runner-cli.mjs` 使用 | 现役独立工具，不装进 WhaleLife 聊天宿主。 |
| `home/`、`registry/` | “想做的事”账本页面（原 `home-v10/`）、受限能力注册表（原 `registry-v10/`） | 现役 |

插件按职责命名。数据库的文件名由 `native-life/data-files.mjs` 统一定位，旧名字对应已有数据。安装器通过上一份已安装提交的清单识别改名前的插件文件。

### 离线工具与验收

日用桌面和隔离宿主验收都由 `native-runtime/start.mjs` 启动。各项诊断复用现有工具，不启动另一套试验台。

| 路径 | 职责 |
| --- | --- |
| `tools/`、`benchmarks/` | 仓库开发工具：`check-docs.mjs`、`host-anchors.mjs`、`arch-audit.mjs`、`language-audit/`、`context-audit/` 与 `benchmarks/memory/`，不是宿主插件。 |
| `migration/`、`migration/windows/`、`move/cli.mjs` | 旧资料盘点／试运行／隔离迁移驱动；不连接真实资料除非操作者明确提供。 |
| `acceptance/` | 默认产品回归、日用长聊、QQ、真实宿主、桌面与隔离升级验收。运行 `npm run test:host` 可单独检查三条宿主链路。 |
| `host-trials/` | 私聊、迁移、扩展与 Windows 宿主试运行。 |
| `dialogue-study/` | 对话样本、盲评与模型请求捕获。 |
| `performance-lab/` | 缓存增长、长对话成本、配置矩阵比较。 |
| `tests/`、`*.test.mjs` | 紧邻实现的 Node 内置测试与模拟宿主夹具。 |

### 安装、发布与历史

- `installer/`：当前 Windows 安装、启动、停止、验收与回退脚本；实际路径以脚本参数为准。
- 受管插件升级以本机事务记录指定的上一次安装提交为准，无历史指纹目录。
- 旧架构、验收与交接保留在 Git 历史；版本变化看 [CHANGELOG](../../CHANGELOG.md)。

## 该改哪一层

| 需求 | 位置 |
| --- | --- |
| 聊天回合、取消、恢复、通用模型实报、原生界面 | 受管宿主源码；在本地宿主维护分支修改后同步 `host/patches` 与 `desktop-release.json` 配对 pin。 |
| 千星专属策略、生活插件、渠道与页面 | QX 对应能力模块；通用能力稳定后再进入宿主。 |
| 新增受管文件 | 核对 `program-integrity.mjs`、部署测试及受影响的回退入口；回退仍只认上一成功安装。 |
| 新能力 | 独立宿主插件优先；声明式能力只用现有 `registry/` 契约，不再塞进单体装配。 |
| 文档与链接 | 活跃内容放 `docs/` 或对应主题根文档；历史材料通过版本标签和 Git 提交查阅。 |

无法判断归属时先看 [DEVELOPMENT-PRINCIPLES.md](DEVELOPMENT-PRINCIPLES.md) 的边界，再查实际 import 与部署清单，不要仅凭目录名猜。
