// The scene uses categorical World facts only. Never infer a pose from private text.
const crops = {
  empty: '菜圃空闲', sprout: '菜圃育苗中', growing: '作物生长中', thirsty: '菜圃需要浇水', ripe: '菜圃可以收获',
};

export function scenePresence({
  state, due, plannedAt, timeZone, reviewed, completed, recallPaused, rhythm, garden, plant, kitchen,
}) {
  let kind = 'living';
  let activity = '空闲';
  if (state === 'paused') activity = '生活已暂停';
  else if (state === 'quiet') {
    kind = 'sofa';
    activity = '安静时段';
  } else if (state !== 'available') throw Error('无法读取千星生活状态');
  else if (rhythm === 'resting') {
    kind = 'sofa';
    activity = '休息中';
  } else if (due) {
    kind = 'desk';
    activity = '有约定到期，等待确认';
  } else if (rhythm === 'reading') {
    kind = 'desk';
    activity = '正在阅读';
  } else if (rhythm === 'active' || rhythm === 'due') {
    kind = 'desk';
    activity = rhythm === 'active' ? '正在进行生活活动' : '生活活动已到时间';
  } else if (kitchen === 'cooking' || kitchen === 'ready') {
    kind = kitchen === 'ready' ? 'meal' : 'cook';
    activity = kitchen === 'ready' ? '饭菜已好，等待用餐' : '正在做饭';
  } else if (rhythm === 'paused') {
    kind = 'sofa';
    activity = '活动已暂停';
  } else if (rhythm === 'planned') {
    kind = 'window';
    activity = '已有生活活动安排';
  } else if (garden === 'thirsty' || garden === 'ripe') {
    kind = 'garden';
    activity = '在庭院看望菜圃';
  } else if (reviewed) {
    kind = 'window';
    activity = '今天已有生活回顾';
  } else if (completed) {
    kind = 'sofa';
    activity = '今天有已确认完成的约定';
  } else if (plannedAt !== null) {
    kind = 'window';
    activity = '等待下一项安排';
  }
  const time = plannedAt === null ? '' : new Date(plannedAt).toLocaleString('zh-CN', {
    timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  return {
    home: true, activityKind: kind, activity, sleep: 'awake', reading: rhythm === 'reading',
    location: ({ garden: '庭院', cook: '厨房', meal: '餐厅', desk: '书房' })[kind] ?? '客厅',
    waitMeal: kind === 'meal',
    plot: garden ? { ...plant, thirsty: garden === 'thirsty' } : null,
    summary: [
      activity, crops[garden], due && kind !== 'desk' && '有约定待确认',
      kitchen === 'ready' && kind !== 'meal' && '饭菜已好',
      kitchen === 'cooking' && kind !== 'cook' && '锅里正在烹饪',
      time && '下次约定 ' + time, reviewed && '日记可查看', recallPaused && '记忆召回已暂停',
    ].filter(Boolean).join(' · '),
  };
}

export async function readPresence(signal) {
  const response = await fetch('/plugins/qx-life/room-snapshot', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ view: 'home' }), cache: 'no-store', signal,
  });
  if (!response.ok) throw Error('请打开千星私聊');
  return scenePresence(await response.json());
}

// The same keys drive the Home editor, its set-device validation and resident destinations.
export const furnitureRoles = {
  desk: ['reading', '阅读与进度', '阅读'],
  cook: ['kitchen', '做饭与用餐', '做饭'],
  meal: ['kitchen', '做饭与用餐', '用餐'],
  sofa: ['rest', '休息与继续', '休息'],
};

export function furnitureAction(role) {
  return Object.hasOwn(furnitureRoles, role) ? furnitureRoles[role].slice(0, 2) : null;
}

export function openGarden(locate, importModel) {
  openPanel('garden', '菜圃与存档', locate, importModel);
}

export function openPanel(view, name, locate, importModel) {
  const panel = document.createElement('dialog');
  panel.className = 'ui-sheet';
  panel.setAttribute('aria-label', name);
  const header = document.createElement('header');
  const title = document.createElement('h2');
  title.textContent = name;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '回到房间';
  close.onclick = () => panel.close();
  header.append(title);
  if (locate) {
    const focus = document.createElement('button');
    focus.id = 'qx-locate-plot';
    focus.textContent = '查看庭院';
    focus.onclick = () => { panel.close(); locate(); };
    const upload = document.createElement('button');
    upload.type = 'button';
    upload.id = 'qx-import-crop';
    upload.textContent = '导入 GLB';
    upload.onclick = () => { panel.close(); importModel(); };
    header.append(focus, upload);
  }
  header.append(close);
  const frame = document.createElement('iframe');
  frame.title = name;
  frame.src = '/plugins/qx-life/assets.html#' + view;
  frame.style.cssText = 'width:100%;height:65dvh;border:0;display:block';
  panel.append(header, frame);
  document.body.append(panel);
  panel.onclose = () => panel.remove();
  panel.showModal();
}

export function openLife(view) {
  const anchor = view === 'schedule' ? 'schedule-heading' : view;
  location.assign('/plugins/qx-life/life.html#' + anchor);
}
