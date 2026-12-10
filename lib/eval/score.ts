// Scoring for the retrieval eval (scripts/eval-retrieval.ts): did the
// passages retrieved for a question include the one that answers it?

export type EvalCase = {
  question: string;
  /** Document (file name) the answer lives in. Case-insensitive. Empty for an unanswerable case. */
  document: string;
  /**
   * The documents don't answer this question: it measures whether the
   * retrieval check says so, and is left out of the retrieval scores.
   */
  unanswerable?: boolean;
  /** Optional phrase the answering passage must contain. Case- and whitespace-insensitive. */
  contains?: string;
};

export type RetrievedForEval = { documentName: string; content: string };

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function isHit(c: EvalCase, r: RetrievedForEval): boolean {
  if (normalize(r.documentName) !== normalize(c.document)) return false;
  return c.contains ? normalize(r.content).includes(normalize(c.contains)) : true;
}

/** 1-based rank of the first passage that answers the case, or null. */
export function firstHitRank(c: EvalCase, results: RetrievedForEval[]): number | null {
  const i = results.findIndex((r) => isHit(c, r));
  return i === -1 ? null : i + 1;
}

export type EvalSummary = {
  cases: number;
  /** Share of cases answered by the top passage. */
  hitAt1: number;
  /** Share of cases answered anywhere in the returned passages. */
  hitAtK: number;
  /** Mean reciprocal rank: 1 for rank 1, 0.5 for rank 2, ... 0 for a miss. */
  mrr: number;
};

export function summarize(ranks: (number | null)[]): EvalSummary {
  const n = ranks.length || 1;
  return {
    cases: ranks.length,
    hitAt1: ranks.filter((r) => r === 1).length / n,
    hitAtK: ranks.filter((r) => r !== null).length / n,
    mrr: ranks.reduce<number>((sum, r) => sum + (r ? 1 / r : 0), 0) / n,
  };
}

export function validateCases(raw: unknown): EvalCase[] {
  if (!Array.isArray(raw)) throw new Error("Eval file must be a JSON array of cases.");
  return raw.map((c, i) => {
    if (!c || typeof c.question !== "string") throw new Error(`Case ${i + 1}: "question" is a required string.`);
    if (c.unanswerable === true) return { question: c.question, document: "", unanswerable: true };
    if (typeof c.document !== "string" || !c.document) {
      throw new Error(`Case ${i + 1}: "document" is required (or set "unanswerable": true).`);
    }
    if (c.contains !== undefined && typeof c.contains !== "string") {
      throw new Error(`Case ${i + 1}: "contains" must be a string.`);
    }
    return { question: c.question, document: c.document, contains: c.contains };
  });
}

export type CheckSummary = {
  /** Answerable cases the check passed (yes or partly). */
  answerablePassed: number;
  answerable: number;
  /** Unanswerable cases the check flagged (no, or partly). */
  unanswerableFlagged: number;
  unanswerable: number;
  /** Cases the check couldn't judge (a check call failed). */
  unchecked: number;
};

/** How well the retrieval check tells answerable questions from the rest. */
export function summarizeChecks(
  results: { unanswerable: boolean; verdict: "yes" | "partly" | "no" | null }[]
): CheckSummary {
  const out: CheckSummary = { answerablePassed: 0, answerable: 0, unanswerableFlagged: 0, unanswerable: 0, unchecked: 0 };
  for (const r of results) {
    if (r.verdict === null) {
      out.unchecked++;
      continue;
    }
    if (r.unanswerable) {
      out.unanswerable++;
      if (r.verdict !== "yes") out.unanswerableFlagged++;
    } else {
      out.answerable++;
      if (r.verdict !== "no") out.answerablePassed++;
    }
  }
  return out;
}
