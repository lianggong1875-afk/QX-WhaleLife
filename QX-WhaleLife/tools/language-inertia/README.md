# 长聊语言惯性研究脚本

研究问题、冻结材料和边界见 [PROTOCOL.md](PROTOCOL.md)、[低窗口测量补充](PROTOCOL-ADDENDUM.md) 与 [探索性报告](REPORT.md)。这些是独立研究侧工具：产品运行时不会导入，不改人格、记忆、工具或默认行为。

所有人物、共同经历和对话均为合成材料。真实调用只允许使用操作者明确提供的本机回环 WB 网关；转发器仅在内存读取鉴权值，目标固定为 `127.0.0.1:8788/v1`。QQ 实验只接回环 OneBot，不连接真实 QQ、不写正式数据。原始合成请求、回复、映射和评语留在仓库外的私有证据目录，不提交。

```sh
# 离线检查；不调用模型、网关或 QQ。
node --test tools/language-inertia/metrics.test.mjs tools/language-inertia/blind-core.test.mjs tools/language-inertia/v11-structure.test.mjs
node tools/language-inertia/tests.mjs

# 隔离证据目录在仓库外。先 4 轮 pilot，确认真实回复/用量后续跑同一数据根 5..48。
# --upstream 必须是配对宿主准备目录，不能用日常正在运行的状态目录代替。
node tools/language-inertia/runner.mjs --channel desktop --stage EVIDENCE --upstream PINNED_HOST --gateway-config PRIVATE_CONFIG --from 1 --to 4 --max-calls 80
node tools/language-inertia/runner.mjs --channel desktop --stage EVIDENCE --upstream PINNED_HOST --gateway-config PRIVATE_CONFIG --from 5 --to 48 --max-calls 80
# 显式低窗口仅用于透明标注的补充压力阶段；默认桌面用配对宿主自身窗口。
node tools/language-inertia/runner.mjs --channel desktop --window 16384 --stage STRESS_EVIDENCE --upstream PINNED_HOST --gateway-config PRIVATE_CONFIG --from 1 --to 48 --max-calls 100
# QQ 使用新证据目录；只接回环 OneBot。
node tools/language-inertia/runner.mjs --channel qq --stage QQ_EVIDENCE --upstream PINNED_HOST --gateway-config PRIVATE_CONFIG --from 1 --to 48 --max-calls 80

# 汇总真实请求/回复与刻意宽松的线索计数，不把线索当人格评分。
node tools/language-inertia/analyze.mjs --stage EVIDENCE --out EVIDENCE/report.json

# 只对预选节点做一次单轮反事实比较；真实调用会写外部 EVIDENCE 目录。
node tools/language-inertia/compare.mjs --stage EVIDENCE --gateway-config PRIVATE_CONFIG --turns 2,18,30,35,43,48 --max-calls 15
node tools/language-inertia/compare.mjs --mode minimal --stage EVIDENCE --gateway-config PRIVATE_CONFIG --turns 2,18,24,43 --max-calls 4
```

## 独立评审包

页面执行固定版本的 [盲评标准](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/f5da6c53d08023ba6a8063ad1d685128266a40fc/QX-WhaleLife/docs/LANGUAGE-BLIND-RUBRIC.md)，不在本分支复制一份标准。**构建者已经看到候选输出和映射，所以这里自带页面只做到“评审者匿名”，不是双盲，也不能由构建者自己充当独立评审者。**

```sh
# 从实际汇总后的 A/候选回复生成两个独立随机的页面：原页与左右互换复评页。
node tools/language-inertia/blind.mjs generate --stage EVIDENCE --name desktop-review --phase DESKTOP_PRIMARY --out REVIEW_PACK --key-out PRIVATE_SEALED
# 评审者在浏览器中先选偏好，才出现可选的左右干扰等级、片段和单列事实问题。
# 原页与复评页分别导出 JSON；只把导出评语交给保管者，映射留在 PRIVATE_SEALED。
node tools/language-inertia/blind.mjs summarize --key PRIVATE_SEALED/desktop-review-key.json --grades PRIVATE_GRADES_MAIN --flip PRIVATE_GRADES_FLIP --coverage PRIVATE_SEALED/desktop-review-coverage.json --out PRIVATE_SUMMARY
# 括号内事实标签单列，不塞进模板干扰等级；“跳过/未知”不按最好或最差处理。
node tools/language-inertia/blind.mjs reveal --key PRIVATE_SEALED/desktop-review-key.json --grades PRIVATE_GRADES_MAIN --out PRIVATE_REVEALED
```

