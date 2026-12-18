import { reachableUrl } from "./local-url";
import { CohereClient } from "cohere-ai";
import OpenAI from "openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { extractReasoningMiddleware, wrapLanguageModel } from "ai";
import type { AppSettings } from "@/types";
import { withReasoningContentAsReasoning } from "./think";
import { serializedLocalFetch } from "./local-queue";
import { currentEnergyContext, type EnergyContext } from "@/lib/energy/context";
import { recordEnergy } from "@/lib/energy/record";

type LlmSettings = Pick<AppSettings, "localLlm" | "openrouterModel">;

// Every request to the local model goes through one queue, one at a time
// (lib/rag/local-queue.ts): parallel requests share the server's KV cache
// and can push each other out of it. It also checks that the server answers
// before sending, so a stopped or stuck server fails in seconds.
const localFetch: typeof fetch = serializedLocalFetch((input, init) => fetch(input, { ...init, redirect: "error" }), {
  healthCheck: true,
  // The energy profile: how long the server was busy, and for what.
  captureContext: () => currentEnergyContext(),
  onBusy: (ms, context) => {
    const c = context as EnergyContext | undefined;
    void recordEnergy({ source: "local_model", durationMs: ms }, c?.activity, c?.tally);
  },
});

export function getLlmClient(settings: LlmSettings) {
  return settings.localLlm ? getLocalLlmClient(settings.localLlm) : getOpenRouter();
}

export function getLocalLlmClient(config: NonNullable<AppSettings["localLlm"]>) {
  return new OpenAI({
    apiKey: process.env.LOCAL_LLM_API_KEY || "local",
    baseURL: reachableUrl(config.baseUrl),
    fetch: localFetch,
  });
}

// Uses the OpenAI SDK, but pointed at OpenRouter's OpenAI-compatible
// endpoint so any OpenRouter model (including free ones, e.g.
// "openrouter/free") can be used as the main LLM.
let _openrouter: OpenAI | null = null;
export function getOpenRouter() {
  if (_openrouter) return _openrouter;
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is not set. Add it to .env.local.");
  }
  _openrouter = new OpenAI({
    apiKey,
    baseURL: "https://openrouter.ai/api/v1",
    defaultHeaders: {
      // Optional, but OpenRouter uses these for their public leaderboards.
      "HTTP-Referer": process.env.APP_URL || "http://localhost:3000",
      "X-Title": "Reading Room RAG",
    },
  });
  return _openrouter;
}

// Vercel AI SDK's OpenRouter provider — used only by the Agent mode loop
// (lib/agent/loop.ts), which needs AI SDK's multi-step tool-calling
// orchestration. Everything else (RAG answers, query optimization,
// compaction) stays on the plain OpenAI-SDK client above, since a single
// completion call doesn't benefit from it.
let _openrouterAiSdk: ReturnType<typeof createOpenRouter> | null = null;
function getOpenRouterAiSdkProvider() {
  if (_openrouterAiSdk) return _openrouterAiSdk;
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is not set. Add it to .env.local.");
  }
  _openrouterAiSdk = createOpenRouter({
    apiKey,
    appName: "Reading Room",
    appUrl: process.env.APP_URL || "http://localhost:3000",
  });
  return _openrouterAiSdk;
}

export type AgentModelReasoning = {
  effort: "minimal" | "low" | "medium" | "high" | "xhigh" | "none";
  enabled?: boolean;
  exclude?: boolean;
};

export type AgentModelOptions = {
  reasoning?: AgentModelReasoning;
  skipLocalThinking?: boolean;
};

export function getAgentModel(settings: LlmSettings, options: AgentModelOptions = {}) {
  const reasoning = options.reasoning;
  const reasoningSettings = reasoning
    ? {
        reasoning: {
          effort: reasoning.effort,
          enabled: reasoning.enabled ?? true,
          // Deliberately false: this app prefers exposing reasoning over
          // suppressing it.
          exclude: reasoning.exclude ?? false,
        },
      }
    : undefined;

  if (!settings.localLlm) return getOpenRouterAiSdkProvider().chat(settings.openrouterModel, reasoningSettings);

  // Local reasoning models send their thinking as llama.cpp's
  // `reasoning_content` field or as <think> tags in the text; both are
  // turned into proper reasoning here (lib/rag/think.ts), instead of being
  // dropped or leaking into the answer.
  const local = createOpenRouter({
    apiKey: process.env.LOCAL_LLM_API_KEY || "local",
    baseURL: reachableUrl(settings.localLlm.baseUrl),
    fetch: withReasoningContentAsReasoning(localFetch),
    // "strict" only adds stream_options.include_usage: llama.cpp sends token
    // counts on a streamed reply only when asked, and without them agent
    // rounds log no tokens (usage log, Langfuse traces).
    compatibility: "strict",
    ...(options.skipLocalThinking && { extraBody: { chat_template_kwargs: { enable_thinking: false } } }),
  }).chat(settings.localLlm.model, reasoningSettings);
  return wrapLanguageModel({ model: local, middleware: extractReasoningMiddleware({ tagName: "think" }) });
}

let _cohere: CohereClient | null = null;
export function getCohere(): CohereClient | null {
  const token = process.env.COHERE_API_KEY;
  if (!token) return null;
  if (_cohere) return _cohere;
  _cohere = new CohereClient({ token });
  return _cohere;
}

/**
 * Request options for model calls made by the background worker. The
 * client's defaults (a 10-minute timeout, 2 retries) let one frozen local
 * model hold the worker, and every job behind it, for half an hour. With
 * these, the call fails after 5 minutes as "model unavailable" and the
 * job waits while others run.
 */
export const BACKGROUND_CALL = { timeout: 5 * 60_000, maxRetries: 0 } as const;
