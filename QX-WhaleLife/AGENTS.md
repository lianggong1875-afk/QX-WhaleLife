# QX-WhaleLife

新会话、压缩恢复或接手任务时，先读[开发路线图](docs/ROADMAP.md)和[本分支状态](STATUS.md)，再核对实际工作树。重构时说明退役的旧路径和仍须保留的依赖。

维护本项目之前先读 [MAINTENANCE.md](MAINTENANCE.md)，并遵循工作区上层的约定。

**开发、审查和维护都优先简化。避免让防御性思维主导设计，禁止为假想故障堆叠防御性代码、审批和规则。** 对同一件事只在负责它的边界处理一次。发现冗余时优先删除，保留有实际依据的数据完整性与权限约束。

先查[当前状态](STATUS.md)和[实际责任分区](ARCHITECTURE.md)，故障按[排查手册](TROUBLESHOOTING.md)定位。参照[目标架构](ARCHITECTURE-TARGET.md)沿现有实现演进。
