/**
 * 私人手记「想做的事」面板：注入模板与样式，并通过宿主 ./state 接口读写当前私聊清单。
 * 仅负责浏览器端渲染与交互；权限、去重与持久化一律由宿主接口裁决。
 */
const LABELS = {
  interest: "兴趣",
  wish: "愿望",
  todo: "想做",
  open: "未安排",
  planned: "仅计划",
  completed: "自己确认完成",
  archived: "已归档",
};

const NOTES = {
  "session-changed": "当前私聊已切换，请刷新。",
  paused: "计划已暂停。",
  "queue-full": "当前清单已满。",
  "revision-conflict": "记录刚刚变化，请刷新后再操作。",
  "bad-input": "请检查文字长度和时间。",
  forbidden: "需要当前千星私聊的本机所有者授权。",
};

const FALLBACK_ERROR = "操作未完成，请刷新重试。";

const template = `
  <header class="ideas-heading">
    <div>
      <p class="eyebrow">✦ 私人手记</p>
      <h2>想做的事</h2>
      <p class="ideas-intro">收好愿望与灵感。只在当前私聊里保存，不会自动提醒或执行。</p>
    </div>
    <div class="ideas-actions">
      <button type="button" id="ideas-refresh">刷新</button>
      <button type="button" id="ideas-pause" disabled>暂停计划</button>
    </div>
  </header>
  <div class="ideas-workspace">
    <section class="ideas-surface ideas-add" aria-label="加入清单">
      <h3>加入清单</h3>
      <form id="ideas-form" class="ideas-form">
        <label>类型<select id="ideas-kind">
          <option value="interest">兴趣</option>
          <option value="wish">愿望</option>
          <option value="todo">想做</option>
        </select></label>
        <label class="ideas-grow">事项<input id="ideas-title" maxlength="120" required></label>
        <button type="submit" id="ideas-add" class="primary" disabled>加入</button>
      </form>
    </section>
    <section class="ideas-surface ideas-list" aria-label="当前清单">
      <h3>当前清单</h3>
      <p id="ideas-status" role="status" aria-live="polite"></p>
      <p id="ideas-empty" class="ideas-intro" hidden>
        <span class="ideas-compass" aria-hidden="true">✧</span>
        <strong>这里等着你的第一个念头</strong>
        <span>想去的地方、想试的事，都可以先记在这里。</span>
      </p>
      <ol id="ideas-items"></ol>
      <button type="button" id="ideas-more" hidden>下一页</button>
    </section>
  </div>
`;

function ensureStylesheet() {
  const href = new URL("./home.css", import.meta.url).href;
  const loaded = [...document.querySelectorAll("link[rel=stylesheet]")].some(link => link.href === href);
  if (loaded) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.append(link);
}

function elementMap(root) {
  // 模板里所有 id 都带 "ideas-" 前缀，统一去掉以便后续按短名查找。
  return new Map([...root.querySelectorAll("[id]")].map(node => [node.id.slice(6), node]));
}

function localTime(ms) {
  return new Date(ms).toLocaleString();
}

function metaLine(text) {
  const line = document.createElement("p");
  line.className = "ideas-meta";
  line.textContent = text;
  return line;
}

function say(byId, text) {
  byId("status").textContent = text;
}

function clearView(byId, state) {
  state.session = null;
  state.data = null;
  byId("items").replaceChildren();
  byId("more").hidden = true;
  byId("empty").hidden = true;
}

async function api(byId, state, payload) {
  const response = await fetch(new URL("./state", import.meta.url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });

  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error(FALLBACK_ERROR);
  }
  if (response.ok) return json;

  const sessionLost = response.status === 401 || response.status === 403 || json.error === "session-changed";
  if (sessionLost) clearView(byId, state);
  throw new Error(NOTES[json.error] ?? FALLBACK_ERROR);
}

function taskButton(byId, state, text, task) {
  const node = document.createElement("button");
  node.textContent = text;
  node.addEventListener("click", () => run(byId, state, task));
  return node;
}

function renderRow(byId, state, row) {
  const item = document.createElement("li");
  const heading = document.createElement("div");
  heading.className = "ideas-row-heading";

  const title = document.createElement("p");
  title.className = "ideas-title";
  title.textContent = row.title;

  const tag = document.createElement("span");
  tag.className = "ideas-tag";
  tag.textContent = LABELS[row.kind] + " · " + LABELS[row.status];

  heading.append(title, tag);
  item.append(heading);

  if (row.plannedAt !== null) {
    item.append(metaLine(`计划时间：${localTime(row.plannedAt)}。不等于已完成。`));
  }
  if (row.actual) {
    const reported = localTime(row.actual.reportedAt);
    item.append(metaLine(`自己确认：${row.actual.description}（填写时间 ${reported}）`));
  }
  if (["open", "planned"].includes(row.status)) {
    item.append(buildActions(byId, state, row));
  }
  return item;
}

