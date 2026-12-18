# Windows 本地脱敏来源盘点

这不是抓取或迁移器。调用者只把允许盘点的导出文件置于独立的临时目录，把来源类型及其绝对路径列入另一个本机 JSON。**不自动遍历 DSH、WhaleLife、Horon、浏览器、日志或配置目录。** 源列表不要提交 Git。命令不联网、不写文件、不复制内容、不生成备份。若需保存报告，操作者可手动重定向到独立目录，先确认摘要中的日期也允许分享。

~~~powershell
pwsh -NoProfile -NonInteractive -File .\migration-v10\windows\Invoke-QX-Inventory.ps1 -Spec 'C:\path\to\operator.json'
~~~

Node.js 24 也可直接运行 `inventory.mjs --spec <绝对路径>`。退出码 0 代表生成了一份报告，**不代表没有尝试受阻**；查看每个来源的 state、blockers 与 missingSources。退出码 2 代表总清单格式、路径或启动错误。报告以序号标记来源，不回显自己配置的目录、文件名、记录 ID、正文、未知字段名或原始时间。

## 本机源列表

参考 `sources.example.json`。root 应为现用工程之外、公开上游之外的隔离导出目录，不可用盘符根。paths 需要位于 root 之下，而不是 root 本身。缺失来源可省略，报告会列出；Horon 则显式填 type 为 horon，可省略 path，始终报告要求正式授权接口，不探测路径。

| 来源类型 | 本次读取范围 | 未核验时 |
|---|---|---|
| dsh-world、diary、recognition、note、chat-archive、hard-fact | 操作者已选的 UTF-8 JSONL，或显式声明记录容器的 JSON；仅从合成标准结构提取行数、已知字段及时间覆盖 | 非 JSON/JSONL 仅汇报文件数量与格式；不从私有数据库或 markdown 推断记录。字段结构不符继续列明阻塞，不声称已发现/可导入语义。 |
| custom-index | 仅盘点文件类型和数量；不读原向量、缓存或其文本 | 作为可重建缓存，不能当成身份或经历证据。 |
| horon | 完全未检查磁盘、SQLite 或内容 | 只经用户另行批准的正式工具接口。 |

JSONL 每个非空行应为 JSON 对象，不选 shape。JSON 支持三种显式 shape：record（单条对象）、records-array（对象数组）、records-envelope（带 records 数组；外层仅识别 schema_version、exported_at、source_type 以及 records）。空对象、数组成员障碍、解析错误、未认可字段均计数。唯一字段名计数在每个文件局部聚合，隐私原因不打印原名字；组合报告以此计数提示本地编写专用映射。时间仅接受格式明确、带时区的 observed_at，展示 UTC 日期范围；未提供为未知，不从文件名或 mtime 补时间。记录数量不是验收通过，也不推断身份、隐私范围或来源可信度。

普通路径包含链接或实际路径不同就拒绝；相同路径、物理 inode 或硬链接不会重复计数。来源别名若标成不同类型会显式提示。输入限制为 2,500 目录项、100 个来源、6 层目录、每文件 1 MiB、总解析 32 MiB，超过均列明拒绝原因。目录应由操作者控制，执行时不要让其他程序同步改名或替换其中对象。

## 实测界限

Linux + Node 24 实跑合成 JSONL、JSON 和命令行，覆盖 UTF-8/CRLF、路径中文空格、目录别名、物理硬链接、符号链接拒绝、Horon 不探测、不透明 SQLite/索引、格式阻塞、时间范围和报告不含正文。验证 PowerShell 入口可使用 Linux PowerShell 模拟；Windows NTFS/权限或真实盘点没有在本轮触碰。
