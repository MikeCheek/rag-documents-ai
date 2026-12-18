// Runs once when the Next.js server starts. Starts the background worker
// that ingests uploads and re-embeds documents (lib/jobs/worker.ts).
// Set DISABLE_BACKGROUND_WORKER=1 to run it separately (`npm run worker`),
// e.g. on a serverless host where requests can't keep a loop alive.

export async function register() {
  // Written as an if-block (not an early return) so webpack can drop the
  // import from the edge build, where the worker's native modules
  // (@napi-rs/canvas, onnxruntime) can't be bundled.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Agent traces to Langfuse, when its keys are set (lib/tracing.ts).
    if (process.env.NEXT_PHASE !== "phase-production-build") {
      const { startTracing } = await import("./lib/tracing");
      await startTracing();
    }
    if (
      process.env.NEXT_PHASE !== "phase-production-build" &&
      process.env.DISABLE_BACKGROUND_WORKER !== "1" &&
      process.env.DATABASE_URL
    ) {
      const { startWorker } = await import("./lib/jobs/worker");
      startWorker();
      // The app's own CPU time, for the energy profile (lib/energy).
      const { startCpuSampler } = await import("./lib/energy/cpu-sampler");
      startCpuSampler();
    }
  }
}