`byCandidate` 同时保留尝试、可见回复、纯工具调用无可见文本、未干预数量；无可见文本不是“无鱼味”0 分。原页与复评页仅改变左右展示，不产生新样本。报告保留合并有效配对数、同侧模板明显干扰率差与左右翻转一致数；未评保持未评，绝不填入假人或假机评分。

## v1.1 离线结构补充

固定标准为 [盲评标准第 4–6 节](https://github.com/lianggong1875-afk/QX-WhaleLife/blob/8ce0ac455c39283262852ad0ec84554753014888/QX-WhaleLife/docs/LANGUAGE-BLIND-RUBRIC.md)。v1.1 是对既有三组材料的一次探索性离线复算与标注准备，不新增模型调用，不修改旧 [REPORT.md](REPORT.md)、旧报告 JSON、旧浏览器页面或旧映射。结果见 [REPORT-v1.1.md](REPORT-v1.1.md) 与 [v1.1-summary.json](v1.1-summary.json)。

```sh
# 原始证据和私有包均在仓库外；只把汇总 JSON 写回研究工具目录。
node tools/language-inertia/v11-supplement.mjs --evidence-root EVIDENCE_ROOT --private-out PRIVATE_V1_1 --public-out tools/language-inertia/v1.1-summary.json
```

脚本分别计量硬分行（仅统一换行符后数非空行）、段落块（空白行分隔）、QQ 投递前保存回答、确认收据泡数、分泡后重拼交付文本。只有恰好三非空行的回复进入私有匿名候选池；语义是否同句、是否受干扰完全留待评审，不因换行数自动命中。候选卡保留原文、三段及两处断点；匿名 ID 到来源的映射单独存放且不外传。当前没有新的人工或机器评分，也没有独立评审包结论。

盲评统计核心按固定标准分开 `bothUnknown`、`excludedBaselineUnknown`、`excludedCandidateUnknown`，只有双方干扰等级已知才进入配对有效分母。左右镜像只有在揭示为同一答案时才比较干扰等级及镜像一致性；tie/bad、未知或漏评不会伪装为一致。

## 三千回合真实运行

后续预注册研究在独立分支完成：同一真实 `deepseek-v4.1-flash`、`reasoning_effort: low`、不设 `max_tokens`，使用合成人物与独立剧本，旧样本不并入。设计、修订与边界见 [研究协议](study/PROTOCOL.md)、[汇总勘误](study/ERRATUM-01.md) 和 [终态报告](REPORT-3000.md)；机器可读汇总在 [report-3000.json](study/report-3000.json)。

真实落盘 28 个会话、3,000 个用户回合、3,137 次模型 HTTP 请求：正常可见 2,996，原始 pilot 失败 2，隔离 QQ 静默无可见 2。两项失败保留为失败，部分正文和故障提示不进入正常回复统计。H 按冻结的交付合格门与固定形态线索从 D/E/F 中选 F，只复制其初始合成人格；这不是语义优胜、独立人工双盲或产品因果结论，语义栏仍待独立评审。

```sh
# 运行器计划、恢复和选臂的离线回归；不调用模型。
node --test tools/language-inertia/study/study.test.mjs tools/language-inertia/study/analyze.test.mjs tools/language-inertia/study/selection.test.mjs tools/language-inertia/study/report.test.mjs tools/language-inertia/study/blind-pack.test.mjs
# 只从仓库外终态证据生成公开汇总。
node tools/language-inertia/study/report.mjs --root EVIDENCE_ROOT --report REPORT.md --json SUMMARY_JSON
# 另外新建仓库外私有目录，输出匿名卡片、来源映射和清单；绝不提交原文或映射。
node tools/language-inertia/study/blind-pack.mjs --root EVIDENCE_ROOT --out ABS_NEW_EXTERNAL_DIR
```

匿名包只包含正常可见回复，卡片字段仅有随机 ID、用户话术和回复；来源、臂、场景与轮次单独存映射，交给独立评审者时只给卡片。运行器与已保存证据保持冻结，修订仅记录在外部账本和公开报告；日用版、真实 QQ 与正式数据未参与本研究的写入。
