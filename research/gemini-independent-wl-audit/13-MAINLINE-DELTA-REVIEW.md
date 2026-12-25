# 最新主干差异复核（13-MAINLINE-DELTA-REVIEW.md）

> **对照对象**：
> - **对象 A（旧日用基线）**：产品 `6bd4486d3040d9ef493d51e8cd7da5941a512716` + 配对宿主 `0338acc85de652f22a1083d64990bcd666d2e429`（树 SHA `3986ab61dcdeabceb2d77e7d293f79c426bf647d`，当前用户本机正在运行的日用版本）。
> - **对象 B（最新远端主干，2026-12-25 固定）**：产品 `34a3f38d1e95f1c08a0e2343ecd0031efe4ee814`（经 `git fetch origin refs/heads/main:refs/remotes/origin/main` 显式核实，含 6 个已合并 PR：`#38`、`#39`、`#40`、`#32`、`#36`、`#41`）+ 配对宿主 `52561566143d7ea4081b5c24bcff958d200803c1`（已于仓库外缓存目录 `D:\0噢鲸鲸！？\缓存\audit-object-b\host-5256156` 基于 `1e68207` 应用 4 份 patch 重建，实测树 SHA `73b4919356b2de5a097c952b4345f807b5d00ab2`，与 `desktop-release.json` 逐字节一致）。
>
> **验证边界**：全部离线、合成、本机回环 HTTP 验证；**零付费模型调用、零真实 QQ 发送、零改动日用程序或正式数据库**。所有重建请求均显式标记为 `reconstructed-synthetic-wire-http`，不冒充真实历史请求。

---

## 一、六个已合并 PR 逐项 12 问独立审查

### PR #38 — `fix/wb-reasoning-catalog`（合并提交 `cb816c7`，宿主 `0338acc → 55aadd3`）

| 审查问题 | 独立源码核验结论 |
|---|---|
| 1. 原先想解决什么问题？ | WB 本地网关的 `/v1/models` 使用 `reasoning_efforts` 和 `reasoning_can_disable` 字段（而非 DeepSeek 的 `effort.supported_levels`），导致原生桌面输入栏看不到 WB 模型的推理档位切换选项。 |
| 2. 实际修改了什么逻辑？ | 仅改动宿主 `core/model-config.ts` 中 `advertisedEfforts()`（增加 `?? metadata.reasoning_efforts` 及 `metadata.reasoning_can_disable === true` 判定）和 `listDraftModels()`（不再仅检查 `m.effort`），并更新 `desktop-release.json`、`dialogue-study/native-frames.mjs` 摘要与 `tests/model-reasoning-request.test.ts`（+30 行单测）。 |
| 3. 是否真正作用于生产运行路径？ | **是**，作用于桌面端模型列表发现与输入栏档位切换（`ModelConfig.listModels` / `setChatSelection`），并把选定 `reasoning_effort` 持久化进 `config.json`。 |
| 4. 是否解决了原始问题？ | **是（A 级源码证实）**，能正确识别 WB 目录返回的推理档位并阻止对 `reasoning_can_disable: false` 的模型选择 `none`。 |
| 5. 有没有引入新的问题？ | 未发现逻辑回归。但注意它**没有触碰 `core/llm.ts:thinkingHistoryProtocol()`**，WB 本地代理依然默认回退到 `"quoted"` 历史折叠协议。 |
| 6. 有没有遗漏其他入口？ | **有**：QQ 界面（`qq.js`）本身仍无推理档位选择器（只能继承桌面保存的 `provider.parameters.reasoning_effort`）；且如果从未重新触发 `listModels` 刷新缓存目录，已有已保存模型的 `reasoning.options` 需拉取一次目录才更新。 |
| 7. 有没有产生新的重复逻辑？ | 无，复用既有 `advertisedEfforts` 辅助函数。 |
| 8. 有没有增加不必要的防御性代码？ | 无，改动极克制（生产代码净增 ~6 行）。 |
| 9. 有没有通过修改测试期望掩盖行为变化？ | 无，原测试仅参数化 `requestFixture` 默认值并新增 1 条独立 WB 单测。 |
| 10. 有没有增加用户理解与使用成本？ | 无，反向降低用户手动改 `config.json` 的成本。 |
| 11. 是否存在更简单的实现？ | 当前已是最小实现。 |
| 12. 是否适合进入日用版？ | **适合**（安全、最小、无副作用）。 |

---

### PR #39 — `codex/qq-persona-context-recovery`（合并提交 `8f59833`，宿主 `55aadd3 → 5256156`）

