// Tracing with Langfuse (langfuse/docker-compose.yml): every AI SDK call the
// agent makes (each model round, its tool calls with inputs and results,
// tokens and timings) is sent to a Langfuse server as an OpenTelemetry
// trace, one trace per chat turn.
//
// Off unless LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are set
// (`npm run langfuse:setup` adds them to .env.local). Started once from
// instrumentation.ts. The AI SDK keeps its telemetry integrations, and
// OpenTelemetry its tracer, on globalThis, so registering here reaches the
// route handlers even though Next.js bundles them separately.

import { reachableUrl } from "@/lib/rag/local-url";

let started = false;

export function tracingConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return !!(env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY);
}

export async function startTracing(): Promise<void> {
  if (started || !tracingConfigured()) return;
  started = true;
  // Only traces: no OpenTelemetry metrics or logs exporters.
  process.env.OTEL_METRICS_EXPORTER ??= "none";
  process.env.OTEL_LOGS_EXPORTER ??= "none";
  try {
    const [{ NodeSDK }, { LangfuseSpanProcessor }, { LangfuseVercelAiSdkIntegration }, { registerTelemetry }] = await Promise.all([
      import("@opentelemetry/sdk-node"),
      import("@langfuse/otel"),
      import("@langfuse/vercel-ai-sdk"),
      import("ai"),
    ]);
    const baseUrl = reachableUrl(process.env.LANGFUSE_BASE_URL || "http://host.docker.internal:3100");
    const processor = new LangfuseSpanProcessor({
      baseUrl,
      environment: process.env.NODE_ENV === "production" ? "production" : "development",
    });
    const sdk = new NodeSDK({ spanProcessors: [processor] });
    sdk.start();
    registerTelemetry(new LangfuseVercelAiSdkIntegration());
    // Send what's buffered when the container stops.
    process.once("SIGTERM", () => {
      void processor.forceFlush().catch(() => {});
    });
    console.log(`Tracing: sending agent traces to Langfuse at ${baseUrl}.`);
  } catch (err) {
    started = false;
    console.warn("Tracing: couldn't start Langfuse tracing:", err instanceof Error ? err.message : err);
  }
}
