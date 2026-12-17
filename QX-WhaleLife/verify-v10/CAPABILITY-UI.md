# 能力管理界面验收
`CHROMIUM=/path/to/chromium python verify-v10/test-capability-ui.py`（Python Playwright、Node 24+）。
默认使用随包提供的 registry-v10 目录；若模块独立开发，设 QX_REGISTRY 为其路径。测试
使用真实 native-life 页面与真实能力注册表 SQLite 内存库。宿主上下文和世界时间是合成夹具，
不覆盖 WhaleLife 原生窗口、Windows WebView2 或真实用户数据。缺少注册表时，脚本退回纯
HTTP 夹具，打印的 backend 字段明确区分两种结果。
截图默认放在 /tmp/qx-ui-proof（可用 QX_UI_PROOF 指定）。标题“合成便签插件”标记测试数据；
产物不含登录态、私有数据或互联网请求。