| 审查问题 | 独立源码核验结论 |
|---|---|
| 1. 原先想解决什么问题？ | 针对 2026-12-21 QQ 主人私聊出现机械感/重复、整理帧重复原话、以及窄窗口下 `"quoted"` 历史被整包清零的问题，尝试恢复 QQ 表达与上下文。 |
| 2. 实际修改了什么逻辑？ | 实际生产代码改动仅 4 处：① `qq-turn.mjs` 删除 `const style = '在 QQ 上聊天，日常回一两句就好，想换个话头就换行。对方想听细节时再展开。'`；② `continuity/semantic-memory.mjs:meaningFrame()` 对 `source.channel === 'qq'` 改写 `原话: { 来源: '最后一条用户消息' }` 并省略 `同一会话前文`；③ `native-runtime/qx-prompts.mjs` 新增 `fitQQHistory()` 与 `core/runtime.ts` 改为把 `projectCompletedDialogue` 回调传给 `qxPrompts.direct()`，以便在 `"quoted"` 包装前按完整对话对裁剪超窗历史；④ 新增文档 `docs/QQ-PERSONA-RECOVERY.md` 与回环测试断言。 |
| 3. 是否真正作用于生产运行路径？ | **是**，三条代码改动全部进入 `qq-owner` 真实请求路径（已由本轮 15 场景回环 HTTP 重建实测验证）。 |
| 4. 是否解决了原始问题？ | **仅极小部分解决，核心问题完全未解决（A 级直接证实）**：<br>- **真正解决的**：① QQ `meaningFrame` 不再重复发送当轮用户原话（`dupUser: 2→1`，省约 42–110 tokens）；② 8192 窄窗口下 `"quoted"` 不再一次清零全部历史（本轮 `S11` 实测从 `1,388` 恢复到 `7,249` tokens，保住近轮）。<br>- **完全未解决的核心根因**：① **`recallRefsValid` 滚雪球抹除历史（12/21 导致 17/26 条千星回复被清空）一行未改！**（PR 自己写的文档都数出 `9/26` 有效、即 `17/26` 失效，却没有修 `seenHistoryRefs` 滚雪球）；② **`"quoted"` 历史折叠在 WB 上 100% 依旧激活**；③ **千星生日（`kind='history', subject='persona'`）仍被 `matchesClaim` 默认过滤**；④ **`onebot.mjs` DSML 空格正则漏洞未修**；⑤ **QQ 语义队列永久 `pending`（24/35）未修**。 |
| 5. 有没有引入新的问题？ | **存在未验证的行为风险（C 级）**：直接删除 QQ 的“日常回一两句就好”引导句且零真实模型验证。结合 Stage 7 离线揭盲数据（带该句的 QQ `G:dev` 单轮自然度 `4.433` 全场最高、均字 40.9；无该句的桌面 `C:dev` 均字 156.0），在未修 `"quoted"` 与工具脚手架的前提下删除该句，**可能导致 QQ 回复向桌面长段落漂移**（目前离线无法证明好坏，属“发生变化但尚未验证”）。 |
| 6. 有没有遗漏其他入口？ | **有两处明显遗漏**：① `meaningFrame` 去重只写了 `const qq = source.channel === 'qq'`，**桌面端（`channel='web'`）依然 100% 重复发送当轮原话与 `同一会话前文`**（`S01/S06/S12` 实测 `dupUser: 2→2`）；② `fitQQHistory` 仅作用于 `qq-owner`，群聊不裁剪。 |
| 7. 有没有产生新的重复逻辑？ | 轻微：`fitQQHistory` 与 `qq-turn.mjs:selectBudgetedHistory` 形成两层先后预算裁剪（先在 `qq-turn.mjs` 按固定字数/轮数裁一次，再到 `qx-prompts.mjs` 按宿主 `projectCompletedDialogue` 序列化体积逐轮再裁一次）。 |
| 8. 有没有增加不必要的防御性代码？ | 轻微：`fitQQHistory` 在 `for (;;)` 循环里每删 1 对就重新调用 `project()` + `JSON.stringify()` 估算 token，对于 1M 日用窗口实际上完全不触发（属于为窄 8k 窗口 + `"quoted"` 妥协写的补丁；若解决原生历史协议则大部冗余）。 |
| 9. 有没有通过修改测试期望掩盖行为变化？ | **发现关键测试盲区（A 级证实）**：`daily-qq-cases.mjs:111–118` 新增 `CROSS-PERSONA-BIRTHDAY` 用例，但把生日硬编码成 `kind='event'` 且在查询时显式传 `{ criteria: { subject: 'persona' } }`——**绕开了默认自动召回的 `matchesClaim` 过滤！**本轮脚本实测：`matchesClaim({ kind: 'history', claim: { subject: 'persona', world: 'real', certainty: 'stated' } }, {}) === false`，连它自己的 `kind='event'` 在默认召回下也是 `false`！此外 `qq-semantic-wire.mjs` 按新去重格式同步更新了断言（属合理预期更新）。 |
| 10. 有没有增加用户理解与使用成本？ | 无直接 UI 负担，但文档《QQ-PERSONA-RECOVERY.md》把“26 轮 9/26 有效”轻描淡写为“不能推论历史每轮收到什么”，容易误导后续维护者忽略 17/26 历史抹除这一真凶。 |
| 11. 是否存在更简单的实现？ | `meaningFrame` 去重完全可以桌面和 QQ 统一按“不重复最后一条 user 原话”处理，不必特判 `channel === 'qq'`；而与其写 `fitQQHistory` 迁就 `"quoted"`，不如直接查清并修通 WB 原生多轮历史协议。 |
| 12. 是否适合进入日用版？ | **暂不建议单独推日用**：去重与 `fitQQHistory` 安全有益，但删除 QQ 短句提示未经真实模型验证，且 12/21 最严重的 `recallRefsValid` 历史抹除、`"quoted"`、生日召回、DSML 与 QQ 语义队列均未修复。 |

