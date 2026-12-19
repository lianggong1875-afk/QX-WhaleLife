# 开发状态 · 2026-12-19

[五阶段开发目标与验收条件](docs/ROADMAP.md) · [编码规范](docs/CODING-STANDARDS.md) · [开发进度](docs/DEVELOPMENT-PROGRESS.md)

**当前公开快照**：单一主干 `main`，自主宿主零热替换架构（`0` 处源码热替换）。[desktop-release.json](desktop-release.json) 配对宿主 `850b97291a6d9157dc4b2820090dab78eb7ff581`（源码树 `51e8c9953999976a52af8e816e79772a6b269401`），公开仓通过 [host/whalelife.patch](../host/whalelife.patch) 从上游基线 `1e68207` 重建。历史临时与研究分支已全部清理。

## 主干进展与实证摘要（2026-12-19）

- **P0–P2 与 85 分整改全部合入 `main`**：
  - 长聊稳定性（300/300 七日合成宿主长测通过）、宿主草稿迟到确认隔离（Edge 6 项矩阵全过）。
  - World `life6_origin` 伴生来源表（主表 `life6_activity` 严守 9 列原生兼容旧版回退，`2b5b63e ↔ current` 双宿主真机升级+回退 E2E 通过）、`changeById` 幂等取消与严格来源校验（彻底删除同时间误取消兜底）。
  - 全仓 `≥ 240` 行生产巨型函数清零（`17 → 0`，含 `starmap.js` 解除 IIFE）；核心模块瘦身净删 `3,359` 行 JS/TS，`> 120` 行函数 `51 → 34`，未引用导出 `49 → 12`，静态循环依赖 `0`，生产代码零反向导入 `verify-*`；退役并清理 `install-v05/v06`、`verify-v05/v08`。
- **真实付费模型 7 天混沌实跑与 6 项生产 Bug 修复（`7af2946` + 宿主 `87bb70b`）**：
  - 使用真实迁移数据副本 + 真实 `deepseek-v4.1-flash` + `glm-5.3-flash` 跨模型切换 + 桌面 WS + QQ OneBot WS 实跑，发现并根治了 6 个合成测试未覆盖的真实生产缺陷：宿主工具续轮 `fitRequest()` 上下文预算硬崩、思考模型 `reasoning_effort` 省略 `reasoning_content` 中断、主人对话凭 `quote` 取消/改期自身约定、日程工具输出本地 `时间文本` 避免大模型换算错点、`qq-turn.mjs` 思考模型 `480` token 截断与 DSML 协议 XML 泄露、以及 QQ 并发多工具调用静默丢消息。
  - 修复后桌面端 39/39（100%）通过、QQ 建日程与 3,825 字长文通过、3 次冷重启后 QQ 自动重连通过、6 个 SQLite `PRAGMA integrity_check` 全 `ok`。
- **独立插件热插拔与卸载解耦实测**：
  - 零改动主程序向 `<data>/host/plugins/qx-test-dice/` 放入隔离插件并由真实大模型调用成功，整目录删除重启后零报错零残留恢复正常对话。
- **最新自动化实测矩阵（Node 24.20.0, Windows）**：

| 检查 | 结果 |
| --- | --- |
| `node tools/host-anchors.mjs --host <宿主>` | 退出码 `0`；`pinMatchesHost: true`，`legacyOverlayModules: none`，`missing: none` |
| `node tools/check-docs.mjs` | 退出码 `0`；380+ 条相对 Markdown 链接，断裂 `0` |
| 宿主 `tsc --noEmit` + session(98) + thinking(37) | 退出码 `0`；`0` 错误、`0` 失败 |
| `verify-v13/r85-rectification` / `persona-autonomy` / `gpt62a-review-fixes` / `native-runtime` / `world-v06` / `gateway` / `idle-worker` | 全部退出码 `0`，`0` 失败 |
| `verify-v13/qq-semantic-wire.mjs --daily-pair` | `13/13` 全部通过（`allProductExpectationsMet: true`） |
| `verify-v13/daily-life/run.mjs`（`b175e97` 基线） | `7/7` 全部 `expectations-met`（含 300 轮七日长测） |
| `tools/arch-audit.mjs`（`7af2946`） | 生产代码 `33,676` 行、`≥ 240` 行函数 `0`、`> 120` 行函数 `34`、未引用导出 `12`、静态循环 `0` |

## 接手入口（推荐按顺序阅读）

1. [AGENTS.md](../AGENTS.md) 与 [CODING-STANDARDS.md](docs/CODING-STANDARDS.md)：编码品味、反过度防御、插件优先与真模型测试红线。
2. [ARCHITECTURE.md](ARCHITECTURE.md) 与 [HOST-INTEGRATION.md](docs/HOST-INTEGRATION.md)：当前架构、责任分区与独立插件边界。
3. [DEVELOPMENT-PROGRESS.md](docs/DEVELOPMENT-PROGRESS.md)：完整演进里程碑与诚实记录的剩余技术债清单。
4. [HOST-MAINTENANCE.md](docs/HOST-MAINTENANCE.md)、[DATA-OWNERSHIP.md](docs/DATA-OWNERSHIP.md)、[TROUBLESHOOTING.md](TROUBLESHOOTING.md)。

## 已知边界与剩余债（诚实标注）

- **真实外部 QQ 发信**：所有开发/回归验收均只连本机回环 OneBot 测试端，不向外部真实 QQ 好友或群外发。
- **剩余技术债**：11 个历史版本化小 SQLite 库尚未归档合并；10 个遗留前端/UI 文件仍保留少量 GPT 压行分号风格；文件顶部模块职责注释覆盖率为 `45.8%`；`qx-life` 内部 14 个子模块仍挂载在单体 `native-life/index.ts`（新功能须做成独立 WhaleLife 插件）。
