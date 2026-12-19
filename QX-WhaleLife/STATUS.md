# 开发状态 · 2026-12-19

[五阶段开发目标与验收条件](docs/ROADMAP.md) · [编码规范](docs/CODING-STANDARDS.md) · [开发进度](docs/DEVELOPMENT-PROGRESS.md)

**当前公开快照**：单一主干 `main`，自主宿主零热替换架构（`0` 处源码热替换）。[desktop-release.json](desktop-release.json) 配对宿主 `d1527dd28f9e6c60296d196a3ec7bc02aa1362bb`（源码树 `764b5aaa44874214a63d7ce93d3ec7a4009db785`），公开仓通过 [host/whalelife.patch](../host/whalelife.patch) 与 `node host/prepare.mjs` 从上游基线 `1e68207` 确定性重建（单提交 SHA 完全一致）。历史临时与研究分支已全部清理。

## 本次候选改动

- 日记默认 20,000 正文 token/日，每篇目标 120–200 字；思考沿用模型配置，输入和推理不进正文账。状态页从同一正文余额读取。
- 技能导入按最终 ID 原子检查，默认不覆盖现行编辑。
- 下方实测矩阵为此前配对宿主的证据，不作为本候选的 Windows 发布签收。

## 主干进展与实证摘要（2026-12-19）

- **选择性同步上游 WhaleLife `v0.1.28` 核心能力（方案 B，未引入自动更新器/官方商店镜像）**：
  - 插件工作进程 RPC 与心跳加固、JSONL 尾行原子性与 Windows 重命名重试。
  - 官方 Claude 原生 `/messages` 接口与 Prompt Caching 支持。
  - 控制台纯出网网络代理面板（`core/network-proxy.ts` + `core/ui/network-settings.js`，默认关闭、不读未授权环境变量、不含商店镜像源）。
  - 聊天页头「改名」按钮、会话补充消息隔离与断线恢复、以及单次模型请求的 TTFT / 缓存复用性能诊断（`core/inference-performance.ts`）。
  - 普通文本对话实测输入校准（`core/context-calibration.ts`，严格隔离工具续轮、图片、附件与临时任务）、日记当地记录日期标注及截断单次缩批重试。
- **Agent 主控能力与 GPT 独立复审 5 项问题全量整改**：
  - 新增自主技能库 `qx_skill`（Markdown 文件存储，无新增 SQLite）、口头授权候选审核 `qx_review_candidates`、公开只读联网/B 站查询 `qx_web_lookup`（含 SSRF 拦截）与免预启 DSH 直派 `qx_dsh_handoff`。
  - **P0-R01**：修复宿主 pin 与 `host/prepare.mjs` 确定性单提交 SHA 不一致；实测全新空目录运行 `node host/prepare.mjs` 零警告返回 `72b693d184400534d202bc02a30e07bf067bbbb4`。
  - **P1-R02**：修复 `native-life/chat-appointments.mjs` 无来源 ID 遗留取消在仅剩一条同名约定时忽略日期/时间差异的缺陷。
  - **P1-R03**：修复 `tools/import-skills.mjs` 超 24k 静默截断与默认静默覆盖已有技能的问题（默认跳过并报告 `too-large` / `already-exists`，显式 `--overwrite` 才覆盖）。
  - **P1-R04**：`installer/ProfileBackup.ps1` 正式纳入 `skills/*.md` 与 `skills/.retired/*.md` 备份与恢复范围。
  - **P1-R05**：`qx_review_candidates(approve|reject)` 与 `qx_dsh_handoff(submit)` 强制校验本轮主人原话 `quote`，拒绝闲聊越权调用。
- **历史实跑基线（2026-12-19 较早提交 `7af2946` + 宿主 `87bb70b`）**：
  - 真实付费模型 7 天混沌实跑修复 6 项生产缺陷（工具续轮 `fitRequest` 预算、思考模型空回复、quote 约定变更、本地时间文本、QQ 截断/DSML 泄漏、QQ 并发工具调用）；桌面端 39/39、QQ 重连与独立插件热插拔通过。
  - 历史 `7af2946` 架构快照：生产 JS/TS `33,676` 行、`≥ 240` 行函数 `0`、`> 120` 行函数 `34`、未引用导出 `12`、静态循环 `0`。
- **此前自动化实测矩阵（Node 24.20.0, Windows，配对宿主 `72b693d`）**：

| 检查 | 结果 |
| --- | --- |
| `node host/prepare.mjs <fresh-dir>` | 退出码 `0`；确定性产出 `72b693d184400534d202bc02a30e07bf067bbbb4`（零警告） |
| 宿主 `tsc --noEmit` + 全量 `tests/*.test.ts` | 退出码 `0`；`1,511/1,511` 通过、`0` 失败 |
| `node tools/host-anchors.mjs --host <宿主>` | 退出码 `0`；`pinMatchesHost: true`，`legacyOverlayModules: none`，`missing: none` |
| `node tools/check-docs.mjs` | 退出码 `0`；`370` 条相对 Markdown 链接，断裂 `0` |
| `npm test` + 串行 `gateway` / `idle-worker` | 全部退出码 `0`；主套件 `682` 通过 / `0` 失败 / `23` 跳过，`gateway` `2/2`，`idle-worker` `2/2` |
| `tools/arch-audit.mjs`（当前候选） | 生产 JS/TS `41,173` 行（196 文件）、`> 120` 行函数 `28`、`≥ 240` 行函数 `2`、静态循环 `0` |

## 接手入口（推荐按顺序阅读）

1. [AGENTS.md](../AGENTS.md) 与 [CODING-STANDARDS.md](docs/CODING-STANDARDS.md)：编码品味、反过度防御、插件优先与真模型测试红线。
2. [ARCHITECTURE.md](ARCHITECTURE.md) 与 [HOST-INTEGRATION.md](docs/HOST-INTEGRATION.md)：当前架构、责任分区与独立插件边界。
3. [DEVELOPMENT-PROGRESS.md](docs/DEVELOPMENT-PROGRESS.md)：完整演进里程碑与诚实记录的剩余技术债清单。
4. [HOST-MAINTENANCE.md](docs/HOST-MAINTENANCE.md)、[DATA-OWNERSHIP.md](docs/DATA-OWNERSHIP.md)、[TROUBLESHOOTING.md](TROUBLESHOOTING.md)。

## 已知边界与剩余债（诚实标注）

- **真实外部 QQ 发信**：所有开发/回归验收均只连本机回环 OneBot 测试端，不向外部真实 QQ 好友或群外发。
- **剩余技术债**：8 个历史版本化小 SQLite 库已完成按需懒建（仍保留 `tools/archive-legacy-stores.mjs` 离线归档工具）；`qx-life` 内部子模块仍挂载在单体 `native-life/index.ts`（新功能须做成独立 WhaleLife 插件）；`mountV07` 与 `mountSemantic` 两个装配入口略超 240 行（圈复杂度 ≤ 2）。
