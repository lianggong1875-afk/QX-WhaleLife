# 文档归档索引

本目录保存已经退出主干导航的历史版本设计、验收记录、一次性交接与专项评审。它们只代表各自时间点的快照，不代表当前架构、当前验收结论或当前操作步骤。现行入口见[项目 README](../../README.md)，当前架构见 [ARCHITECTURE.md](../../ARCHITECTURE.md)，自主宿主的维护流程见 [HOST-MAINTENANCE.md](../HOST-MAINTENANCE.md)。

归档保留当时的技术结论与版本边界；为在公开仓继续阅读，只调整了链接目标和面向外部读者的盘符示例，没有改写历史结论。本索引只列出当前实际收录的文档。

## 架构演进

- [ARCHITECTURE-0.5.md](ARCHITECTURE-0.5.md)：0.5 架构变更与取舍：原生 WhaleLife 数据权威、预算控制、作用域存储与回退边界。
- [ARCHITECTURE-0.6.md](ARCHITECTURE-0.6.md)：0.6「一个宿主，分别管理范围和证据」的分层架构、有意不采用的设计与回退方式。
- [ARCHITECTURE-0.9.1.md](ARCHITECTURE-0.9.1.md)：0.9.1 合并候选的模块、数据与权限边界：一处写入、各司其职，搬家不重写原生档案。
- [UPSTREAM-0.6.md](UPSTREAM-0.6.md)：0.6 上游复用与许可证审查：固定版本、WhaleLife 接合点与 World 决策，只读审计不代表已移植。
- [CONTINUITY-0.11.md](CONTINUITY-0.11.md)：0.11 人格连续性与缓存专项：L0–L4 逻辑层、权威来源、写入规则、启用与回退边界。
- [CRLF-UPGRADE-0.10.md](CRLF-UPGRADE-0.10.md)：0.10 补丁说明：Windows 原生插件在 CRLF 换行下的摘要兼容与完整性校验边界。
- [AIXI-HIPPOCACHE-0.12.md](AIXI-HIPPOCACHE-0.12.md)：0.12 总体设计：逐字原话、海马体与上下文缓存的研究决定、缓存事实与安全取舍。
- [LIFE-ASSETS-0.13.md](LIFE-ASSETS-0.13.md)：0.13 生活资产继承设计：旧小屋、日记、作品与私人记录的迁移授权、共享资产库边界及回退。

## 验收记录

- [DIAGNOSTICS-0.4.md](DIAGNOSTICS-0.4.md)：0.4.0 桌面与生活验收候选的隔离试用说明、可实测项和当时的诊断入口。
- [VALIDATION-0.5.md](VALIDATION-0.5.md)：0.5.0 云端验收结果与本机发布边界。
- [VALIDATION-0.6.md](VALIDATION-0.6.md)：0.6.0 验收结果：云端合成与升级回滚检查，未部署给用户。
- [VALIDATION-0.7.md](VALIDATION-0.7.md)：0.7 验收记录：通过项、第一轮发现并修复的问题，以及未通过项指引。
- [VALIDATION-0.8.md](VALIDATION-0.8.md)：0.8 隔离候选验收记录：执行平台、复现环境、测试范围与未外推的边界。
- [VALIDATION-0.9.1.md](VALIDATION-0.9.1.md)：0.9.1 一次性合并候选的验收记录：联合验证动作、证据与待本机验证范围。
- [VALIDATION-0.10.0.md](VALIDATION-0.10.0.md)：0.10.0 开发候选验收记录：实际走通的用户路径、工具数与来源审计边界。
- [VALIDATION-0.11.0.md](VALIDATION-0.11.0.md)：0.11.0 人格连续性专项验收：与追加任务逐项对齐、回归发现并修复的问题。
- [VALIDATION-0.12.0.md](VALIDATION-0.12.0.md)：0.12.0 专项验收：独立复核、海马体、上下文缓存与固定候选证据。
- [VALIDATION-0.13.0.md](VALIDATION-0.13.0.md)：0.13.0 交付范围与验收：合成资料下的生活资产继承结果、复查方式与未覆盖项。

## 历史交接

- [PRIVATE-RUNBOOK.md](PRIVATE-RUNBOOK.md)：0.10.0 开发候选的私人生活入口、试迁顺序、撤回与费用边界；不是当前安装手册。
- [MOVE-RUNBOOK.md](MOVE-RUNBOOK.md)：0.8 时代的合成验收与本机试迁记录，保留当时的隔离顺序；不是当前正式迁移流程。

## 专项评审

- [ARCHITECTURE-AUDIT.md](ARCHITECTURE-AUDIT.md)：2026-12-17 第一次真实架构审计快照；其中 202 条启动时源码替换计数和旧模块数字均已是历史。
- [RESPONSIBILITY-MAP.md](RESPONSIBILITY-MAP.md)：2026-12-17 接口规划与现状责任地图，早于宿主自主化迁移，不代表当前文件归属。
- [REVIEW-0.9.1.md](REVIEW-0.9.1.md)：0.9.1 三轮独立审查发现（REV-A/S/P 系列）、根因、处置与复测范围。
- [SAG-REVIEW.md](SAG-REVIEW.md)：SAG 复核与架构决定：暂不合入自写 SAG 引擎，保留现有统一仲裁路径及改进方向。
- [UI-SECTION-AUDIT.md](UI-SECTION-AUDIT.md)：千星本地界面二级导航审查：可见性、键盘焦点、状态清理与无头复测边界。
- [架构缺项与验收项目表.md](架构缺项与验收项目表.md)：面向 0.13.6 已安装基线与 0.13.7 候选的架构缺项、权责划分与验收项目表。
