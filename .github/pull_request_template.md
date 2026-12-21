<!-- QX-CONTRIBUTION-CONTRACT v1 -->
<!-- 本模板由 QX-WhaleLife/tools/contribution-gate.mjs 校验。保留标记、字段名与 qx:check ID；所有项目填完后再转 Ready。 -->

## 1. 问题与最小设计

- 目标与验收：
- 当前实现与入口：
- 改动与删除：
- 边界与取舍：
- 测试改动：

## 2. AI 参与与授权

- 主执行者：
- AI 参与范围：
- 授权任务来源：

## 3. 独立审查

<!--
审查者必须是与主执行者不同的人或不同 AI 运行，必须阅读当前 diff、需求和规范。
规范审查、需求审查与独立审查结论各自只填 PASS；有阻断、附加条件或未完成时填 BLOCK，不得合并。
任何一次新推送都会改变 Head SHA，必须重新审查并更新此处。
-->

- 审查者：
- Head SHA：
- 规范审查：
- 需求审查：
- 独立审查结论：

## 4. 强制自检

<!--
每项通过后把 [ ] 改成 [x]，并保留 qx:check 标记。
不适用项须在“不适用说明”写原因；核心必检与当前触发中的硬门槛不得用 N/A 跳过。
-->

- [ ] <!-- qx:check:standards-read --> 已实际读取并遵守 `AGENTS.md`、`AI-COLLABORATION.md`、`CODING-STANDARDS.md`、`DEVELOPMENT-PRINCIPLES.md` 及任务相关的局部规范。
- [ ] <!-- qx:check:design-first --> 先读现有实现与调用者，已写清最小改动与验证方案；API、版本、路径均以当前源码或实测为准。
- [ ] <!-- qx:check:subtract --> 已删除被替代的旧路径、重复逻辑与过时文档，或明确说明为何无可删。
- [ ] <!-- qx:check:scope --> 仅改本任务所需范围；无无关重构、批量格式化或 AI 生成的占位、死代码。
- [ ] <!-- qx:check:tests --> 行为改动已补或更新对应测试；Bug 修复有可复现依据；没有删除有效断言、跳过测试或扩大超时来过关。
- [ ] <!-- qx:check:verify --> 已运行与风险相称的真实命令；这里只写实际结果，区分通过、失败、基线与未验证。
- [ ] <!-- qx:check:privacy --> 无真实个人路径、密钥、账号、原始对话或 Wire、日志与构建产物；夹具均为合成或脱敏资料。
- [ ] <!-- qx:check:independent --> 独立审查者已按 Standards 与 Spec 审查当前 Head SHA；阻断项清零，作者自审未冒充独立审查。
- [ ] <!-- qx:check:conditional-gates --> 已识别前端、宿主、真模型、Windows 实机等条件硬门槛；触发项有证据，不适用项写明原因。
- [ ] <!-- qx:check:governance-owner --> （仅改动规范或门禁时必勾）已获仓库主人明确指示，且没有为让自己的改动通过而削弱检查。
- 不适用说明：

## 5. 验证证据

### 验证命令与实际结果

<!-- 每行按“命令：实际结果”写一条真实命令及结果；不要粘贴个人路径、Token、原始 Wire 或长日志。机器只核对文本格式，不能验证命令是否真实执行。 -->

```text
node QX-WhaleLife/tools/check-docs.mjs：...
```

- 未验证与剩余风险：
