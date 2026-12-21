# QX-WhaleLife · GitHub Copilot 协作入口

本仓库对 GitHub Copilot 聊天、代码审查、编码代理及其他 Copilot 自动化的强制规则，统一来自仓库根的 [AGENTS.md](../AGENTS.md)。开始任何实现、重构、审查或发布前，必须先完整读取该文件，以及其中强制要求的 [AI 协作契约](../QX-WhaleLife/docs/AI-COLLABORATION.md)、[编码规范](../QX-WhaleLife/docs/CODING-STANDARDS.md)、[开发原则](../QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md) 与 [开发指南](../QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md)。

**硬性提醒：** Copilot 生成的审查意见、代码与 PR 不享有任何豁免。所有进入 `main` 的贡献都必须遵守同一份 PR 契约、不同审查者的独立审查、证据与门禁要求；任何未解决的规范问题、缺证据、自审冒充或伪造结果都判定不过关、禁止合并。Copilot 作为审查者时必须给出覆盖当前 Head SHA 的 Standards 与 Spec 结论，不能只复述摘要或引用作者声明；作者也不能用 Copilot 的自审冒充独立审查。规则变更须仓库主人明确指示并单独审查，禁止为让当前 PR 通过而放宽门禁。
