// The scene uses categorical World facts only. Never infer a pose from private text.
const crops = {
  empty: '菜圃空闲', sprout: '菜圃育苗中', growing: '作物生长中', thirsty: '菜圃需要浇水', ripe: '菜圃可以收获',
};

export function scenePresence({
  state, due, plannedAt, timeZone, reviewed, completed, recallPaused, rhythm, garden,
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
  } else if (rhythm === 'active' || rhythm === 'due') {
    kind = 'desk';
    activity = rhythm === 'active' ? '正在进行生活活动' : '生活活动已到时间';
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
    activityKind: kind, location: kind === 'garden' ? '庭院' : '客厅', activity, sleep: 'awake',
    summary: [
      activity, crops[garden], due && kind !== 'desk' && '有约定待确认',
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

export function openGarden() {
  const panel = document.createElement('dialog');
  panel.className = 'ui-sheet';
  panel.setAttribute('aria-label', '千星菜圃');
  const header = document.createElement('header');
  const title = document.createElement('h2');
  title.textContent = '千星菜圃';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '回到房间';
  close.onclick = () => panel.close();
  header.append(title, close);
  const frame = document.createElement('iframe');
  frame.title = '菜圃与存档';
  frame.src = '/plugins/qx-life/assets.html#garden';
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
