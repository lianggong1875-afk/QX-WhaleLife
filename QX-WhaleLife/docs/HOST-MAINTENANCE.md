# WhaleLife 自主宿主维护手册

## 当前状态

- **架构**：自主宿主、零热替换。`native-runtime/start.mjs` 直接调用宿主 `core/index.ts:boot`，不安装 `registerHooks`，不在启动时改写宿主源码。
- **配对**：唯一来源是 [desktop-release.json](../desktop-release.json) 的 `whaleLifeCommit`；宿主基线记录在同一清单，公开仓通过 [host/patches](../../host/patches) 交付到该提交。
- **盘点工具**：[tools/host-anchors.mjs](../tools/host-anchors.mjs) 核对 pin 与 `HEAD`，确认八个旧覆盖模块不存在、`start.mjs` 无旧改写标记；2026-12-18 在独立检出宿主上报告 `pinMatchesHost: true`、`ok: true`。结果定义见 [HOST-INTEGRATION.md](HOST-INTEGRATION.md)。
- **宿主更新**：已禁用宿主原地自动更新；人工通过 Git 对比、选择性移植、测试后更新 pin。工程取舍见 [DEVELOPMENT-PRINCIPLES.md](DEVELOPMENT-PRINCIPLES.md)。

## 隔离目录

日常运行目录、日常数据根和试验场分开。独立验证可以使用如下布局（路径均为占位）：

```text
C:\path\to\qx-trial\
  whalelife-qx\             宿主检出，detached 在配对提交或本地维护分支
  QX-WhaleLife\             本仓的 QX 项目目录
  native-data\              仅用于合成验收的空数据根
```

配对宿主不随产品携带 Git 历史，从公开上游和净源码差异重建：

```powershell
# 在公开仓根目录；路径按实际放置位置调整
node .\host\prepare.mjs 'C:\path\to\qx-trial\whalelife-qx'
npm --prefix C:\path\to\qx-trial\whalelife-qx ci
```

Windows 更新和恢复使用同一个构建入口，补丁和发布清单读取自选中的 Git 提交，不执行历史版本的脚本。换宿主时使用目标版本的安装工具；旧工具不会自动切换到新版。

## 宿主与 QX 的分工

- 通用、稳定、跨渠道的聊天回合和展示能力直接留在宿主 `core/`、`core/ui/` 源码。QX 不再通过字符串替换模拟宿主功能，也不重新引入 `hostEditGroups`。
- QX 自有策略留在 QX：`continuity/cache.mjs`、`daily-budget.mjs`、`handoff-host.mjs`、`extract.mjs`、`native-runtime/qx-chat-documents.mjs` 由宿主 `core/qx-bridge.ts` 在 `QX_RUNTIME_ROOT` 存在时动态加载；没有该变量时宿主使用中性默认行为。
- `native-runtime/qx-chat-documents.mjs` 只保留宿主与 `continuity/native-bridge.mjs` 共用的纯编解码／内存绑定辅助，不加 UI 或宿主补丁。
- `native-runtime/qx-context-console.mjs` 等只用于已发生的诊断取证展示，不是启动覆盖层；检查引用后再决定扩改范围。

## 修改宿主的流程

1. **先确认状态**：宿主 `git status --short` 干净；QX 的 `desktop-release.json` 指向当前宿主 `HEAD`。实验只在隔离目录和合成数据根进行。
2. **小批次改**：从配对提交建本地分支，优先直接修改宿主 `core/` 或 `core/ui/app.js` 的普通函数和路由，不做宽泛通用 Hook。跨文件修改先读现有测试和调用者。
3. **保持中性行为**：QX 专属规则经 `qx-bridge.ts` 或显式参数接入；不设 `QX_RUNTIME_ROOT` 时普通 WhaleLife 宿主仍应可用。
4. **保护回合与数据契约**：消息落盘、取消、流式结束、断线恢复、回退语义、附件生命周期、隐私作用域和事务边界不可破坏。UI 必须区分“已落库”和“尚未发送”。
5. **宿主提交后同步 QX**：在公开仓根目录运行 `node host/export-patches.mjs <宿主检出>`，把已提交的宿主差异按 core、界面、测试、发布资料输出到 `host/patches/`。记录配对提交，更新 `desktop-release.json` 的 `whaleLifeTree` 和 `whaleLifeCommit`；确认旧覆盖文件与字符串改写没有回潮。QX 与宿主分别提交、分别说明，配对升级提交净源码差异和 pin，不把历史对象推到公开仓。
6. **跑验证并记录**：先跑受影响测试，再跑宿主和 QX 回归；结果、缺失夹具和未验证项写进对应提交或审计记录，不为凑通过数弱化断言。

### 迁移或新增一项宿主能力

