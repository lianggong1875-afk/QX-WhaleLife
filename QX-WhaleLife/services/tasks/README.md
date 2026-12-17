# 0.7 实际传输适配与能力边界

## B 站匿名只读

`createBiliReader({enabled:false})` 默认拒绝联网。启用之后，只有操作者明确提交的 BV/av 编号或关键词会传给固定的 `api.bilibili.com`；不要把私聊原文、身份、历史、会话内推断的兴趣或密钥自动传入。仅有 HTTPS GET，无重定向、Cookie、登录、抓视频、后台轮询、上传或社交行为。超时/限流/风控或形状不符均返回明确状态，不尝试破解限制、不冒充浏览器凭据、不自动换站。

- `metadata("BV…", {signal})` 使用 B 站自身的公开网页接口 [详情示例](https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD)。匿名云端实测本模块在该编号拿到合法详情；不检查该视频内容，也不表示所有编号均可匿名访问。
- `search("…", {signal})` 使用 B 站自身的 [兼容匿名搜索接口](https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=Bilibili&page=1)，只查询第 1 页，小于等于 8 条。不是开放平台有稳定 SLA 的搜索接口；当前云端直接调用未得到可用结果（超时），同地址一次 curl 仅有 HTTP 200，不代表业务码成功。测试夹具验证的是请求、解析与降级。
- 附带的 [dsh-bili-subagent v1.0.5](https://github.com/Yuuyuko-uu/dsh-bili-subagent/tree/v1.0.5) 是原项目来源说明，非本模块的依赖。其字幕及子代理管线没有移植。外部字符串作为 reference-only 数据，渲染用 textContent；决不能执行或升级为系统指令。结果只表明访问公开信息，`watched:false`。

## 可供 DSH 侧接入的本机收发协议

宿主以可信私聊作用域和部署者管理的长随机 token 构造 `openTaskExchange(path,{scope:{kind:"private",id},runnerToken})`，操作者明确提交 `submit(scope,{id,title,summary})`，查询 `status(scope,id)`。来源不是用户身份凭据：作用域、路径与 token 必须由宿主可信配置，不能来自模型参数。

可选 `startRunnerHttp(exchange,{port})` 明确启动本机监听；端口为 0 时自动分配。实际跨进程仅以下两条私有 POST 接口，要求 `application/json`、`Authorization: Bearer <token>`、严格环回 Host，且拒绝跨源浏览器请求：

- `POST /qx/v1/claim`：`{worker,claimId}`。结果 `value: null` 表示没有待领取；结果 `value:{isReplay:false,task:...}` 是本次首次领取。一旦看到 `isReplay:true`，不得再次执行，先从自己的执行账本核对；不确定就发 `uncertain`。
- `POST /qx/v1/complete`：`{worker,claimId,id,status,summary,archiveRef?}`。status 为 `succeeded|failed|uncertain`。摘要最大 1200 字符，拒绝常见凭据、控制字符与明显用户绝对路径；检查是附加防护，不能代替发送前手工脱敏。archiveRef 只是固定字符集的 opaque ID，不是阅读链接。任务描述和回执不会进生活对话。
- 请求 ID 重用须完全一致；领取和完成都由 SQLite 事务保护，并在私聊隔离；不主动重派未知任务。认证令牌在存储中不存在，单个实例只面向一个私聊授权域。没有 HTTP 提交/查表、shell、文件读取、任意端点、对外推送，也没有扫描旧工程会话的功能。

这是**可供 DSH 适配**的收发协议，不是 DSH 已装插件或用户机器部署。测试使用独立 Node 进程对本机服务真实发 JSON，生成人工夹具结果，重试完成只回旧回执。运行器负责持久化本地执行记录；若失联且没有完成凭证，记录可能长期保持 claimed，应人工核对后由原运行器上报 uncertain，不支持自动执行或自动回收。运行器身份由具体 token 授权，不是 DSH 官方身份签名。换 token/发放权限由运维负责，接口只返回必要派工摘要。不要为了获取回执开放外部监听。

## NovelAI

真实插件不移植，也不编猜私有端点。公开至少有 [yexi-by/dsh-novelai](https://github.com/yexi-by/dsh-novelai) 与 [xueyue33/dsh-novelai](https://github.com/xueyue33/dsh-novelai) 两个同名来源，不能仅凭名字或版本证明就是用户安装包。候确切来源、许可及预算同意。继续用 0.6 无费用 PNG 技术夹具，不会给出任何“已调用 NovelAI”的记录。

## 复跑

项目根：`node --test services-v07/services.test.mjs`。无外部连接，含独立子进程真 HTTP 的本机约定测试。少量匿名公开 GET 探测单独进行，不纳入离线套件。

### 从单独的 DSH 工作区手动收发

由操作者将可信端口和令牌放到当前终端的 `QX_RUNNER_URL` 和 `QX_RUNNER_TOKEN` 环境变量（不要把令牌写入脚本、模型提示或 shell 历史）。以下 JSON 通过 stdin，请求 ID 由运行者选定并记录。执行真实工作仍由用户在 DSH 直接操作，此命令没有任务执行能力：

```powershell
'{"worker":"operator","claimId":"opaque-unique-attempt"}' | node .\services-v07\runner-cli.mjs claim
'{"id":"任务返回的ASCII标识","worker":"operator","claimId":"opaque-unique-attempt","status":"succeeded","summary":"人工确认且脱敏的摘要"}' | node .\services-v07\runner-cli.mjs complete
```

不使用日志文件，完成响应只返回任务 ID、终态、来源。输入/配置问题退出 2，HTTP 拒绝退出 1；失败看 JSON 中的固定错误代码。若领取结果 `isReplay:true`，禁止重复执行，先查操作记录。示例中的任务 ID 为说明占位，应换成实际英文数字标识。测试夹具验证独立 CLI 的跨进程路径；这不是自动注册到原生 DSH 的插件。
