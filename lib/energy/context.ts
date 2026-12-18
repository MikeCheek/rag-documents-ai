// What the app is doing, for the energy profile: an agent answer, a chat
// answer, document processing… Set where work starts (the chat route, the
// background worker) and read where energy is measured (the local model
// queue, the usage log), however deep the call in between.

import { AsyncLocalStorage } from "node:async_hooks";

export type EnergyActivity =
  | "agent"
  | "chat"
  | "documents"
  | "images"
  | "daily"
  | "follow_ups"
  | "app"
  | "other";

// One store for the whole process: Next.js bundles instrumentation.ts (the
// worker) separately from the route handlers, and each bundle would
// otherwise get its own.
const KEY = Symbol.for("reading-room.energy-activity");
const storage: AsyncLocalStorage<EnergyActivity> =
  ((globalThis as Record<symbol, unknown>)[KEY] as AsyncLocalStorage<EnergyActivity> | undefined)
  ?? ((globalThis as Record<symbol, unknown>)[KEY] = new AsyncLocalStorage<EnergyActivity>());

/** Runs `fn` with `activity` as what the app is doing. */
export function withActivity<T>(activity: EnergyActivity, fn: () => T): T {
  return storage.run(activity, fn);
}

export function currentActivity(): EnergyActivity | undefined {
  return storage.getStore();
}

/** The activity a usage-log purpose belongs to, when no activity was set. */
export function activityForPurpose(purpose: string): EnergyActivity {
  switch (purpose) {
    case "agent_step":
    case "review":
    case "translate":
      return "agent";
    case "chat_completion":
    case "optimize_query":
    case "retrieval_check":
    case "compaction":
    case "rerank":
      return "chat";
    case "summary":
    case "embedding":
      return "documents";
    case "describe_image":
      return "images";
    case "daily_extract":
      return "daily";
    case "follow_ups":
      return "follow_ups";
    default:
      return "other";
  }
}
