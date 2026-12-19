/** 桌面工程委托：管理当前设置会话的草案、接收凭据、工程进度和回执。请求沿用生活页的会话绑定。 */

const projectActivityLabels = { ended: '一轮已结束', failed: '一轮遇到错误', stopped: '一轮未走完' };

function runnerProjectStateText(project, receiver) {
  if (project) {
    return [project.label, project.directory, 'DSH 窗口 ' + project.sessionHint,
      '已授权，只显示最近观察到的回合。不表示 DSH 当前在线或工程完成。'].join('\n');
  }
  if (receiver?.project) {
    return [receiver.project.label, receiver.directory, 'DSH 窗口 ' + receiver.worker.slice(-8),
      '确认后只同步回合状态，不同步工程对话。'].join('\n');
  }
  return '未选择工程来源。在已绑定的 DSH 项目会话输入 /qx-handoff watch 项目简称，然后刷新这里。';
}

const sandboxLabels = {
  'read-only': '只读', 'workspace-write': '工作区可写', 'danger-full-access': '完全访问', custom: '自定义',
};

function invalidateLocalProjectView() {
  const changes = new BroadcastChannel('qx-local-dsh-progress');
  changes.postMessage('changed');
  changes.close();
}

function runnerReceiptText(result) {
  const names = {
    queued: '已入队，等待 DSH 领取',
    claimed: 'DSH 已领取，尚无处理结果',
    cancelled: '未领取已取消',
    uncertain: '结果未知，不自动重派',
    completed: '执行端已回传',
    succeeded: '执行端报告成功',
    failed: '执行端报告失败',
  };
  return result ? names[result.status] ?? result.status : '没有这条回执。';
}

function bindReceiptForms($, request, run) {
  let runnerDraft = null;

  $('runner-task').oninput = () => {
    runnerDraft = null;
  };

  $('runner-task').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      // 先生成回执号；同一草稿丢失应答后可查询或原号重试。
      runnerDraft ??= crypto.randomUUID();
      $('runner-id').value = runnerDraft;
      $('runner-confirm-control').checked = false;
      const args = { id: runnerDraft, title: $('runner-title').value, summary: $('runner-brief').value };
      const { result } = await request('submit', args);
      runnerDraft = null;
      $('runner-task').reset();
      showRunnerReceipt(result);
    });
  };

  function paintRunnerLatest(latest) {
    const display = $('runner-latest');
    display.dataset.taskId = latest?.id ?? '';
    display.textContent = latest ? latest.id + '\n' + runnerReceiptText(latest) : '没有已登记的工程任务。';
    if (latest && !$('runner-id').value) $('runner-id').value = latest.id;
  }

  function showRunnerReceipt(result) {
    if (result?.id === $('runner-latest').dataset.taskId) paintRunnerLatest(result);
    const receipt = $('runner-status');
    const summary = result?.resultSummary ? '。DSH 回执：' + result.resultSummary : '';
    receipt.textContent = runnerReceiptText(result) + summary;
    receipt.scrollIntoView({ block: 'nearest' });
  }

  $('runner-check').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const { result } = await request('receipt', { id: $('runner-id').value });
      showRunnerReceipt(result);
    });
  };

  $('runner-id').oninput = () => {
    $('runner-confirm-control').checked = false;
    $('runner-status').textContent = '';
  };

  for (const [buttonId, action] of [['runner-cancel-task', 'cancel'], ['runner-freeze-task', 'markUncertain']]) {
    $(buttonId).onclick = () => run(async () => {
      if (!$('runner-confirm-control').checked) throw Error('请先核对回执编号，再勾选明确确认。');
      $('runner-confirm-control').checked = false;
      const { result } = await request(action, { id: $('runner-id').value, confirmOwner: true });
      showRunnerReceipt(result);
    });
  }

  function reset() {
    runnerDraft = null;
    $('runner-task').reset();
    $('runner-check').reset();
    $('runner-confirm-control').checked = false;
    $('runner-status').textContent = '';
    paintRunnerLatest(null);
  }

  return { show: showRunnerReceipt, latest: paintRunnerLatest, reset };
}

