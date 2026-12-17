const source=JSON.stringify(new URL('../continuity/dialogue-model.mjs',import.meta.url).href);
// The pinned parser already consumes each SSE envelope. Observe its top-level
// model once, not arbitrary delta text or a second stream reader.
export const modelReplyEdits=[
  ['export class LLM {','import {modelLabel} from '+source+';\nexport class LLM {'],
  ['    const privateImages = ',
    '    const qxPrivateMemory = opts.privateTaskData === true && opts.qxPromptChannel === "memory";\n    const privateImages = '],
  ['            usage,\n            ...(finishReason',
    '            usage: qxPrivateMemory ? channelUsage(usage) : usage,\n            ...(finishReason'],
  ['        privateImages,\n      );',
    '        privateImages || (qxPrivateMemory ? "private_memory" : false),\n      );'],
  ['let done = false;','let qxReported: string|null|undefined;\n          let done = false;'],
  ['const observed = obj?.choices?.[0]?.delta;',
    'if (obj?.model != null) {\n'+
    '              const label = modelLabel(obj.model,opts.provider);\n'+
    '              qxReported = qxReported === undefined || qxReported === label ? label : null;\n'+
    '            }\n            const observed = obj?.choices?.[0]?.delta;'],
  ['return { text, toolCalls: calls.filter(Boolean), usage,',
    'return { text, toolCalls: calls.filter(Boolean), usage, ...(qxReported && {reported_model:qxReported}),'],
];
// Private memory requests and channel images share the native metadata-only transport trace.
// Keep the distinction in the receipt; neither mode changes the body sent to the provider.
export const modelTransportEdits=[
  ['endpoint: string, privateImages: boolean) {',
    'endpoint: string, privateMode: boolean | "private_memory") {\n  const privateImages = privateMode !== false;'],
  ['body_omitted: "channel_images"',
    'body_omitted: privateMode === "private_memory" ? "private_memory" : "channel_images"'],
  ['error: privateImages ? "渠道图片请求未完成" : errorText(failure)',
    'error: privateMode === "private_memory" ? "私有记忆请求未完成" : privateImages ? "渠道图片请求未完成" : errorText(failure)'],
  ['privateChannelImages = false,','privateChannelImages: boolean | "private_memory" = false,'],
];
const state='desktopModel(this.config,p.provider,id,policy.history_enabled?history:[],policy.history_enabled?this.services.qxModelFailure:null)';
export const modelSessionEdits=[
  ['import { conversationRows } from "./channel-history.ts";',
    'import {desktopModel, modelBackground} from '+source+';\nimport { conversationRows } from "./channel-history.ts";'],
  ['...(qx_context ? { qx_context } : {}),',
    '...(qx_context ? { qx_context:{...qx_context,dialogueModel:'+state+'.state} } : {}),'],
  ['const layout = sessionContextLayout(p.provider, legacy, policy.history_enabled);',
    'const layout = sessionContextLayout(p.provider, legacy, policy.history_enabled);\n'+
    '      const qxModels = qxPrivateWeb && (context as any).qx_turn ? '+state+' : null;\n'+
    '      const qxBackground = modelBackground(qxModels?.state,text);'],
  ['frame.messages.push(transient','if (qxBackground) frame.messages.push(qxBackground);\n        frame.messages.push(transient'],
  ['reply = await llm.chat({','reply = await llm.chat({\n            ...(qxModels?.state.status === "pending" && {qxModelSwitch:true}),'],
  ['let measured: any = null;', 'let qxReported: string|null = null;\n      let measured: any = null;'],
  ['measured = requestUsage(reply.usage, p.provider, limit.tokens);',
    'qxReported = reply.reported_model ?? null;\n        measured = requestUsage(reply.usage, p.provider, limit.tokens);'],
  ['        request_usage: measured,',
    '        ...(qxModels && policy.history_enabled && {qx_dialogue_model:{...qxModels.selected,reported:qxReported}}),\n        request_usage: measured,'],
];
