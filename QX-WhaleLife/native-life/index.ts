/** qx-life 插件总装配入口，按依赖顺序初始化核心 4 库、按需懒打开历史辅助库、私聊、QQ、能力注册表与试迁隔离门禁；仅导出 apply。 */
import { databases } from './data-files.mjs';
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openLifeAssets, mountLifeAssetRoutes } from "./assets-native.ts";
import { isMoveDataRoot, readTrialBinding, signMoveTurn } from "./move/trial-gate.mjs";
import { mountPrivate } from "./private-native.ts";
import { mountQQConsole } from "./qq-native.ts";
import { mountThoughts } from "./thought-native.ts";
import { mountRegistry } from "./registry-native.ts";
import { mountMovePage } from "./move-native.ts";
import { mountHome } from "./home/mount.mjs";
import { createScopedMemory } from "./memory/core/store.mjs";
import { validId } from "./memory/core/select.mjs";
import { createLifecycleLedger } from "./memory/lifecycle/store.mjs";
import { mountSemantic } from "./semantic-native.ts";
import { mountPlanner } from "./planner-native.ts";
import { mountNovelArt } from "./novel-native.ts";
import { openTools } from "./runtime-tools/index.mjs";
import { createLifeEngine, createLifeScheduler } from "./world.mjs";
import { createWakeRunner } from "./wake-runner.mjs";
import { applyAppointment, readAppointment } from "./chat-appointments.mjs";
import { mountCapabilities } from "./capabilities/catalog.mjs";
import { bookmarksCapability } from "./capabilities/bookmarks/index.mjs";
import { registerLifeApis, registerLifePages, worldReceiptWriter } from "./life-routes.ts";
import { openArbiter } from "./continuity/arbiter.mjs";
import { QX_OWNER as owner } from "./continuity/settings.mjs";
import type { QxContext } from "./host-types.ts";


function createLazyEvidenceLedger(evidencePath: string) {
  let store: ReturnType<typeof createLifecycleLedger> | null = null;

  function openIfNeeded(create: boolean) {
    if (store) return store;
    if (!create && !existsSync(evidencePath)) return null;
    store = createLifecycleLedger(evidencePath);
    return store;
  }

  return {
    snapshot(scope: any, grants: any[] = [], options?: any) {
      const active = openIfNeeded(false);
      if (!active) return { records: [], grants: [] };
      return active.snapshot(scope, grants, options);
    },
    record(scope: any, input: any, source: any) {
      return openIfNeeded(true)!.record(scope, input, source);
    },
    withdraw(scope: any, input: any) {
      const active = openIfNeeded(false);
      if (!active) throw Error("Record scope or revision does not match");
      return active.withdraw(scope, input);
    },
    close() {
      store?.close();
      store = null;
    },
  };
}