function bindProject(ui, request, run, refresh) {
  const { $, label, control, empty, time } = ui;
  let activeProject = null;
  let projectPreview = null;

  function paintRunnerProject(project, receiver) {
    activeProject = project;
    $('runner-experience-form').reset();
    paintExperiences();
    projectPreview = receiver?.project ? receiver.key : null;
    $('runner-project-approve').hidden = !projectPreview;
    $('runner-project-actions').hidden = !project;
    $('runner-project-state').textContent = runnerProjectStateText(project, receiver);
    const activity = project?.activity;
    $('runner-project-progress').textContent = activity
      ? projectActivityLabels[activity.status] + ' · ' + time(activity.at)
      : '尚无可显示的进度。';
    $('runner-project-note').value = project?.note ?? '';
    const shareStatus = project?.shared
      ? '已共享；在绑定的 DSH 会话输入 /qx-handoff decision。读取后会留在该会话历史。'
      : '简记未共享。选择分享后，仅此 DSH 会话可读取，读出的内容会留在该会话历史。';
    $('runner-project-share-status').textContent = shareStatus;
    $('runner-project-withdraw').disabled = !project?.activity && !project?.note;
  }

  function toggleExperience(item, remove, matches) {
    return run(async () => {
      const { key, publication } = activeProject;
      const { id, version } = item;
      const args = { key, publication, id, version, share: !remove, confirmOwner: true };
      const { result } = await request('shareExperience', args);
      activeProject.publication = result.publication;
      activeProject.experiences = result.experiences;
      paintExperiences(matches);
      $('runner-status').textContent = '';
    });
  }

  function paintExperiences(matches = []) {
    const shared = activeProject?.experiences ?? [];
    const available = $('runner-experience-results');
    $('runner-experience-count').textContent = shared.length + ' / 3';
    const experienceRow = (item, remove) => {
      const li = document.createElement('li');
      const button = control(remove ? '停止分享' : '分享给此会话',
        () => toggleExperience(item, remove, matches));
      button.disabled = !remove && shared.length >= 3;
      li.append(label('span', item.text), button);
      return li;
    };
    $('runner-experience-shared').replaceChildren(...shared.map((item) => experienceRow(item, true)));
    const remaining = matches.filter((item) => !shared.some((kept) => kept.id === item.id));
    available.replaceChildren(...remaining.map((item) => experienceRow(item, false)));
  }

  $('runner-experience-query').oninput = () => $('runner-experience-results').replaceChildren();

  $('runner-experience-form').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const query = $('runner-experience-query').value.trim();
      paintExperiences();
      if (!query || !activeProject) return;
      const { result } = await request('findExperiences', { key: activeProject.key, query });
      paintExperiences(result);
      if (!result.length) {
        empty($('runner-experience-results'),
          '未找到可分享的经历。请在记忆管理中写一条「共同经历」手记，单行最多 240 字。');
      }
    });
  };

  $('runner-project-approve').onclick = () => run(async () => {
    if (!projectPreview) return;
    await request('approveProject', { key: projectPreview, confirmOwner: true });
    invalidateLocalProjectView();
    await refresh();
  });

  $('runner-project-stop').onclick = () => run(async () => {
    if (!activeProject) return;
    await request('revokeProject', { key: activeProject.key, confirmOwner: true });
    invalidateLocalProjectView();
    await refresh();
  });

  function editRunnerProject(note, share = false) {
    return run(async () => {
      if (!activeProject) return;
      const { key, revision } = activeProject;
      const args = { key, revision, note, share, confirmOwner: true };
      const { result } = await request('editProject', args);
      invalidateLocalProjectView();
      paintRunnerProject(result, null);
    });
  }

  $('runner-project-form').onsubmit = (e) => {
    e.preventDefault();
    editRunnerProject($('runner-project-note').value.trim(), e.submitter === $('runner-project-share'));
  };

  $('runner-project-withdraw').onclick = () => editRunnerProject(null);

  return { paint: paintRunnerProject, current: () => activeProject };
}

