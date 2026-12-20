# 世界记忆星图

在千星桌面私聊打开侧栏「千星·记忆星图」。图形、层级、交互和动效来自 [DSH World 0.8.10 固定源码](https://github.com/chenkezhen480/dsh-world/tree/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/assets/memory-starmap)，原基础 HTML 作者 jiaxusummer；许可随代码保留。连线是布局邻点，不表示两段记录有关联。

- 本机图与千星私聊共用 QX 已生效记忆，展示日记页最近保存的生活日记、本机笔记及已确认导入的认识、日记和纪要。生活日记不挤占原有笔记名额；撤回后原链接失效，刷新星图即可移除节点。挂载的外部工作区仍只按需查询，不整库投影。选择旧世界时，只显示已确认继承且能定位到该世界的人设、日记、认识页、笔记及可读文字归档。未确认、撤回或其他世界的记录不可从这里读取。
- 旧 archive.sqlite 和 conversations/*.jsonl 经通用导入可能不保留世界专属家会话的证明；星图不会猜测，也不会直接读活跃旧库。遇到这类来源标为「部分来源未读到」。本页不捕获实时工具、不会调用模型；「返回千星对话」回原生入口，不将发送改接到旧世界的家。
- 背景默认是原版渲染的星云。「选择视频背景」播放浏览器中本次点选的 WebM/MP4，循环静音，不上传、不持久化；可以选择 [上游随附视频](https://github.com/chenkezhen480/dsh-world/blob/4be0c3715fd6839ea2d55c3e602f1c3a1ae512e2/assets/memory-starmap/starmap-background.webm)。视频不会从网站自动下载。

新增星图前端模块时，在[受管清单](../native-runtime/program-integrity.mjs)登记一次即可。星图目录直属的受管 HTML、CSS、JS 在原相对 URL 提供；服务端路由、许可证和未登记文件不对浏览器开放。

复测：设置环境变量 QX_EDGE 为 Windows 的 Edge 可执行文件，运行 node host-trials/test-native-private.mjs <QX-WhaleLife 绝对路径> <固定上游绝对路径>。验证同一批合成记忆在聊天请求和星图中都可读，也验证切层、原文和撤回。
