// The app's own CPU time, sampled once a minute: embeddings, reranking,
// text extraction and the web server all run in this process. Recorded as
// the "app" source; the local model server runs elsewhere and is measured
// by the request queue (lib/rag/local-queue.ts).

import { recordEnergy } from "./record";

const SAMPLE_MS = 60_000;
/** Below this the minute is treated as idle and not recorded. */
const MIN_CPU_MS = 50;

const KEY = Symbol.for("reading-room.energy-cpu-sampler");

export function startCpuSampler(): void {
  const g = globalThis as Record<symbol, unknown>;
  if (g[KEY] || process.env.ENERGY_PROFILE === "0") return;
  let last = process.cpuUsage();
  const timer = setInterval(() => {
    const delta = process.cpuUsage(last);
    last = process.cpuUsage();
    const cpuMs = (delta.user + delta.system) / 1000;
    if (cpuMs >= MIN_CPU_MS) void recordEnergy({ source: "app", cpuMs }, "app");
  }, SAMPLE_MS);
  timer.unref?.();
  g[KEY] = timer;
}
