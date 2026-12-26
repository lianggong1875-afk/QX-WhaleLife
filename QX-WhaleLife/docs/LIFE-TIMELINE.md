# 千星生活时间线与人生经历系统（`LIFE-TIMELINE`）

本文档记录千星人生时间线系统的架构调查结果、数据来源映射、时间与生命周期语义、原始资料定位方式以及工程取舍。实现遵循「唯一记忆来源、时间维度投影、最小持久化叠加层」原则，为未来自传系统提供真实可溯源的时间线底座。

---

## 一、现有数据来源清点与时间字段映射

以下基于 `qx-memory.sqlite`、`qx-assets.sqlite`、`host/qx-world-v06.sqlite`、`qx-qq-receipts.sqlite` 与本机 `skills/` 目录的实际表结构与存量数据核对（不新建独立 SQLite 库或第二套长期记忆）。

| 数据类别 | 物理归属（权威来源） | 原始发生时间（`occurredAt`） | 记录/导入时间 | 精度（`precision`） | 生命周期与撤回边界 |
| --- | --- | --- | --- | --- | --- |
| 长期事实 / 历史记忆 | `qx-memory.sqlite`：`qx_memories` + `qx_fact_times` + `qx_semantic_claims` + `qx_memory_changes` + `qx_rulings` | 1. 优先 `qx_fact_times.eventAt`<br>2. 其次 `originalObservedAt`（`YYYY-MM-DD` 记为 `day`，带时刻 ISO 记为 `instant`）<br>3. 若 `eventPrecision='unknown'` 且无明确日期，记 `null`（不伪造时刻） | `recordedAt = createdAt`<br>`importedAt = origin==='import' ? createdAt : fact_times.importedAt` | `instant` / `day` / `month` / `unknown` | 排除 `qx_batches.withdrawnAt IS NOT NULL`、语义源 `withdrawn` 与 `rejected`；`superseded`/`expired` 仅在查看历史版本或完整记录时展示并挂接版本链 |
| 自动私密日记 | `qx-memory.sqlite`：`qx_private_diary` | `day`（`YYYY-MM-DD`，北京时间） | `recordedAt = attempted_at` | `day` | 仅投影 `state='saved' AND body IS NOT NULL`；已撤回日记移入 `qx_withdrawn_diary`，绝不通过时间线回流 |
| 世界活动回顾 | `host/qx-world-v06.sqlite`：`life6_diary` | `local_date`（`YYYY-MM-DD`） | `recordedAt = at` | `day` | 仅投影 `state='active'`；`withdrawn` 严格排除 |
| 历史手写日记 | `qx-assets.sqlite`：`ax_active`（`历史档案/日记/*.md`、`diary/*.md`） | 文件路径 `YYYY-MM-DD`，或正文首部明确日期 | `importedAt = ax_batch.createdAt` | `day` / `unknown` | 仅投影 `ax_active`（批次 `committed` 且未被新批次覆盖）；同日同内容哈希去重，多份原档保留在 `related.assets` |
| 私人信件 | `qx-assets.sqlite`：`qx_notebook_entry(kind='letter')` 与 `ax_active`（`私人文字/信件/*`） | 1. 正文明确落款/标题 ISO 或中文年月日<br>2. 手写草稿用 `created_at`<br>3. 无可靠日期归入 `unknown`（绝不用导入日冒充写信日） | `importedAt = ax_batch.createdAt`（引用型）<br>`updatedAt = updated_at` | `instant` / `day` / `unknown` | 通过 `vault_id` 与资产去重合并；撤回原批次自动失效；模型读取继续遵守 `letterAccess`、`recallPaused` 与当轮拒读 |
| 作品与相册 | `qx-assets.sqlite`：`ax_active`（`image`/`audio`）+ `qx_asset_gallery` + `photos/album.sqlite/index.json` + `.qx-art.json` | 1. 覆盖层/元数据 `created`<br>2. 同 `hash` 任意激活文件路径中的 `YYYY-MM-DD`（如 `历史作品/novelai/2026-12-03_...` 自动为 `精选画` 同图恢复创作日）<br>3. 旧相册 `savedAt`<br>4. 无法恢复归入 `unknown` | `importedAt = ax_batch.createdAt` | `day` / `unknown` | 按 `hash` 去重，复用 `assets/gallery.mjs` 目录逻辑；原批次撤回后自动消失；音频与普通原图按重要性分级 |
| 认识页与人格继承 | `qx-assets.sqlite`：`ax_active`（`历史档案/认识/*`、`人格继承/*`） | 正文首部结构化日期字段或明确 `YYYY-MM-DD`；无可靠日期入 `unknown` | `importedAt = ax_batch.createdAt` | `day` / `unknown` | 仅投影激活资产；只读不改原件 |
| 纪要、心情与手稿 | `qx-assets.sqlite`：`ax_active`（`历史档案/纪要/*`、`历史档案/心情/*`、`私人文字/手稿/*`、`私人文字/私人记录/*`、`私人文字/创作练习/*`） | 路径或正文首部明确日期；否则 `unknown` | `importedAt = ax_batch.createdAt` | `day` / `unknown` | 同上 |
| 小屋与节律事件 | `qx-assets.sqlite`：`qx_cottage_event`、`qx_rhythm_receipt` | `at`（毫秒时间戳，转北京时间） | `recordedAt = at` | `instant` | 本机真实执行回执，归类 `daily` |
| 约定与生活计划 | `host/qx-world-v06.sqlite`：`life6_activity`、`life6_event` | 约定以 `due_at`（或完成/取消后的 `updated_at`）定位；底层调度事件归 `raw` | `recordedAt = created_at`、`updatedAt = updated_at` | `instant` | `cancelled` 明确标示「已取消」，不再作为待办；`missed`/`completed` 保留真实状态 |
| 念头与愿望 | `qx-assets.sqlite`：`qx_notebook_entry(thought/wish)`；`host/qx-world-v06.sqlite`：`life6_thought` | `created_at` / `created`（若来自旧房导入且来源为旧档则标注 `importedAt`） | `updatedAt = updated_at` | `instant` / `day` | 保留 `open`/`deferred`/`completed`/`abandoned`/`faded`/`adopted` 真实状态 |
| 桌面聊天归档 | `qx-memory.sqlite`：`qx_dialogue_rows` + `qx_dialogue_batches` | `happened`（毫秒时间戳） | `recordedAt = happened` | `instant` | 仅 `eligible=1` 且 `withdrawn=0`，排除 `tool-result` 与失效记忆对应原话；仅进入「完整记录」（`raw`），不自动升级为生活事件 |
| QQ 聊天记录 | `qx-qq-receipts.sqlite`：`qq_bodies` JOIN `qq_receipts` | `at`（毫秒时间戳） | `recordedAt = at` | `instant` | 排除 `status='recalled'`；严格区分 `kind='private'` 与 `kind='group'`，群聊不混入默认私人生活时间线 |
| 模型与环境切换 | `qx-memory.sqlite`：`qx_cache_metrics` | 请求完成时刻 `stamp`（仅在相邻记录发生 `requested`/`reported` 模型切换时投影一条事件） | `recordedAt = stamp` | `instant` | 沿用 30 天保留窗口，仅展示公开模型名与实报状态 |
| 搬家与资料继承 | `qx-assets.sqlite`：`ax_batch(state='committed')`；`qx-memory.sqlite`：`qx_batches(origin='import', withdrawnAt IS NULL)` | 迁移发生时刻 `createdAt`（独立作为「搬家/导入」里程碑，不覆盖任何旧资料的 `occurredAt`） | `importedAt = createdAt` | `instant` | 撤回批次不再投影 |
| 自主沉淀技能 | `<dataRoot>/skills/*.md` | YAML frontmatter `created`/`updated`（无有效日期则 `unknown`） | 同左 | `day` / `unknown` | 归类 `growth`，仅投影非退役技能 |