---

### PR #40 — `fix/security-ssrf-and-lifecycle-bugs`（合并提交 `35c2f0d`）

| 审查问题 | 独立源码核验结论 |
|---|---|
| 1. 原先想解决什么问题？ | 修复 7 项工程可靠性与安全漏洞：网页抓取 SSRF 重定向绕过与 IPv6/CGNAT 漏检、响应体截断未 cancel 流、`Promise.race` 败者臂未捕获 rejection、`completeDiaryAttempt` 异常泄漏 listener、`qx_life_plan` `reschedule` 不支持 `when` 且不区分 409 冲突、`agent-skills` 原子重命名失败残留 `.tmp`、以及 `qq-turn.mjs` 的 `isThinkingModel` 正则漏匹配带前缀的模型名和 Gemini 思考模型。 |
| 2. 实际修改了什么逻辑？ | 修改 7 个生产文件（净增 ~180 行）：`agent-tools.mjs`、`hippocampus-run.mjs`、`private-cycle.mjs`、`memory/cloud.mjs`、`agent-skills.mjs`、`private-tools.mjs`、`qq-turn.mjs`；新增测试 `audit-security-lifecycle-fixes.test.mjs`（636 行）。 |
| 3. 是否真正作用于生产运行路径？ | **是**，全部作用于真实生产代码路径。尤其是 `qq-turn.mjs:550` 去掉 `^` 锚点并加入 `gemini-2.5|gemini-3`，本轮 `S10` 实测 `wb/deepseek-v4.1-flash` 不再被误截断为 `max_tokens=480`！ |
| 4. 是否解决了原始问题？ | **是（A 级证实）**，全部 7 项工程缺陷均获实质性修复。 |
| 5. 有没有引入新的问题？ | 无明显回归。唯一注意：`runWebFetch` 仍未对最终解析出的 DNS A/AAAA IP 做连接前二次校验（存在理论 DNS Rebinding 窗口，但对个人本地桌面工具而言属可接受边界）。 |
| 6. 有没有遗漏其他入口？ | 轻微：`isThinkingModel` 正则仍采用硬编码模型名片段匹配，未来若切 Claude 思考或 Qwen-Thinking 且未配 `reasoning_effort` 字段仍可能漏判；长远应依赖宿主模型能力元数据。 |
| 7. 有没有产生新的重复逻辑？ | 无。 |
| 8. 有没有增加不必要的防御性代码？ | 生产代码非常克制、直击真问题；**但配套测试文件 `audit-security-lifecycle-fixes.test.mjs` 达 636 行（测试/代码比 ~3.5:1）**，存在一定测试脚手架膨胀。 |
| 9. 有没有通过修改测试期望掩盖行为变化？ | 无，未修改任何旧测试，仅新增独立回归测试。 |
| 10. 有没有增加用户理解与使用成本？ | 无（反向改善：计划改期支持自然语言 `when`，前缀思考模型不再被 480 token 截断）。 |
| 11. 是否存在更简单的实现？ | 生产实现已相当简洁；测试可精简公共 mock 构造以减少维护负担。 |
| 12. 是否适合进入日用版？ | **强烈适合**（六个 PR 中工程净收益最高的一项）。 |

---

### PR #32 — `codex/daily-ux-principle`（合并提交 `15ec6ab`）

| 审查问题 | 独立源码核验结论 |
|---|---|
| 1. 原先想解决什么问题？ | 将“用户找得到入口、操作后真实生效、结果看得懂”写入开发与 PR 验收标准。 |
| 2. 实际修改了什么逻辑？ | **纯文档 PR**：仅在 `.github/pull_request_template.md`（+2 行）和 `QX-WhaleLife/docs/DEVELOPMENT-PRINCIPLES.md`（+7 行）新增规范文字。 |
| 3. 是否真正作用于生产运行路径？ | **否（0 行生产代码）**。 |
| 4. 是否解决了原始问题？ | 仅形成书面约束；能否落地取决于后续 PR 审查纪律。 |
| 5–9. 新问题/遗漏/重复/防御/测试？ | 均无（无代码与测试变更）。 |
| 10. 有没有增加用户理解与使用成本？ | 无；原则本身准确击中个人日用产品的真实痛点。 |
| 11. 是否存在更简单的实现？ | 仅 9 行文本，已最简。 |
| 12. 是否适合进入日用版？ | 无运行时影响（文档可保留）。 |

