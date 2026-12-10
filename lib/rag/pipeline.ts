import { getOptimizedQuery } from "./optimize-query";
import { localOptimizeQuery } from "./local-nlp";
import { retrieveChunks } from "./retrieve";

// Passages gathered (by meaning and by keywords) before re-ranking picks
// the best 5. With 180-word passages, 12 covered too little text: the
// answer more often fell just outside (npm run eval: 80% in the top 5 with
// 12, 88% with 24, the same as 350-word passages had with 12).
const CANDIDATES = 24;
import { rankDocuments, type RankedChunk, type RerankResultMethod } from "./rerank";
import type { TimingCollector } from "./timing";
import { openrouterLimiter } from "./rate-limiter";
import type { AppSettings } from "@/types";

export type PipelineStage =
  | "optimizing"
  | "retrieving"
  | "reranking"
  | "generating"
  | "rate_limited";

export type PipelineResult = {
  optimizedQuery: string;
  sources: RankedChunk[];
  rerankMethod: RerankResultMethod;
};

export async function runRetrievalPipeline(
  query: string,
  history: { role: "user" | "assistant"; content: string }[],
  summary: string | null,
  settings: AppSettings,
  onStage: (stage: PipelineStage, detail?: string) => void,
  timing: TimingCollector,
  options: { documentIds?: string[]; abortSignal?: AbortSignal } = {}
): Promise<PipelineResult> {
  onStage("optimizing", modeLabel(settings.queryOptimization));
  // Two queries, because the two halves of hybrid search want different
  // inputs: `searchQuery` is embedded (and sent to Cohere), so it should
  // read like natural language; `keywordQuery` only feeds the full-text
  // search, where stripped-down content words are exactly right.
  let searchQuery = query;
  let keywordQuery = query;
  if (settings.queryOptimization === "llm") {
    // Waited for outside the timed span, and recorded separately, so a
    // rate-limit queue delay doesn't masquerade as slow model latency in
    // the "optimize_query" stage's duration.
    const waitStartedAt = Date.now();
    if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap, (waitMs) =>
      onStage("rate_limited", `waiting ${Math.ceil(waitMs / 1000)}s for OpenRouter's rate limit`)
    );
    const actuallyWaitedMs = Date.now() - waitStartedAt;
    if (actuallyWaitedMs > 50) timing.record("rate_limit_wait", actuallyWaitedMs);

    searchQuery = await timing.time("optimize_query", () =>
      getOptimizedQuery(query, history, summary, settings, options.abortSignal)
    );
    keywordQuery = searchQuery;
  } else if (settings.queryOptimization === "local") {
    // The lemmatized keywords are deliberately *not* embedded: the
    // embedding model was trained on full sentences, and "run machine"
    // embeds noticeably worse than "how do I run the machine?".
    keywordQuery = await timing.time("optimize_query_local", () => localOptimizeQuery(query));
  }
  // "off" -> both stay the raw question.

  const scopeNote = options.documentIds?.length
    ? ` · in ${options.documentIds.length} selected document${options.documentIds.length === 1 ? "" : "s"}`
    : "";
  onStage(
    "retrieving",
    (keywordQuery === searchQuery ? searchQuery : `${searchQuery} · keywords: ${keywordQuery}`) + scopeNote
  );
  const retrieved = await timing.time("retrieve", () =>
    retrieveChunks(searchQuery, { limit: CANDIDATES, keywordQuery, documentIds: options.documentIds })
  );

  onStage("reranking", `${retrieved.length} candidate chunk(s)`);
  const { results: sources, method } = await timing.time("rerank", () =>
    rankDocuments(searchQuery, retrieved, 5, settings.rerankMethod, settings.coherePerMinuteCap, (waitMs) =>
      onStage("rate_limited", `waiting ${Math.ceil(waitMs / 1000)}s for Cohere's rate limit`),
      options.abortSignal
    )
  );

  return { optimizedQuery: searchQuery, sources, rerankMethod: method };
}

function modeLabel(mode: "off" | "local" | "llm"): string {
  if (mode === "llm") return "via LLM";
  if (mode === "local") return "local NLP";
  return "skipped";
}
