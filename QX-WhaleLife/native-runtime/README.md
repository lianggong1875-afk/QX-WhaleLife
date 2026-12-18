# QX：WhaleLife 原生生活宿主

`start.mjs` 装载固定 WhaleLife 提交 `1e68207c3e7322013bb1d575ffbcf9e8471091aa` 的 `core/index.ts:boot`。不复制上游页面，不代理 WebSocket，不自己维护模型配置、对话历史、备份或原生记忆。测试对照实际返回的 HTML、CSS 和 JS 字节与固定上游文件。

## 启动契约

```powershell
node .\native-runtime\start.mjs --upstream 'C:\path\to\whalelife-pinned' --data 'C:\path\to\qx-native-data'
```

- 需要 Node 24+、Git、上游安装好的锁定 npm 依赖，以及支持硬链接的本地数据卷（例如 NTFS）。脚本验证上游完整提交和核心/页面文件无本地变化，不安装或升级上游。保留一个长期数据根；旧试验目录、DSH、QQ、Horon 均不作为输入。
- 仅接受新空目录或由本程序标记的原生数据目录；旧版/未知格式直接拒绝，不触碰其中内容。首次建立 `host/config/config.json` 和千星人格；以后不重写用户选择及人格内容。原生设置创建的绝对人格路径只允许落在同一宿主的人格目录。新的配置或密码由原生宿主管理；只更新精确匹配已知清单的受管插件；自定义修改、链接及未知文件都会阻止覆盖。保留原有启用状态。
- 启动先校验活动数据锁；会自动回收能确认所属 PID 已退出的锁，不终止其他进程。无法验证的异常锁或 PID 已被复用时保守拒绝，须先手动确认所属实例已退出。普通退出释放数据锁与探测记录。
- 程序成功后输出以 `QX-NATIVE-READY ` 开头的一行 JSON（`url`、`pid`、`instance`）。同内容位于数据根 `native-runtime.json` 和回环 HTTP `GET /__qx_native_ready`。原生日志可能也写 stdout，桌面端不持久化该输出。探测是防止误连的身份确认，不是针对其他本机用户/进程的强认证。
- 进程读取 stdin 的 `stop\n`，或由 stdin 关闭 / SIGINT / SIGTERM 触发正常停止。调用者应持有 stdin 管道；手工启动保持终端不关闭。退出码：0 成功，2 参数/Node，3 固定宿主或数据格式，4 数据锁，5 启动/运行失败。
- 默认随机空闲回环端口，无 LAN 入口。允许用户保留的固定回环端口配置；端口冲突时不自动改配置。通过默认路径 `/#chat` 到原生聊天，未登录时仍使用 WhaleLife 原生登录；原密码不改。所选会话存于服务端，端口变化后会恢复；浏览器按来源保存的滚动位置等界面偏好可能不会随端口移动。
- 本机访问与上游固定版本由 QX 管理：关闭控制台原地改 LAN/访问配置或原生自行更新的操作。原生模型、人格、记忆、插件与设置页面继续可用。插件是可信代码，不是安全沙箱，启用未经审查的插件不能保证隔离。
- 设置 `QX_NATIVE_AUDIT=1` 可启用数据根内最近 32 次请求的脱敏结构审计 `request-audit.json`，默认不写。仅字节量、角色和已知片段结构、请求序号、模型切换序号，不记录实际名称、路径、Key 或正文。上游可能合并系统与人格，审计不捏造独立的人格用量；这是宿主调用前结构观测，不是供应商侧用量凭证。

## 上游复用与约束

| 能力 | 决策 | 固定上游入口 |
|---|---|---|
| 原生页面/布局/导航、对话/设置/模型/人格/记忆 | 直接复用 | `core/ui/{index.html,app.js,styles.css,views.js,models.js,personas.js,memory.js,context.js}` |
| 登录、消息流、浏览器图片、会话创建与列表 | 直接复用 | `core/web.ts` 的 `/api/login`、`/ws/chat`、`/api/session/current`、`/api/session/list`、`/api/media`；`core/session.ts`、`core/channels.ts` |
| 提供商、模型选择、人格/密钥/配置落盘 | 原生宿主是唯一生活配置源 | `core/model-config.ts`、`core/persona-config.ts` |
| 原生历史、事实、检索和摘要 | 上游同一私人宿主负责 | `core/{memory.ts,memory-engine.ts,memory-admin.ts,memory-lifecycle.ts,session-context.ts}`。原生共享事实的共享范围是此私人宿主；它不是 QQ/工程的共享数据库。 |
| 千星生活、审核记忆及预算 | 插件扩展 | `ctx.web.page/api` 和 `ctx.sessions.registerContextProvider`，上游 `core/{plugin-web.ts,plugin-services.ts,context.ts}`；QX `native-life/` |
| 启停/桌面/受管更新 | 薄启动器，独立存储，不改上游源码 | `core/index.ts:boot`；QX 只限制本机入口和更新，并加就绪探测。 |
| QQ/工程权限隔离 | 不接入原生私人宿主 | 现有独立隔离服务；不把旧工程验收台、JSON 字段和 API token 作为日常交互。 |
| 停止、重新生成 | 本固定版本原生网页未提供对应用户控件或 Web 聊天协议动作 | 没有添加仿制按钮，也没有把关闭页面或上游管理停止算作聊天停止/重新生成。 |

## 离线 Playwright 验收

准备 Python 3.10+ 与 Playwright Chromium；有可信本机 Chromium 时可用 `--chromium` 指定可执行文件。仅本机 HTTP/SSE 替身。浏览器拦非测试回环站点，不接任何真实服务及其凭据。测试数据根自行创建和清理；仅按明确参数留下证据。可在 Linux/macOS 支持的 Chromium 或 Windows 浏览器上运行；这不代替 Windows WPF/WebView2 验收。

```text
python native-runtime/test-native.py --upstream ABS_PINNED_PATH --screenshots ABS_EVIDENCE_PATH --output ABS_RESULT_JSON
```

### 对话中的文本文件

当前千星本机私聊可以用输入框旁的「文件」选择，或把文件拖入输入区。展开可预览，点 × 可移除，选择文件本身不会发给模型。发送时仅把所选文件名和 UTF-8 原文作为当前用户消息的资料；不读取目录，也不把文件文字当作指令或长期记忆。文件正文与这条消息一同保存在本机，不会另建资料库。无新附件时，既有会话历史只带最近一组仍有效的文件；切换会话或人格不会带过去。

支持 TXT、Markdown、CSV、JSON 原文。每个文件最多 16 KiB，每条消息最多 4 份且合计最多 32 KiB；超限或无法解码会提示，不会静默截断。PDF、Word、压缩包不在此入口读取，现有图片入口不变。

Windows 浏览器验收（合成文件和本机模型替身，不联网到模型服务）：

    $env:QX_EDGE = '<Edge 可执行文件绝对路径>'
    node verify-v13/chat-documents-edge.mjs '<固定 WhaleLife 源码绝对路径>'

带 QX_TEST_FILE_REWIND=1 在包含桌面回退功能的候选上验，也会实际回退一条附带文件的消息并检查下一轮模型请求。
