// The managed 1e68207 loader verifies each of these hooks occurs exactly once.
export const promptContextEdits=[
  ['function localFacts(options: ContextMaterial) {',
    'export { SOURCE_GUIDANCE, TOOL_GUIDANCE };\nfunction localFacts(options: ContextMaterial) {'],
  ['"\\n" + TIME_GUIDANCE +\n    "\\n" + TOOL_GUIDANCE;',
    '"\\n" + TIME_GUIDANCE +\n    "\\n" + ((options as any).qxPrompt?.legacyProtocol ?? TOOL_GUIDANCE);'],
  ['let rules = personaRules(options.persona) + "\\n" + SOURCE_GUIDANCE + "\\n" + TIME_GUIDANCE + "\\n" + TOOL_GUIDANCE;',
    'const prompt = (options as any).qxPrompt;\n    const protocol = referenceMessage ? TOOL_GUIDANCE : prompt?.legacyProtocol ?? TOOL_GUIDANCE;\n    let rules = prompt?.rules ?? (personaRules(options.persona) + "\\n" + SOURCE_GUIDANCE + "\\n" + TIME_GUIDANCE + "\\n" + protocol);'],
];

export const promptSessionEdits=[
  // The preview and execution use the same selected persona, tools and clock layout.
  ['const toolList = (route?.permission', 'const qxPrompt = route ? undefined : this.services.qxPrompts?.desktop(p,id,meta);\n    const toolList = (route?.permission'],
  ['p.id !== "qx" || !nativeMemoryToolName(name));','(p.id !== "qx" || !nativeMemoryToolName(name)) && (!qxPrompt || qxPrompt.offers(name)));'],
  ['const preview = contextFrame(materials, previewRows, reference,',
    'const preview = contextFrame({...materials,qxPrompt}, previewRows, reference,'],
  ['sessionContextLayout(p.provider, legacy, false));','sessionContextLayout(p.provider, legacy, false), !!qxPrompt?.rules);'],
  ['const nativeMemoryTool = (name: string) =>',
    'const qxPrompt = (context as any).qx_turn ? this.services.qxPrompts?.desktop(p,id,meta,text) : undefined;\n      const nativeMemoryTool = (name: string) =>'],
  ['(!allowed || allowed.has(name)) && !nativeMemoryTool(name));',
    '(!allowed || allowed.has(name)) && !nativeMemoryTool(name) && (!qxPrompt || qxPrompt.offers(name)));'],
  ['const frame = contextFrame(materials(compressed), rows, historyReference, timing(), layout, useStablePrivateClock(p.provider));',
    'const frame = contextFrame({...materials(compressed),qxPrompt}, rows, historyReference, timing(), layout, !!qxPrompt?.rules || useStablePrivateClock(p.provider));'],
  ['reference = contextReference(values, estimateTokens, skip);',
    'reference = contextReference(qxPrompt ? qxPrompt.contributions(values) : values, estimateTokens, skip);'],
  // A real question can literally begin with a host label. The adapter can insert
  // context before it; its distance from the end survives those insertions.
  ['const messages: any[] = frame.messages;', 'const messages: any[] = frame.messages;\n      const qxTurnInput = messages.at(-1);'],
  ['messages, tools: activeTools,',
    'messages, tools: activeTools, qxPrompt:qxPrompt && {...qxPrompt, inputFromEnd:messages.length - messages.indexOf(qxTurnInput)},'],
  ['if (nativeMemoryTool(call.name)) throw',
    'if (qxPrompt && !qxPrompt.offers(call.name)) throw Error("当前预设没有启用此工具。");\n            if (nativeMemoryTool(call.name)) throw'],
];

export const promptPluginEdits=[
  ['const run = () => value.chat({ ...options, signal:',
    'const outgoing = id === "qx-life" && value.qxPrompts ? value.qxPrompts.direct(options) : options;\n            const run = () => value.chat({ ...outgoing, signal:'],
];

export const promptWebEdits=[
  ['if (memoryUrl.pathname === "/api/session/list" && req.method === "GET") {',
    'if (memoryUrl.pathname === "/api/qx/prompts" && req.method === "POST") {\n'+
    '        if (!services.qxPrompts) return send(503, {error:"当前宿主不支持提示层设置。"});\n'+
    '        const input = await body(req, 65536);\n'+
    '        const id = req.socket.remoteAddress === "127.0.0.1" && config.channels.web.persona === "qx" ? await sessions.current({}, lifetime.signal) : null;\n'+
    '        const route = id && isChatDocumentSession(id) ? await memory.qxSessionRoute(id) : null;\n'+
    '        if (!route?.current || route.binding === null || config.channels.web.persona !== "qx")\n'+
    '          return send(403, {error:"请在本机千星私人会话中打开。"});\n'+
    '        if (input?.session !== id) return send(409, {error:"会话已切换，请刷新后重试。"});\n'+
    '        const model = config.personas.qx.model ?? config.model_bindings?.chat;\n'+
    '        const models = config.models.filter((m:any)=>m.type==="chat" && m.enabled!==false).map((m:any)=>m.id);\n'+
    '        const [status,result] = services.qxPrompts.inspect(input,{session:id,model,models});\n'+
    '        return send(status,result);\n'+
    '      }\n      if (memoryUrl.pathname === "/api/session/list" && req.method === "GET") {'],
];
