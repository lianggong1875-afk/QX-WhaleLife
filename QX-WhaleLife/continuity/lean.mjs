/** 日常闲聊请求的工程提示词瘦身过滤器，仅在非工程对话中将冗长工具执行段替换为精简提示；不修改工具权限或模型参数。 */
export const LEGACY_TOOL_GUIDANCE =
  '【工具执行】只在有需要且获准时使用。复用已有结果，不盲目重试结果未知的操作，未执行不说已完成。';
const TASK =
  /\b(?:git|codex|dsh|mcp|npm|pnpm|pytest|sdk|api|pr)\b|(?:开发|调试|修复|提交|部署|测试|执行|迁移|仓库|插件|配置|文档|工作区|审查|报错|代码|工具|安装|研究|日志|接口|工程)/iu;
export const looksEngineering = (text) =>
  typeof text !== 'string' ||
  !text.trim() ||
  text.length > 300 ||
  TASK.test(text) ||
  /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text);

const ORIGINAL_TOOL_SECTION =
  '【工具执行】不设固定调用轮数。围绕当前任务高效推进，完成后及时答复；' +
  '明确受阻或继续尝试没有新信息时，说明已确认结果和未完成原因后结束。' +
  '复用已有结果，不重复查询；不要盲目重试结果不确定的外部动作。' +
  '需要排查时可自行使用inspect_execution按需查档，不必等待用户提出。';

export function leanRequest(req, text) {
  if (looksEngineering(text) || !Array.isArray(req?.messages)) {
    return req;
  }
  const frame = req.messages[0];
  if (frame?.role !== 'system' || typeof frame.content !== 'string') {
    return req;
  }
  const match = frame.content.lastIndexOf('\n' + ORIGINAL_TOOL_SECTION);
  if (match < 0) {
    return req;
  }
  const rest = frame.content.slice(match + 1 + ORIGINAL_TOOL_SECTION.length);
  if (rest && !/^\n【(?:主干时间|当前时间|本轮|时间|当前交流)/u.test(rest)) {
    return req;
  }
  const messages = [...req.messages];
  messages[0] = {
    ...frame,
    content: frame.content.slice(0, match + 1) + LEGACY_TOOL_GUIDANCE + rest,
  };
  return { ...req, messages };
}

