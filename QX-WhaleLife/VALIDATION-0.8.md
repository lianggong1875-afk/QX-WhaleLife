# 0.8 验收记录｜仅隔离候选

执行平台：Linux / Node 24.24.0 / Playwright Chromium 140，固定 WhaleLife 1e68207c3e7322013bb1d575ffbcf9e8471091aa。Windows 与真实外部账户另列，不与云端合成数字合并。

| 项目 | 结果与边界 |
|---|---|
| Node 全量 | 三轮独立工作目录均 131/131，0 失败、0 跳过。0.5、0.6、0.7 精确程序基线均加载，覆盖受保护升级、中断回退与独立数据哨兵。先前并行共用同一目录时旧诊断网关按设计拒绝重复源锁；未删锁绕过，改用独立 checkout 复跑。 |
| 新增原生界面 | 固定 WhaleLife + Chromium 三轮专项各 5/5；另一次含最终下拉样式的截图复验 5/5。实际写入合成词条、已有释义不被覆盖；NovelAI 只本机预览，后端提交拒绝、供应商账本未创建。 |
| 完整浏览器总验收 | 恢复固定宿主原生键盘提交路径后，完整原生 Chromium 回归连续三轮各 11/11，约 23 秒/轮。附失败的旧测试路径及恢复后的结果；没有把专项算作全量，也没有把 Chromium 算作 Windows 实测。 |
| DSH 桥 | 三轮各 7/7：真实 WhaleLife 原生接口对独立 CLI 进程，有限本机协议、单私聊、令牌轮换、未确认不重派、退出和临时目录清理。没有 DSH SDK 插件运行或任何真实工程执行。 |
| NovelAI | 单独模块 9/9。使用替身请求和真实 ZIP/PNG 校验，验证去重、预留、阻断和回执。审查确认固定宿主的 plugin-process.ts 会继承环境；已拆掉原生付费入口及凭据读取。独立操作者仅由本机操作，未实际请求供应商、未产生费用。 |
| 记忆和语言 | 0.8 自动召回闸门进入原生上下文提供器，相关模块 12 项单测覆盖固定宿主、合成查询、隐私与上限。四组合成 A/B 记录：混合方案在请求和替身回复各出现 12 个应阻止标记，隔离各 0，预设身份/关系未丢；仅验证测试管线。 |
| 数据迁移 | 合成旧 World 快照只读：1 条预约候选、2 个合法唤醒事实、0 条实际导入。没读用户历史、私聊、日记和 Horon 库。 |
| Windows 真机 | 本机确认仍为 0.5.0。只读核查 Node 24.19.0、.NET SDK 10.0.404 / Desktop 10.0.15、WebView2 158.0.4370.61、PowerShell 7.6.11。连接无法写隔离根，未运行候选、更新快捷方式或改个人数据。Windows WPF/托盘/休眠/回退是独立未通过门槛，不建议原地升级。 |

## 复现

- 设 WHALELIFE_ROOT、QX05_CHECKOUT、QX06_CHECKOUT、QX07_CHECKOUT 指向固定 checkout。运行 npm test；多个全量测试轮次请串行或各用独立工作目录。
- python3 native-runtime/test-native.py --upstream <host> --chromium <binary>。加 --specialties-only 只复跑新增 UI；不计完整浏览器回归。
- node verify-v08/Test-QX-DshBridge.mjs --project <absolute-project> --whalelife <absolute-host>。
- node language-v08/cli.mjs --check。只比较合成配对输入；真实人格需人工盲评。
- 见 [Windows 安装文件](install-v08/) 与 [DSH/Windows 具体缺口](verify-v08/WINDOWS-DSH-ACCEPTANCE.md)，隔离测试必须加 -NoShortcut。

交付压缩包只含报告、测试证据、合成 UI 截图及必要脚本说明。不包含旧工作区副本、用户数据、已签入的供应商账号或图像资产。
