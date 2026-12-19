# QX-WhaleLife 开发入口

这是 [千星生活](../README.md) 的产品子目录。对外介绍、截图和最短入门命令维护在仓库首页；这里供参与构建、排查和扩展的人定位代码。

| 要做什么 | 从哪里开始 |
| --- | --- |
| 构建与复验 | [构建指南](docs/BUILDING.md)、[开发指南](docs/DEVELOPMENT-GUIDE.md)、[当前验收状态](STATUS.md) |
| 找到正在跑的代码 | [项目地图](docs/PROJECT-MAP.md)、[当前架构](ARCHITECTURE.md)、[配对宿主维护](docs/HOST-MAINTENANCE.md) |
| 判断一个旧目录能不能搬 | [模块生命周期](docs/MODULE-LIFECYCLE.md)、[迁移计划](docs/VERSION-DIRECTORY-MIGRATION.md) |
| 修改记忆、日记、QQ 或插件 | [接口](INTERFACES.md)、[资料归属](docs/DATA-OWNERSHIP.md)、[扩展指南](docs/EXTENSION-GUIDE.md)、[QQ 切换与回退](docs/QQ-DEPLOYMENT-SWITCH.md) |
| 提交、发版、排障 | [贡献指南](../CONTRIBUTING.md)、[版本规范](docs/VERSIONING.md)、[排障](TROUBLESHOOTING.md) |

现役启动入口是 [native-runtime/start.mjs](native-runtime/start.mjs)，配对宿主提交、树和上游基线只看 [desktop-release.json](desktop-release.json)。旧试验网关不用于 Windows 日用启动。目标架构在 [ARCHITECTURE-TARGET.md](ARCHITECTURE-TARGET.md)，不代表当前已实现；版本变化看 [CHANGELOG](../CHANGELOG.md)；旧审查与复验材料从相应 Git 提交查看。

根 [AGENTS.md](../AGENTS.md) 管整个公开仓的开发规范，本目录 [AGENTS.md](AGENTS.md) 只补充产品维护约定。测试请使用隔离目录、合成资料和回环服务，不指向日用资料根。
