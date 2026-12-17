# 0.5 架构变更与取舍

宿主以 Git 提交 1e68207c3e7322013bb1d575ffbcf9e8471091aa 为准，下列路径相对该上游。可用 `git show <SHA>:<path>` 复核。没有复制上游 UI，不分发上游源码或依赖。

| 能力 | 决策 | 固定上游及 QX 实现 |
|---|---|---|
| 页面、主题、聊天、设置 | A 原样复用 | `core/web.ts` 直接提供 `core/ui/index.html` 及资源；`core/ui/app.js`、`views.js`。WPF 只打开本次 native host，旧验收台不再是默认入口。 |
| WebSocket、流式、会话、历史与图像 | A | `core/web.ts` 的 /ws/chat、会话 API、图片保存，`core/session.ts`、`core/ui/api.js`。原生发送、流式响应、历史和重启由浏览器测；没有声称本次实测文件/图片、停止或重生成。 |
| 认证 | A + C 约束 | `core/console-access.ts` 与原生登录 Cookie。启动器只允许数字环回，并阻止控制台在线开启 LAN。初次试验安装沿用上游本机空密码，仅靠环回和同源，并非多用户隔离。同机其他有权限程序不得视作不可信环境中的安全隔离。QX 禁止原生访问设置的写入（包括密码修改）；如需增加密码，停自己实例后由管理员在隔离原生配置显式设置 web.password，同时保持原有环回和 LAN 关闭，再重启。不将配置或密码写入报告。 |
| 模型、供应商、身份 | A | `core/model-config.ts`、`core/ui/models.js`、`core/persona-config.ts`、`core/ui/personas.js`。首次初始化创建轻量千星，随后不重写原生 config/persona。线程/模型不绑定另一份 QX 设置。 |
| 普通记忆、日记、上下文压缩 | A | `core/memory-engine.ts`、`memory-diary.ts`、`session-context.ts`、`core/ui/memory.js`。原生实例使用自己的存储，不读旧 Horon；默认会话历史范围为 session。 |
| 千星审核记忆 | B | `core/plugin-api.ts` 的 registerContextProvider，`core/session-context-provider.ts`，`native-life/` + `memory-v05/`。SQLite 版本审核、作用域、去重、排序、按条裁剪；Web 注入限已解析的千星会话。原生事实逐条去重但不能证明覆盖宿主全部召回。 |
| 已有计划、状态 | B | `core/plugin-web.ts` 和 `core/ui/extensions.js` 的原生导航入口。移用同一套 `createWorld`（旧入口是 re-export），另开原生私域数据库，不搬旧数据。 |
| QQ 与工程 | C | 保留 `gateway.mjs`、OneBot 和 SQLite 工程队列作为独立试验服务。QQ 默认不启用；私聊、群聊和工程不进桌面生活主机。按需创建 worker、上限 16、并发控制、空闲退场、持久状态。0.5 不提供真 DSH 桥接。 |
| 插件与宿主管理 | A + C | `core/runtime.ts`、`core/plugin-state.ts`、`core/ui/official-plugins.js`。原生插件管理照常；宿主升级固定由 QX 部署脚本把关，不允许绕过固定版本在线升级宿主。 |
| 模型请求检查 | C | `native-runtime/request-audit.mjs` 在宿主 ChatOptions 到模型供应商编码前记录结构与大小，默认不写正文、模型名、消息 ID、URL 或密钥。能够识别有标记的插件资料、摘要、历史、当前输入和工具；没有明确边界的混合人格/系统提示不伪造细分。该统计不同于 API 实收 token 和供应商最终 wire body。 |
| 自研主控制台、重复启动时写配置 | E，从日常路径移除 | 验收台仍能验证旧队列、OneBot 与私域边界；没有从 Git 删除旧接口或自动清理用户原数据。以前诊断 worker 自己的机读配置不等于原生主机配置。 |
| 原生停止/重新生成、剩余预算钩子 | D 待单独评估 | 固定上游没有对应用于网页的完整入口，不在此次仓库中自制第二套聊天协议或修改上游。 |

## 数据权威、预算与回退

- 原生 WhaleLife 是模型、人格、普通关系/经历和聊天记录的权威；QX 审核库只管理用户手工审核的额外引用，不用来替换原库。程序没有启动即导入或复制旧身份历史的路径。阶段一只接当前桌面会话。scoped store 支持 identity/private/relationship/group/engineering/task 与明确绑定接口，但没有连接 QQ 绑定、工程写入或将所有类型暴露给本机前端。
- 已批准事实由同作用域查询、评分、去重和逐条裁剪，按宿主包裹后的长度估算。上游 provider 上限 1024 code points、2048 UTF-16，聚合估算 1024 tokens；QX 无真实 headroom 时使用更小额度。宿主最终仍可能移除整块插件信息，选择统计不冒充真实发送；重新审批不影响已生成历史，正在执行的旧请求不会被追溯重写。
- 正式迁移未授权。先保留旧数据只读、经核验独立导入与试用、核对记录/哈希，最后才单写者切换。原版 0.4 网关与 DSH 无须清库。当前代码回退不能自动转换任意历史数据库。回退路径是恢复本次触及的启动入口与源版本，保留各自的数据根。
- 从本仓分发源变更时保留固定上游许可证与归属。未复制其 UI 或重新打包其依赖；如果未来改动或分发上游，先核对 `LICENSE` 与 `LICENSE-ADDITIONAL`。
