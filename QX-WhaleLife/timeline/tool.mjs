/** 注册千星自主时间线工具（qx_life_timeline）：以自然低表单味的回包支持回顾经历、读原文、查关联、珍藏记感想、补记与修订；绝不每轮常驻注入全量时间线。 */
import { lifePermission, lifePermissionAllows } from '../migration/workspace-notes.mjs';
import { IMPORTANCE_LEVELS } from './store.mjs';
import { TIMELINE_CATEGORIES } from './projection.mjs';

const HUMAN_KIND = Object.freeze({
  origin: '来路',
  relationship: '两人之间',
  creation: '作品',
  growth: '成长',
  diary: '日记',
  letter: '信',
  commitment: '约定',
  thought: '念头',
  milestone: '大日子',
  environment: '环境变化',
});

function noExec(status, detail) {
  return { content: { 未执行: detail }, receipt: { status } };
}

function formatWhen(ev) {
  if (ev.precision === 'unknown' || ev.dayKey === 'unknown') return '时间还没记清';
  if (ev.precision === 'instant' && ev.timeLabel) return `${ev.dayKey} ${ev.timeLabel}`;
  if (ev.precision === 'month') return ev.timeLabel || ev.dayKey;
  if (ev.precision === 'range') return ev.occurredAt || ev.dayKey;
  return ev.dayKey;
}

/**
 * 面向模型的极简自然事件摘要：
 * 常态信息（现实、有效、普通）默认省略，绝不吐“归属主体 / 场景:现实 / 时期 / 时间精度 / 重要性”等后台表单字段，
 * 仅在梦境、创作设想、取消、旧版本、待确认或跨搬家导入等真正需要区分边界时轻声提醒。
 */
function formatEventForModel(ev) {
  const out = {
    id: ev.id,
    时间: formatWhen(ev),
    事: ev.title,
  };
  const kind = HUMAN_KIND[ev.category];
  if (kind) out.属于 = kind;
  if (ev.summary && ev.summary !== ev.title) out.片段 = ev.summary;
  if (ev.note) out.感想 = ev.note;
  const kept = [];
  if (ev.pinned) kept.push('珍藏');
  if (ev.importance === 'milestone') kept.push('大日子');
  else if (ev.importance === 'important') kept.push('重要');
  if (kept.length) out.标记 = kept.join('、');

  const caveats = [];
  if (ev.world === 'dream') caveats.push('这是梦里的事，不是现实发生过');
  else if (ev.world === 'creative' && ev.category !== 'creation') caveats.push('这是创作设想，不是现实发生过');
  else if (ev.world === 'virtual') caveats.push('这是小屋里的日常');
  if (ev.certainty === 'uncertain') caveats.push('当时还没完全确定');
  if (ev.status === 'cancelled') caveats.push('这件事后来取消了');
  else if (ev.status === 'superseded') caveats.push('后来换了新说法，这是旧版本');
  else if (ev.status === 'expired') caveats.push('这条已经过期');
  if (ev.originEra === 'dsh' && ev.importedAt && ev.category === 'letter') {
    caveats.push(`旧家带过来的，${ev.importedAt.slice(0, 10)} 搬家时收进来`);
  }
  if (caveats.length) out.留意 = caveats.join('；');
  if (ev.hasHistory) out.有旧版本 = true;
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
      description: 'list 按时间翻看；search 按关键词/分类/日期找；read 打开单条正文与修订记录；related 看同日与相关旧事；mark 珍藏/取消珍藏或记感想；add 记下真实经历；revise 改写旧认识。',
    },
    mode: {
      type: 'string',
      enum: ['life', 'important', 'all'],
      description: '范围：life 日常主线（默认），important 重要片段，all 含原始聊天记录。',
    },
    query: { type: 'string', maxLength: 160, description: '搜索关键词。' },
    id: { type: 'string', maxLength: 200, description: '事件 id（如 mem:...、pdiary:...、art:...、letter:...）。' },
    date: { type: 'string', maxLength: 20, description: '日期 YYYY-MM-DD，或 unknown 查看时间待确定记录。' },
    from: { type: 'string', maxLength: 20, description: '起始日期 YYYY-MM-DD。' },
    to: { type: 'string', maxLength: 20, description: '截止日期 YYYY-MM-DD。' },
    category: { type: 'string', enum: TIMELINE_CATEGORIES, description: '按分类筛选。' },
    sort: { type: 'string', enum: ['desc', 'asc'], description: 'desc 最新在前（默认），asc 最早在前（查最早或“第一次”时用 asc）。' },
    includeHistory: { type: 'boolean', description: '是否一并看旧版本或已取消的记录。' },
    subject: { type: 'string', enum: ['owner', 'persona', 'joint', 'third-party'] },
    world: { type: 'string', enum: ['real', 'virtual', 'dream', 'creative'] },
    certainty: { type: 'string', enum: ['stated', 'uncertain'] },
    kind: { type: 'string', enum: ['event', 'history', 'relationship', 'commitment', 'preference', 'identity', 'state'] },
    title: { type: 'string', maxLength: 120, description: '简短标题。' },
    text: { type: 'string', maxLength: 512, description: '要记下的具体经历，或修订后的新表述。' },
    occurredAt: { type: 'string', maxLength: 40, description: '发生日期（YYYY-MM-DD、YYYY-MM 或精确时间）；不确定就留空。' },
    importance: { type: 'string', enum: [...IMPORTANCE_LEVELS, ''], description: '重要程度；留空字符串恢复默认。' },
    pinned: { type: 'boolean', description: '是否珍藏（true 或 false）。' },
    note: { type: 'string', maxLength: 600, description: '自己的感想；留空字符串清除。' },
    reason: { type: 'string', maxLength: 180, description: '改写旧认识的原因。' },
    offset: { type: 'integer', minimum: 0, maximum: 100000 },
    limit: { type: 'integer', minimum: 1, maximum: 30 },
  },
};

