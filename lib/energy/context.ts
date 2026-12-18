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

/**
 * The energy of one chat turn, added up as it's measured, for the figure
 * under its answer. `pending` holds recordings still being written, so the
 * turn can wait for them before saving the answer.
 */
export type EnergyTally = { wh: number; pending: Promise<unknown>[] };

export function newTally(): EnergyTally {
  return { wh: 0, pending: [] };
}

/** The tally's total once every recording has been counted. */
export async function settledWh(tally: EnergyTally): Promise<number> {
  await Promise.allSettled(tally.pending);
  return tally.wh;
}

export type EnergyContext = { activity: EnergyActivity; tally?: EnergyTally };

// One store for the whole process: Next.js bundles instrumentation.ts (the
// worker) separately from the route handlers, and each bundle would
// otherwise get its own.
const KEY = Symbol.for("reading-room.energy-activity");
const storage: AsyncLocalStorage<EnergyContext> =
  ((globalThis as Record<symbol, unknown>)[KEY] as AsyncLocalStorage<EnergyContext> | undefined)
  ?? ((globalThis as Record<symbol, unknown>)[KEY] = new AsyncLocalStorage<EnergyContext>());

/** Runs `fn` with `activity` as what the app is doing; `tally` adds up its energy. */
export function withActivity<T>(activity: EnergyActivity, fn: () => T, tally?: EnergyTally): T {
  // A nested activity (follow-up questions inside a turn) keeps the turn's tally.
  return storage.run({ activity, tally: tally ?? storage.getStore()?.tally }, fn);
}

export function currentActivity(): EnergyActivity | undefined {
  return storage.getStore()?.activity;
}

/** The activity and tally in force now, to carry to where energy is measured later. */
export function currentEnergyContext(): EnergyContext | undefined {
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
