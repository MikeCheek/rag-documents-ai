import { getOptimizedQuery } from "./optimize-query";
import { localOptimizeQuery } from "./local-nlp";
import { retrieveChunks, SEARCH_CANDIDATES as CANDIDATES, type RetrievedChunk } from "./retrieve";
import { splitQuestion } from "./decompose";
import { reciprocalRankFusion } from "./fusion";

// Passages gathered (by meaning and by keywords) before re-ranking picks
// the best 5. With 180-word passages, 12 covered too little text: the
// answer more often fell just outside (npm run eval: 80% in the top 5 with
// 12, 88% with 24, the same as 350-word passages had with 12).
// For a question split into parts: candidates per part, and the most
// passages reranking sees after merging.
const PART_CANDIDATES = 12;
const MERGED_CANDIDATES = 36;
const TOP = 5;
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
  /** The separate searches a multi-part question was split into, if any. */
  subQueries?: string[];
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
  let subQueries: string[] = [];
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

    const queries = await timing.time("optimize_query", () =>
      getOptimizedQuery(query, history, summary, settings, options.abortSignal)
    );
    searchQuery = queries.length > 1 ? queries.join("; ") : queries[0];
    keywordQuery = searchQuery;
    if (queries.length > 1) subQueries = queries;
  } else if (settings.queryOptimization === "local") {
    // The lemmatized keywords are deliberately *not* embedded: the
    // embedding model was trained on full sentences, and "run machine"
    // embeds noticeably worse than "how do I run the machine?".
    keywordQuery = await timing.time("optimize_query_local", () => localOptimizeQuery(query));
  }
  // "off" -> both stay the raw question.
  if (subQueries.length === 0) subQueries = splitQuestion(query);

  const scopeNote = options.documentIds?.length
    ? ` · in ${options.documentIds.length} selected document${options.documentIds.length === 1 ? "" : "s"}`
    : "";
  onStage(
    "retrieving",
    (subQueries.length
      ? `${subQueries.length} searches: ${subQueries.join(" · ")}`
      : keywordQuery === searchQuery
        ? searchQuery
        : `${searchQuery} · keywords: ${keywordQuery}`) + scopeNote
  );
  const [retrieved, ...partLists] = await timing.time("retrieve", () =>
    Promise.all([
      retrieveChunks(searchQuery, { limit: CANDIDATES, keywordQuery, documentIds: options.documentIds }),
      ...subQueries.map((part) =>
        retrieveChunks(part, { limit: PART_CANDIDATES, documentIds: options.documentIds })
      ),
    ])
  );
  // A split question: every search's passages, merged by rank.
  const candidates = partLists.length
    ? reciprocalRankFusion([retrieved, ...partLists], (c) => c.chunkId)
        .slice(0, MERGED_CANDIDATES)
        .map((f) => f.item)
    : retrieved;

  onStage("reranking", `${candidates.length} candidate chunk(s)`);
  const { results: ranked, method } = await timing.time("rerank", () =>
    rankDocuments(searchQuery, candidates, TOP, settings.rerankMethod, settings.coherePerMinuteCap, (waitMs) =>
      onStage("rate_limited", `waiting ${Math.ceil(waitMs / 1000)}s for Cohere's rate limit`),
      options.abortSignal
    )
  );
  const sources = partLists.length ? coverEveryPart(ranked, partLists) : ranked;

  return {
    optimizedQuery: searchQuery,
    ...(subQueries.length ? { subQueries } : {}),
    sources,
    rerankMethod: method,
  };
}

/**
 * Reranking scores passages against the whole question, so one part can
 * crowd out another. If a part has none of its top passages in the final
 * set, its best one replaces the lowest-ranked passage that no other part
 * depends on.
 */
export function coverEveryPart(ranked: RankedChunk[], partLists: RetrievedChunk[][], topOfPart = 6): RankedChunk[] {
  const result = [...ranked];
  const tops = partLists.map((list) => new Set(list.slice(0, topOfPart).map((c) => c.chunkId)));
  const covers = (i: number) => result.some((r) => tops[i].has(r.chunkId));
  partLists.forEach((list, i) => {
    if (list.length === 0 || covers(i)) return;
    const best = list[0];
    if (result.some((r) => r.chunkId === best.chunkId)) return;
    // From the bottom up, the first passage whose removal leaves every
    // other covered part still covered.
    for (let j = result.length - 1; j >= 0; j--) {
      const removed = result[j];
      const without = result.filter((_, k) => k !== j);
      const stillCovered = tops.every((top, p) => p === i || !result.some((r) => top.has(r.chunkId)) || without.some((r) => top.has(r.chunkId)));
      if (!stillCovered) continue;
      result[j] = { ...best, relevanceScore: Math.min(removed.relevanceScore, ...result.map((r) => r.relevanceScore)) };
      break;
    }
  });
  return result;
}

function modeLabel(mode: "off" | "local" | "llm"): string {
  if (mode === "llm") return "via LLM";
  if (mode === "local") return "local NLP";
  return "skipped";
}
