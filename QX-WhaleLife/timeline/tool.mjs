/** 注册千星自主时间线工具（qx_life_timeline）：支持按时间/主题回顾经历、展开原文、查关联、标重要/记感想、补记真实经历与修订认识；绝不每轮常驻注入全量时间线。 */
import { lifePermission, lifePermissionAllows } from '../migration/workspace-notes.mjs';
import { IMPORTANCE_LEVELS } from './store.mjs';
import { TIMELINE_CATEGORIES } from './projection.mjs';

const CATEGORY_LABELS = Object.freeze({
  origin: '来路',
  relationship: '关系',
  daily: '日常',
  creation: '创作',
  growth: '成长',
  memory: '记忆',
  diary: '日记',
  letter: '信件',
  commitment: '约定',
  thought: '念头',
  milestone: '里程碑',
  environment: '模型与环境',
});

const IMPORTANCE_LABELS = Object.freeze({
  milestone: '里程碑',
  important: '重要经历',
  normal: '普通经历',
  raw: '原始记录',
});

const PRECISION_LABELS = Object.freeze({
  instant: '精确时刻',
  day: '当天',
  month: '月份',
  range: '时间范围',
  unknown: '时间待确定',
});

const WORLD_LABELS = Object.freeze({
  real: '现实',
  virtual: '虚拟与小屋',
  dream: '梦境',
  creative: '创作设想',
});

const SUBJECT_LABELS = Object.freeze({
  owner: '千夏',
  persona: '千星',
  joint: '两人共同',
  'third-party': '他人',
});

const STATUS_LABELS = Object.freeze({
  active: '有效',
  completed: '已完成',
  cancelled: '已取消',
  superseded: '已有新版本取代',
  expired: '已过期',
  candidate: '待确认',
  open: '留着',
  deferred: '暂缓',
  abandoned: '已放下',
  faded: '已淡出',
  adopted: '已采纳',
  draft: '草稿',
  archived: '已归档',
});

function noExec(status, detail) {
  return { content: { 状态: '未执行', 说明: detail }, receipt: { status } };
}

function formatEventForModel(ev) {
  const out = {
    id: ev.id,
    日期: ev.dayKey === 'unknown' ? '时间待确定' : ev.dayKey,
    时间说明: ev.precision === 'instant' ? `${ev.dayKey} ${ev.timeLabel}` : ev.timeLabel,
    时间精度: PRECISION_LABELS[ev.precision] ?? '时间待确定',
    分类: CATEGORY_LABELS[ev.category] ?? ev.category,
    重要性: IMPORTANCE_LABELS[ev.importance] ?? ev.importance,
    标题: ev.title,
    来源: ev.source?.label || '生活档案',
    时期: ev.originEra === 'dsh' ? '旧家时期' : 'WhaleLife 时期',
    归属主体: SUBJECT_LABELS[ev.subject] ?? ev.subject,
    场景: WORLD_LABELS[ev.world] ?? ev.world,
    状态: STATUS_LABELS[ev.status] ?? ev.status,
  };
  if (ev.summary) out.摘要 = ev.summary;
  if (ev.importedAt && ev.originEra === 'dsh') out.导入时间 = ev.importedAt.slice(0, 10);
  if (ev.pinned) out.已标记重要收藏 = true;
  if (ev.note) out.个人感想 = ev.note;
  if (ev.certainty === 'uncertain') out.确定性 = '尚待确认';
  if (ev.hasHistory) out.有历史版本 = true;
  return out;
}

async function isTrustedPrivateSession(session, webSession, trusted) {
  return Boolean(
    session?.channel === 'web'
    && session.account === 'local'
    && session.personaId === 'qx'
    && !session.contextScope
    && session.origin?.channel === 'web'
    && webSession(session.id)
    && session.id === await trusted(),
  );
}

