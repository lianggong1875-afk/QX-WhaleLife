# NovelAI 出图：桌面预览 → 本机确认 → 作品库

千星桌面预览一张固定草案，不接触令牌，也不能替你扣费。Windows 独立操作者用同一份已审核草案提交；成功后得到图片和作品说明，可导入现有相册。支持 V5 Full / Curated（JSON + SSE）以及 V4.5 Full / Curated（JSON + ZIP），只支持文生图单张。

## 从桌面私聊准备草案

在当前千星私聊输入 `NovelAI 画图：paper lantern, moonlight, watercolor`。这会在当前窗口返回可复制的固定 JSON，不请求聊天模型，不出图或扣费。默认 V5 Full 竖图，也可在命令中指定「横图」或「方图」。可用本机法典中名字明确的 `@角色名`；未匹配时请核对提示词，不会擅用旧库参考图。需要其它模型或负面词时，在工作台填写。Windows 千星桌面可点「核对并打开本机出图器」；只会把这份固定草案经本机临时通道交给同一个独立操作者，并沿用千星安装配置中的 Node，不会自动提交或扣费。浏览器可复制原草案，照下述方式运行。不要把令牌粘贴到聊天。

生成并入库后，把完整作品回执接在 `NovelAI 看图：` 后发回同一个千星私聊。点击回复里的「查看这张作品」，直接打开相册中的原图。链接只能在生成该链接的本机私聊使用；停用绘图时不能打开。绘图提示和作品链接只显示当前这次，不会进入聊天历史。切换普通话题、重启或链接到期后重新发送回执即可，无需重新出图。回执按摘要和来源引用同时核验，不会用相似图片替代已撤回的原图。这不是聊天自动提交、内嵌图片消息或自动导入，不会把图、文件路径、密钥或回执交给聊天模型。

## Windows 用户路径

1. 在千星本机私聊进入「千星生活 → 资料与作品 → NovelAI 出图工作台」。填写正面、负面、模型、画幅，点「预览一张图的请求」，核对种子和出站文本。复制固定草案。它不含账号、余额或令牌；同一草案重预览仍用同一个请求编号。「换个种子」会生成新草案。
2. 在这个仓库的 `QX-WhaleLife` 目录，用 PowerShell 7.4+ 运行：

   ```powershell
   pwsh -NoProfile -File .\services-v08\Invoke-NovelArt.ps1 -ArtDirectory 'C:\path\to\artworks'
   ```

   使用已有的本机私有目录，不要指向 Git、共享目录或真实千星数据目录。粘贴草案，核对待发送内容；在 NovelAI 自己核对当前额度及消耗，设定本机预留。只有输入「出图一张」才提交。默认在独立窗口手动输入 NovelAI **Persistent API Token**；可显式加 `-UseSavedToken` 使用下面的本机加密凭据。令牌不回显，不进 Git、聊天、环境变量、账本或浏览器。没有令牌不发送。当前保留单图确认，不自动调用、改模型、重试或退款。通信中断后服务可能仍扣费，保留原草案和账本查回执；不要用新编号盲重试。
3. 成功后程序显示这张图的 `qx-art-…` 目录。打开「生活资产 → 资料管理 → 选择资料目录」，选该子目录而不是含账本的父目录，同时核对 PNG 与 `.png.qx-art.json`、确认导入。确认后点「打开已入库的图片」查看这张原图，或复制本次作品回执后回原对话使用。保留已有导入和撤回行为。没有作品回执时不伪造图片。

需要直接导入时，也可加 `-ImportTo 'C:\path\to\qx-data\native-life'`（示例）。先正常关闭千星，路径要指向已初始化的目标数据根。程序会用原有资产导入器预览图片和说明，输入「导入此图」才写入同一个作品库。核验成功后，复制输出的 `art=…` 到「生活资产 → 首页 → 打开作品回执」，只查看本次这张图。取消未入库，不会给相册回执；撤回或引用不匹配时不显示别的图。原图依旧可用。未提供路径或千星还在运行时，用上面的桌面导入。

测试或只确认草案可传 `-PreviewOnly`；承载固定草案的 UTF-8 文件可用 `-DraftFile`，不要把令牌写入草案。历史 NovelAI 图片可用相同的目录预览功能选择**实际的图片目录**；不要导入旧 `novelai/config.json`、账号资料或聊天。旧 DSH 标签模板、素材库、生成账本不自动迁移；当前不会把图作为聊天附件、自动发回对话或接管旧频道；必须由用户明确将作品回执交回私聊。桌面不会把提示词交给其他模型，独立操作者只把本张图的提示词与参数送到已预览的 NovelAI 官方接口。

