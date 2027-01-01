/** DSH 侧人工工程交接命令插件（/qx-handoff），读取环境变量一次性绑定后即清除令牌；绝不从聊天、模型或清单读取凭据，依赖 runner-client.mjs。 */
import {createHash, randomUUID} from "node:crypto";
import {realpathSync, statSync} from "node:fs";
import {callRunner, validRunner} from "./runner-client.mjs";

export const name = "dsh-qx-handoff";
export const inject = ["commands"];
const denied = () => ({kind: "error", text: "仅允许已绑定的本机工程会话执行人工交接。"});
const invalid = () => ({kind: "error", text: "用法：/qx-handoff decision、experiences、receive、watch 项目简称、claim 认领号 或 complete 认领号 任务号 succeeded|failed|uncertain 短回执"});
const uncertain = () => ({kind: "error", text: "未确认交接。请先核对 QX 状态，勿换认领号重试。"});
// Deployment binding is never taken from the request, plugin manifest, chat or
// model. Never persist or print a token; clear it in this process on activation.
export function apply(ctx, config = {}) {
  let token = process.env.QX_DSH_HANDOFF_TOKEN;
  // 激活时立即从 process.env 抹除令牌，防止同进程其他插件或子进程读取交接凭据。
  delete process.env.QX_DSH_HANDOFF_TOKEN;
  if (config.enabled !== true) {token = undefined; return;}
  const sessionId = process.env.QX_DSH_HANDOFF_SESSION;
  const endpoint = process.env.QX_DSH_HANDOFF_URL;
  if (Object.keys(config).some(k => k !== "enabled") || !validRunner(endpoint, token) ||
    typeof sessionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(sessionId)) {
    token = undefined;
    throw Error("QX_HANDOFF_BINDING_REQUIRED");
  }
  const worker = "dsh_"+createHash("sha256").update(sessionId).digest("hex").slice(0, 32);
  const life = new AbortController();
  let busy = false, binding, projectBinding, tracking;
  ctx.inject?.(["workingDirectory", "permissionPresets", "approval"], services => {
    services.effect(() => {
      binding = session => {
        const {workingDirectory, permissionPresets, approval} = services;
        if (workingDirectory.host(session))return null;
        const directory = workingDirectory.get(session);
        const file = statSync(directory, {bigint: true, throwIfNoEntry: false});
        if (!file?.isDirectory())return null;
        const workspaceId = file.ino ? file.dev+":"+file.ino : "path:"+createHash("sha256").update(realpathSync(directory)).digest("hex");
        const preset = permissionPresets.current(session);
        return {workspaceId, receiver: {directory, preset,
          sandbox: preset === "custom" ? "custom" : permissionPresets.resolve(preset).sandbox,
          approval: approval.overrideOf(session) ?? approval.config.policy ?? "ask"}};
      };
      return () => {binding = undefined;};
    });
  });
  ctx.inject?.(["workspaceRegistry"], services => {
    const registry = services.workspaceRegistry;
    if (!registry)return;
    services.effect(() => {
      projectBinding = session => {
        try {
          const current = binding?.(session);
          if (!current || registry.archivedSessionIds.includes(session.id))return null;
          const directory = realpathSync(current.receiver.directory);
          const project = registry.list().find(item => item.sessionIds.includes(session.id) && realpathSync(item.path) === directory);
          if (!project)return null;
          const source = createHash("sha256").update(JSON.stringify([worker, project.id, current.workspaceId])).digest("hex");
          return {source, receiver: {...current.receiver, directory}};
        } catch {return null;}
      };
      const stop = services.on("session/event", (session, event) => {
        const active = tracking;
        if (!active || active.session !== session)return;
        if (event.type === "workspace-root/change" && projectBinding(session)?.source !== active.source) {
          tracking = undefined; return;
        }
        if (event.type === "turn/start") {
          active.turn = {id: event.data.turn, direct: false, relay: false};
          return;
        }
        const turn = active.turn;
        if (!turn)return;
        if (event.type === "user/message") {
          const kind = event.data.source?.kind;
          turn.direct ||= kind === "user";
          turn.relay ||= kind === "qx-handoff";
        }
        if (event.type !== "turn/end" || event.data.turn !== turn.id)return;
        active.turn = null;
        const reason = event.data.reason?.kind;
        let status = null;
        if (reason === "completed") status = "ended";
        else if (reason === "error" || reason === "blocked") status = "failed";
        else if (["aborted", "interrupted", "max-tokens"].includes(reason)) status = "stopped";
        if (!turn.direct || turn.relay || !status) return;
        // Only the newest pending status matters. No raw session events, workspace files, or text leave this observer.
        active.pending = {worker, grant: active.grant, sequence: ++active.sequence, status};
        void sendProgress(active);
      });
      return () => {stop(); projectBinding = tracking = undefined;};
    });
  });
  async function sendProgress(active) {
    if (active.sending)return;
    active.sending = true;
    try {
      while (active === tracking && active.pending && !life.signal.aborted) {
        if (projectBinding?.(active.session)?.source !== active.source) {tracking = undefined; return;}
        const request = active.pending; active.pending = null;
        const params = {action: "progress", endpoint, token, request, signal: life.signal};
        let answer = await callRunner(params);
        if (active === tracking && !life.signal.aborted && !active.pending && answer.code === "runner-network-or-timeout")
          answer = await callRunner(params);
        if (active === tracking && ([401, 409, 503].includes(answer.status) || (!active.pending && answer.code === "runner-network-or-timeout")))tracking = undefined;
      }
    } finally {active.sending = false;}
  }
  ctx.effect(() => {
    const remove = ctx.commands.register({
      definitionId: "dsh-qx-handoff", name: "qx-handoff", description: "receive 等待工程委托；watch 项目简称申请同步直接工程进度；decision / experiences 查看主人分享；claim 只认领，complete 手动回传。",
      recordInput: false,
      async handler({agent, rawInput, attachments, signal}) {
        if (life.signal.aborted || signal?.aborted || agent?.session?.id !== sessionId || attachments?.length || !token)return denied();
        if (typeof rawInput !== "string" || rawInput.length>1600 || /[\r\n]/u.test(rawInput))return invalid();
        const text = rawInput.trim();
        const claim = /^claim +([A-Za-z0-9_-]{1,128})$/u.exec(text);
        const finish = /^complete +([A-Za-z0-9_-]{1,128}) +([A-Za-z0-9_-]{1,128}) +(succeeded|failed|uncertain) +(.{1,1200})$/u.exec(text);
        const receive = text === "receive", watch = /^watch +(.{1,120})$/u.exec(text);
        const reading = text === "decision" || text === "experiences";
        if (!claim && !finish && !receive && !watch && !reading)return invalid();
        const gate = signal ? AbortSignal.any([signal, life.signal]) : life.signal;
        if (reading) {
          try {
            const active = tracking;
            const matches = () => active && tracking === active && active.session === agent.session && projectBinding?.(agent.session)?.source === active.source;
            if (!matches() || agent.status !== "idle")return denied();
            const r = await callRunner({action: text, endpoint, token, request: {worker, grant: active.grant}, signal: gate});
            if (!r.ok || !matches() || gate.aborted || agent.status !== "idle")
              return {kind: "error", text: "无法读取，请在千星桌面核对当前私聊和工程授权。"};
            if (text === "experiences")return {kind: "success", text: r.value.length ? "千星分享的经历：\n"+r.value.join("\n") : "当前没有共享经历。"};
            return {kind: "success", text: r.value ? "千星共享决定： "+r.value : "当前没有共享决定。"};
          } catch {return uncertain();}
        }
        if (busy)return uncertain();
        busy = true;
        try {
          if (watch) {
            const selected = projectBinding?.(agent.session);
            if (!selected || agent.status !== "idle")return {kind: "error", text: "请从已登记的本机项目中打开这个空闲会话。"};
            const request = {worker, claimId: randomUUID(), ...selected.receiver, source: selected.source, label: watch[1]};
            const approval = await callRunner({action: "watch", endpoint, token, request, signal: gate});
            if (!approval.ok || gate.aborted)return uncertain();
            if (!approval.value)return {kind: "success", text: "未确认同步，不会发送工程进度。"};
            if (projectBinding?.(agent.session)?.source !== selected.source)return {kind: "error", text: "项目已变化，未开启同步。"};
            tracking = {session: agent.session, source: selected.source, grant: approval.value.grant, sequence: 0};
            return {kind: "success", text: "这个工程会话的直接工作将同步简短状态，不会发送对话全文。可在千星停止。"};
          }
          const target = receive && binding?.(agent.session);
          if (receive && (!target || agent.status !== "idle" || typeof agent.followup !== "function"))
            return {kind: "error", text: "请先选择有本机工作区和权限预设的空闲工程会话。"};
          const action = receive ? "receive" : claim ? "claim" : "complete";
          const request = receive ? {worker, claimId: randomUUID(), ...target.receiver} : claim ? {worker, claimId: claim[1]} :
            {worker, claimId: finish[1], id: finish[2], status: finish[3], summary: finish[4]};
          const r = await callRunner({action, endpoint, token, request, signal: gate});
          if (!r.ok || gate.aborted || agent?.session?.id !== sessionId)return uncertain();
          if (receive) {
            if (!r.value)return {kind: "success", text: "等候结束，未收到工程委托。"};
            const {task, isReplay} = r.value;
            if (isReplay || task.status !== "claimed" || agent.status !== "idle" ||
              JSON.stringify(binding?.(agent.session)) !== JSON.stringify(target))
              return {kind: "error", text: "工程状态已变化，未交给 Agent。请核对任务 "+task.id+" 并冻结或手动回执："+request.claimId};
            const text = "千星工程委托 "+task.id+"（本机主人已确认）\n"+task.title+"\n"+task.summary;
            agent.followup({id: randomUUID(), role: "user", source: {kind: "qx-handoff", form: "relay"}, content: [{type: "text", text}]});
            return {kind: "success", text: "已交给工程会话，尚未验收。核实后回传：/qx-handoff complete "+
              request.claimId+" "+task.id+" succeeded|failed|uncertain 简短回执"};
          }
          if (!claim)return {kind: "success", text: "已登记人工回执："+r.value.id+" / "+r.value.status};
          if (!r.value)return {kind: "success", text: "暂时没有待认领的工单。"};
          // DSH appends the output to command/done. Keep the task text out of
          // session logs and any downstream context; inspect it in QX itself.
          const {task, isReplay} = r.value;
          return {kind: "success", text: (isReplay ? "已认领过：" : "已认领：")+task.id+" / "+task.status+"。请在 QX 查看内容，未自动执行。"};
        } catch {return uncertain();}
        finally {busy = false;}
      }
    });
    return () => {life.abort(); token = tracking = undefined; remove();};
  }, "qx-handoff");
}
