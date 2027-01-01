/** 挂载隔离试迁环境的状态查询与只读历史追溯接口；普通环境恒拒绝写/查，底层依赖 move/trial-gate 与 move/ledger。 */
import { readJson, sendJson as send, ownerSession} from "./life-routes.ts";
import {readTrialBinding} from "./move/trial-gate.mjs";
import {archiveSearch, snapshotActive, trialStatus} from "./move/ledger.mjs";

export function mountMovePage(ctx: any, {dataRoot, isolatedMove}: any) {
  ctx.web.api("/plugins/qx-life/move-status", async(req: any, res: any, {signal}: any) => {
    try {
      const op = await readJson(req, signal, 3000);
      if (!isolatedMove)return op.action === "locate" ? send(res, 200, {trial: false}) : send(res, 403, {error: "试迁历史不在普通环境开放。"});
      const session = await ownerSession(ctx);
      if (!session)return send(res, 403, {error: "请先进入千星本机试迁私聊。"});
      signal.throwIfAborted();
      let binding: ReturnType<typeof readTrialBinding> | null = null;
      try {
        binding = readTrialBinding(dataRoot);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (op.action === "locate") {
        return send(res, 200, {trial: true, session, linked: binding?.sessionId === session});
      }
      if (!binding || binding.sessionId !== session || op.session !== session)
        return send(res, 409, {error: "当前私聊不是这份试迁的绑定会话。"});
      if (op.action === "read") {
        const counts = trialStatus(binding);
        const snapshot = snapshotActive(binding);
        return send(res, 200, {trial: true, projection: snapshot.projection, selected: snapshot.records.length,
          batches: counts.batches.filter((b: any) => binding.batches.includes(b.batchId)).map((b: any) => ({retracted: b.retractedAt !== null, records: b.recordCount ?? b.selected ?? null})),
          automatedReminders: false, nativeHistoryInModel: false});
      }
      if (op.action === "archive" && op.confirmLocal === true) {
        if (typeof op.query !== "string" || op.query.trim().length<2 || op.query.length>120)return send(res, 400, {error: "请输入要追溯的词。"});
        const results = archiveSearch({...binding, query: op.query, limit: 5});
        return send(res, 200, {historyOnly: true, results});
      }
      return send(res, 400, {error: "无效的试迁查询。"});
    } catch {if (!signal.aborted && !res.writableEnded)send(res, 400, {error: "试迁资料不可读。请检查隔离账本是否还在。"});}
  });
}