- [ ] 能力进入宿主普通函数、路由或会话逻辑，而不是新的字符串改写。
- [ ] 该能力所需的 QX 桥接只拿显式参数；普通宿主无 `QX_RUNTIME_ROOT` 时行为中性。
- [ ] 旧覆盖模块、锚点数组或启动钩子已删除，搜索不到残留 import。
- [ ] `node tools/host-anchors.mjs --host <HOST_DIR> --json` 为 `pinMatchesHost: true`、`ok: true`，无 legacy 模块和旧启动标记。
- [ ] 宿主 TypeScript 检查和受影响测试通过，QX 相关链路随配对同步。
- [ ] 原作者声明、AGPL 许可、附加条款和修改说明保留。

## 验证命令

```powershell
$qx = 'C:\path\to\qx-trial\QX-WhaleLife'
$hostDir = 'C:\path\to\qx-trial\whalelife-qx'
$env:WHALELIFE_ROOT = $hostDir

# 1) 零热替换与 pin 一致性
Set-Location $qx
node tools/host-anchors.mjs --host $hostDir --json

# 2) 文档链接
node tools/check-docs.mjs --root ..

# 3) 宿主静态检查与语法
Set-Location $hostDir
npm run check
node --check core/ui/app.js

# 4) 宿主全量（合成夹具、回环；不要连接真实服务）
npm test

# 5) QX 全量（只在临时/合成夹具上）
Set-Location $qx
$env:QX_BASE = $qx
npm test
```

- 判别回归时同时比较**通过数、失败测试名和跳过项**；同名同数但换了失败项仍算回归。环境缺夹具不能写成已验证。
- `QX_BASE` 指向待测的 QX 源目录，`WHALELIFE_ROOT` 指向配对的宿主检出；两者不能混用。手动运行与 `registry-v10` 相关的扩展集成测试时尤其需要两个变量。
- 公开快照不复制某台机器的旧测试计数；当前一次验证的结果记录在 [STATUS.md](../STATUS.md) 与对应交付说明中，未运行项明确留空。
- 原生入口与桌面壳的真实图形链需 Windows 实机。只完成编译不等于完成 WebView2、托盘、睡眠恢复或真实 QQ 验收。

## 日记生成额度

日记默认每个会话每日 20,000 正文 token，按保存的可见正文估算（不含程序添加的日期、思考或请求输入）。
每篇目标 120–200 字。日记沿用模型的思考和输出配置，不再强制关闭思考或按正文额度裁剪上游请求。
模型费用和用量仍使用供应商回执。旧整理按输入＋输出计量，旧日汇总不转记成日记正文；手动额度保留。


## 测试夹具与浏览器桩

- 宿主 `core/ui/app.js` 在真实浏览器之外由测试用最小 DOM 桩加载；新增顶层样式或事件监听先判断 `document.createElement`、`document.head?.append` 及事件函数存在。
- 附件文本恢复对 `TextEncoder` 惰性创建，不假设 `state.pendingAttachmentsBySession` 已存在。
- `bindConsole`、`paintQxToolActivity` 对缺少 `querySelector`/`closest` 的桩节点返回空操作。
- 只在测试夹具确实缺少浏览器能力处补最小桩，不删除行为断言；涉及 `qx-bridge.ts` 的隔离副本清单和 `official-plugins` 等测试一起跑。

## 手动更新与回退

1. 在宿主维护分支取得候选提交，保留当前 pin 为回退点；不 force、不改写已发布历史。
2. 用 `git log <旧pin>..<候选>` 与 `git diff` 审阅，按功能移植；不要整仓覆盖自维护修改，尤其 `core/qx-bridge.ts`、对话模型实报、附件、取消/停止、回退与自定义界面区。
3. 在隔离宿主完成类型检查、相关测试和全量对比，再让 QX 指向新 pin 并跑 QX 回归。
4. 回退时把 QX pin 改回上一宿主提交（或回退对应 QX 提交），宿主切回旧提交；**只回退程序，不删除、不重置日用数据根**。需要换机器恢复时保留原 Git 提交、依赖锁、许可证和受管插件清单，不把未推送的本地宿主说成可随处恢复。

## 受管插件与发布

- [native-runtime/program-integrity.mjs](../native-runtime/program-integrity.mjs) 的 `managedProgramFiles` 是插件发货清单唯一来源；`plugin-deploy.mjs` 按它复制到宿主 `plugins/qx-life` 并校验回退基线。新文件不入清单会出现“测试通过、部署缺文件”。
- 插件程序文件与个人数据分根；升级失败保留可恢复旧程序，不覆盖主人自改或未知文件。改清单后跑 `assets/tests/vault.test.mjs` 等部署回归。
- 正式 QQ 切换、真实付费模型、日用部署不在本文自动执行。操作模板见 [QQ-DEPLOYMENT-SWITCH.md](QQ-DEPLOYMENT-SWITCH.md)。