---

### PR #36 — `codex/language-blind-rubric`（合并提交 `222fd2f`）

| 审查问题 | 独立源码核验结论 |
|---|---|
| 1. 原先想解决什么问题？ | 规范长聊盲评中“单句三截”、QQ 分泡归因与重复话术的证据口径。 |
| 2. 实际修改了什么逻辑？ | **纯文档 PR**：新增 `QX-WhaleLife/docs/LANGUAGE-BLIND-RUBRIC.md`（112 行）并在两处 `README.md` 加链接。 |
| 3. 是否真正作用于生产运行路径？ | **否（0 行生产代码）**。 |
| 4. 是否解决了原始问题？ | 厘清了评测术语，避免了“把分泡或字面行数等同机械腔”的误判，但本身不改变任何聊天行为。 |
| 5–9. 新问题/遗漏/重复/防御/测试？ | 均无代码变更；注意文档规模持续累积但尚未沉淀出最小低成本验收流程。 |
| 10. 有没有增加用户理解与使用成本？ | 对终端用户无影响；对研发者略有文档阅读负担。 |
| 11. 是否存在更简单的实现？ | 可精简为核心一页检查清单。 |
| 12. 是否适合进入日用版？ | 无运行时影响（研究文档）。 |

---

### PR #41 — `fix/ui-loading-and-escape-hygiene`（合并提交 `34a3f38`）

| 审查问题 | 独立源码核验结论 |
|---|---|
| 1. 原先想解决什么问题？ | 修复首次加载失败时 `assets.js`/`life.js`/`qq.js` 停留在“加载中”占位符、按钮异常后永久 disabled、非 JSON HTTP 错页抛错、`portrait-ui.js` 未关闭 `BroadcastChannel`、`starmap.js` `esc()` 未转义单双引号。 |
| 2. 实际修改了什么逻辑？ | 修改 5 个前端 JS 文件（净增 ~125 行）：`assets.js`、`life.js`、`portrait-ui.js`、`qq.js`、`starmap.js`；新增 `acceptance/ui-loading-and-escape.test.mjs`（715 行）。 |
| 3. 是否真正作用于生产运行路径？ | **是**，全部作用于桌面 Web UI 页面。 |
| 4. 是否解决了原始问题？ | **是（A 级源码证实）**，初始失败提示、按钮恢复、`try/finally` 与引号转义均正确。 |
| 5. 有没有引入新的问题？ | 未发现回归。轻微注意：`portrait-ui.js` 在 `pagehide` 关闭了 `BroadcastChannel`，若浏览器走 bfcache 恢复（`pageshow` `event.persisted === true`）不会自动重建 `channel`（桌面 Electron/本地页影响极小，但语义上不完全对称）。 |
| 6. 有没有遗漏其他入口？ | 轻微：`esc()` 在多处前端页面各自实现（如 `assets.js` / `qq.js` / `life.js` / `starmap.js`），仅统一修了 `starmap.js`（其他页面多用 `textContent`）。 |
| 7. 有没有产生新的重复逻辑？ | `qq.js` 多处按钮重复写 `btn.disabled = true; try { await ... } finally { btn.disabled = false; }`（可抽一个 4 行 `withBusy(btn, fn)` 辅助函数）。 |
| 8. 有没有增加不必要的防御性代码？ | 生产代码合理；**但 `ui-loading-and-escape.test.mjs` 高达 715 行（测试/代码比 ~5.7:1）**，其中近 300 行是手搓伪 DOM 模拟器，长期维护成本明显高于被测代码本身！ |
| 9. 有没有通过修改测试期望掩盖行为变化？ | 无，仅新增独立测试文件。 |
| 10. 有没有增加用户理解与使用成本？ | 无，反而改善异常时的界面反馈（契合 PR #32 原则）。 |
| 11. 是否存在更简单的实现？ | `qq.js` 可用通用 `withBusy` 封装按钮状态；测试不应为 5 个小 UI 修补维护 715 行自制 DOM 引擎。 |
| 12. 是否适合进入日用版？ | **适合**（生产改动安全实用，但后续应控制此类重型伪 DOM 测试的膨胀）。 |

---

## 二、旧基线发现 vs 最新主干变化总对照表

> 严格使用 7 种统一判断标签：`已解决` / `部分解决` / `仍然存在` / `发生变化但尚未验证` / `原研究判断有误` / `新引入问题` / `证据不足`。

