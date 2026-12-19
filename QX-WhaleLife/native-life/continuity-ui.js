/** 连续性策略与表达样本前端面板，仅以纯文本节点渲染防注入；不处理原话检索与海马体，依赖父级传入的 api 回调。 */
// Text nodes only: historical dialogue and archive strings never become markup.
const IMPORTED_SOURCE_LABELS = {
  move: '手选样本',
  world: 'World',
  dsh: 'DSH',
  diary: '日记',
};

const HANDOFF_MODE_LABELS = {
  third: '事实',
  first: '第一人称',
  quotes: '含原话',
  guarded: '含过期标记',
};

export function createContinuityPanel(api, currentSession) {
  const $ = (id) => document.getElementById('continuity-' + id);
  const root = $('panel');
  const visible = () => !root.closest('[hidden]');
  const name = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  let epoch = 0;
  let policy = null;
  let fullFirst = false;
  let working = false;
  const buttons = () => [...root.querySelectorAll('button')];
  const label = (text, run) => {
    const node = name('button', text);
    node.type = 'button';
    node.onclick = run;
    return node;
  };

  function reset() {
    epoch++;
    policy = null;
    fullFirst = false;
    working = false;
    buttons().forEach((b) => {
      b.disabled = false;
    });
    for (const id of ['saved', 'receipts', 'rows', 'text', 'status', 'counts', 'imported']) {
      $(id).replaceChildren();
    }
    $('quick').hidden = true;
    $('examples').hidden = true;
    $('config').reset();
    $('examples').reset();
    $('import').reset();
  }

  function renderRows(rows) {
    $('examples').hidden = !rows.length;
    $('rows').replaceChildren(...rows.map((row) => {
      const li = name('li', '');
      const wrapped = name('label', '');
      wrapped.className = 'check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = row.id;
      const prefix = (row.source !== 'whalelife' ? '导入档案 · ' : '')
        + (row.role === 'user' ? '你：' : '千星：');
      wrapped.append(box, name('span', prefix + row.text));
      li.append(wrapped);
      if (row.source !== 'whalelife') {
        li.append(label('撤回此资料来源', () => mutate('retractExamples', { sourceId: row.sourceId }, '来源已撤回。')));
      }
      if (row.ts != null) {
        const timeText = typeof row.ts === 'number' ? new Date(row.ts).toLocaleString('zh-CN') : row.ts;
        li.append(name('small', timeText));
      }
      return li;
    }));
  }

  function state(result) {
    if (result.policy) {
      policy = result.policy;
      $('mode').value = policy.mode;
      $('samples').checked = policy.samples;
      $('cache').checked = policy.cache;
    }
    if (Object.hasOwn(result, 'fullFirst')) fullFirst = result.fullFirst;
    $('quick').hidden = policy?.mode !== 'native';
    $('full-first').textContent = fullFirst ? '本会话恢复原生发送' : '在本会话启用精简';
    if (result.counts) {
      const labels = ['身份', '当前状态', '交流', '长期记忆', '原档'];
      $('counts').textContent = labels.map((title, i) => title + ' ' + (result.counts['L' + i] ?? 0)).join(' · ');
    }
    if (Object.hasOwn(result, 'preview')) {
      $('text').textContent = result.preview?.text ?? '目前没有可预览的交接。';
    }
    if (result.rows) renderRows(result.rows);
    if (result.importedSources) {
      $('imported').replaceChildren(...result.importedSources.map((row) => {
        const sourceName = IMPORTED_SOURCE_LABELS[row.source] ?? row.source;
        const li = name('li', sourceName + ' · ' + row.total + ' 条记录 / ' + row.eligible + ' 条可选');
        li.append(label('撤回整份资料', () => mutate('retractExamples', { sourceId: row.sourceId }, '来源已撤回。')));
        return li;
      }));
    }
    if (result.samples) {
      $('saved').replaceChildren(...result.samples.map((row) => {
        const li = name('li', row.scene + ' · ' + (row.preference === 'like' ? '喜欢' : '不喜欢'));
        if (!row.revoked && !row.revokedAt && row.active !== false && row.status !== 'revoked') {
          li.append(label('移除样本', () => mutate('removeSample', { id: row.id }, '样本已撤销。')));
        }
        return li;
      }));
    }
    if (result.handoffs) {
      $('receipts').replaceChildren(...result.handoffs.map((row) => {
        const revoked = Boolean(row.revoked || row.revokedAt || row.status === 'revoked');
        const li = name('li', '交接 · ' + (HANDOFF_MODE_LABELS[row.mode] ?? '过往'));
        const actionLabel = revoked ? '恢复这份交接' : '撤回这份交接';
        const actionName = revoked ? 'restoreHandoff' : 'revokeHandoff';
        li.append(label(actionLabel, () => mutate(actionName, { id: row.id }, '交接状态已更新。')));
        return li;
      }));
    }
  }

  async function mutate(action, details = {}, ok = '') {
    const session = currentSession();
    if (working || !session || !visible()) return;
    const token = epoch;
    working = true;
    buttons().forEach((b) => {
      b.disabled = true;
    });
    try {
      const result = await api('continuity', { action, session, ...details });
      if (token !== epoch || !visible()) return;
      state(result);
      if (action === 'select') {
        $('rows').querySelectorAll('input:checked').forEach((box) => {
          box.checked = false;
        });
      }
      $('status').textContent = ok || (action === 'preview' ? '预览没有发送给模型。' : '');
    } catch (error) {
      if (token === epoch && visible()) $('status').textContent = error.message;
    } finally {
      if (token === epoch) {
        working = false;
        buttons().forEach((b) => {
          b.disabled = false;
        });
      }
    }
  }

  root.addEventListener('qx-pane-open', () => {
    if (visible()) void mutate('read');
  });
  root.addEventListener('qx-pane-close', () => {
    epoch++;
    working = false;
    buttons().forEach((b) => {
      b.disabled = false;
    });
  });

  $('config').onsubmit = (e) => {
    e.preventDefault();
    if (!policy) return;
    void mutate('setup', {
      policy: {
        revision: policy.revision,
        mode: $('mode').value,
        samples: $('samples').checked,
        cache: $('cache').checked,
        lean: policy.lean,
      },
    }, '设置已保存。');
  };

  $('full-first').onclick = () => {
    if (policy?.mode !== 'native') return;
    const message = fullFirst
      ? '本会话恢复为原生发送。'
      : '已为本会话选择精简；旧话足够长时生效。';
    void mutate('setFullFirst', { enabled: !fullFirst }, message);
  };

  $('refresh').onclick = () => mutate('refresh');
  $('preview').onclick = () => mutate('preview');

  $('import').onsubmit = async (e) => {
    e.preventDefault();
    const file = $('file').files[0];
    const my = epoch;
    if (!file || file.size > 800_000) {
      $('status').textContent = '请选择小于 800 KB 的本机文本文件。';
      return;
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (my !== epoch || !visible()) return;
      await mutate(
        'importExamples',
        { name: file.name, text, source: $('file-source').value },
        '已索引候选原话，尚未选择任何样本。',
      );
      if (my === epoch) $('import').reset();
    } catch {
      if (my === epoch) $('status').textContent = '不能读取文件，请使用 UTF-8 文本。';
    }
  };

  $('examples').onsubmit = (e) => {
    e.preventDefault();
    const ids = [...$('rows').querySelectorAll('input:checked')].map((box) => box.value);
    if (!ids.length) {
      $('status').textContent = '先勾选要保存的原话。';
      return;
    }
    void mutate('select', { ids, scene: $('scene').value, preference: $('like').value }, '样本已保存。');
  };

  return { reset };
}