const timelineDescription =
  '翻看和记下千星自己过往经历的时间线（日记、画、信、约定、搬家与旧事）。' +
  '查最早或“第一次”用 list/search 配 sort=asc；要看信或日记细节用 read 读正文，别靠标题猜。' +
  '回话时像平常聊天一样自然说起，不要把工具字段名或分类、现实/虚拟、收藏等后台标签原样念出来。';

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
          return noExec('out-of-scope', '只在本机桌面私聊里翻看或记下自己的时间线。');
        }
        signal?.throwIfAborted();
        const action = args?.action;
        const isWrite = ['mark', 'add', 'revise'].includes(action);
        const requiredPerm = isWrite ? 'workspace' : 'read-only';
        if (!lifePermissionAllows(await lifePermission(dataRoot, signal), requiredPerm)) {
          return noExec('permission-denied', isWrite ? '现在是只读模式，没改时间线。' : '当前权限不足。');
        }

        const turn = toolTurns?.get(session.id) ?? null;
        if (!isWrite && (turn?.paused || cycle?.recallPaused?.())) {
          return noExec('recall-paused', '回忆功能现在暂停着，暂不翻看旧事。');
        }
        if (!isWrite && turn?.refuseAll) {
          return noExec('owner-opt-out', '这一轮千夏不想翻旧事，只在这一轮生效。');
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
          const content = {
            共找到: res.total,
            时间跨度: cal.earliestDay && cal.latestDay ? `${cal.earliestDay} 到 ${cal.latestDay}` : '还没有带日期的记录',
            条目: res.items.map(formatEventForModel),
          };
          if (cal.unknownCount > 0) content.未写日期条数 = cal.unknownCount;
          if (res.hasMore) content.还有更多 = true;
          if (!res.items.length) content.说明 = '这个条件下面没翻到记录。';
          return {
            content,
            receipt: { action, count: res.items.length, total: res.total },
          };
        }

        if (action === 'read') {
          if (typeof args.id !== 'string' || !args.id.trim()) {
            return noExec('invalid-id', '需要指定要打开的事件 id。');
          }
          let letterAccess = turn?.letterAccess ?? null;
          if (!letterAccess && letterPolicy) {
            try { letterAccess = await letterPolicy.access(session.id); } catch { letterAccess = null; }
          }
          const detail = timeline.read(args.id.trim(), {
            letterAccess,
            recallPaused: Boolean(turn?.paused || cycle?.recallPaused?.()),
          });
          if (!detail) return noExec('not-found', '找不到这条记录，可能已经撤回。');
          if (detail.restricted) return noExec('restricted', detail.restricted);
          const content = {
            记录: formatEventForModel(detail.event),
          };
          if (detail.body && detail.body.trim() && detail.body.trim() !== detail.event.title.trim()) {
            content.正文 = detail.body;
          } else if (detail.body) {
            content.正文 = detail.body;
          }
          if (detail.history?.changes?.length > 1) {
            content.改写经过 = detail.history.changes.map((c) => ({
              时间: c.at ? c.at.slice(0, 16).replace('T', ' ') : '未知',
              说明: c.reason || c.action,
            }));
          }
          if (detail.history?.predecessors?.length) {
            content.早先的说法 = detail.history.predecessors.map((p) => p.text).filter(Boolean);
          }
          if (detail.chatContext?.length) {
            content.当时对话 = detail.chatContext.map((m) => ({
              谁: m.speaker,
              时间: m.at ? m.at.slice(0, 16).replace('T', ' ') : '',
              话: m.text,
              ...(m.answer ? { 回复: m.answer } : {}),
            }));
          }
          if (detail.related?.sameDay?.length) {
            content.那天的其他事 = detail.related.sameDay.slice(0, 5).map(formatEventForModel);
          }
          return { content, receipt: { action, id: detail.event.id } };
        }

        if (action === 'related') {
          const anchor = (typeof args.id === 'string' && args.id.trim())
            || (typeof args.date === 'string' && args.date.trim());
          if (!anchor) return noExec('invalid-anchor', '需要事件 id 或日期（YYYY-MM-DD）才能找相关旧事。');
          const rel = timeline.related(anchor, { limit: Math.min(20, args.limit ?? 10) });
          return {
            content: {
              ...(rel.anchor ? { 这条记录: formatEventForModel(rel.anchor) } : {}),
              那天: rel.dayKey === 'unknown' ? '时间还没记清' : rel.dayKey,
              同日其他事: rel.sameDay.map(formatEventForModel),
              相关联: rel.linked.map(formatEventForModel),
            },
            receipt: { action, sameDay: rel.sameDay.length, linked: rel.linked.length },
          };
        }

        if (action === 'mark') {
          if (typeof args.id !== 'string' || !args.id.trim()) {
            return noExec('invalid-id', '需要指定要标记的事件 id。');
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
              改好了: true,
              记录: saved.event ? formatEventForModel(saved.event) : { id: args.id.trim() },
            },
            receipt: { action, id: args.id.trim() },
          };
        }

        if (action === 'add') {
          if (typeof args.text !== 'string' || !args.text.trim()) {
            return noExec('invalid-text', '补记经历需要写清楚发生了什么（text）。');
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
              记下了: saved.inserted,
              ...(saved.inserted ? {} : { 说明: '这条之前已经记过了' }),
              记录: saved.event ? formatEventForModel(saved.event) : { id: saved.eventId },
            },
            receipt: { action, id: saved.eventId, inserted: saved.inserted },
          };
        }

        if (action === 'revise') {
          if (typeof args.id !== 'string' || !args.id.trim() || typeof args.text !== 'string' || !args.text.trim()) {
            return noExec('invalid-revise', '改写旧认识需要提供原记录 id 和新内容 text。');
          }
          const saved = timeline.revise({
            eventId: args.id.trim(),
            text: args.text,
            reason: args.reason || '千星更新了之前的看法',
          });
          return {
            content: {
              改好了: true,
              原记录id: saved.previousEventId,
              新记录: saved.event ? formatEventForModel(saved.event) : { id: saved.eventId },
            },
            receipt: { action, id: saved.eventId },
          };
        }

        return noExec('invalid-action', '不支持这个操作。');
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') {
          return noExec('aborted', '这一轮中断了。');
        }
        warn?.('时间线工具执行未完成：' + (error instanceof Error ? error.message : String(error)));
        return noExec('failed', error instanceof Error ? error.message : '时间线暂时没打开，稍后再试。');
      }
    },
  });
}
