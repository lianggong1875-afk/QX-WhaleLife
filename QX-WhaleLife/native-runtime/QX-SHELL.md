# 千星工作台：桌面外壳

- 「常用」先放对话、千星生活、记忆管理、QQ；资料与插件入口和设置管理另列。窄窗口使用同一套导航，能用键盘开关、看见焦点，Esc 返回原控件。上下文、帐号和插件能力没有被合并。
- 生活与作品、QQ、星图仍由原页面提供。「资料与插件 → 能力与插件」直接打开原有的「千星生活 → 能力」。插件菜单保留置顶、打开、深链接和浏览器返回；所用的是实际宿主的导航节点，不是复制一套控制台。
- 外壳只注入受管理的固定版本 WhaleLife 原生控制台，不修改上游磁盘文件，不读取会话或发请求。迁移试验与自定义插件宿主仍用原有入口。回退时撤销外壳提交，数据目录无需变更。

参考了 [Microsoft Fluent 2 的导航](https://fluent2.microsoft.design/components/web/react/core/nav/usage/) 和 [布局](https://fluent2.microsoft.design/layout)，按常用任务组织分组并随窗口缩放；[Windows 的 NavigationView](https://learn.microsoft.com/windows/apps/design/controls/navigationview) 提供窄窗导航方式的设计参考。[Windows 列表与详情](https://learn.microsoft.com/windows/apps/design/controls/list-details) 用于检查 QQ 会话与消息入口的层次。未引入 Fluent 的库、图片或网络字体。

实测命令（Node 24、Windows Edge、固定 WhaleLife）：

    $env:QX_EDGE = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
    node acceptance/studio-edge.mjs <WhaleLife绝对目录> <可选截图绝对目录>

测试使用新建的临时数据与本机回环服务，验收导航、键盘、320/640/1280 布局、原生插件置顶及上游原文件哈希。不连接账号、真实供应商或付费模型。Edge 与实际宿主通过不等于 WebView2 升级、线上 QQ 或正式环境部署已验收。
