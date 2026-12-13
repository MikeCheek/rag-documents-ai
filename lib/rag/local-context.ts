// The context window of a local OpenAI-compatible model server, which
// (unlike OpenRouter) has no public catalogue to look it up in. Local
// servers are usually started with a small window (Local AI Lab's presets
// use 8–16K), so guessing high makes requests overflow it: llama.cpp then
// refuses them with "request (N tokens) exceeds the available context size".
//
// Asked of the server itself, in order:
//  1. What a refused request reported (see learnContextWindowFromError) -
//     the server's own word on what fits.
//  2. Local AI Lab's GET /api/status: the running model's --ctx-size.
//  3. llama.cpp's GET /props: n_ctx of the running server.
//  4. GET /v1/models, for servers that report it there (vLLM's
//     max_model_len, LM Studio's max_context_length, context_length).
// Cached briefly: the Lab can restart the model with another preset.

import { reachableUrl } from "./local-url";
import type { AppSettings } from "@/types";

type LocalLlm = NonNullable<AppSettings["localLlm"]>;

/** Assumed when a local server doesn't say: small enough for most of them. */
export const DEFAULT_LOCAL_CONTEXT_WINDOW = 8_192;

const CACHE_TTL_MS = 60_000;
const PROBE_TIMEOUT_MS = 2_000;

const cache = new Map<string, { at: number; tokens: number | null }>();
const labEndpoints = new Set<string>();
/** Windows learned from refusals, with what the server reported at the time. */
const learned = new Map<string, { tokens: number; probedThen: number | null }>();

const keyOf = (llm: LocalLlm) => `${llm.baseUrl}|${llm.model}`;

function positiveInt(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 256 ? Math.floor(n) : null;
}

async function getJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: "error",
      headers: process.env.LOCAL_LLM_API_KEY ? { Authorization: `Bearer ${process.env.LOCAL_LLM_API_KEY}` } : {},
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** The server's root: the API base minus a trailing /v1. */
function serverRoot(baseUrl: string): string {
  return baseUrl.replace(/\/v1\/?$/, "");
}

export async function probeContextWindow(llm: LocalLlm): Promise<number | null> {
  const root = serverRoot(reachableUrl(llm.baseUrl));

  const lab = await getJson(`${root}/api/status`);
  const labCtx = positiveInt(lab?.llm?.config?.ctxSize);
  const key = keyOf(llm);
  if (labCtx && lab?.llm?.state !== "stopped") {
    labEndpoints.add(key);
    return labCtx;
  }
  labEndpoints.delete(key);

  const props = await getJson(`${root}/props`);
  const propsCtx = positiveInt(props?.default_generation_settings?.n_ctx) ?? positiveInt(props?.n_ctx);
  if (propsCtx) return propsCtx;

  const models = await getJson(`${reachableUrl(llm.baseUrl)}/models`);
  const list: any[] = Array.isArray(models?.data) ? models.data : [];
  const entry = list.find((m) => m?.id === llm.model) ?? (list.length === 1 ? list[0] : null);
  // Not llama.cpp's meta.n_ctx_train: that's what the model was trained
  // with, not the (usually much smaller) window the server runs.
  return (
    positiveInt(entry?.max_model_len) ??
    positiveInt(entry?.max_context_length) ??
    positiveInt(entry?.context_length) ??
    positiveInt(entry?.meta?.n_ctx) ??
    null
  );
}

/** Uses the last context probe to identify a running Local AI Lab server. */
export function isLocalAiLab(llm: LocalLlm): boolean {
  return labEndpoints.has(keyOf(llm));
}

/** The local model's window, or null when the server doesn't say. */
export async function getLocalContextWindow(llm: LocalLlm): Promise<number | null> {
  const key = keyOf(llm);
  const hit = cache.get(key);
  const probed =
    hit && Date.now() - hit.at < CACHE_TTL_MS
      ? hit.tokens
      : await probeContextWindow(llm).then((tokens) => {
          cache.set(key, { at: Date.now(), tokens });
          return tokens;
        });
  const fromError = learned.get(key);
  if (fromError) {
    // The server now reports another window (e.g. the model was restarted
    // with a bigger context): the old refusal no longer applies.
    if (probed !== fromError.probedThen) learned.delete(key);
    // Otherwise a refusal is proof of what fits: trust it over the report.
    else if (probed === null || fromError.tokens < probed) return fromError.tokens;
  }
  return probed;
}

const OVERFLOW_PATTERNS = [
  // llama.cpp
  /exceeds the available context size \((\d+) tokens\)/i,
  // vLLM / OpenAI-style
  /maximum context length is (\d+) tokens/i,
  /context length of (?:only )?(\d+) tokens/i,
];

/**
 * If an error is a local server refusing an over-long request, remembers
 * the window it reported (so the next request is compacted to fit) and
 * returns it; otherwise null.
 */
export function learnContextWindowFromError(llm: LocalLlm | null, err: unknown): number | null {
  if (!llm) return null;
  const message = String((err as any)?.message ?? err ?? "") + " " + String((err as any)?.responseBody ?? "");
  for (const pattern of OVERFLOW_PATTERNS) {
    const tokens = positiveInt(message.match(pattern)?.[1]);
    if (tokens) {
      learned.set(keyOf(llm), { tokens, probedThen: cache.get(keyOf(llm))?.tokens ?? null });
      return tokens;
    }
  }
  return null;
}

/** For tests. */
export function resetLocalContextCache() {
  cache.clear();
  learned.clear();
  labEndpoints.clear();
}
