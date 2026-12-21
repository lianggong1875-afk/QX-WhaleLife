# 长聊语言惯性研究脚本

方案与合成材料见 [PROTOCOL.md](PROTOCOL.md)、[stimulus.json](stimulus.json)。这些是研究侧工具，产品运行时不会导入，也不改人格、记忆或默认行为。真实调用需要操作者明确提供本机回环 WB 网关；运行器只读取其鉴权值到内存，转发目标固定 `127.0.0.1:8788/v1`，不写密钥、不发外部 QQ。

```sh
# 新工作树装已有的 ws 等依赖（不提交 node_modules）；证据目录必须是仓库外新目录。
node tools/language-inertia/tests.mjs
node --test tools/language-inertia/metrics.test.mjs

# 先 4 轮 pilot，链路成立后续跑同一隔离数据根；--gateway-config 是私有本机配置，不复制进仓库。
node tools/language-inertia/runner.mjs --channel desktop --stage EVIDENCE --upstream PINNED_HOST --gateway-config PRIVATE_CONFIG --from 1 --to 4 --max-calls 80
node tools/language-inertia/runner.mjs --channel desktop --stage EVIDENCE --upstream PINNED_HOST --gateway-config PRIVATE_CONFIG --from 5 --to 48 --max-calls 80
# QQ 用新 EVIDENCE；OneBot 与模型转发都只走回环。
node tools/language-inertia/runner.mjs --channel qq --stage EVIDENCE --upstream PINNED_HOST --gateway-config PRIVATE_CONFIG --from 1 --to 4 --max-calls 80

node tools/language-inertia/analyze.mjs --stage EVIDENCE --out EVIDENCE/report.json
# 只对基线中预先选定的节点，每候选一次；本底另用新 --mode minimal。
node tools/language-inertia/compare.mjs --stage EVIDENCE --gateway-config PRIVATE_CONFIG --turns 8,12,18 --max-calls 36
node tools/language-inertia/compare.mjs --mode minimal --stage EVIDENCE --gateway-config PRIVATE_CONFIG --turns 8,18,28,42 --max-calls 4
node tools/language-inertia/blind.mjs generate --stage EVIDENCE
# 评分者导出后，仅本地映射揭盲；没有真人评分就不填假值。
node tools/language-inertia/blind.mjs reveal --stage EVIDENCE --grades PRIVATE_GRADES
```

`EVIDENCE/progress.jsonl` 保存每轮真实可见回复、请求计数/用量/首字时间；`raw/` 保存实际入站的合成请求；`paired/` 和 `blind-key.json` 留本地。仓库只提交脱敏汇总、脚本、冻结集和结论。浏览器打开 `EVIDENCE/blind.html` 是离线静态页；评分不自动上传。未完成独立长聊/真人盲评时报告明确写未验。
