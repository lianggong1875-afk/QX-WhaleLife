# 参与千星 QX-WhaleLife

QX-WhaleLife 是个人桌面生活助手，公开仓是唯一的产品主仓。私人工作区、真实聊天、记忆、账号、凭据和未公开运维记录不进入这里；Bug、设计取舍和验证过程也只用合成夹具描述。

开始前先读 [README](README.md)、[AI 协作契约](QX-WhaleLife/docs/AI-COLLABORATION.md)、[编码规范](QX-WhaleLife/docs/CODING-STANDARDS.md)、[项目地图](QX-WhaleLife/docs/PROJECT-MAP.md)、[开发指南](QX-WhaleLife/docs/DEVELOPMENT-GUIDE.md) 与 [构建指南](QX-WhaleLife/docs/BUILDING.md)。涉及宿主与 QX 的边界时，以 [开发原则](QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md) 和 [宿主接入现状](QX-WhaleLife/docs/HOST-INTEGRATION.md) 为准。

**AI 与人类适用同一份强制契约。** 不论使用哪个模型、代理或自动化工具，只要向本仓提交代码、文档、审查或发布记录，就必须完整遵守上述规范。规范和合并门禁没有“AI 特例”，也不因改动小、时间紧或工具默认行为而放宽；不合规的 PR 一律不过关、不得合并。

## 两个仓库与本机清理

公开仓保存唯一的产品与配对宿主；私人仓保留个人材料、私有配置与本机运维。不要把私人仓的提交历史并入产品仓。在 PowerShell 7.4+ 使用同一个[工作区维护入口](QX-WhaleLife/tools/Review-QXWorkspace.ps1)：

```powershell
$tool = '.\QX-WhaleLife\tools\Review-QXWorkspace.ps1'
& $tool -Repository $privateRoot                             # 只读：本机分支、工作树、stash、安装器与进程
& $tool -Repository $publicRoot -Commit $sha -PrepareAt $newRoot   # 仅准备固定 SHA 的独立源码，不安装
$preview = & $tool -Repository $publicRoot -Commit $sha -SourceZip $sourceZip | ConvertFrom-Json
# 仅在确认删除这份可重建的合成/公开产物后执行：
& $tool -Repository $publicRoot -Commit $sha -SourceZip $sourceZip -RemoveHash $preview.sha256
```

`$sha` 用公开候选的完整提交号；两个根路径、新目录、ZIP 都用本机绝对路径。`$sourceZip` 仅接受 Git 可逐字节重建的 `qx-source-<SHA>.zip`；其他备份、工作树、分支和 stash 不会删除。分支差异只与本机已缓存的远端默认分支比较；缺失时显示空值，而不是“可删除”。审计输出只留在本机。

私人仓退场前，在本机分别运行 `git -C <根> ls-tree -r HEAD -- QX-WhaleLife`，按路径、模式、对象号比对；逐项核对差异和每个脏工作树、未合并分支及 stash 的唯一材料。先用公开候选验证独立安装、保留新资料的升级与回退，确认日用安装器不再引用私人源码。之后才从独立的私人审查分支停止跟踪已接管的产品文件并加入忽略规则；不要把这次变更直接拉到在用安装树。曾在历史中暴露的本机凭据应在原服务轮换，不复制、打印或通过公开仓改写历史。

## 基本约束

- 不在公开仓提交密钥、Cookie、令牌、账号文件、真实聊天/信件/记忆、私人绝对路径或本机日志。示例写 `C:\path\to\...`、`<HOST_DIR>`、`<DATA_DIR>` 或 `TEMP`。
- 测试只用合成资料、临时目录和本机回环；不连接真实 QQ、付费模型或日用数据根。不要为了通过而删除断言、扩大超时或跳过有效用例。
- 不提交依赖、构建产物或运行状态：`node_modules/`、宿主检出、`desktop/bin/`、`desktop/obj/`、`desktop/publish/`、数据根、数据库与导出包都不入 Git。
- 保留上游署名、许可证、附加条款和第三方声明。宿主改动与 QX pin 必须成对交付，公开仓通过 [host/patches](host/patches) 交付受管宿主，不搬运私人 Git 历史。
- 不复用历史 `memory-v05`、`services-v08` 式版本名新建目录；新代码按能力命名。已有目录的迁移见 [版本目录迁移计划](QX-WhaleLife/docs/VERSION-DIRECTORY-MIGRATION.md)。

## 分支与提交

从 `main` 新建短分支，一个分支只做一件事；不要直接向受保护的 `main` 推送，也不要重写他人已共享的历史。