## 可选：复用已授权的本机 NovelAI 凭据

```powershell
pwsh -NoProfile -File .\services-v08\Import-NovelAIToken.ps1 -Source 'C:\path\to\dsh-data\novelai\config.json'
pwsh -NoProfile -File .\services-v08\Invoke-NovelArt.ps1 -ArtDirectory 'C:\path\to\artworks' -UseSavedToken
```

第一行只读取 `-Source` 指向的已授权旧 DSH 配置中 `data/novelai/config.json` 的 `token` 字段，并核对 `baseUrl` 是 `https://image.novelai.net`。来源必须由操作者显式给出，脚本不内置任何机器路径；不要把示例当作真实位置，也不要把令牌写进命令行。不迁入其他设置、图片、额度或账本，不更改旧配置，也不访问 NovelAI。默认不覆盖已有凭据，更换须明确加 `-Replace`。只需要预览时可用 `-WhatIf`，不会读取旧令牌或写凭据。

从 Windows 桌面打开时，独立出图器在你确认付费后，才使用已有的本机凭据。如果还没保存凭据，窗口会明确提示使用 `Import-NovelAIToken.ps1`；不会请求模型或发送图像。仍可按下面的独立命令行途径手动输入。桌面或聊天不会碰到令牌。

凭据只以 Windows DPAPI CurrentUser 密文保存在当前用户的本机 AppData 下 `QianXing.NovelAI-Operator\credential.dpapi`，独立于千星宿主、工作区和 Git。解密仅在独立的图像操作者中发生，且在审核内容、设定本机额度、输入「出图一张」之后；Node 操作者经私有 stdin 收到该次所需凭据。桌面、插件、群聊和模型没有读凭据入口。DPAPI 不隔绝已经能以同一 Windows 用户身份运行的恶意程序，也不是可跨机器迁移的密钥备份。命令行不传 `-UseSavedToken` 时走原来的手动输入。要停用桌面保存凭据，可移除该密文文件；旧 DSH 凭据不受影响。

如果本机需要经已配置的本机代理才能访问 NovelAI，在上述出图命令上另加 `-UseLocalHttpsProxy`。只使用当前 `HTTPS_PROXY` 中的字面本机 HTTP 地址，例如 `http://127.0.0.1:7890`；不接受账号、远程主机或附加路径。未指定开关时直接连接，不继承代理。只在实际提交的 Node 进程启用，不改变系统设置、TLS 验证、目的地址或逐张确认。需要 Node 支持 `--use-env-proxy`（本机 Node 24.19 已验证）；不支持或代理失败时不会自动改用其他连接。

## 协议与权限边界