---

## 二、时间语义与事实边界

### 2.1 六类时间语义

1. `occurredAt`：事情真实发生的时间（ISO 时刻、`YYYY-MM-DD`、`YYYY-MM`、`YYYY-MM-DD..YYYY-MM-DD` 或 `null`）。
2. `recordedAt`：系统首次记录该条目的时刻。
3. `importedAt`：搬家或批次导入 WhaleLife 的时刻（仅作详情展示，绝不覆盖旧资料原本的 `occurredAt`）。
4. `updatedAt`：条目最后修订时刻。
5. `effectiveAt` / `expiredAt`：事实生效与失效/被取代的边界时刻。

所有日期归桶统一按北京时间（`Asia/Shanghai`，复用 [world-schema.mjs](../assets/world-schema.mjs) 的 `beijing()` / `validDay()`），杜绝 UTC 跨日错位。当 `precision` 为 `day`、`month`、`range` 或 `unknown` 时，前端与工具只展示「当天 / 月份 / 时间待确定」，绝不伪造 `00:00` 午夜时刻。

### 2.2 事实、想象与作用域边界

- **主体与世界**：直接复用 `qx_semantic_claims` 的 `subject`（`owner` / `persona` / `joint` / `third-party`）、`world`（`real` / `virtual` / `dream` / `creative`）和 `certainty`（`stated` / `uncertain`）。梦境、创作设想、虚拟/游戏场景与待确认内容在 UI 和工具输出中显式标注，不自动升级为已发生的现实经历。
- **千星自身经历**：允许千星真实执行的行为（画作、日记、小屋活动、技能沉淀）以及 `subject='persona'` 的真实自述进入时间线；普通聊天中的助手回复仅停留在 `raw` 原话层，不会把模型玩笑或推测自动转成人生事件。
- **私聊与群聊隔离**：QQ 群聊消息标记 `scope='group'`，默认不进入私人生活时间线，避免串域。

---

## 三、最小新增持久化结构与数据所有权

时间线主体为只读投影；仅在现有受管库 `qx-memory.sqlite` 中新增一张极简叠加表 `qx_timeline_marks`（由 [timeline/store.mjs](../timeline/store.mjs) 维护）：

