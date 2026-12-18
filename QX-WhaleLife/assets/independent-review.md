# 0.13 反向审查、分支升级与回退

**结论：可进入隔离验收，不应据此切换原安装。** 此处的「迁移」指候选代码在合成资料上的导入、继承及回退。没有读取所有者原档、操作旧程序、触及付费账户或在 Windows 上实测。测试读的旧版是固定文件快照，不是运行中的旧家。完整候选以最终交接清单为准。

## 证据与限制

- 源程序：[0.12 固定提交](https://github.com/lianggong1875-afk/QX-WhaleLife/tree/fdd25b62872c9a058ccfd267ae28888378aab6f5/QX-WhaleLife)，旧渠道 `feat/qx-whalelife-acceptance` 保持原状。0.13 独立渠道 `feat/qx-life-assets-v013`。宿主固定 [WhaleLife 1e68207c](https://github.com/iinukami/whalelife/tree/1e68207c3e7322013bb1d575ffbcf9e8471091aa)。完整性依赖可信候选、只读基线和已核实依赖；不是代码签名或反恶意管理员隔离。
- [独立执行记录](../verify-v13/independent-evidence.json)：Linux、PowerShell 7.4.19、Node 24.24.0 x64，开发冻结副本 12 个测试文件 79/79 三轮，无跳过。另跑 30/90/365 天模拟，91–150 日暂停期间被测节律 SQL 变更为零；本地 Git 安装事务恢复 11 项（POSIX 特定链接检查不算 Windows 通过）。这部分与总测试集存在交集，勿相加。不是图形界面测量或真实运行一年。
- 真宿主循环：18 个白名单启动文件按组合摘要核验，68 个插件文件逐一核 SHA-256。只复制这些程序文件；同一**全新合成**数据根执行旧版新建预约 → 模拟插件替换后未提交 → 识别并恢复事务、回退 → 旧版重开 → 升新 → 新版重启。回退时旧插件逐文件、配置及旧预约数据库字节一致，回退清单摘要见 `rollbackSHA256`；重开后对照逻辑记录完全一致，无重复。新版还检查登录后的资产页状态与无凭证拒绝，退出核对进程、收据和锁。中断模拟不是物理断电，未证明所有历史插件都能降级。
- 开发时曾在另一进程改动候选文件期间碰到「已安装插件包含未知或修改过的文件」拒绝。冻结副本后完整通过；不要删除目录、放宽摘要或在有人编辑源码时执行升级。结果只属于当次副本，最终提交需重跑。
- [独立用例](../verify-v13/independent.test.mjs)：路径冒名、中文与保留名、凭据别名、长空白输入、活动 WAL 中已提交与未提交数据、硬链接旁文件、跨批撤回、旧番茄干旱与复浇后收获。Linux 的 Windows 逻辑名测试不等于 NTFS 长路径、junction、大小写冲突或磁盘写满已验。

## 原项目对照与边界

| 实际参照 | 结论与不可越权假设 |
|---|---|
| [World 0.8.10 小屋](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/cottage/life.ts#L36-L106) | 原始种植时间、实际年龄、湿润累计生长要分开。浇水一次支持 24 小时，不能把离线 48 小时直接当成熟。`node assets/tests/world-upstream.mjs <固定 World 源码根>` 对照真实上游 45 组状态、15 个位置。继承原 generator、seed、at、since、changes 等；新增库存/整理属于候选本地增量，不能据此断言任意第三方库存和家具字段均已解释。 |
| [活动流](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/lifeStore.ts#L79-L116)、[投递状态](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/types.ts#L14-L35) | 日文件、时间偏移和断尾都需处理。不要重发待投递任务、恢复旧权限或把旧计划记作新完成。 |
| [相册](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/life/photos.ts#L28-L58)、[可配置路径](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/src/index.ts#L171-L214) | 不能只认图片目录；相册有 SQLite 和旧索引。不能因配置里出现路径就跟随扫描。原档超出授权根须另外明确选择，未知格式保留在原地。浏览器点选目录不能证明 SQLite 一致性，活动库只走 `node assets/import-cli.mjs --help` 所述本机入口；优先先停写。库快照只接收支持的逻辑投影，不是原库完整备份。 |

## 反方检查及处置

1. **同名不等于同库。** `native-life/index.ts` 原先重复打开 home 账本，改复用 `home-v10/mount.mjs` 返回对象。资产、相册、笔记、节律共用资产库，仍保留已有预约、向量索引、审核与旧记忆存储，不做强行合并。试迁与普通上下文提供器分路。节律复用既有私有轮询；旧预约与可选规划器仍有自己的语义，不能把节律测试理解为全系统只剩一个时钟或统一付费预算。
2. **拒绝真实路径和凭据。** 预览使用经过校验的逻辑名，接口不接收任意本机读路径；中文来源标签曾被 ASCII 校验误拒，已修。修复长空白正则性能、嵌套服务令牌别名和签名查询参数过滤；配置只认白名单。过滤非通用 DLP，图像元数据、未知编码或正文中未标明的隐私不能保证识别，先筛选目录，不上传原档。单次批量边界以 `asset-format.mjs`、`vault.mjs` 为准，大体积实验 `assets/tests/vault-volume.mjs` 单独运行，不默认占用用户磁盘。
3. **同内容去重不是共同授权。** 笔记与相册检查 owner 和库绑定，链接只查有效来源，版本冲突不能覆盖；独立存储补查链接与 SQLite 旁文件。最后引用撤回后内容应立即不可访问，编辑叠层和历史回执不是物理擦除；同一所有者重导相同内容可能恢复编辑。不要把撤回当彻底遗忘。
4. **服务适配。** 复核 DSH 关闭时遗留令牌、双端摘要敏感键过滤、MemeWiki 只读库、图片导出最低结构检查。命令的会话标识不能证明操作者本人，DSH 适配只应暴露给独立可信工程会话；不要将其注册到对外转发的会话。媒体头校验不等于所有编码在 WebView2 可播放。没有真实 QQ、NovelAI、语音服务或付费账号验收。
5. **维护风险。** 旧生活 UI、海马体与相册 UI 仍有大文件，后续宜按目录索引、编辑状态、渲染、鉴权边界拆分；不要再实现一套独立库存、资产文件夹或会话身份，不因整理代码改变已审核内容或覆盖用户档案。

## Windows 交接：先离线，再考虑独立桌面

所需：PowerShell 7.4+、Git、Node 24 x64；宿主预先从上述固定提交干净检出并按锁文件准备依赖。0.12 程序应由固定提交 `git archive` 导出或关闭自动换行的干净检出，保留原始字节，不使用安装数据目录。候选、旧程序、宿主、报告分开，使用本地固定磁盘，无链接或重解析点，报告父目录已存在、叶目录尚未创建。以下从候选 `QX-WhaleLife` 项目根执行。

```powershell
$old = 'C:\path\to\baselines\012\QX-WhaleLife'
$up = 'C:\path\to\qx-013-trial\whalelife-pinned'
pwsh -NoProfile -File .\verify-v13\Test-QX-LifeAssets.ps1 -Baseline012 $old -Upstream $up -Out 'C:\path\to\reports\life-013-01' -Runs 3
if ($LASTEXITCODE -ne 0) { throw '停止。查新报告目录中的 validation.json 和 upgrade\upgrade.json。' }
```

离线门禁不替代项目总测试、实际桌面及浏览器检查。只分享复核过的汇总 JSON，不分享同目录的临时档案、HOME 或原始日志。仅需重跑原生升级可单独执行 `Upgrade-QX-LifeAssets.ps1`，参数同上但换新报告目录、去掉 `-Runs`。只在确认没有进程占用后清理本次独立试验，避免积累多个工作副本。

**桌面是单独可选步骤，云端未执行。** 需在 Windows 交互桌面准备 x64 .NET 10 SDK 和桌面运行库、WebView2、可用 Git 与 NuGet。确认候选已发布、提交与已审查的分支尖端一致。新试验根只许有两个可信程序目录：`qx-workspace`（HTTPS origin，完整历史，干净的候选分支，基线为祖先）和 `whalelife-pinned`。旧程序与报告仍在外面。不从正在使用的安装根调用，不用默认安装根。以下会调用既有安装器联网核对分支并还原构建依赖，**不是离线命令**。

```powershell
$trial = 'C:\path\to\qx-013-trial'
$sha = Read-Host '输入本次已审核的候选完整 40 位提交，不要填旧版或通配版本'
Set-Location -LiteralPath "$trial\qx-workspace\QX-WhaleLife"
pwsh -NoProfile -File .\verify-v13\Upgrade-QX-LifeAssets.ps1 -Baseline012 $old -Upstream $up -Out 'C:\path\to\reports\desktop-013-01' -InstallDesktop -TrialRoot $trial -Commit $sha
if ($LASTEXITCODE -ne 0) { throw '只检查新试验根和报告，不向原安装重试。' }
```

此路径先用合成档跑原生升版，再用 `-NoShortcut` 在隔离根安装并核对回执；**不是原机 0.12 桌面原地升级**。Windows 人工复核：核对根和版本、桌面加载私人页、中文目录预览、分批确认与撤回、图片/音频、换会话后旧操作被拒、托盘隐藏再恢复、停止和重启后预约与资产一致、旧快捷方式未改变。浏览器 Chromium 通过不能替代这些 WebView2 验证。

## 回退要分层

- **预览或批次**：未确认取消；已确认按批次撤回，做活动索引审计并复核旧来源、重复引用和历史回执。不可把撤回解释为清空整个库。
- **程序事务中断**：仅在新试验根使用既有受管恢复入口；若备份目录或工作树内容已变、仍有锁、分支不符，停下保留证据，不能直接覆盖或删锁。当前模拟证明的是提交前回滚；完成后不假设有永久的 previous 副本。
- **试验后退回旧版**：退出试验桌面，确认该根锁和进程已退出，再打开从未修改的 0.12。新版产生的独立增量不要写回旧库；若有要保留的新内容先另行审核。绝不将新 SQLite 主文件单独覆盖旧家，不丢 WAL，不用 Git 回退替代数据回退。正式切换另需停写、一致性副本、源/目标对账和恢复演练批准，本脚本不执行。

