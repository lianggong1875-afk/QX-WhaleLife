/** 从已确认消息回执投影当前与历史对话模型状态的只读适配器；不读取模型正文、本机时钟序或前端活跃标签页。 */
// The original assistant event (or acknowledged QQ row) owns its receipt.
// This projection never reads model answers, clock order or the latest open tab.
import {createHash} from 'node:crypto';

export function modelLabel(value, provider) {
  if (typeof value !== 'string')return null;
  const name = value.trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ·._+/@:()（）-]{0,95}$/u.test(name) ||
      /:\/|\/\/|\.\.|(?:^|\b)(?:sk-|bearer |api[_-]?key\b)|\b\d{1,3}(?:\.\d{1,3}){3}\b/iu.test(name))return null;
  // 过滤包含 api_key 的异常模型标签，防止错误配置把凭据泄露进系统背景上下文。
  if (provider?.api_key && name.includes(provider.api_key))return null;
  return name;
}

export function modelSelection(provider, name = provider.name) {
  // The binding is compared locally; never include a routing identifier in a prompt.
  const receiver = createHash('sha256').update(JSON.stringify([provider.provider_id ?? provider.id,
    provider.protocol, provider.base_url, provider.proxy_url ?? ''])).digest('hex');
  return {name: modelLabel(name, provider), requested: modelLabel(provider.model, provider), receiver};
}

function receipt(row) {
  const at = typeof row.at === 'number' ? row.at : Date.parse(row.at);
  return {name: modelLabel(row.name), requested: modelLabel(row.requested), reported: modelLabel(row.reported),
    at: Number.isFinite(at) && Math.abs(at) <= 864e13 ? new Date(at).toISOString() : null};
}
function routeChanged(a, b) {
  return a.requested !== b.requested || !!(a.receiver && b.receiver && a.receiver !== b.receiver);
}
function difference(a, b) {
  if (a.reported && b.reported && a.reported !== b.reported)return '接入端实报变化';
  if (routeChanged(a, b))return a.reported && b.reported ? '请求变化、实报相同' : '请求变化、实报不全';
  return null;
}

// The report is only available *after* a reply. Never fill it with the request alias.
export function dialogueModel(selection, rows, failureAt = null) {
  const {name, requested} = selection, current = {name, requested};
  const last = rows.at(-1), latest = last ? receipt(last) : null;
  let change = null, previous = null, changedAt = null;
  for (let i = rows.length-1; i>0; i--) {
    change = difference(rows[i-1], rows[i]);
    if (change) {
      previous = receipt(rows[i-1]);
      changedAt = receipt(rows[i]).at;
      break;
    }
  }
  let status = 'active';
  if (!last) status = 'first';
  else if (routeChanged(last, selection)) status = 'pending';
  else if (last.name && name !== last.name) status = 'renamed';
  const selectionChange = status === 'pending' ? (last.requested !== requested ? '请求型号已调整' : '接入端已调整') :
    status === 'renamed' ? '配置更名' : null;
  return {current, latest, previous, change, changedAt, status, selectionChange, ...(failureAt ? {failureAt} : {})};
}

export function desktopModel(config, provider, id, history, lastFailure) {
  const display = config.models?.find(x => x.id === provider.model_id)?.name ?? null;
  const selected = modelSelection(provider, display);
  const rows = [];
  // Associate a late answer with its own initiating message. Never let it
  // supersede a newer request just because it finished later.
  const turns = new Map();
  for (const row of history) {
    if (row.session !== id || row.peer !== id || row.persona_id !== 'qx' || row.channel !== 'web' || row.account !== 'local' ||
       row.type !== 'message' || row.origin?.plugin !== 'core' || row.origin.channel !== 'web' || row.context_scope ||
       row.transient || row.context_policy?.history_enabled === false)continue;
    if (row.role === 'user' && row.id === row.qx_turn) {
      turns.set(row.id, rows.length);
      rows.push(null);
    } else if (row.role === 'assistant') {
      const event = row.qx_dialogue_model ?? (row.request_usage?.model ? {requested: row.request_usage.model} : null);
      if (!event)continue;
      const reply = {...event, at: row.ts};
      if (row.qx_turn) {
        const index = turns.get(row.qx_turn);
        if (index != null)rows[index] = reply;
      } else rows.push(reply);
    }
  }
  const receipts = rows.filter(Boolean);
  const state = dialogueModel(selected, receipts, lastFailure?.(id, provider));
  return {selected, state};
}

export function modelBackground(state, text) {
  if (!state)return null;
  const newReport = state.latest?.at === state.changedAt && state.change === '接入端实报变化' &&
    state.previous?.requested === state.latest.requested;
  if (state.status !== 'pending' && !newReport && !/(?:模型|什么版本|哪个版本|型号|换了.{0,3}(?:脑子|引擎)|\bmodel\b)/iu.test(text))return null;
  return {role: 'system', content: '【本次对话运行事实】current 是当前配置和本次请求；latest 是上次成功回答，previous 是该次变化前的回答。reported 仅指接入端实报，可能是别名；null 表示未知。pending 尚待成功，failureAt 是最近失败时间。新响应、底层版本与操作者均未确认。按需参考，平常自然接着聊。\n'+JSON.stringify(state)};
}
