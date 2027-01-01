# 千星文档导航

[千星「鱼味」盲评标准 v1.1](LANGUAGE-BLIND-RUBRIC.md) 说明如何区分自然口癖与模板干扰，记录偏好和事实错误，并执行双盲评测。

这里是 `QX-WhaleLife/docs/` 的活跃文档目录。项目总入口见 [项目 README](../README.md)，实际架构见 [ARCHITECTURE.md](../ARCHITECTURE.md)，版本变化见 [CHANGELOG](../../CHANGELOG.md)，历史资料在对应的 Git 提交。

| 主题 | 文档 | 何时读 |
| --- | --- | --- |
| 项目地图 | [PROJECT-MAP.md](PROJECT-MAP.md) | 查仓库分层、目录职责、运行时主链和“该改哪一层”。 |
| 多 Agent 协作 | [AI-COLLABORATION.md](AI-COLLABORATION.md) | 并行分工、交接及按风险复核。 |
| 编码规范 | [CODING-STANDARDS.md](CODING-STANDARDS.md) | 写代码、减法重构和评审。 |
| 开发指南 | [DEVELOPMENT-GUIDE.md](DEVELOPMENT-GUIDE.md) | 第一次准备环境、改代码、跑定向测试与提 PR 前。 |
| 构建指南 | [BUILDING.md](BUILDING.md) | 独立取宿主、跑检查/全量、构建桌面壳、排查构建失败时。 |
| 版本与发布 | [VERSIONING.md](VERSIONING.md) | 判断版本号、分支/tag、发布清单与回退要求时。 |
| 模块生命周期 | [MODULE-LIFECYCLE.md](MODULE-LIFECYCLE.md) | 判断版本目录是现役、历史兼容还是待退休，避免误删真功能。 |
| 版本目录迁移 | [VERSION-DIRECTORY-MIGRATION.md](VERSION-DIRECTORY-MIGRATION.md) | 规划 `memory-v05` 等稳定命名迁移、升级/回退与验收顺序。 |
| WL 兼容性 | [WL-0142-COMPAT.md](WL-0142-COMPAT.md) | 查 0.1.42 回移植范围、插件版本和依赖冲突。 |
| 宿主机接入 | [HOST-INTEGRATION.md](HOST-INTEGRATION.md) | 查当前宿主 pin、零热替换边界、桥接模块与受管插件部署。 |
| 自主宿主维护 | [HOST-MAINTENANCE.md](HOST-MAINTENANCE.md) | 修改配对宿主、升级 pin、跑验证或回退时。 |
| 开发原则 | [DEVELOPMENT-PRINCIPLES.md](DEVELOPMENT-PRINCIPLES.md) | 做重构或评审取舍，判断代码应放宿主还是 QX 时。 |
| 人格自主权 | [PERSONA-AUTONOMY.md](PERSONA-AUTONOMY.md) | 查生活权限、按需工具、暂停／拒绝边界与继承预检。 |
| QQ 正式切换 | [QQ-DEPLOYMENT-SWITCH.md](QQ-DEPLOYMENT-SWITCH.md) | 在维护窗口冻结旧回复者、核对归档、切换或回退前。 |
| 数据归属 | [DATA-OWNERSHIP.md](DATA-OWNERSHIP.md) | 确认一份数据在哪、谁写、谁读、如何撤回或重建。 |
| 人生时间线 | [LIFE-TIMELINE.md](LIFE-TIMELINE.md) | 查千星人生时间线的数据投影、时间与想象边界、工具与自传预留。 |
| 扩展方式 | [EXTENSION-GUIDE.md](EXTENSION-GUIDE.md) | 新增工具或能力，需要了解宿主契约和发货清单时。 |
| 诊断口径 | [DIAGNOSTICS.md](DIAGNOSTICS.md) | 排查请求、召回、后台回执，避免把缺失当零或把注入当采用。 |
| 模型预算 | [MODEL-BUDGET.md](MODEL-BUDGET.md) | 查真实调用预算、思考与正文计量、超时恢复、实测证据和修改边界。 |

协作入口在仓库根的 [CONTRIBUTING.md](../../CONTRIBUTING.md)、[CHANGELOG.md](../../CHANGELOG.md) 与 [.github/](../../.github/pull_request_template.md)。维护类文档的关系：[DEVELOPMENT-PRINCIPLES.md](DEVELOPMENT-PRINCIPLES.md) 说明为什么这样分层和什么不能做；[HOST-MAINTENANCE.md](HOST-MAINTENANCE.md) 说明具体怎么改配对宿主和回退；根目录 [MAINTENANCE.md](../MAINTENANCE.md) 管日常工程取舍，[TROUBLESHOOTING.md](../TROUBLESHOOTING.md) 管从一条回复定位问题。旧验收、旧手册与审计不在当前树单独存档；要复查时以对应 Git 提交为准。