| 类型 | 分支示例 | 用途 |
| --- | --- | --- |
| `feat/` | `feat/bookmarks-export` | 新能力 |
| `fix/` | `fix/host-update-recovery` | 缺陷修复 |
| `docs/` | `docs/project-map` | 只改文档、模板或链接 |
| `refactor/` | `refactor/memory-core-layout` | 不改变行为的结构迁移 |
| `test/` | `test/planner-clock` | 只补测试或夹具 |
| `chore/` | `chore/release-metadata` | 依赖锁、构建、日常维护 |
| `hotfix/` | `hotfix/pin-mismatch` | 已发布版本的紧急修复，从对应 tag 拉出 |

主题使用小写英文、数字和连字符，长度尽量不超过 40 个字符；不要使用姓名、机器名或中文路径。发布分支与 tag 规则见 [版本与发布规范](QX-WhaleLife/docs/VERSIONING.md)。

提交标题采用 `<type>(<scope>): <简短祈使说明>`，例如 `fix(native-runtime): keep paired host pin on rollback`。正文只写原因、用户可见影响、验证命令与结果；未运行的检查、失败项和跳过项必须明说。不要把“搬文件”和“改行为”塞进同一个提交。

## 提交前

1. 完整填写 [PR 模板](.github/pull_request_template.md)（目标与验收、改动边界、测试改动、授权来源、验证命令与实际结果、未验证项）。模板字段与自检清单是合并契约，不是可选说明；草稿、空模板、占位内容、未勾选必检项或有阻断问题都不合格。
2. 由与主执行者不同的人或不同 AI 运行独立审查当前完整 diff，沿 Standards 与 Spec 两轴给出结论；作者自审不算独立审查。任何新推送改变 Head SHA，都要重新自检、重跑必检并重新审查；审查为 BLOCK、缺证据或仍有未解决的规范问题即禁止合并。
3. 每个合入 `main` 的 PR 须通过离线必检工作流 `verify-pair`（`.github/workflows/ci.yml`，先运行贡献门禁，再干净检出 `node host/prepare.mjs` 重建宿主、核对配对 SHA、宿主 `tsc` 与回归、QX 回归、文档链接与空白卫生）。门禁脚本 `QX-WhaleLife/tools/contribution-gate.mjs` 会拦截缺字段、过期 SHA、未通过审查、自审冒充、草稿和缺文件头的新增源码；脚本通过不等于规范全部满足，语义问题仍由审查者阻断。默认 CI 不连接真实付费模型或真实 QQ；条件硬门槛按 [AI 协作契约](QX-WhaleLife/docs/AI-COLLABORATION.md) 触发，Windows 实机「升级 → 写新资料 → 回退」在发布前按同一组 `(产品 SHA, 宿主 SHA)` 验，不必每个 PR 都跑，也不能用旧版本绿灯顶替。
4. 本地提交后先用 PR 正文预检，再把真实正文填入 GitHub PR；不要把个人路径、Token 或原始日志写进正文或命令结果：

   ```powershell
   node .\QX-WhaleLife\tools\contribution-gate.mjs --body-file $env:TEMP\qx-pr-body.md --base origin/main --head HEAD
   ```

5. 读 [构建指南](QX-WhaleLife/docs/BUILDING.md)，在配对宿主上运行与改动相关的检查；改宿主或部署清单时另按 [宿主维护手册](QX-WhaleLife/docs/HOST-MAINTENANCE.md) 核对重建与回退。
6. 文档改动运行：

   ```powershell
   node .\QX-WhaleLife\tools\check-docs.mjs
   ```

7. 核对 `git status --short` 与 `git diff --check`，确认只有预期文件，没有本机配置、真实路径、凭据、构建产物或临时文件。
8. 在提交或 PR 里列出：改动范围、复跑命令及实际结果、已知失败/跳过、未验证项、回退方法；涉及宿主配对时写 QX 与宿主两个精确 SHA。真实模型完整报文只留在隔离本机，公开仓与 PR 只放脱敏证据。

## 设计与评审

- 先读现有实现和调用者，优先在已有职责清楚的位置做小改动；不新增通用事件总线、第二套记忆、第二个调度器或包装所有服务的容器。
- 一项迁移在同一个提交内更新调用者、部署清单、测试与文档，不留下无调用者的兼容分支或重复实现。
- 评审重点看事实写入是否唯一、私人作用域是否保持、失败/取消/回退语义是否明确、部署清单是否完整、测试证据是否对应当前改动。
- 所有评审阻断项必须由审查者复核关闭；作者声称已修不算关闭。禁止为通过而削弱检查、伪造测试/审查结论或利用管理员权限绕过必检。治理文件（规范、PR 模板、工作流、门禁脚本）的修改须仓库主人明确指示，并由独立审查确认未放宽当前 PR 的门槛；详见 [AI 协作契约](QX-WhaleLife/docs/AI-COLLABORATION.md)。
- 私人材料的安全问题不要贴进公开 Issue 或日志；先在本机移除敏感内容，再给出最小复现。

发布流程、版本号和变更记录见 [版本与发布规范](QX-WhaleLife/docs/VERSIONING.md) 与 [CHANGELOG](CHANGELOG.md)。
