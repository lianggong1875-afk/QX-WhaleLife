# 千星生活：想做的事

独立可嵌入模块。支持兴趣、愿望、想做三种清单项，以及有效清单去重、每私聊暂停新增/改计划、撤下计划、归档、人工确认完成。计划经过日期不会自动改变状态。人工凭证只证明拥有者作了这个陈述，不用于证明客观发生的外部事实；计划时间和确认时间分开保存，且没有调度器、模型、QQ、消息发送、外部网络调用或记忆自动提升。已有资料不自动搬入。暂停时仍可手工整理清单或录入真实完成。

- `createHomeLedger({file,now})` 使用 Node 24 内置 SQLite，调用者提供应用私有的本机 DB 路径。按 `{kind:"private",ownerId,sessionId}` 隔离；写入事务检查旧版本。重复标题跨同一清单活跃类型幂等、同一条目最多一张凭据，归档/完成之后允许明确重建。当前 25 条有效项、历史 250 条上限；模块不主动删用户记录。
- `createHomeApi({ledger,resolveOwnerSession})` 返回原生风格 POST 路由。解析最多 8 KiB JSON；可信适配器必须验证 Chrome/WPF 宿主身份、授权的本机会话、会话内外边界和同源/CSRF。只允许可信回调提供身份，客户端 session 仅作陈旧视图检查。此模块不信任客户端 ownerId、代理请求头、可编辑 persona 名称或远端声称的身份。
- `mountHome(ctx,{file,resolveOwnerSession})` 为原生桥准备了 `/plugins/qx-life/home-v10/home.html` 同源导航和 `.../state`，必须由集成方验证宿主的 owner/session；不允许凭有网页访问权限自动判断多用户环境的 owner。建议只在固定本机 loopback + 独享本地登录 + 受信 QX 当前 private 会话挂载。见宿主 allowlist，复制目录下六个运行时文件（ledger/native-api/mount/home.html/home.js/home.css），DB 不在部署清单中。
- `node --test home-v10/home.test.mjs` 验证合成环境的真实 SQLite 和临时 loopback HTTP。另用 `CHROMIUM=/path/to/chromium python home-v10/browser-test.py`（Python Playwright）执行 Chromium 和真实本机 HTTP 模块页面：可用 QX_VIEWPORT_WIDTH 和 QX_COLOR_SCHEME 切换窄屏/暗色。测试了主题加载和页面宽度、文字节点转义、暂停/恢复、人工凭证和切换私聊后的清屏，未发外部请求。测试使用最小原生式 fixture，不是 WhaleLife 真实挂载；未运行 Windows/WebView2、生产环境或用户数据。