| 旧版研究发现（Object A: `6bd4486` / `0338acc`） | 旧版证据 | 新版变化（Object B: `34a3f38` / `52561566`） | 新版证据 | 当前判断 |
|---|---|---|---|---|
| 1. WB 本地网关触发 `"quoted"` 历史折叠（0 条历史 `assistant`、KV 缓存从 95% 跌至 0%–58%） | A 级（34 轮桌面遥测 + 3000/900 轮原始线体） | **未改**；`core/llm.ts:thinkingHistoryProtocol()` 仍仅白名单 `api.deepseek.com` | A 级（15 场景重建 `quotedB: true` 覆盖全部多轮场景；连续轮前缀复用仅 62%） | **仍然存在** |
| 2. QQ `recallRefsValid` 滚雪球导致 12/21 对话 **17/26（65.4%）自身回复被静默清空** | A 级（日用 `qx-qq-receipts.sqlite` + `qq-turn.mjs:520`） | **未改**；`seenHistoryRefs = mergeRefs(...)` 与 `recallRefsValid` 原样保留 | A 级（`verify-12-continuity-scenarios.mjs` 验证 `hasSnowballRefs: true`） | **仍然存在** |
| 3. 千星生日（`kind='history', subject='persona'`）被 `matchesClaim` 默认过滤而不可自动召回 | A 级（日用 `qx-memory.sqlite` + `recall.mjs:218`） | **未改**；PR #39 仅在测试里用 `kind='event'` + 显式 `{ criteria: { subject: 'persona' } }` 绕过 | A 级（`matchesBdayHistoryDefault: false`、`matchesBdayEventDefault: false`） | **仍然存在** |
| 4. `onebot.mjs` DSML 清洗正则漏过标签前空格导致原始 DSML 泄漏发往真人 QQ | A 级（12/21 QQ #5 真实发送记录） | **未改**；`onebot.mjs` 零改动 | A 级（`git diff 6bd4486..34a3f38 -- QX-WhaleLife/native-life/onebot.mjs` 为空） | **仍然存在** |
| 5. `private-native.ts:100` 硬编码 `semanticQueue('web', 12)` 导致 24/35 QQ 语义回执永久 `pending` | A 级（日用 `qx-memory.sqlite` + `private-native.ts`） | **未改**；`private-native.ts` 零改动 | A 级（`semQueueHardcodedWeb: true`） | **仍然存在** |
| 6. QQ `meaningFrame` 重复发送当轮用户原话与前文 | A 级（线体审计 + `semantic-memory.mjs`） | PR #39 去掉 QQ 侧重复原话与 `同一会话前文`；**桌面端（`channel='web'`）未去重** | A 级（QQ `dupUser: 2→1`，省 42–110 tokens；桌面 `S01/S06/S12` 仍 `dupUser: 2→2`） | **部分解决** |
| 7. QQ 窄窗口（如 8192）下 `"quoted"` 历史超窗时被整包清零 | B 级（`qx-prompts.mjs` 源码） | PR #39 新增 `fitQQHistory()` 按完整轮对在投影前裁剪 | A 级（`S11` 8192 窗实测：A 剩 `1,388` tok / 0 对 → B 保住 `7,249` tok / 近轮完整） | **已解决** |
| 8. QQ 每轮固定注入“日常回一两句就好，想换个话头就换行”格式指令 | A 级（`qq-turn.mjs:211`） | PR #39 直接删除该 system 句，无替代规则 | B 级（`sys: 5→4`，但**零真实模型验证**；离线盲评显示该句曾对应更高单轮自然度） | **发生变化但尚未验证** |
| 9. 带前缀思考模型（如 `wb/deepseek-*`）或 Gemini 思考模型在 QQ 被误截断为 `max_tokens=480` | B 级（`qq-turn.mjs:550` `^deepseek` 锚点） | PR #40 放宽为 `/deepseek\|glm-5\|gemini-2\.5\|gemini-3/i` | A 级（`S10` 实测 `wb/deepseek-v4.1-flash`: `maxTokens: 480 → null`） | **已解决** |
| 10. WB 网关推理档位在桌面输入栏不可选 | A 级（`core/model-config.ts`） | PR #38 兼容 `reasoning_efforts` 与 `reasoning_can_disable` | A 级（宿主单测 + 源码核验） | **已解决** |
| 11. 桌面 7 工具常驻（~6,700 tok 脚手架、2.24 次请求/轮、`qx_life_plan` 高频误触） | A 级（34 轮桌面遥测 + 3000/900 轮实测） | **未改**；桌面工具暴露与请求体积零变化 | A 级（`S01/S06/S12` 字节数与 token 变化为 `+0`） | **仍然存在** |
| 12. 跨进程 `AsyncLocalStorage` 断裂导致 `qx_cache_metrics` 中 24/24 诊断行 `recall=null` | A 级（日用 `qx-memory.sqlite`） | **未改** | A 级（`private-context.mjs` 零改动） | **仍然存在** |
| 13. 每日日记不读 `qx.md`、不读 QQ 聊天、全 `system` 角色无 `user` | A 级（`private-cycle.mjs` + 日用日记表） | PR #40 仅修 `completeDiaryAttempt` 异常处理与 `Promise.race`，未改日记内容源与消息角色 | A 级（`private-cycle.mjs` diff 核验） | **仍然存在** |
| 14. 修改 `qx.md` 任意 1 个标点即变更 SHA-256 `scope`，导致 QQ 全部历史不可回放 | A 级（`qq-turn.mjs`） | **未改** | A 级（`C02` 实测 `voiceHashChangesOn1Punct: true`） | **仍然存在** |
| 15. 桌面与 QQ 原始聊天库完全隔离、10 个近空遗留 SQLite 库并存 | A 级（Stage 4/5 数据库审计） | **未改** | A 级（存储架构无变更） | **仍然存在** |
| 16. 网页抓取 SSRF 重定向绕过、`Promise.race` 泄漏、`reschedule` `when` 失效、UI 首次加载失败卡死 | B 级（代码路径缺陷） | PR #40 与 PR #41 完整修复并补回归测试 | A 级（源码 + 12 条专项回归测试验证） | **已解决** |