const timelineSchema = {
  type: 'object',
  required: ['action'],
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'search', 'read', 'related', 'mark', 'add', 'revise'],
      description: 'list 按时间浏览；search 按关键词/分类/日期检索；read 展开单条原文与修订历史；related 查同日及关联事件；mark 标记重要/取消标记/写感想；add 补记真实经历或感想；revise 修订已有认识。',
    },
    mode: {
      type: 'string',
      enum: ['life', 'important', 'all'],
      description: '视图范围：life 生活时间线（默认），important 重要时刻，all 完整记录。',
    },
    query: { type: 'string', maxLength: 160, description: '搜索关键词。' },
    id: { type: 'string', maxLength: 200, description: '时间线事件 id（如 mem:...、pdiary:...、art:...、letter:...）。' },
    date: { type: 'string', maxLength: 20, description: '精确日期 YYYY-MM-DD，或 unknown 查看时间待确定记录。' },
    from: { type: 'string', maxLength: 20, description: '起始日期 YYYY-MM-DD。' },
    to: { type: 'string', maxLength: 20, description: '截止日期 YYYY-MM-DD。' },
    category: { type: 'string', enum: TIMELINE_CATEGORIES, description: '事件分类。' },
    sort: { type: 'string', enum: ['desc', 'asc'], description: 'desc 最新在前（默认），asc 最早在前（查最早记录/第一次发生时用 asc）。' },
    includeHistory: { type: 'boolean', description: '是否包含已修订/过期/已取消的历史记录。' },
    subject: { type: 'string', enum: ['owner', 'persona', 'joint', 'third-party'] },
    world: { type: 'string', enum: ['real', 'virtual', 'dream', 'creative'] },
    certainty: { type: 'string', enum: ['stated', 'uncertain'] },
    kind: { type: 'string', enum: ['event', 'history', 'relationship', 'commitment', 'preference', 'identity', 'state'] },
    title: { type: 'string', maxLength: 120, description: '补记事件标题。' },
    text: { type: 'string', maxLength: 512, description: '补记正文或修订后的新认识。' },
    occurredAt: { type: 'string', maxLength: 40, description: '发生日期（YYYY-MM-DD、YYYY-MM 或精确时间）；不确定可省略。' },
    importance: { type: 'string', enum: [...IMPORTANCE_LEVELS, ''], description: '重要性级别；传空字符串清除自定义级别。' },
    pinned: { type: 'boolean', description: '收藏/标记为重要时刻（true 或 false）。' },
    note: { type: 'string', maxLength: 600, description: '个人感想或补充备注；传空字符串清除。' },
    reason: { type: 'string', maxLength: 180, description: '修订旧认识的原因。' },
    offset: { type: 'integer', minimum: 0, maximum: 100000 },
    limit: { type: 'integer', minimum: 1, maximum: 30 },
  },
};

const timelineDescription =
  '查阅和维护千星自己的人生时间线，按时间、日期、分类或关键词回顾从最早记录到今天的经历、日记、画作、信件、约定与搬家里程碑，并可打开原文、标记重要时刻、写下感想、补记真实经历或修正旧认识。' +
  '查最早记录或“第一次”请用 action=list 或 search 配合 sort=asc；需要细节必须用 action=read 打开原文，切勿凭标题猜测。';

