// Does the retrieved material actually answer the question? RAG mode used
// to write an answer from whatever retrieval returned, however loosely
// related; the citation check could only flag problems afterwards. Here
// the passages are judged first, cheaply:
//
//  1. Scores, for free: Cohere's rerank scores are well calibrated (a
//     relevant passage scores high, an unrelated one near 0). Without
//     Cohere, the share of the question's key terms found in the top
//     passages stands in, which can only tell "clearly yes/no" apart.
//  2. Only when the scores are borderline, one short LLM call: "do these
//     passages answer it: yes, partly or no, and what's missing?"
//
// On "no", the route searches once more with a reworded query
// (rewriteForRetry) before answering; the answer is then told the verdict,
// so it says what the documents don't cover instead of filling the gap.

import { ALL_STOPWORDS, tokenizeWords } from "./language";
import { getLlmClient } from "./clients";
import { openrouterLimiter } from "./rate-limiter";
import { logApiCall } from "./usage";
import { stripThink } from "./think";
import { rankDocuments, type RankedChunk, type RerankResultMethod } from "./rerank";
import { retrieveChunks } from "./retrieve";
import type { AppSettings, RetrievalCheck } from "@/types";

export type Verdict = RetrievalCheck["verdict"];

/** Calibrated on Cohere rerank-v3: relevant passages are usually above 0.5. */
const COHERE_YES = 0.5;
const COHERE_NO = 0.05;
/** The local cross-encoder (sigmoid of bge-reranker's logit): a little less sharp. */
const LOCAL_YES = 0.6;
const LOCAL_NO = 0.02;

function contentTerms(text: string): string[] {
  return Array.from(
    new Set(tokenizeWords(text.toLowerCase()).filter((w) => w.length > 2 && !ALL_STOPWORDS.has(w)))
  );
}

/**
 * Share of the question's key terms that appear in the passages (matching
 * on the first 5 letters, a crude stem that copes with plurals and
 * conjugations in English and Italian alike).
 */
export function termCoverage(query: string, passages: string[]): { coverage: number; terms: number } {
  const terms = contentTerms(query);
  if (terms.length === 0) return { coverage: 1, terms: 0 };
  const haystack = new Set(contentTerms(passages.join(" ")).map((w) => w.slice(0, 5)));
  const found = terms.filter((t) => haystack.has(t.slice(0, 5))).length;
  return { coverage: found / terms.length, terms: terms.length };
}

/** "yes"/"no" when the scores alone are clear, "unsure" when the model should judge. */
export function scoreVerdict(
  query: string,
  sources: Pick<RankedChunk, "content" | "relevanceScore">[],
  method: RerankResultMethod
): Verdict | "unsure" {
  if (sources.length === 0) return "no";
  if (method === "cohere" || method === "local") {
    const top = Math.max(...sources.map((s) => s.relevanceScore));
    const [yes, no] = method === "cohere" ? [COHERE_YES, COHERE_NO] : [LOCAL_YES, LOCAL_NO];
    if (top >= yes) return "yes";
    if (top < no) return "no";
    return "unsure";
  }
  // BM25 and vector scores aren't comparable across questions: judge by
  // how much of the question the best passages talk about.
  const { coverage, terms } = termCoverage(query, sources.slice(0, 3).map((s) => s.content));
  if (terms >= 2 && coverage === 0) return "no";
  if (terms >= 3 && coverage >= 0.8) return "yes";
  return "unsure";
}

const GRADE_PROMPT = `You check whether retrieved passages contain the answer to a question, before anyone answers it. Don't answer the question.

Reply with one line of JSON only: {"verdict": "yes" | "partly" | "no", "missing": "<what the passages don't cover, in a few words, or empty>"}
- yes: the passages contain what's needed for a full answer.
- partly: they answer some of it; say which part is missing.
- no: they don't contain the answer (related topic is not enough).`;

/** Reads the grader's reply, tolerating extra text around the JSON. */
export function parseGrade(reply: string): { verdict: Verdict; missing: string | null } | null {
  const text = stripThink(reply);
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (json) {
    try {
      const parsed = JSON.parse(json);
      const verdict = String(parsed.verdict ?? "").toLowerCase();
      if (verdict === "yes" || verdict === "partly" || verdict === "no") {
        const missing = typeof parsed.missing === "string" && parsed.missing.trim() ? parsed.missing.trim().slice(0, 300) : null;
        return { verdict, missing };
      }
    } catch {
      // fall through to the word match
    }
  }
  const word = text.toLowerCase().match(/\b(yes|partly|no)\b/)?.[1] as Verdict | undefined;
  return word ? { verdict: word, missing: null } : null;
}

async function complete(settings: AppSettings, system: string, user: string, abortSignal?: AbortSignal) {
  if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
  const response = await getLlmClient(settings).chat.completions.create(
    {
      model: settings.localLlm?.model ?? settings.openrouterModel,
      temperature: 0,
      max_tokens: 800, // room for a reasoning model's thinking
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    },
    { signal: abortSignal }
  );
  return { reply: response.choices[0]?.message?.content ?? "", tokens: response.usage?.total_tokens };
}