function buildActions(byId, state, row) {
  const actions = document.createElement("div");
  actions.className = "ideas-actions";

  if (row.kind !== "interest") {
    if (!state.data.paused) {
      const input = document.createElement("input");
      input.type = "datetime-local";
      input.setAttribute("aria-label", "计划时间");
      const record = taskButton(byId, state, "记录计划", async () => {
        const plannedAt = new Date(input.value).getTime();
        if (!Number.isFinite(plannedAt)) {
          say(byId, "先选择计划日期与时间。");
          return;
        }
        await change(byId, state, row, { action: "plan", plannedAt });
      });
      actions.append(input, record);
    }
    if (row.status === "planned") {
      const unplan = () => change(byId, state, row, { action: "unplan" });
      actions.append(taskButton(byId, state, "撤下计划", unplan));
    }
    const proof = document.createElement("input");
    proof.maxLength = 200;
    proof.setAttribute("aria-label", "完成说明");
    const confirm = taskButton(byId, state, "我确认确实已做", async () => {
      if (!proof.value.trim()) {
        say(byId, "先填写简短完成说明。");
        return;
      }
      await change(byId, state, row, { action: "complete", description: proof.value, confirmed: true });
    });
    actions.append(proof, confirm);
  }

  const archive = () => change(byId, state, row, { action: "archive" });
  actions.append(taskButton(byId, state, "归档", archive));
  return actions;
}

function renderList(byId, state) {
  const data = state.data;
  byId("pause").textContent = data.paused ? "恢复计划" : "暂停计划";
  byId("items").replaceChildren();
  for (const row of data.items) {
    byId("items").append(renderRow(byId, state, row));
  }
  byId("more").hidden = data.nextOffset === null;
  byId("empty").hidden = data.items.length > 0;
}

async function readList(byId, state) {
  const { session, offset } = state;
  state.data = await api(byId, state, { action: "read", session, offset });
  renderList(byId, state);
}

async function change(byId, state, row, operation) {
  await api(byId, state, { ...operation, session: state.session, id: row.id, rev: row.rev });
  state.offset = 0;
  await readList(byId, state);
  say(byId, "已保存。");
}

async function run(byId, state, task) {
  if (state.busy) return;
  state.busy = true;
  try {
    await task();
  } catch (error) {
    say(byId, error.message);
    state.controls = false;
  } finally {
    state.busy = false;
    const locked = !state.session || !state.controls;
    byId("pause").disabled = locked;
    byId("add").disabled = locked;
  }
}

function bindControls(byId, state) {
  byId("refresh").addEventListener("click", () => run(byId, state, async () => {
    state.session = null;
    byId("items").replaceChildren();
    const fresh = await api(byId, state, { action: "locate" });
    state.session = fresh.session;
    state.offset = 0;
    await readList(byId, state);
    state.controls = true;
    say(byId, state.data.paused ? "当前私聊计划已暂停。" : "已打开当前私聊清单。");
  }));

  byId("pause").addEventListener("click", () => run(byId, state, async () => {
    const paused = !state.data.paused;
    const version = state.data.version;
    await api(byId, state, { action: "pause", session: state.session, paused, version });
    await readList(byId, state);
    say(byId, state.data.paused ? "已暂停新增计划。不改变原有记录。" : "已恢复计划。");
  }));

  byId("form").addEventListener("submit", event => {
    event.preventDefault();
    return run(byId, state, async () => {
      const kind = byId("kind").value;
      const title = byId("title").value;
      const result = await api(byId, state, { action: "add", session: state.session, kind, title });
      state.offset = 0;
      byId("title").value = "";
      await readList(byId, state);
      say(byId, result.duplicate ? "清单已有同一事项，未重复新增。" : "已加入。");
    });
  });

  byId("more").addEventListener("click", () => run(byId, state, async () => {
    if (state.data?.nextOffset != null) {
      state.offset = state.data.nextOffset;
      await readList(byId, state);
    }
  }));
}

export function mountIdeas(root) {
  root.innerHTML = template;
  ensureStylesheet();

  const elements = elementMap(root);
  const byId = id => elements.get(id);
  const state = { session: null, data: null, offset: 0, busy: false, controls: true };

  bindControls(byId, state);
  byId("refresh").click();
}

const standalone = document.querySelector("main[data-ideas]");
if (standalone) mountIdeas(standalone);