export function registerTimelineTool({
  ctx,
  dataRoot,
  timeline,
  cycle,
  toolTurns,
  trusted,
  webSession,
  letterPolicy,
  warn,
}) {
  return ctx.tools.registerTransient({
    name: 'qx_life_timeline',
    description: timelineDescription,
    schema: timelineSchema,
    danger: 'safe',
    async run(args, session) {
      const signal = session?.signal;
      try {
        if (!await isTrustedPrivateSession(session, webSession, trusted)) {
          return noExec('out-of-scope', '仅限千星在本机桌面私聊中查阅或维护自己的人生时间线。');
        }
        signal?.throwIfAborted();
        const action = args?.action;
        const isWrite = ['mark', 'add', 'revise'].includes(action);
        const requiredPerm = isWrite ? 'workspace' : 'read-only';
        if (!lifePermissionAllows(await lifePermission(dataRoot, signal), requiredPerm)) {
          return noExec('permission-denied', isWrite ? '当前为仅可查看模式，未写入时间线更改。' : '当前权限不足。');
        }

        const turn = toolTurns?.get(session.id) ?? null;
        if (!isWrite && (turn?.paused || cycle?.recallPaused?.())) {
          return noExec('recall-paused', '记忆召回当前已暂停；暂停期间暂不翻阅过往时间线。');
        }
        if (!isWrite && turn?.refuseAll) {
          return noExec('owner-opt-out', '主人这一轮明确不想翻阅旧事；这条限制只对本轮有效。');
        }

        if (action === 'list' || action === 'search') {
          const res = timeline.list({
            mode: args.mode ?? 'life',
            query: args.query ?? '',
            date: args.date ?? '',
            from: args.from ?? '',
            to: args.to ?? '',
            category: args.category ?? '',
            sort: args.sort ?? 'desc',
            includeHistory: args.includeHistory === true,
            subject: args.subject ?? '',
            world: args.world ?? '',
            offset: args.offset ?? 0,
            limit: Math.min(20, args.limit ?? 12),
          });
          const cal = timeline.calendar({ mode: args.mode ?? 'life', includeHistory: args.includeHistory === true });
          return {
            content: {
              总计: res.total,
              时间范围: cal.earliestDay && cal.latestDay ? `${cal.earliestDay} 至 ${cal.latestDay}` : '暂无带日期的记录',
              待确定时间条数: cal.unknownCount,
              还有更多: res.hasMore,
              条目: res.items.map(formatEventForModel),
              ...(res.items.length
                ? { 提示: '若需准确细节，请用 action=read 传对应 id 查阅原文，不要凭标题脑补。' }
                : { 提示: '当前条件下没有命中记录；可放宽时间范围、切换 mode=all 或如实说明资料不足。' }),
            },
            receipt: { action, count: res.items.length, total: res.total },
          };
        }

        if (action === 'read') {
          if (typeof args.id !== 'string' || !args.id.trim()) {
            return noExec('invalid-id', '请提供要展开原文的事件 id。');
          }
          let letterAccess = turn?.letterAccess ?? null;
          if (!letterAccess && letterPolicy) {
            try { letterAccess = await letterPolicy.access(session.id); } catch { letterAccess = null; }
          }
          const detail = timeline.read(args.id.trim(), {
            letterAccess,
            recallPaused: Boolean(turn?.paused || cycle?.recallPaused?.()),
          });
          if (!detail) return noExec('not-found', '找不到这条时间线事件，可能已被撤回。');
          if (detail.restricted) return noExec('restricted', detail.restricted);
          const content = {
            事件: formatEventForModel(detail.event),
            原文内容: detail.body || '该条目没有附带更长正文。',
          };
          if (detail.history?.changes?.length) {
            content.修订历史 = detail.history.changes.map((c) => ({
              时间: c.at ? c.at.slice(0, 16).replace('T', ' ') : '未知',
              动作: c.action,
              说明: c.reason,
            }));
          }
          if (detail.history?.predecessors?.length) {
            content.曾被替代的旧版本 = detail.history.predecessors.map((p) => p.text).filter(Boolean);
          }
          if (detail.chatContext?.length) {
            content.原始对话片段 = detail.chatContext.map((m) => ({
              发言者: m.speaker,
              时间: m.at ? m.at.slice(0, 16).replace('T', ' ') : '',
              内容: m.text,
              ...(m.answer ? { 千星回复: m.answer } : {}),
            }));
          }
          if (detail.related?.sameDay?.length) {
            content.同日相关经历 = detail.related.sameDay.slice(0, 5).map(formatEventForModel);
          }
          return { content, receipt: { action, id: detail.event.id } };
        }

        if (action === 'related') {
          const anchor = (typeof args.id === 'string' && args.id.trim())
            || (typeof args.date === 'string' && args.date.trim());
          if (!anchor) return noExec('invalid-anchor', '请提供事件 id 或日期（YYYY-MM-DD）来查找关联经历。');
          const rel = timeline.related(anchor, { limit: Math.min(20, args.limit ?? 10) });
          return {
            content: {
              ...(rel.anchor ? { 当前事件: formatEventForModel(rel.anchor) } : {}),
              日期: rel.dayKey === 'unknown' ? '时间待确定' : rel.dayKey,
              同日经历: rel.sameDay.map(formatEventForModel),
              直接关联: rel.linked.map(formatEventForModel),
            },
            receipt: { action, sameDay: rel.sameDay.length, linked: rel.linked.length },
          };
        }

        if (action === 'mark') {
          if (typeof args.id !== 'string' || !args.id.trim()) {
            return noExec('invalid-id', '标记重要或补充感想需要提供事件 id。');
          }
          const saved = timeline.mark({
            eventId: args.id.trim(),
            pinned: args.pinned,
            importance: args.importance,
            note: args.note,
            actor: 'persona',
          });
          return {
            content: {
              状态: '已更新标记',
              事件: saved.event ? formatEventForModel(saved.event) : { id: args.id.trim() },
            },
            receipt: { action, id: args.id.trim() },
          };
        }

        if (action === 'add') {
          if (typeof args.text !== 'string' || !args.text.trim()) {
            return noExec('invalid-text', '补记时间线事件需要填写具体经历内容 text。');
          }
          const saved = timeline.add({
            title: args.title,
            text: args.text,
            kind: args.kind ?? 'event',
            occurredAt: args.occurredAt ?? null,
            subject: args.subject ?? 'persona',
            world: args.world ?? 'real',
            certainty: args.certainty ?? 'stated',
            importance: args.importance || null,
            pinned: args.pinned === true,
            note: args.note ?? null,
            actor: 'persona',
          });
          return {
            content: {
              状态: saved.inserted ? '已记入时间线' : '时间线中已有相同记录',
              事件: saved.event ? formatEventForModel(saved.event) : { id: saved.eventId },
            },
            receipt: { action, id: saved.eventId, inserted: saved.inserted },
          };
        }

        if (action === 'revise') {
          if (typeof args.id !== 'string' || !args.id.trim() || typeof args.text !== 'string' || !args.text.trim()) {
            return noExec('invalid-revise', '修订旧认识需要提供原事件 id 与新内容 text。');
          }
          const saved = timeline.revise({
            eventId: args.id.trim(),
            text: args.text,
            reason: args.reason || '千星主动修正之前的认识',
          });
          return {
            content: {
              状态: '已修订并保留历史版本',
              原事件: saved.previousEventId,
              新事件: saved.event ? formatEventForModel(saved.event) : { id: saved.eventId },
            },
            receipt: { action, id: saved.eventId },
          };
        }

        return noExec('invalid-action', '不支持的时间线操作。');
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') {
          return noExec('aborted', '本轮已结束或被中断。');
        }
        warn?.('时间线工具执行未完成：' + (error instanceof Error ? error.message : String(error)));
        return noExec('failed', error instanceof Error ? error.message : '时间线操作暂时不可用，请稍后重试。');
      }
    },
  });
}