/** Asks the model whether `passages` answer `query`. Null if it couldn't tell. */
export async function gradeWithModel(
  query: string,
  passages: string[],
  settings: AppSettings,
  maxChars: number,
  abortSignal?: AbortSignal
): Promise<{ verdict: Verdict; missing: string | null } | null> {
  let context = "";
  for (const p of passages) {
    if (context.length + p.length > maxChars) {
      context += p.slice(0, Math.max(0, maxChars - context.length));
      break;
    }
    context += `${p}\n\n---\n\n`;
  }
  const { reply, tokens } = await complete(
    settings,
    GRADE_PROMPT,
    `Question: ${query}\n\nPassages:\n${context}`,
    abortSignal
  );
  logApiCall(settings.localLlm ? "local" : "openrouter", "retrieval_check", { tokensUsed: tokens });
  return parseGrade(reply);
}

/** A differently worded search query, for a second try after "no". */
export async function rewriteForRetry(
  query: string,
  missing: string | null,
  settings: AppSettings,
  abortSignal?: AbortSignal
): Promise<string | null> {
  const { reply, tokens } = await complete(
    settings,
    "A document search for the user's question found nothing useful. Write ONE alternative search query for the same need: different wording, synonyms, the more formal or technical terms a document would use. Same language as the question. Output only the query.",
    `Question: ${query}${missing ? `\nWhat the first search missed: ${missing}` : ""}`,
    abortSignal
  );
  logApiCall(settings.localLlm ? "local" : "openrouter", "optimize_query", { tokensUsed: tokens });
  const rewritten = stripThink(reply).split("\n")[0].replace(/^["'\s]+|["'\s]+$/g, "");
  return rewritten && rewritten.toLowerCase() !== query.trim().toLowerCase() ? rewritten.slice(0, 300) : null;
}

/** What the answering model is told, for a verdict other than "yes". */
export function verdictInstruction(check: RetrievalCheck): string | null {
  if (check.verdict === "no") {
    return "A check before answering found that the passages below most likely do NOT answer this question. Say plainly that the documents don't seem to cover it. If something in them is closely related, mention it briefly, with its citation. Don't fill the gap from general knowledge.";
  }
  if (check.verdict === "partly") {
    return `A check before answering found that the passages below answer this question only in part${check.missing ? ` (not covered: ${check.missing})` : ""}. Answer what they support, with citations, then say clearly which part the documents don't cover.`;
  }
  return null;
}

export type CheckOutcome = {
  check: RetrievalCheck | null;
  sources: RankedChunk[];
  rerankMethod: RerankResultMethod;
  /** LLM calls made (grading, rewriting), for the answer's call count. */
  llmCalls: number;
};

/**
 * Judges the retrieved passages and, on "no", searches once more with a
 * reworded query, keeping whichever passages rank best for the original
 * question. At most three LLM calls (grade, rewrite, grade), usually none.
 * Never fails the turn: if a check call fails, the passages are used as
 * they are, unchecked (check: null).
 */
export async function checkAndCorrect(args: {
  query: string;
  sources: RankedChunk[];
  rerankMethod: RerankResultMethod;
  settings: AppSettings;
  documentIds?: string[];
  /** How much passage text a grading request may carry. */
  gradeMaxChars: number;
  onStage: (stage: string, detail?: string) => void;
  abortSignal?: AbortSignal;
}): Promise<CheckOutcome> {
  const { query, settings, abortSignal } = args;
  let sources = args.sources;
  let rerankMethod = args.rerankMethod;
  let llmCalls = 0;

  const label = (s: RankedChunk[]) =>
    s.map((x, i) => `[${i + 1}] (from "${x.documentName}")\n${x.content}`);

  async function judge(current: RankedChunk[]): Promise<{ verdict: Verdict; method: "scores" | "model"; missing: string | null }> {
    const quick = scoreVerdict(query, current, rerankMethod);
    if (quick !== "unsure") return { verdict: quick, method: "scores", missing: null };
    args.onStage("checking", "asking the model whether the passages answer it");
    llmCalls++;
    const graded = await gradeWithModel(query, label(current), settings, args.gradeMaxChars, abortSignal);
    // An unreadable grade: don't block the answer on it.
    return graded ? { ...graded, method: "model" } : { verdict: "yes", method: "model", missing: null };
  }

  try {
    args.onStage("checking", "do the passages answer the question?");
    let result = await judge(sources);
    let retried = false;

    if (result.verdict === "no") {
      llmCalls++;
      const rewritten = await rewriteForRetry(query, result.missing, settings, abortSignal);
      if (rewritten) {
        retried = true;
        args.onStage("retrieving", `second try: ${rewritten}`);
        const again = await retrieveChunks(rewritten, { limit: 12, documentIds: args.documentIds });
        // Old and new candidates together, ranked for the original question.
        const seen = new Set(again.map((c) => c.chunkId));
        const pool = [...again, ...sources.filter((s) => !seen.has(s.chunkId))];
        args.onStage("reranking", `${pool.length} candidate chunk(s)`);
        const ranked = await rankDocuments(query, pool, 5, settings.rerankMethod, settings.coherePerMinuteCap, undefined, abortSignal);
        sources = ranked.results;
        rerankMethod = ranked.method;
        result = await judge(sources);
      }
    }

    return {
      check: { verdict: result.verdict, method: result.method, missing: result.missing, retried },
      sources,
      rerankMethod,
      llmCalls,
    };
  } catch (err) {
    if (abortSignal?.aborted) throw err;
    console.error("Retrieval check failed; answering from the passages unchecked:", err);
    return { check: null, sources, rerankMethod, llmCalls };
  }
}