---

## 三、15 场景实际序列化 HTTP 请求重建对照（Object A vs Object B）

> 数据来源：[`scripts/reconstruct-15-scenarios-ab.mjs`](scripts/reconstruct-15-scenarios-ab.mjs) → [`results/mainline-15-scenarios-ab.json`](results/mainline-15-scenarios-ab.json)。
> **口径声明**：`basis = reconstructed-synthetic-wire-http`。全程通过 Object A（`6bd4486` + 宿主 `0338acc`）和 Object B（`34a3f38` + 重建宿主 `52561566`）的真实 `core/llm.ts`、`qx-prompts.mjs`、`semantic-memory.mjs` 序列化并发往本机回环 HTTP 监听端捕获最终 JSON 请求体。合成人格 52 字、合成工具 5/7 个（不含生产完整长工具描述，故绝对 token 低于真实桌面 6.7k，**差值 Δ 与结构字段为真实协议行为**）。

### 3.1 15 场景逐项对照表

| 编号 | 场景（渠道） | `system` 数 (A→B) | 角色序列 (B 实测) | `quoted` 折叠 (B) | 历史 `assistant` (B) | 工具数 | 重复当轮原话 (A→B) | `max_tokens` (A→B) | 估算 Token (A→B, Δ) | 1M 窗占比 (B) |
|---|---|---:|---|---:|---:|---:|---:|---|---:|---:|
| **S01** | 桌面普通闲聊（桌面） | 3→3 | `s,u(q),s,s,u` | **true** | **0** | 7 | **2→2** | `null→null` | 989→989 (**+0**) | 0.099% |
| **S02** | QQ 主人私聊首轮（QQ） | 5→4 | `s,s,s,s,u` | false | 0 | 5 | 2→1 | `null→null` | 679→637 (**-42**) | 0.064% |
| **S03** | QQ 连续 6 轮对话（QQ） | 5→4 | `s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 1,231→1,128 (**-103**) | 0.113% |
| **S04** | 有相关历史记忆（QQ） | 6→5 | `s,s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 980→875 (**-105**) | 0.088% |
| **S05** | 无相关记忆（QQ） | 5→4 | `s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 931→831 (**-100**) | 0.083% |
| **S06** | 需工具调用对话（桌面） | 3→3 | `s,u(q),s,s,u` | **true** | **0** | 7 | **2→2** | `null→null` | 996→996 (**+0**) | 0.100% |
| **S07** | 工具调用后继续生成（QQ） | 5→4 | `s,u(q),s,s,s,u,a(tc),t` | **true** | **0**（1 tc） | 0 | 0→0 | `null→null` | 710→610 (**-100**) | 0.061% |
| **S08** | 用户纠正千星（QQ含可改对象） | 5→4 | `s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 1,164→1,054 (**-110**) | 0.105% |
| **S09** | 用户不满（QQ盘中修订清空后） | 5→4 | `s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 937→850 (**-87**) | 0.085% |
| **S10** | 模型切换（`wb/deepseek-*`） | 6→5 | `s,u(q),s,s,s,s,u` | false\* | 0 | 5 | 2→1 | **`480→null`** | 912→805 (**-107**) | 0.081% |
| **S11** | 窄窗 8192 裁剪（QQ 10 轮） | 5→4 | `s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `480→480` | **1,388→7,249 (+5,861)** | 88.49%（8k窗） |
| **S12** | 重启后继续对话（桌面带日记） | 3→3 | `s,u(q),s,s,u` | **true** | **0** | 7 | **2→2** | `null→null` | 930→930 (**+0**) | 0.093% |
| **S13** | 主动要求翻阅旧信（QQ） | 6→5 | `s,s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 887→805 (**-82**) | 0.081% |
| **S14** | 连续短消息（QQ “困了”） | 5→4 | `s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 799→744 (**-55**) | 0.074% |
| **S15** | 长聊 25 轮后请求（QQ） | 5→4 | `s,u(q),s,s,s,u` | **true** | **0** | 5 | 2→1 | `null→null` | 2,627→2,525 (**-102**) | 0.253% |

