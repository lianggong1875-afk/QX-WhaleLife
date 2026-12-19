# 版本与发布规范

版本管理只描述公开产品与受管宿主；个人资料、模型、人格和渠道账号不随版本发布。

## 版本在哪里

| 字段 | 唯一来源 | 说明 |
| --- | --- | --- |
| QX 包版本 | `QX-WhaleLife/package.json` 的 `version` | 本快照为 `0.13.10`。 |
| 发布元数据 | `QX-WhaleLife/desktop-release.json` | 含 `version`、`whaleLifeCommit`、两种数据格式标记、更新渠道；`version` 必须与包版本一致。 |
| 宿主配对 | `desktop-release.json` 的 `whaleLifeCommit` 与 `host/whalelife.patch` | 独立完整 SHA，以发布清单为准。 |
| 原生数据格式 | `nativeDataFormat` | 当前 `QX_WHALELIFE_NATIVE_HOST_V1`；只在实际存储契约改变时升版。 |
| 试验数据格式 | `trialDataFormat` | 当前 `QX_WHALELIFE_TRIAL_V2`；与包版本无固定对应。 |

目录里的 `memory-v05`、`services-v08`、`home-v10`、`verify-v13` 是历史演进标签，不是可独立发布的包版本，也不表示同时维护多套发布线。新目录不沿用这种命名；迁移见 [VERSION-DIRECTORY-MIGRATION.md](VERSION-DIRECTORY-MIGRATION.md)。

## 语义化版本

采用 `MAJOR.MINOR.PATCH`，可加 `-rc.N` 预发布后缀：

- **MAJOR**：对外入口、数据格式或升级/回退契约发生不兼容变化，需要明确迁移与回退说明。
- **MINOR**：向后兼容的新用户能力或受管插件能力；可能伴随宿主 pin 更新。
- **PATCH**：向后兼容的修复、文档、安全/隐私清理与小型维护；不改变数据格式。

宿主提交使用完整 Git SHA，不把 QX 的 `0.13.10` 当成宿主版本，也不因文档改动制造新的宿主提交。每次发布在 [CHANGELOG](../../CHANGELOG.md) 写用户可见变化；详细逐项验收留在 [STATUS.md](../STATUS.md) 或审计记录，不复制到每份文档。

## 分支与合并

- `main` 是唯一稳定产品主线，受保护；通过 PR 进入，不直接提交、不强推、不推私人仓历史。
- 功能、修复、文档、重构、测试、杂务、紧急修复分支名前缀见 [CONTRIBUTING.md](../../CONTRIBUTING.md)。一个分支一个主题，分支名短、小写、不含人名/机器名。
- 发布准备可用 `release/vX.Y.Z` 只做版本号、变更记录、最终验证；紧急修复用 `hotfix/<topic>` 从受影响 tag 拉出，再合回 `main`。不要为每个开发分支改版本号。
- 合并前保持分支基于当前 `main`；不要重写他人已共享历史。合并后删除临时分支。

## 发布步骤

1. **冻结范围**：确认本版变更、配对宿主 SHA、数据格式是否变化；无对应变更就不升级 MAJOR。
2. **同步版本与宿主补丁**：在同一个提交更新 `package.json.version`、`desktop-release.json.version`、`CHANGELOG.md`；需要发宿主时同步更新 `host/whalelife.patch`、`desktop-release.json`（`whaleLifeCommit` 与 `whaleLifeTree`）和 `verify-v11/native-frames.mjs`（`FILE_DIGEST`），并用全新空目录运行 `node host/prepare.mjs` 实测重建一致。
3. **文档与卫生**：运行 `node QX-WhaleLife/tools/check-docs.mjs` 与 `git diff --check`；确认无私人路径、凭据、真实数据、构建产物、临时文件；活跃文档不与 archive 混放。
4. **成对验证（同一组产品 SHA + 宿主 SHA）**：
   - 每个合入 `main` 的 PR 必须通过离线检查 `verify-pair`（`.github/workflows/ci.yml`：干净检出 `host/prepare.mjs` 重建宿主 → `host-anchors` → 宿主 `tsc` 与回归 → QX 回归）。
   - 正式发布前在同一对 `(产品 SHA, 宿主 SHA)` 上补齐 Windows 实机 `升级 → 写新资料 → 回退` 与桌面构建核对；不必每个 PR 都跑，但绝不能用旧版本的绿灯顶替。列出失败、跳过和未验证项，不把跳过算通过。
5. **发布记录**：发布证据只认同一组精确的 `(产品 SHA, 宿主 SHA)`。在 `main` 上打附注标签 `vX.Y.Z`（轻量标签不足以记录发布证据）；写清对应提交、宿主 SHA、变更记录与已知限制。本公开快照不宣称已经创建远端 tag 或发布二进制。
6. **回退**：保留上一发布 tag、宿主提交与受管文件基线（`qx-life-v01310-main-baselines.json`）。只回退程序/pin，不删除、不重置日用数据根；数据格式已升级时先走对应回退手册。

### 受管程序基线维护

`native-runtime/qx-life-v01310-main-baselines.json` 以 `qx-main-baselines-delta-v1` 保存相邻完整树的增删改；解码后仍逐文件比较，不可删除已发布快照。更改托管文件并发布前，从上一个已发布产品的完整检出运行 `node tools/record-main-baseline.mjs <上个检出中的 QX-WhaleLife 目录>`，复核生成差异，并运行基线测试及部署升级/回滚验证。

`node --test native-runtime/main-baselines.test.mjs tools/record-main-baseline.test.mjs` 检查历史与 192 KiB 文件预算。触及上限时先评估兼容性和存储方案，不以截断历史绕过限制。

## 宿主升级与热修复

- 宿主升级是显式动作：在配对提交上做最小维护变更，再同步更新 `host/whalelife.patch`、`desktop-release.json`（`whaleLifeCommit` / `whaleLifeTree`）、`verify-v11/native-frames.mjs`（`FILE_DIGEST`）与 `CHANGELOG.md`，并在全新目录跑 `node host/prepare.mjs` 与双方回归。详见 [HOST-MAINTENANCE.md](HOST-MAINTENANCE.md)。
- 紧急修复只处理一个已确认问题，不混入重构或新功能；若宿主 pin 改变，仍须成对交付并保留旧 pin 作为回退点。
- 发布后的修正递增 PATCH；不要重用或移动已发布 tag。数据格式变化必须单独说明兼容窗口与回退路径。

## 不发布的内容

真实用户记忆、聊天、账号、凭据、本机配置、运行数据库、日志、导出包、`.qx-desktop`、`node_modules`、`desktop/bin|obj|publish`、临时验收输出与个人绝对路径不进入提交或发布包。
