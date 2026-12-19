/** qx-life 插件总装配入口，按依赖顺序初始化核心 4 库、按需懒打开历史辅助库、私聊、QQ、能力注册表与试迁隔离门禁；仅导出 apply。 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mountLifeAssets } from "./assets-native.ts";
import { isMoveDataRoot, readTrialBinding, signMoveTurn } from "./move/trial-gate.mjs";
import { mountPrivate } from "./private-native.ts";
import { mountQQConsole } from "./qq-native.ts";
import { mountThoughts } from "./thought-native.ts";
import { mountRegistry } from "./registry-v10.ts";
import { mountMovePage } from "./move-native-v10.ts";
import { mountHome } from "./home/mount.mjs";
import { createScopedMemory } from "./memory/core/store.mjs";
import { validId } from "./memory/core/select.mjs";
import { createLifecycleLedger } from "./memory/lifecycle/store.mjs";
import { mountSemantic } from "./semantic-native-v07.ts";
import { mountV07 } from "./native-v07.ts";
import { mountNovelArt } from "./novel-native-v08.ts";
import { openTools } from "./runtime-tools/index.mjs";
import { createLifeEngine, createLifeScheduler } from "./world-v06.mjs";
import { applyAppointment, readAppointment } from "./chat-appointments.mjs";
import { mountCapabilities } from "./capabilities/catalog.mjs";
import { bookmarksCapability } from "./capabilities/bookmarks/index.mjs";
import { registerLifeApis, registerLifePages } from "./life-routes.ts";

const VALID_TOOL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u;
const INVALID_CONTROL_RE = /[\x00-\x08\x0B-\x1F\x7F\u202A-\u202E\u2066-\u2069]/u;
const DEFAULT_SWITCHES = Object.freeze({ meme: true, bili: true, novel: true, revision: 0 });

const localDbPath = (name: string) => fileURLToPath(new URL("../../" + name, import.meta.url));

function assertPrivateToolScope(scope: any) {
  if (scope?.kind !== "private" || typeof scope.id !== "string" || !VALID_TOOL_ID_RE.test(scope.id)) {
    throw Error("仅限已验证且选定的私聊");
  }
}

function assertLookupInput(query: unknown, limit = 5, mode = "explicit") {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !["explicit", "on-demand"].includes(mode)) {
    throw Error("检索参数无效");
  }
  if (typeof query !== "string" || !query.trim() || query.length > 240 || INVALID_CONTROL_RE.test(query)) {
    throw Error("查询无效");
  }
}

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

function createLazySpecialtiesTools(toolsPath: string) {
  let store: ReturnType<typeof openTools> | null = null;

  function openIfNeeded(create: boolean) {
    if (store) return store;
    if (!create && !existsSync(toolsPath)) return null;
    store = openTools(toolsPath);
    return store;
  }

  function withEphemeral<T>(fn: (tools: ReturnType<typeof openTools>) => T): T {
    const ephemeral = openTools(":memory:");
    try {
      return fn(ephemeral);
    } finally {
      ephemeral.close();
    }
  }

  return {
    switches(scope: any) {
      const active = openIfNeeded(false);
      if (!active) {
        assertPrivateToolScope(scope);
        return { ...DEFAULT_SWITCHES };
      }
      return active.switches(scope);
    },
    configure(scope: any, defs: any) {
      return openIfNeeded(true)!.configure(scope, defs);
    },
    putTerms(scope: any, records: any) {
      return openIfNeeded(true)!.putTerms(scope, records);
    },
    parseLocalTermPack(text: any) {
      if (store) return store.parseLocalTermPack(text);
      return withEphemeral((ephemeral) => ephemeral.parseLocalTermPack(text));
    },
    previewTermPack(scope: any, pack: any) {
      const active = openIfNeeded(false);
      if (active) return active.previewTermPack(scope, pack);
      return withEphemeral((ephemeral) => ephemeral.previewTermPack(scope, pack));
    },
    importTermPack(scope: any, input: any) {
      return openIfNeeded(true)!.importTermPack(scope, input);
    },
    lookup(scope: any, input: any = {}) {
      const active = openIfNeeded(false);
      if (!active) {
        assertPrivateToolScope(scope);
        assertLookupInput(input?.query, input?.limit ?? 5, input?.mode ?? "explicit");
        return [];
      }
      return active.lookup(scope, input);
    },
    recordReading(scope: any, input: any) {
      return openIfNeeded(true)!.recordReading(scope, input);
    },
    planArt(scope: any, input: any) {
      return openIfNeeded(true)!.planArt(scope, input);
    },
    renderFixture(scope: any, input: any) {
      const active = openIfNeeded(false);
      if (!active) {
        assertPrivateToolScope(scope);
        if (typeof input?.id !== "string" || !VALID_TOOL_ID_RE.test(input.id)) {
          throw Error("标识无效");
        }
        throw Error("创作计划不存在");
      }
      return active.renderFixture(scope, input);
    },
    readArt(scope: any, id: any) {
      const active = openIfNeeded(false);
      if (!active) {
        assertPrivateToolScope(scope);
        if (typeof id !== "string" || !VALID_TOOL_ID_RE.test(id)) {
          throw Error("标识无效");
        }
        return null;
      }
      return active.readArt(scope, id);
    },
    createHandoff(scope: any, input: any) {
      return openIfNeeded(true)!.createHandoff(scope, input);
    },
    returnHandoff(scope: any, input: any) {
      const active = openIfNeeded(false);
      if (!active) {
        assertPrivateToolScope(scope);
        throw Error("工程交接不存在");
      }
      return active.returnHandoff(scope, input);
    },
    snapshot(scope: any) {
      const active = openIfNeeded(false);
      if (!active) {
        assertPrivateToolScope(scope);
        return {
          termsCount: 0,
          readings: [],
          album: [],
          handoffs: [],
          switches: { ...DEFAULT_SWITCHES },
          capabilities: { liveBilibili: false, paidArt: false, liveDsh: false, simulatedArt: true },
        };
      }
      return active.snapshot(scope);
    },
    close() {
      store?.close();
      store = null;
    },
  };
}

export function apply(ctx: any) {
  const dataRoot = fileURLToPath(new URL("../../..", import.meta.url)).replace(/[\\/]$/u, "");
  const isolatedMove = isMoveDataRoot(dataRoot);

  // Only installed by the private native runtime. Durable data is a sibling
  // of plugins, not inside replaceable program files.
  const reviewPath = localDbPath("qx-reviewed-memory.sqlite");
  const review = (isolatedMove || existsSync(reviewPath))
    ? createScopedMemory(reviewPath, { archiveOnly: !isolatedMove })
    : { list: () => [], close() {} };
  ctx.effect(() => () => review.close());

  // 核心 4 库之一（qx-world-v06.sqlite）保持启动即挂载，确保作息与日程调度立即可用。
  const world = createLifeEngine(localDbPath("qx-world-v06.sqlite"));
  ctx.effect(() => () => world.close());

  let lastChatActionOutcome: string | null = null;
  let schedulerFault = false;
  const scheduleWake = createLifeScheduler(world, {
    onError: () => {
      schedulerFault = true;
    },
  });
  ctx.effect(() => () => scheduleWake.close());

  // 历史扩展小库按需懒打开，避免全新或未使用场景在启动与只读轮询时落盘建空库。
  const ledger = createLazyEvidenceLedger(localDbPath("qx-evidence-v06.sqlite"));
  ctx.effect(() => () => ledger.close());

  const tools = createLazySpecialtiesTools(localDbPath("qx-specialties-v06.sqlite"));
  ctx.effect(() => () => tools.close());

  mountRegistry(ctx);
  mountMovePage(ctx, { dataRoot, isolatedMove });

  let semantic: any = null;
  let normal: any = null;
  let considerContact: (() => void) | undefined;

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
  } else {
    const legacyIdeas = mountHome(ctx, {
      file: localDbPath("qx-home-v10.sqlite"),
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

    semantic = mountSemantic(ctx, (scope: any) => {
      const notes = normal.sessionNotes(scope.id).filter((row: any) => row.state === "approved");
      return { records: [...notes, ...ledger.snapshot(scope, [], { worldOnly: true }).records], grants: [] };
    });

    const assets = mountLifeAssets(ctx, {
      dataRoot,
      world,
      ownerMemory: () => normal?.memoryOverview(),
      starReview: () => normal.starReview(),
      onChanged: () => normal?.invalidateSelf?.(),
      previousIdeas: (id: string) => (
        (legacyIdeas.get({ kind: "private", ownerId: "native-owner", sessionId: id }, { limit: 4 }).items ?? [])
          .filter((item: any) => item.status === "open" || item.status === "planned")
          .map((item: any) => ({ title: item.title }))
      ),
    });

    normal = mountPrivate(ctx, dataRoot, world, {
      rankSessionNotes: semantic.rankSessionNotes,
      assetSummary: assets.chatSummary,
      letterShelf: assets.letterShelf,
      readLetter: assets.readLetter,
      notebookRead: assets.notebookRead,
      notebookSources: assets.notebookSources,
      galleryList: assets.galleryList,
      galleryRead: assets.galleryRead,
      galleryOriginal: assets.galleryOriginal,
      onIdleCycle: (snapshot: any) => {
        assets.tick(snapshot);
        considerContact?.();
      },
    });

    const localSwitches = (id: string) => tools.switches({ kind: "private", id });
    mountV07(ctx, world, localSwitches, (id) => assets.cottageSnapshot(id), normal.projectExperiences, normal.turnUserText);
    mountNovelArt(ctx, dataRoot, localSwitches);

    const qq = mountQQConsole(ctx, dataRoot, {
      qqRecall: normal.qqRecall,
      recallRefsValid: normal.recallRefsValid,
      ownerRead: normal.ownerRead,
      thoughts: world.thoughts,
      semantic: normal.semantic,
      world,
    });
    considerContact = mountThoughts(ctx, world, qq, assets.rhythm, dataRoot);

    ctx.on("channel/message", async (row: any) => {
      if (ctx.signal.aborted) return;
      const command = readAppointment(row);
      if (!command) return;
      try {
        let allowReview = false;
        if (row.peer === row.session && (command.nextAction || command.action !== "schedule")) {
          const route = await ctx.memory.localFacts(row.session, { scopeOnly: true });
          allowReview = !!route?.current && typeof route.binding === "string";
        }
        if (ctx.signal.aborted || (command.nextAction && !allowReview)) return;
        lastChatActionOutcome = applyAppointment(world, command, allowReview)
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
  }

  registerLifePages(ctx, isolatedMove);
  registerLifeApis(ctx, {
    review,
    world,
    ledger,
    tools,
    semantic,
    normal,
    isolatedMove,
    getWorldMeta: () => ({ lastChatActionOutcome, schedulerFault }),
    considerContact,
  });
}