> \*注：`S10` 中我们刻意传入 `effort: null` 模拟用户未设 `reasoning_effort` 的前缀别名 `wb/deepseek-v4.1-flash`，故宿主 `thinkingHistoryProtocol` 未判定为思考协议（未触发 `"quoted"`），而 `qq-turn.mjs` 的 `isThinkingModel` 正则成功在 B 中取消了 `480` 截断；一旦设置 `reasoning_effort: 'low'`，`S10` 同样落入 `"quoted"`。

### 3.2 连续两轮（Turn 5 → Turn 6）前缀稳定性实测

| 配置 | 实际协议 | T5 Token | T6 Token | `messages` 公共前缀字符 | 公共前缀复用率 | 关键解读 |
|---|---|---:|---:|---:|---:|---|
| Object A QQ (WB) | `quoted` | 1,072 | 1,145 | 739 / 1,220 | 60.6% | T6 重写第 2 条 `user` JSON 块，动态尾（潮汐+时间+整理帧）占后 40% |
| Object B QQ (WB) | `quoted` | 975 | 1,048 | 670 / 1,080 | 62.0% | 略升 1.4pp（因删去重原话），本质未改 `"quoted"` 重写问题 |
| Object A/B 桌面 (WB) | `quoted` | 1,125 | 1,198 | 700 / 1,117 | 62.7% | A 与 B 逐字节完全一致 |
| Object B QQ (强制 `native`) | `native` | **908** | **976** | 553 / 940 | 58.8%\* | 无 `"quoted"` 包装额外省 ~70 tok；随历史增长（25+ 轮），`native` 仅追加新消息而前文逐字节不动，而 `quoted` 每轮都在改写同一个 JSON 字符串并在实测 3000 轮中导致缓存命中从 **95% 跌至 27–58%**！ |

> **证据终点声明**：本重建覆盖应用层（`qq-turn.mjs`、`semantic-memory.mjs`、`qx-prompts.mjs`）→ 宿主层（`core/llm.ts:projectCompletedDialogue` + `chat`）→ HTTP JSON 序列化层。未覆盖真实 WB 网关内部二次转发与远端 DeepSeek 服务端的 KV 块对齐（后者已由 Stage 7 的 3,000 轮真实网关回传 `prompt_cache_hit_tokens` 独立证实）。

---

## 四、人格与历史真实连续性专项验证（12 场景 × 5 层次，Object A vs B）

> 数据来源：[`scripts/verify-12-continuity-scenarios.mjs`](scripts/verify-12-continuity-scenarios.mjs) → [`results/continuity-12-scenarios-ab.json`](results/continuity-12-scenarios-ab.json)。
> 严格区分五个层次：**L1 物理存在 → L2 具访问资格 → L3 被实际检索 → L4 进入最终请求 → L5 模型理解使用**（所有离线验证的 L5 均诚实标记为 `未验证(离线)`）。

