/** 时间线详情弹窗、收藏感想编辑（含并发版本校验）、修订版本与手动补记弹窗模块。 */

export function createTimelineModals({ $, el, api, refreshAll, saveUiState, setStatus, labels }) {
  const { CATEGORY_MAP, IMPORTANCE_LABELS, SUBJECT_LABELS, WORLD_LABELS } = labels;

  function appendDetailMeta(container, ev) {
    const dl = el('dl', '', 'tl-detail-meta');
    const pairs = [
      ['发生时间', ev.precision === 'instant' ? `${ev.dayKey} ${ev.timeLabel}` : (ev.occurredAt || '时间待确定')],
      ['分类', CATEGORY_MAP[ev.category] ?? ev.category],
      ['重要性', IMPORTANCE_LABELS[ev.importance] ?? ev.importance],
      ['来源', ev.source?.label || '生活档案'],
      ['归属主体', SUBJECT_LABELS[ev.subject] ?? ev.subject],
      ['场景界限', WORLD_LABELS[ev.world] || '现实'],
    ];
    if (ev.recordedAt) pairs.push(['首次记录', ev.recordedAt.slice(0, 16).replace('T', ' ')]);
    if (ev.importedAt) pairs.push(['导入时间', ev.importedAt.slice(0, 16).replace('T', ' ')]);
    if (ev.expiredAt) pairs.push(['失效/取代时间', ev.expiredAt.slice(0, 16).replace('T', ' ')]);

    for (const [k, v] of pairs) {
      const item = el('div');
      item.append(el('dt', k), el('dd', v));
      dl.append(item);
    }
    container.append(dl);
  }

  function buildMarkEditor(ev) {
    const section = el('section', '', 'tl-detail-section');
    section.append(el('h3', '收藏与个人感想'));
    const form = el('form', '', 'tl-form');
    form.style.padding = '0';

    const grid = el('div', '', 'tl-form-grid');
    const impLabel = el('label');
    impLabel.append(el('span', '重要性标记'));
    const impSelect = document.createElement('select');
    for (const [val, text] of [['', '恢复默认'], ['milestone', '里程碑'], ['important', '重要经历'], ['normal', '普通经历']]) {
      impSelect.add(new Option(text, val, false, ev.importance === val));
    }
    impLabel.append(impSelect);

    const pinLabel = el('label', '', 'tl-check tl-check-form');
    const pinBox = Object.assign(document.createElement('input'), { type: 'checkbox', checked: ev.pinned });
    pinLabel.append(pinBox, el('span', '收藏到重要时刻'));
    grid.append(impLabel, pinLabel);

    const noteLabel = el('label');
    noteLabel.append(el('span', '补充感想（留空保存可清除）'));
    const noteInput = Object.assign(document.createElement('textarea'), {
      rows: 2,
      maxLength: 600,
      value: ev.note ?? '',
      placeholder: '写下关于这段经历的感想或备注…',
    });
    noteLabel.append(noteInput);

    const feedback = el('p', '', 'tl-status');
    const saveBtn = Object.assign(el('button', '保存标记', 'primary'), { type: 'submit' });
    form.append(grid, noteLabel, feedback, saveBtn);

    let knownMarkUpdatedAt = ev.markUpdatedAt ?? null;
    form.onsubmit = async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      feedback.textContent = '正在保存…';
      delete feedback.dataset.kind;
      try {
        const res = await api('mark', {
          eventId: ev.id,
          pinned: pinBox.checked,
          importance: impSelect.value,
          note: noteInput.value,
          expectedUpdatedAt: knownMarkUpdatedAt,
        });
        knownMarkUpdatedAt = res.mark?.cleared ? null : (res.mark?.updatedAt ?? null);
        feedback.textContent = '已保存。';
        await refreshAll(true);
      } catch (err) {
        feedback.textContent = err.message;
        feedback.dataset.kind = 'error';
      } finally {
        saveBtn.disabled = false;
      }
    };
    section.append(form);
    return section;
  }

  function buildReviseSection(ev, history) {
    if (ev.source?.kind !== 'memory' || ev.status !== 'active') return null;
    const section = el('section', '', 'tl-detail-section');
    const details = document.createElement('details');
    details.append(el('summary', '修订这条认识（保留旧版本历史）'));
    const form = el('form', '', 'tl-form');
    form.style.padding = '.5rem 0 0';

    const textInput = Object.assign(document.createElement('textarea'), {
      rows: 2,
      maxLength: 512,
      required: true,
      value: ev.title,
    });
    const reasonInput = Object.assign(document.createElement('input'), {
      maxLength: 180,
      placeholder: '为什么改变了看法？（选填）',
    });
    const feedback = el('p', '', 'tl-status');
    const submit = Object.assign(el('button', '保存新版本', 'primary'), { type: 'submit' });
    const tLabel = el('label');
    tLabel.append(el('span', '新表述'), textInput);
    const rLabel = el('label');
    rLabel.append(el('span', '修订原因'), reasonInput);
    form.append(tLabel, rLabel, feedback, submit);

    form.onsubmit = async (e) => {
      e.preventDefault();
      submit.disabled = true;
      feedback.textContent = '正在保存新版本…';
      try {
        const res = await api('revise', {
          eventId: ev.id,
          text: textInput.value,
          reason: reasonInput.value || undefined,
          expectedVersion: history?.version,
        });
        await refreshAll(true);
        if (res.eventId) await openDetail(res.eventId);
      } catch (err) {
        feedback.textContent = err.message;
        feedback.dataset.kind = 'error';
      } finally {
        submit.disabled = false;
      }
    };
    details.append(form);
    section.append(details);
    return section;
  }

  async function openDetail(eventId) {
    const dialog = $('tl-detail-dialog');
    const body = $('tl-detail-body');
    $('tl-detail-kicker').textContent = '正在读取原始记录…';
    $('tl-detail-title').textContent = '';
    body.replaceChildren();
    if (!dialog.open) dialog.showModal();

    try {
      const { detail } = await api('read', { id: eventId });
      const ev = detail.event;
      $('tl-detail-kicker').textContent = `${ev.dayKey === 'unknown' ? '时间待确定' : ev.dayKey} · ${CATEGORY_MAP[ev.category] ?? ev.category}`;
      $('tl-detail-title').textContent = ev.title;

      if (detail.restricted) {
        body.append(el('p', detail.restricted, 'tl-status'));
      } else if (detail.body) {
        body.append(el('div', detail.body, 'tl-detail-text'));
      }

      appendDetailMeta(body, ev);

      const links = Object.entries(detail.links ?? {});
      if (links.length) {
        const linkLabels = {
          starmap: '在记忆星图查看 ↗',
          memory: '打开记忆管理 ↗',
          diary: '在日记页定位 ↗',
          letters: '打开私人信匣 ↗',
          notebook: '打开私人记录 ↗',
          gallery: '在相册查看原件 ↗',
          room: '打开小屋与菜圃 ↗',
          chat: '回到桌面对话 ↗',
          qq: '打开 QQ 控制台 ↗',
        };
        const linkRow = el('div', '', 'tl-detail-links');
        for (const [k, href] of links) {
          const a = el('a', linkLabels[k] ?? '查看原处 ↗');
          a.href = href;
          if (k === 'chat') a.target = '_top';
          a.onclick = () => saveUiState();
          linkRow.append(a);
        }
        body.append(linkRow);
      }

      if (detail.chatContext?.length) {
        const sec = el('section', '', 'tl-detail-section');
        sec.append(el('h3', '原始对话上下文'));
        const list = el('ul', '', 'tl-chat-list');
        for (const line of detail.chatContext) {
          const li = el('li');
          if (line.current) li.dataset.current = 'true';
          const stamp = line.at ? line.at.slice(0, 16).replace('T', ' ') : '';
          li.append(el('strong', `${line.speaker} · ${stamp}`), el('p', line.text));
          if (line.answer) li.append(el('p', `千星：${line.answer}`));
          else if (line.delivery) li.append(el('small', line.delivery));
          list.append(li);
        }
        sec.append(list);
        body.append(sec);
      }

      if (detail.history?.changes?.length) {
        const sec = el('section', '', 'tl-detail-section');
        sec.append(el('h3', '历史版本与变更记录'));
        const list = el('ul', '', 'tl-history-list');
        for (const c of detail.history.changes) {
          const stamp = c.at ? c.at.slice(0, 16).replace('T', ' ') : '';
          list.append(el('li', `${stamp} · ${c.reason || c.action}`));
        }
        sec.append(list);
        for (const pred of detail.history.predecessors ?? []) {
          const btn = el('button', `查看旧版本：${pred.text.slice(0, 52)}`);
          btn.type = 'button';
          btn.onclick = () => void openDetail(pred.id);
          sec.append(btn);
        }
        for (const succ of detail.history.successors ?? []) {
          const btn = el('button', `查看后续版本：${succ.text.slice(0, 52)}`);
          btn.type = 'button';
          btn.onclick = () => void openDetail(succ.id);
          sec.append(btn);
        }
        body.append(sec);
      }

      body.append(buildMarkEditor(ev));
      const reviseSection = buildReviseSection(ev, detail.history);
      if (reviseSection) body.append(reviseSection);

      const relatedItems = [...(detail.related?.linked ?? []), ...(detail.related?.sameDay ?? [])];
      if (relatedItems.length) {
        const sec = el('section', '', 'tl-detail-section');
        sec.append(el('h3', '相关与同日经历'));
        const list = el('ul', '', 'tl-related-list');
        const seen = new Set();
        for (const item of relatedItems) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          const li = el('li');
          const btn = el('button');
          btn.type = 'button';
          btn.append(el('span', item.title), el('span', item.dayKey === 'unknown' ? '待确定' : item.dayKey, 'tl-month-count'));
          btn.onclick = () => void openDetail(item.id);
          li.append(btn);
          list.append(li);
        }
        sec.append(list);
        body.append(sec);
      }
    } catch (err) {
      $('tl-detail-kicker').textContent = '未能读取详情';
      body.append(el('p', err.message, 'tl-status'));
    }
  }

  function bindAddDialog() {
    $('tl-detail-close').onclick = () => $('tl-detail-dialog').close();

    $('tl-add-open').onclick = () => {
      $('tl-add-form').reset();
      $('tl-add-status').textContent = '';
      $('tl-add-dialog').showModal();
      $('tl-add-text').focus();
    };

    $('tl-add-close').onclick = () => $('tl-add-dialog').close();
    $('tl-add-cancel').onclick = () => $('tl-add-dialog').close();

    $('tl-add-form').onsubmit = async (e) => {
      e.preventDefault();
      const statusEl = $('tl-add-status');
      const submit = $('tl-add-form').querySelector('button[type="submit"]');
      submit.disabled = true;
      statusEl.textContent = '正在保存到时间线…';
      delete statusEl.dataset.kind;
      try {
        await api('add', {
          title: $('tl-add-heading').value.trim() || undefined,
          text: $('tl-add-text').value.trim(),
          occurredAt: $('tl-add-date').value || null,
          kind: $('tl-add-kind').value,
          subject: $('tl-add-subject').value,
          world: $('tl-add-world').value,
          importance: $('tl-add-importance').value || null,
          pinned: $('tl-add-pinned').checked,
          note: $('tl-add-note').value.trim() || null,
        });
        $('tl-add-dialog').close();
        await refreshAll();
        setStatus('已补记到时间线。');
      } catch (err) {
        statusEl.textContent = err.message;
        statusEl.dataset.kind = 'error';
      } finally {
        submit.disabled = false;
      }
    };
  }

  return { openDetail, bindAddDialog };
}
