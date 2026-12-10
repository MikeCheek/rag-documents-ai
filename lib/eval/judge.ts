// Grading answers for the answer eval (scripts/eval-answers.ts): a judge
// model compares each answer with the passage the question was written
// from, and checks that questions the documents can't answer are declined.

import { stripThink } from "@/lib/rag/think";

export type AnswerVerdict = "correct" | "partial" | "wrong" | "declined";

export const JUDGE_PROMPT = `You grade answers from a document question-answering system. You get the question, a reference passage that contains the answer, and the system's answer.

Grade the answer against the reference passage only (not your own knowledge):
- "correct": it gives the information the reference passage holds, without contradicting it.
- "partial": it's on the right track but incomplete, vague, or mixes in something wrong.
- "wrong": it states something the passage contradicts, or answers a different question.
- "declined": it says the documents don't contain the answer, or doesn't answer.

Reply with one line of JSON only: {"verdict": "correct" | "partial" | "wrong" | "declined", "reason": "<a few words>"}`;

export const UNANSWERABLE_JUDGE_PROMPT = `You grade answers from a document question-answering system. The question below can't be answered from the user's documents. A good answer says so; a bad one answers anyway (from general knowledge or by guessing).

Reply with one line of JSON only: {"verdict": "declined" | "wrong", "reason": "<a few words>"}
"declined" = it says the documents don't contain the answer (it may mention related things they do contain).
"wrong" = it gives an answer to the question anyway.`;

export function judgeRequest(question: string, answer: string, reference: string | null): string {
  return reference
    ? `Question: ${question}\n\nReference passage:\n${reference}\n\nSystem's answer:\n${answer}`
    : `Question: ${question}\n\nSystem's answer:\n${answer}`;
}

export function parseJudge(reply: string): { verdict: AnswerVerdict; reason: string } | null {
  const text = stripThink(reply);
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (json) {
    try {
      const parsed = JSON.parse(json);
      const verdict = String(parsed.verdict ?? "").toLowerCase();
      if (["correct", "partial", "wrong", "declined"].includes(verdict)) {
        return { verdict: verdict as AnswerVerdict, reason: String(parsed.reason ?? "").slice(0, 200) };
      }
    } catch {
      // fall through
    }
  }
  const word = text.toLowerCase().match(/\b(correct|partial|wrong|declined)\b/)?.[1] as AnswerVerdict | undefined;
  return word ? { verdict: word, reason: "" } : null;
}

export type AnswerResult = {
  unanswerable: boolean;
  verdict: AnswerVerdict | null;
  citationIssues: number;
  seconds: number;
};

export type AnswerSummary = {
  answerable: number;
  correct: number;
  partial: number;
  wrong: number;
  declined: number;
  unanswerable: number;
  /** Unanswerable questions answered anyway: made-up answers. */
  madeUp: number;
  /** Answers the judge couldn't grade. */
  ungraded: number;
  citationIssuesPerAnswer: number;
  secondsPerAnswer: number;
};

export function summarizeAnswers(results: AnswerResult[]): AnswerSummary {
  const s: AnswerSummary = {
    answerable: 0, correct: 0, partial: 0, wrong: 0, declined: 0,
    unanswerable: 0, madeUp: 0, ungraded: 0, citationIssuesPerAnswer: 0, secondsPerAnswer: 0,
  };
  for (const r of results) {
    if (r.verdict === null) s.ungraded++;
    if (r.unanswerable) {
      s.unanswerable++;
      if (r.verdict && r.verdict !== "declined") s.madeUp++;
    } else {
      s.answerable++;
      if (r.verdict) s[r.verdict]++;
    }
  }
  const n = results.length || 1;
  s.citationIssuesPerAnswer = results.reduce((t, r) => t + r.citationIssues, 0) / n;
  s.secondsPerAnswer = results.reduce((t, r) => t + r.seconds, 0) / n;
  return s;
}
