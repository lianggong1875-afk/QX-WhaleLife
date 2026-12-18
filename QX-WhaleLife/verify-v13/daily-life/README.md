# 千星日用验收

只在独立检出和临时资料目录运行；不要传入日用程序、数据根、真人 QQ 或任何供应商密钥。
测试工具只允许写入新证据目录和自身创建的临时资料。合成模型会按需返回固定工具调用和正文，
因此模型选择的正确性、自然度、长期相处质量和云端速度均不在通过范围。

## 复跑

环境：Node.js 24+、Git；候选的配对宿主按产品仓的方式重建并安装锁定依赖。
下面路径为示意，按实际位置替换。两个源码树不要有未提交的跟踪文件改动。

```sh
git clone https://github.com/lianggong1875-afk/QX-WhaleLife.git /tmp/qx-candidate
git -C /tmp/qx-candidate checkout --detach 34c5d60768e63e1d24e7c87ab9f2f99e35e86cd6
node /tmp/qx-candidate/host/prepare.mjs /tmp/qx-host
npm --prefix /tmp/qx-host ci --ignore-scripts
node run.mjs /tmp/qx-candidate/QX-WhaleLife /tmp/qx-host /tmp/qx-proof 34c5d60768e63e1d24e7c87ab9f2f99e35e86cd6
```

一次只开一个宿主测试。回环捕获含完整合成请求的本地副本，不需要提交至 Git。
录入一次产品 SHA、宿主 SHA 和树、运行环境、合成夹具/随机种子、实际观测、是否有偏差。
不要把脚本成功写出报告误当产品断言全绿。

## 证据层级

| 等级 | 能支持的结论 |
|---|---|
| S1 | 源码定位/假设，未执行正式入口 |
| S2 | 纯函数或独立存储回归 |
| S3 | 实际运行模块与合成依赖，或只验证局部真实导入/查询 |
| S4 | 真实宿主进程 + 实际入口、持久化和回环原始请求/事件 |
| S5 | 真实模型/正式环境。本轮禁止，不做、不推定 |

阅读报告时分开看：材料在档、可查询、工具已注册/被调用、工具收据正确、资料确实进入
出站请求、真实模型能否正确理解。只验证前五层中的已测试部分。

可单跑桌面专项、继承或七天链路。前三个位置参数的含义相同：

```sh
node desktop/desktop-regressions.mjs /tmp/qx-candidate/QX-WhaleLife /tmp/qx-host /tmp/qx-desktop-proof
node inheritance/inheritance.mjs /tmp/qx-candidate/QX-WhaleLife /tmp/qx-host /tmp/qx-inheritance-proof
node long/seven-day-host.mjs /tmp/qx-candidate/QX-WhaleLife /tmp/qx-host /tmp/qx-seven-day-proof
```

QQ 验收复用原 OneBot 夹具的 opt-in 入口。它只连接合成 OneBot，在与候选分离的测试检出执行：

```sh
node ../qq-semantic-wire.mjs /tmp/qx-host --daily-pair /tmp/qx-qq-proof /tmp/qx-candidate/QX-WhaleLife 34c5d60768e63e1d24e7c87ab9f2f99e35e86cd6
```

浏览器辅助：准备 Playwright 的 Python 模块、Pillow 和可用的独立 Chromium，
以产品目录运行 `python3 verify-v13/native-assets-ui.py --upstream <配对宿主> --chromium <Chromium 路径>`。
测试分支只更新旧库存定位器、等待批次列表和附加失败取证，不改产品页面或原本的库存内容断言。
这不是 Windows 安装版或 WPF 桌面外壳测试。

`run.mjs` 为串行入口，支持用 `--existing` 仅跑三个既有宿主对照。
完整模式为每个场景保留独立 stdout/stderr 和结构化回执，继续跑完其他分项，再汇总退出码。
即使取证脚本正常退出，回执包含产品偏差时也不会把该分项标绿。
