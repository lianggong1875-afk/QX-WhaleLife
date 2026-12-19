/** 维护当前世界的分页游标和加载状态，不读写星图选中状态或画布。 */
export function showMemoryPages(status, data, { isCurrent, commit }) {
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'gl-btn';
  more.style.marginLeft = '8px';

  function render(failed) {
    const count = data.memory.length + data.diary.length + data.wiki.length + data.notes.length;
    status.textContent = data.coverage === 'partial'
      ? '部分来源未读到 · 已载入 ' + count + ' 条'
      : count ? '已载入 ' + count + ' 条记忆' : '这个世界还没有记忆';
    if (Object.values(data.pagination.nextOffsets).some(offset => offset !== null)) {
      more.textContent = failed ? '重试加载' : '加载更多';
      status.append(failed ? ' · 加载更多失败 ' : ' · 仅展示部分资料 ', more);
    } else if (data.truncated) {
      status.append(' · 仅展示近期资料');
    }
  }

  more.onclick = async () => {
    if (!isCurrent()) return;
    more.disabled = true;
    // 只有整批读取成功，才推进游标并更新图。
    const nextOffsets = { ...data.pagination.nextOffsets };
    const next = { ...data, pagination: { ...data.pagination, nextOffsets }, truncated: false };
    try {
      for (const [kind, offset] of Object.entries(nextOffsets)) {
        if (offset === null) continue;
        const query = new URLSearchParams({ world: data.world, kind, offset });
        const response = await fetch('./data.json?' + query, { cache: 'no-store' });
        if (!response.ok) throw new Error('读取分页失败：HTTP ' + response.status);
        const page = await response.json();
        if (!isCurrent()) return;
        next[kind] = data[kind].concat(page[kind]);
        nextOffsets[kind] = page.pagination.nextOffsets[kind];
        next.truncated ||= page.truncated;
        if (page.coverage === 'partial') next.coverage = 'partial';
      }
    } catch {
      if (isCurrent()) render(true);
      return;
    } finally {
      more.disabled = false;
    }
    data = next;
    commit(data);
    render(false);
  };
  render(false);
}