export function mountDispatchPanel({ scoped, panelAction, ...ui }) {
  const { $, time } = ui;
  const detail = $('runner-detail');
  const request = scoped.bind(null, 'connections');
  const run = panelAction.bind(null, 'runner-status');
  const projectPanel = bindProject(ui, request, run, previewDispatch);
  const receipts = bindReceiptForms($, request, run);
  let dispatchPreview = null;

  function closeRunnerCredentials() {
    $('runner-credentials').open = false;
    $('runner-credentials').hidden = true;
    $('runner-key').textContent = '';
    $('runner-key').hidden = true;
  }

  function clearDispatch() {
    dispatchPreview = null;
    projectPanel.paint(null, null);
    $('runner-dispatch').disabled = true;
    $('runner-target').textContent = '正在核对工程会话…';
    $('runner-proposal').textContent = '正在核对草案…';
  }

  function paintDispatch({ draft, receiver, latest, project = null }) {
    // dispatchView 在监听已开启但无人等候时返回 receiver: null。
    const ready = receiver !== undefined;
    const canDispatch = Boolean(draft && receiver && !receiver.project);
    const sandbox = sandboxLabels[receiver?.sandbox] ?? '权限请在 DSH 核对';
    $('runner-state').textContent = receiver ? '接收方已就绪' : ready ? '已开启 · 等候接入' : '未开启';
    $('runner-start').hidden = ready;
    $('runner-stop').hidden = !ready;
    $('runner-refresh').hidden = false;
    $('runner-refresh').classList.toggle('primary', ready && !canDispatch);
    if (receiver) {
      const approval = receiver.approval === 'ask' ? '按需审批' : '不询问';
      $('runner-target').textContent = [receiver.directory, receiver.preset,
        sandbox + ' · ' + approval, '等候至 ' + time(receiver.until)].join('\n');
    } else {
      $('runner-target').textContent = ready ? '目前没有工程会话在等候。' : '此私聊没有打开接收端。';
    }
    $('runner-guide').textContent = receiver ? '请核对工作区和权限。'
      : ready ? '在已绑定的 DSH 会话输入 /qx-handoff receive，再回这里刷新。' : '打开接收端不会派发任务。';
    $('runner-proposal').textContent = draft
      ? draft.title + '\n' + draft.summary : '在桌面私聊里，请千星拟一项工程委托。';
    $('runner-proposal').classList.toggle('has-draft', Boolean(draft));
    if (latest !== undefined) receipts.latest(latest);
    dispatchPreview = canDispatch ? { id: draft.id, key: receiver.key } : null;
    $('runner-dispatch').disabled = !canDispatch;
    $('runner-dispatch').classList.toggle('primary', canDispatch);
    projectPanel.paint(project, receiver);
  }

  async function previewDispatch() {
    clearDispatch();
    const { result } = await request('dispatchView');
    paintDispatch(result);
    if (result.receiver === undefined) closeRunnerCredentials();
  }

  detail.addEventListener('qx-pane-open', () => run(previewDispatch));
  $('runner-refresh').onclick = () => run(previewDispatch);

  $('runner-dispatch').onclick = () => run(async () => {
    if (!dispatchPreview) return;
    const selected = dispatchPreview;
    const project = projectPanel.current();
    clearDispatch();
    $('runner-id').value = selected.id;
    $('runner-confirm-control').checked = false;
    const { result } = await request('dispatch', { ...selected, confirmOwner: true });
    paintDispatch({ receiver: null, latest: result, project });
    receipts.show(result);
  });

  $('runner-start').onclick = () => run(async () => {
    const { result } = await request('startRunner', { confirmRunner: true });
    paintDispatch({ receiver: null });
    $('runner-key').textContent = [
      'QX_DSH_HANDOFF_URL=' + result.url,
      'QX_DSH_HANDOFF_TOKEN=' + result.token,
      'QX_DSH_HANDOFF_SESSION=目标工程会话 ID',
      '独立 CLI 变量：QX_RUNNER_URL 和 QX_RUNNER_TOKEN',
    ].join('\n');
    $('runner-key').hidden = false;
    $('runner-credentials').hidden = false;
  }, '接收端已开启。没有派发任务。');

  $('runner-stop').onclick = () => run(async () => {
    await request('stopRunner');
    invalidateLocalProjectView();
    paintDispatch({});
    closeRunnerCredentials();
  }, '接收端已停止。');

  detail.addEventListener('qx-pane-close', () => {
    closeRunnerCredentials();
    $('runner-confirm-control').checked = false;
  });

  return function reset() {
    clearDispatch();
    receipts.reset();
    closeRunnerCredentials();
    detail.inert = false;
  };
}