export function apply(ctx: QxContext) {
  const dataRoot = fileURLToPath(new URL("../../..", import.meta.url)).replace(/[\\/]$/u, "");
  const isolatedMove = isMoveDataRoot(dataRoot);

  // Only installed by the private native runtime. Durable data is a sibling
  // of plugins, not inside replaceable program files.
  const reviewPath = databases.review;
  const review = (isolatedMove || existsSync(reviewPath))
    ? createScopedMemory(reviewPath, { archiveOnly: !isolatedMove })
    : { list: () => [], close() {} };
  ctx.effect(() => () => review.close());

  const world = createLifeEngine(databases.world);
  ctx.effect(() => () => world.close());

  let lastChatActionOutcome: string | null = null;
  const scheduleWake = createLifeScheduler(world, {
    onError: (error: unknown) => ctx.logger.warn(
      "生活调度失败，等待重试",
      error instanceof Error ? error.message : String(error),
    ),
  });
  ctx.effect(() => () => scheduleWake.close());

  // 历史扩展小库按需懒打开，避免全新或未使用场景在启动与只读轮询时落盘建空库。
  const ledger = createLazyEvidenceLedger(databases.evidence);
  ctx.effect(() => () => ledger.close());

  const tools = openTools(databases.tools, { lazy: true });
  ctx.effect(() => () => tools.close());

  mountMovePage(ctx, { dataRoot, isolatedMove });

  if (isolatedMove) {
    ctx.sessions.registerContextProvider(async (input: any) => {
      if (input.channel !== "web" || input.personaId !== "qx" || !validId(input.sessionId)
        || input.sessionId !== await ctx.sessions.current()
        || await ctx.sessions.currentPersona() !== "qx") {
        return null;
      }
      input.signal.throwIfAborted();
      try {
        return signMoveTurn(readTrialBinding(dataRoot), input);
      } catch (error) {
        ctx.logger?.warn?.("试迁上下文签名失败", error instanceof Error ? error.message : String(error));
        return null;
      }
    });
    mountRegistry(ctx);
    registerLifePages(ctx, isolatedMove);
    registerLifeApis(ctx, {
      review,
      world,
      ledger,
      tools,
      semantic: null,
      normal: null,
      isolatedMove,
      scheduler: scheduleWake,
      getWorldMeta: () => ({ lastChatActionOutcome }),
      considerContact: undefined,
    });
    return;
  } else {
    const legacyIdeas = mountHome(ctx, {
      file: databases.home,
      async resolveOwnerSession() {
        const persona = await ctx.sessions.currentPersona();
        const sessionId = await ctx.sessions.current();
        // Upstream Web route auth is already passed. Derive current owner room from the host,
        // never a body header, query string, or imported memory field.
        return persona === "qx" && /^web_[a-f0-9]{32}$/u.test(sessionId)
          ? { ownerVerified: true, kind: "private", ownerId: "native-owner", sessionId }
          : null;
      },
    });

    const memory = openArbiter(dataRoot, owner);
    ctx.effect(() => () => memory.close());
    const semantic = mountSemantic(ctx, (scope: any) => {
      const notes = memory.sessionNotes(scope.id).filter((row: any) => row.state === "approved");
      return { records: [...notes, ...ledger.snapshot(scope, [], { worldOnly: true }).records], grants: [] };
    });

    const assets = openLifeAssets({ dataRoot, world });
    ctx.effect(() => () => assets.close());
    const normal = mountPrivate(ctx, dataRoot, world, {
      memory,
      assets,
      rankSessionNotes: semantic.rankSessionNotes,
      assetSummary: assets.chatSummary,
      letterShelf: assets.letterShelf,
      readLetter: assets.readLetter,
      notebookRead: assets.notebookRead,
      notebookWrite: (change: any) => assets.notebook.write(change),
      notebookSources: assets.notebookSources,
      galleryList: assets.galleryList,
      galleryRead: assets.galleryRead,
      galleryOriginal: assets.galleryOriginal,
    });

    mountLifeAssetRoutes(ctx, assets, {
      recordActivity: worldReceiptWriter(ctx, ledger, normal),
      ownerMemory: () => normal.memoryOverview(),
      starReview: () => normal.starReview(),
      onChanged: () => normal.invalidateSelf(),
      previousIdeas: (id: string) => (
        (legacyIdeas.get({ kind: "private", ownerId: "native-owner", sessionId: id }, { limit: 4 }).items ?? [])
          .filter((item: any) => item.status === "open" || item.status === "planned")
          .map((item: any) => ({ title: item.title }))
      ),
    });

    const localSwitches = (id: string) => tools.switches({ kind: "private", id });
    mountPlanner(
      ctx,
      world,
      localSwitches,
      (id) => assets.cottageSnapshot(id),
      normal.projectExperiences,
      normal.turnUserText,
      normal.taskBudget,
      () => ({
        recallPaused: normal.recallPaused(),
        rhythm: assets.rhythmStore.presence(),
        garden: assets.gardenStatus(),
      }),
    );
    mountNovelArt(ctx, dataRoot, localSwitches);

    const qq = mountQQConsole(ctx, dataRoot, {
      qqRecall: normal.qqRecall,
      qqShareAllowed: normal.qqShareAllowed,
      recallRefsValid: normal.recallRefsValid,
      ownerRead: normal.ownerRead,
      thoughts: world.thoughts,
      semantic: normal.semantic,
      world,
    });
    const considerContact = mountThoughts(ctx, world, qq, assets.rhythm, dataRoot, normal.taskBudget);
    const wakeRunner = createWakeRunner({ ctx, world, qq, taskBudget: normal.taskBudget });
    ctx.effect(() => () => wakeRunner.close());
    normal.startIdleCycle((snapshot: any) => {
      assets.tick(snapshot);
      considerContact();
      wakeRunner.trigger();
    });

    ctx.on("channel/message", async (row: any) => {
      if (ctx.signal.aborted) return;
      const command = readAppointment(row);
      if (!command) return;
      try {
        let allowReview = false;
        let route: any = null;
        if (row.peer === row.session) {
          route = await ctx.memory.localFacts(row.session, { scopeOnly: true });
          allowReview = !!route?.current && typeof route.binding === "string";
        }
        if (ctx.signal.aborted || (command.nextAction && !allowReview)) return;
        const enriched = command.action === "schedule" && !command.nextAction && typeof route?.binding === "string"
          ? {
            ...command,
            wakeMode: "remind",
            channel: "web",
            targetSession: row.session,
            targetBinding: route.binding,
          }
          : command;
        lastChatActionOutcome = applyAppointment(world, enriched, allowReview)
          ? "已处理聊天中的明确约定。"
          : "没有唯一匹配的约定；未修改。";
      } catch (error) {
        ctx.logger?.warn?.("聊天约定处理失败", error instanceof Error ? error.message : String(error));
        lastChatActionOutcome = "未能处理聊天中的约定；请检查时间或重名事项。";
      }
    });

    ctx.sessions.registerContextProvider(normal.context);

    // Test-only capability sample from the architecture task; opt-in so an
    // ordinary daily session never gains tools it did not ask for.
    if (process.env.QX_ENABLE_BOOKMARKS_SAMPLE === "1") {
      const capabilities = mountCapabilities(ctx, { dataRoot, entries: [bookmarksCapability] });
      ctx.effect(() => () => capabilities.dispose());
    }
    mountRegistry(ctx, normal.registerWebLookup);
    registerLifePages(ctx, isolatedMove);
    registerLifeApis(ctx, {
      review,
      world,
      ledger,
      tools,
      semantic,
      normal,
      isolatedMove,
      scheduler: scheduleWake,
      getWorldMeta: () => ({ lastChatActionOutcome }),
      considerContact,
    });
  }
}