```sql
CREATE TABLE IF NOT EXISTS qx_timeline_marks (
  owner TEXT NOT NULL,
  event_id TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1)),
  importance TEXT CHECK(importance IS NULL OR importance IN ('milestone', 'important', 'normal', 'raw')),
  note TEXT,
  actor TEXT NOT NULL CHECK(actor IN ('owner', 'persona')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner, event_id)
) STRICT;
```

- **数据所有权**：属于 `qx-memory.sqlite` 同一主人私密分区，仅存放用户/千星对既有稳定 `event_id` 的置顶、重要性覆盖和个人感想备注。
- **零泄密保证**：投影时仅对当前合法可见事件做左关联；若底层记忆、日记、信件或资产已被撤回，叠加表不会复活或暴露该事件。
- **手动补记与千星自主补记**：直接复用 `qx_memories` + `qx_fact_times` + `qx_semantic_claims`（通过 `arbiter` 同一 SQLite 事务写入），天然拥有版本链、修订、停用与撤回能力，不造第二套记忆生命周期。

---

## 四、原始资料定位与跨模块联动

| 方向 | 联动方式 |
| --- | --- |
| 时间线 → 记忆星图 | `../starmap/starmap.html#focus=<id或关键词>`，星图自动定位对应节点 |
| 记忆星图 → 时间线 | 星图节点详情栏「在时间线查看」跳转 `../timeline/timeline.html?date=<YYYY-MM-DD>&q=<标题>` |
| 时间线 → 相册原件 | 复用既有 `../assets.html#art=<hash>.<ref>`，缩略图按需走鉴权 POST `/plugins/qx-life/gallery` |
| 时间线 → 私人信件 | 详情抽屉直接调用时间线只读接口展开全文（遵守 `letterAccess`），并支持跳转 `../assets.html#letters` |
| 时间线 → 日记 | 详情抽屉直接阅读当日全文，并支持跳转 `../life.html#journal-day=<YYYY-MM-DD>` |
| 时间线 → 原始聊天 | 详情抽屉按需读取上下文原话（桌面会话 / `qx_dialogue_rows` / `qq_bodies`），并支持回到 `/#chat` |
| 时间线 → 小屋 | 跳转 `../assets.html#room` |

---

## 五、已有模块复用与缺失能力补齐

- **直接复用**：`continuity/arbiter.mjs`（记忆仲裁与版本链）、`assets/vault.mjs` / `assets/gallery.mjs` / `assets/notebook.mjs` / `assets/rhythm.mjs` / `assets/world-schema.mjs`、`native-life/world.mjs`、`life/private-cycle.mjs`、`continuity/cache-dashboard.mjs`、`native-life/onebot-store.mjs`、`native-life/agent-skills.mjs`、`native-life/life.css` 浅/深色主题变量。
- **补齐的最小接口**：
  1. `starmap/starmap.js`：支持 `#focus=...` 定位节点，以及节点详情到时间线的反向跳转。
  2. `native-life/life.js`：支持 `#journal` 与 `#journal-day=YYYY-MM-DD` 直达指定日期的日记。
  3. `native-life/life.html`、`native-life/assets.html` 与受管导航菜单：增加一级「人生时间线」入口。
  4. `native-runtime/program-integrity.mjs`：将新增 `timeline/*` 文件纳入 `managedProgramFiles` 受管部署清单。

---

## 六、最终架构选择与不采用的复杂方案

### 最终选择

1. **进程内按需投影 + SQLite 版本戳快照缓存**：复用 `arbiter-views.mjs` 已验证的 `PRAGMA data_version` + `total_changes()` 失效机制，结合按 `(assetId, hash)` 键控的不可变文本日期提取缓存，既避免每次打开页面重复扫描 453+ 资产文件，又能在十万级记录下保持毫秒级分页、日期定位与搜索响应。
2. **单一聚合时间线工具 `qx_life_timeline`**：通过 `action`（`list` / `search` / `read` / `related` / `mark` / `add` / `revise`）覆盖查询、读原文、关联、标记、补记与修订，不注册 6 个零散工具，普通聊天零常驻时间线注入。
3. **未来自传预留**：通过 `service.autobiographySlice({ from, to, category, subject, onlyImportant })` 复用同一时间线投影输出有序事件、日记、原话与认识变化，不提前引入无人消费的抽象层或后台自传生成任务。

### 明确不采用的方案及原因

- **不新建独立 `qx-timeline.sqlite` 或同步全量事件表**：会制造第二套记忆事实与双写一致性风险，且增加撤回漏删隐患。
- **不引入独立常驻守护进程或 Python sidecar**：增加部署维护面，违背本机单宿主轻量化架构。
- **不每轮聊天调用大模型提炼时间线，不重复 Embedding / Rerank**：成本高、延迟大且容易把普通闲聊推测固化成虚假经历。
- **不做情绪词频/字数/「活人感」打分**：违背生活真实感，重要性严格基于来源元数据、事件类别与用户/千星显式标记。
