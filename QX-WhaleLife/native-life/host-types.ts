/** Type-only view of the paired host. QX's private runtime extends the public Context with engine services that are only exposed to qx-life. */
import type { Context } from "whalelife";
import type { MemoryEngine } from "whalelife/core/memory-engine.ts";

type EngineMemory = Omit<ReturnType<MemoryEngine["plugin"]>, "localFacts">;

export type QxContext = Omit<Context, "memory" | "sessions"> & {
  memory: EngineMemory & {
    localFacts(sessionId: string, options: { scopeOnly: true }): Promise<{ current: boolean; binding: string | null }>;
  };
  sessions: Context["sessions"] & {
    currentPersona(): Promise<string>;
    registerContextProvider: NonNullable<Context["sessions"]["registerContextProvider"]>;
  };
  logger: NonNullable<Context["logger"]>;
};