| 编号 | 变更场景 | 关键资产/数据类型 | L1 物理存在 | L2 访问资格 | L3 实际检索 | L4 进入请求 | L5 模型理解 | A→B 变化 | 中断位置与设计权衡评估 |
|---|---|---|---|---|---|---|---|---|---|
| **C01** | 修改 `qx.md` 人格正文 | QQ 可回放历史 | 是 | **否** | **否** | **否** | 未验证 | 无变化 | **中断于 `qq-turn.mjs:privateHistory()`**：`scope = sha256(voice)` 变更导致旧回放全部失效（桌面历史与长期记忆不受影响）。*设计初衷*：防旧人格语气污染新人格；*缺陷*：全有或全无且无 UI 提示。 |
| **C02** | 仅改 `qx.md` 1 个标点（`。→！`） | QQ 可回放历史 | 是 | **否** | **否** | **否** | 未验证 | 无变化 | **中断于同上**。仅改 1 个标点即彻底清空全部 QQ 上下文回放，属**明显的过度敏感缺陷**（收益远小于误伤成本）。 |
| **C03** | 修改人格显示名（`personas.qx.name`） | 记忆/历史/身份 | 是 | 是 | 是 | 是 | 未验证 | 无变化 | 所有权绑定在固定 ID `qx`，改显示名不破坏账本与历史（合理设计）。 |
| **C04** | 切换底层模型（如 Flash → Pro） | 对话历史 + 切换认知 | 是 | 是\* | 是\* | 是\* | 未验证 | 无变化 | `transfer='conversation'` 时保留历史并由 `dialogue-model.mjs` 注入 `【本次对话运行事实】`；`transfer='model'` 时刻意隔离旧模型回答（合理设计）。 |
| **C05** | 供应商别名变化（`wb/deepseek-*`） | QQ 输出上限 & 历史协议 | 是 | 是 | 是 | **A 截断480 / B 正常** | 未验证 | **PR #40 部分改善** | PR #40 修复了 `qq-turn.mjs:550` 思考模型识别（不再误截 480 tok）；但 WB 代理仍未入 `native` 白名单，依旧触发 `"quoted"`。 |
| **C06** | 修改表达偏好（`qx-prompts`） | 历史/记忆/资产 | 是 | 是 | 是 | 是 | 未验证 | 无变化 | 独立存在 `qx_prompt_settings`，不破坏历史与记忆（合理设计）。 |
| **C07** | 关闭/暂停插件（`qx-life` / `qq-tide`） | 原始记录与记忆库 | 是 | 关时否/开时是 | 关时否/开时是 | 关时否/开时是 | 未验证 | 无变化 | 停止注入且保留磁盘数据，重新开启可无损恢复（合理设计）。 |
| **C08** | 关闭再开启共享记忆（`recall`） | 长期事实/偏好/信件 | 是 | 关时否/开时是 | 关时否/开时是 | 关时否/开时是 | 未验证 | 无变化 | `qqShareAllowed()` 边界清晰，关闭期间记录的 QQ 轮次 `refs=[]`，重新开启后恢复共享（合理设计）。 |
| **C09** | 重启产品（冷重启） | 记忆/资产/计划/日记/QQ回执 | 是 | 是 | 是 | 是 | 未验证 | 无变化 | SQLite 与 JSONL 持久化完整；本轮脚本冷重启 `openArbiter` 验证 `4/4` 完整保留（合理设计）。 |
| **C10** | 更换桌面聊天窗口（`web_A → web_B`） | 原始对话 vs 长期事实 | 均是 | 原对话否 / 事实是 | 原对话否 / 事实是 | 原对话否 / 事实是 | 未验证 | 无变化 | 桌面会话按 `sessionId` 物理隔离原始对话，靠 `qx-memory.sqlite` 共享长期事实与日记（符合多窗口直觉，但跨窗口无“刚聊过什么”的近期摘要桥接）。 |
| **C11** | 桌面 ↔ QQ 共同经历 | ① 原始聊天 & 日记<br>② QQ 待整理队列<br>③ 千星生日(`history`/`event`, `persona`)<br>④ 普通主人偏好 | ① 是<br>② 是<br>③ 是<br>④ 是 | ① **否**<br>② **否**<br>③ **默认否 / 显式是**<br>④ 是 | ① **否**<br>② **否**<br>③ **默认否 / 显式是**<br>④ 是 | ① **否**<br>② **否**<br>③ **默认否 / 显式是**<br>④ 是 | 未验证 | **无实质改善** | **三处明确断点**：<br>① 桌面 JSONL 与 QQ SQLite 互不读取，且每日日记只读桌面不读 QQ；<br>② `private-native.ts:100` 硬编码 `semanticQueue('web', 12)`，QQ 语义队列永不排空；<br>③ `migration/recall.mjs:218` `matchesClaim` 默认只放行 `owner/joint` 及 `identity`，**自动召回永远过滤 `subject='persona'` 的 `history`/`event`（如生日）**！ |
| **C12** | 历史记忆被修订、撤销或失效 | ① 新版事实 & 历史版本<br>② **曾引用该记忆的 QQ 助手历史** | ① 是<br>② 是 | ① 是<br>② **否（连锁作废）** | ① 是<br>② **否** | ① 是<br>② **否（静默清空）** | 未验证 | **无变化** | **最严重运行断点**：`qq-turn.mjs:520` 把前轮所有 `seenHistoryRefs` 滚雪球并入后续每轮 `revision.refs`。一旦盘中修订任意 1 条偏好，`recallRefsValid` 判定此前几乎所有 QQ 助手回复全部失效并从请求中静默删空（12/21 实测 **17/26** 轮中招）！ |

### 15 类数据资产五层状态速览（Object B 现状）
- **五层链路基本健全（L1–L4 达标）**：`personaConfig`（除改标点炸 QQ 历史外）、`identityBelief`、`relationshipBelief`、`historyVersions`（审计账本完整）、`letters`（主动查阅工具工作正常）、`worksAssets`（6/6 迁入资产库可清点）、`currentLifeState`、`pendingTasks`（PR #40 修复改期后稳定）、`modelSwitchAwareness`。
- **存在明确 L2–L4 断裂**：`rawChat`（桌面↔QQ 割裂）、`assistantReplies` & `replayableHistory`（被 `"quoted"` 压扁 + `recallRefsValid` 滚雪球清空 + `qx.md` 标点哈希清零）、`longTermFacts`（`persona` 的 `history/event` 默认不可召回 + QQ 语义队列永不排空）、`diary`（漏读 QQ、不读 `qx.md`、无 `user` 角色）。
- **设计合理、值得辩护之处**：所有权绑定 `qx` ID 而非名称、插件/共享开关非破坏性暂停、冷重启 SQLite 事务一致、撤销记忆不删物理历史版本而只标状态、模型切换注入客观运行事实而非伪造情绪。