- [官方模型说明](https://docs.novelai.net/en/image/models/) 与 [官方图像 API](https://image.novelai.net/docs/doc.json) 是公开依据。对照本机旧 `dsh-novelai` 0.1.0 的 `lib/nai.js`、`lib/msgpack.js` 和 `lib/index.js`；旧 DSH 使用另一种 V5 流媒体封装并有 `novelai_image` 工具。这里接官方 SSE，不移植旧客户端、第三方代理、工具自动出图或其参数和重试逻辑。早期候选 712a7e4c 与 b48bfba9 已分别用固定 Windows 操作者进行一次官方 V5 Full SSE 单图生成，隔离相册原图与导出逐字节一致。第二次另验独立角色和本机加密凭据。未核对真实账单，不能当作本候选、参考图或日用环境的线上验收。ChatGPT 绘图没有接入。本地费用预留不等于供应商报价，也不能强制其扣费上限。
- 固定 WhaleLife 宿主会继承环境给子插件，故本项目不把令牌放入 WhaleLife 的配置、桌面、路由、模型工具或插件子进程。此流程不是日程或群聊自动化。官方要求逐张由人发起。
- 只接收单张有界 PNG；V5 丢弃中间帧，解析最终事件并验证 PNG 尺寸、传输和边界。相册导出去掉不需要的 PNG 附加块，不保证去除图片像素中的文字或水印。常规夹具标为非真图；Windows 回环出图与直接入库只在自动清理的合成测试库验证。

## 复测与低层调用

`node --test services-v08/novel-art.test.mjs assets/tests/gallery.test.mjs` 覆盖 V4.5 兼容、V5 真实本机回环流传输、失败不重发、回执与相册撤回；不会调用作画服务。Windows 还可设置 `$env:QX_TEST_NOVEL_WINDOWS='1'`，用同一测试跑真实 PowerShell 入口；使用真实 Windows DPAPI、合成令牌和回执；检查拒绝意外地址、非明示覆盖、解密失败及取消不发送，并验证一次确认后经实际操作者保存与导入，所有请求只到本机。

`node verify-v13/novel-operator-desktop.mjs <固定上游目录> <已编译 Windows 桌面 exe>` 运行实际 WPF/WebView2 测试窗口，通过 Windows 无障碍操作点击出图链接，用一份独立预览复核同一草案哈希；不读取凭据或提交出图。

`verify-v10/test-native-private.mjs` 设置 `QX_EDGE` 后，用独立 Edge 真的打开桌面内页，检查预览、草案与拒绝桌面直付。用同一固定上游运行 `node verify-v13/art-readback-edge.mjs <上游绝对路径>`，可验证在线确认后打开本件、粘贴作品回执、错配与撤回；只用合成 PNG，不访问真实相册或供应商。

外层 Windows 操作者复用 `novel-operator.mjs`。其 JSON 标准输入入口为 `preview`、`status`、`image`、`export` 和 `submit`，账本固定为 `qx-novel-operator-v08.sqlite`。已有旧 V4.5 回执保留。`submit` 要求固定哈希、请求编号、本机限额与操作者输入的逐次确认；等候回执时不要换编号重发。`export` 只导出已存在的同私聊回执，并核对图片哈希，不需凭据。

## 本机法典与素材

在「千星生活 → 资料与作品 → NovelAI 出图工作台 → 本机法典和素材库」选择旧 NovelAI 资料目录（必须包含 library.json 与 codex）。先核对分类、角色和画风数量，再使用这份资料。原路径只读，千星内按清单存一次；备用索引和设定保留原文件但不会写进人格，只有有效分类、画师词典、单标签和素材供手动查阅。旧图沿用现有相册，不再重复导入。输入 @角色名 可把同名档案填进独立角色提示，不会拼到主提示。长词串可完整打开和复制；超过草案限值时请自行选择相关部分。历史引用图不会自动外发。

需要独立诊断时用 node services-v08/novel-library.mjs <旧 NovelAI 资料目录> <千星数据目录> --preview；核对后同一入口可用 --apply。不要把千星数据目录当源码，也不要提交资料、原图或密钥。

已有受支持的本机 HTTPS 代理时，从 Windows 桌面打开的操作者可在确认时输入「代理出图一张」；命令行仍可用 `-UseLocalHttpsProxy`。不要全局改环境变量、关闭证书验证，或在结果未确认时换途径重发。

在 88c2070 上，实际 Windows 宿主与 Edge 从旧 DSH 资料目录预览、确认并导入 18 文件：6 种画风、20 个角色、2 份模板、19,464 条主法典、31,321 条补充、33,884 个标签。真实旧角色可填进独立角色提示；本轮不调用供应商、不写日用。旧出图目录 179 个 PNG 按 SHA-256 与日用相册活动条目对账，179/179 已存在，不应重复导入。旧插件的 V5 图片参照是独立的生成能力；当前千星文生图不能把相册图片作为参考发送。

### 单张 V5 角色参考

在 Windows 千星的 NovelAI 工作台预览 V5 草案后，点「选一张参考图并打开出图器」。系统文件对话框只允许一次选一张本机 PNG；普通浏览器不会显示这个桌面入口。文件和路径不经网页或宿主 API，出图器仍要求你单独核对并确认。无现成标准画幅时，请先另外保存一张标准尺寸副本（1024×1536、1536×1024 或 1472×1472，至多 8 MiB）。

普通浏览器仍可复制 V5 固定草案，再使用本机出图器：

    pwsh -NoProfile -File .\services-v08\Invoke-NovelArt.ps1 -DraftFile C:\path\to\draft.json -ArtDirectory C:\path\to\artworks -ReferenceFile C:\path\to\reference.png

可加 `-PreviewOnly` 核对文件名、去元数据后实际发送内容的 SHA-256 和单张参考额外 5 ImageAnlas，不访问供应商。确认后如果内容变更，不发送；不会自动选旧图库、发第二次或处理 V4.5 参考。该费用只是[官方参考附加费](https://docs.novelai.net/en/image/precisereference/)，不是整张总价或实际扣款。此入口使用单张角色参考和固定外部 API 强度；旧插件多图、衣服与其他类型还未接入。
