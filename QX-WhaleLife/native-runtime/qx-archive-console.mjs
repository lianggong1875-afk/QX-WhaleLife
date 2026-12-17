
/** Keep official archive navigation without adding another fact writer. */
export const archiveConsole = `
const qxArchiveTabs = new Set(["sessions", "summaries"]);
const qxArchiveNav = showing =>
  '<nav class="tabs" aria-label="记忆管理分区">' +
    '<button type="button" class="tab ' + (!showing ? 'active' : '') + '" data-qx-archive="memory" aria-pressed="' + !showing + '">千星记忆</button>' +
    '<button type="button" class="tab ' + (showing ? 'active' : '') + '" data-qx-archive="history" aria-pressed="' + showing + '">会话档案</button>' +
  '</nav>';

function qxMemoryPage(app) {
  if (app.state.qxArchive) {
    return { name: "记忆管理", render: () => {
      const panel = document.createElement("template");
      panel.innerHTML = renderMemory(app);
      const root = panel.content;
      // The native bind function expects the backup control; detach it from keyboard
      // access without presenting it as a backup of the separate QX ledger.
      root.querySelector("[data-memory-backup]").hidden = true;
      root.querySelector("[data-memory-backup]").style.display = "none";
      for (const el of root.querySelectorAll(".eyebrow,.info-banner,.stats-grid,.memory-location,.session-context-panel,[data-memory-session],[data-session-delete],[data-session-rename]"))
        el.remove();
      for (const tab of root.querySelectorAll("[data-memory-tab]")) {
        if (!qxArchiveTabs.has(tab.dataset.memoryTab)) tab.remove();
      }
      root.querySelector(".page-heading h1").textContent = "会话档案";
      root.querySelector(".page-heading p").textContent = "查找原生聊天记录、日记和摘要。查看原档不会把内容存成千星记忆。";
      root.querySelector(".page-heading").insertAdjacentHTML("afterend", qxArchiveNav(true));
      return panel.innerHTML;
    }, bind: view => {
      const archiveView = {content:view.content,state:view.state,
        render:view.render.bind(view),toast:view.toast.bind(view),
        dialog(title, html) {
          const content = document.createElement("template");
          content.innerHTML = html;
          for (const control of content.content.querySelectorAll("[data-tool-projection]"))
            control.closest("details")?.remove();
          return view.dialog(title, content.innerHTML, null);
        },
      };
      bindMemory(archiveView);
      bindQxArchive(view);
    } };
  }
  const native = extensionPage({state:{...app.state,page:"extension:" + encodeURIComponent("/plugins/qx-life/private-memory")}});
  return {...native,name:"记忆管理",render:() => {
    const markup = native.render(app);
    // Keep the navigation in the runtime-owned header so extension refresh
    // preserves the live memory iframe and any unsaved form.
    const nav = qxArchiveNav(false);
    const pane = document.createElement("template");
    pane.innerHTML = markup;
    const heading = pane.content.querySelector(".page-heading div");
    if (!heading) return nav + markup;
    heading.querySelector("p")?.remove();
    heading.insertAdjacentHTML("beforeend", nav);
    return pane.innerHTML;
  },bind:view=>{native.bind?.(view);bindQxArchive(view);}};
}
function bindQxArchive(app) {
  app.content.querySelectorAll("[data-qx-archive]").forEach(button => {
    button.onclick = () => {
      const show = button.dataset.qxArchive === "history";
      if (show === !!app.state.qxArchive) return;
      if (show) {
        app.state.qxArchive = true;
        app.state.memoryTab = "sessions";
        app.state.memorySession = app.state.session;
        app.state.memorySearch = "";
        app.state.memoryOffset = 0;
        app.state.memoryContext = null;
        app.state.memoryLoadedTab = null;
        app.state.memoryError = "";
      } else app.state.qxArchive = false;
      app.render();
      app.content.querySelector('[data-qx-archive][aria-pressed="true"]')?.focus();
    };
  });
}
`;
