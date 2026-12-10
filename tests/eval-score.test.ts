import { describe, expect, it } from "vitest";
import { firstHitRank, summarize, validateCases } from "@/lib/eval/score";

const r = (documentName: string, content: string) => ({ documentName, content });

describe("firstHitRank", () => {
  const c = { question: "q", document: "Bio.pdf", contains: "oxidative  Phosphorylation" };

  it("matches document case-insensitively and phrase ignoring case/whitespace", () => {
    expect(firstHitRank(c, [r("other.pdf", "oxidative phosphorylation"), r("bio.pdf", "via OXIDATIVE\nphosphorylation")])).toBe(2);
  });

  it("requires the phrase when given", () => {
    expect(firstHitRank(c, [r("Bio.pdf", "unrelated")])).toBeNull();
  });

  it("matches on document alone without a phrase", () => {
    expect(firstHitRank({ question: "q", document: "a.txt" }, [r("a.txt", "x")])).toBe(1);
  });
});

describe("summarize", () => {
  it("computes hit@1, hit@k and MRR", () => {
    expect(summarize([1, 2, null, 4])).toEqual({ cases: 4, hitAt1: 0.25, hitAtK: 0.75, mrr: (1 + 0.5 + 0 + 0.25) / 4 });
  });
});

describe("validateCases", () => {
  it("rejects malformed input", () => {
    expect(() => validateCases({})).toThrow(/array/);
    expect(() => validateCases([{ question: "q" }])).toThrow(/Case 1/);
  });
});

describe("unanswerable cases and the retrieval check", () => {
  it("accepts unanswerable cases without a document", () => {
    expect(validateCases([{ question: "q?", unanswerable: true }])).toEqual([{ question: "q?", document: "", unanswerable: true }]);
    expect(() => validateCases([{ question: "q?" }])).toThrow(/unanswerable/);
  });

  it("counts passes on answerable cases and flags on unanswerable ones", async () => {
    const { summarizeChecks } = await import("@/lib/eval/score");
    expect(
      summarizeChecks([
        { unanswerable: false, verdict: "yes" },
        { unanswerable: false, verdict: "partly" },
        { unanswerable: false, verdict: "no" },
        { unanswerable: true, verdict: "no" },
        { unanswerable: true, verdict: "yes" },
        { unanswerable: true, verdict: null },
      ])
    ).toEqual({ answerablePassed: 2, answerable: 3, unanswerableFlagged: 1, unanswerable: 2, unchecked: 1 });
  });
});

describe("generating questions", async () => {
  const { isAskable, pickPassages, parseQuestionReply, parseUnanswerableReply } = await import("@/lib/eval/generate");
  const prose = "The ESP32 samples the PPG signal at 500 Hz and streams it over Wi-Fi to the desktop application. ".repeat(6);
  const p = (documentName: string, chunkIndex: number, content = prose) => ({ documentName, chunkIndex, content });

  it("skips short passages, reference lists and number tables", () => {
    expect(isAskable(prose)).toBe(true);
    expect(isAskable("Too short.")).toBe(false);
    expect(isAskable("[1] Smith et al. 2020. [2] Rossi et al. 2021. [3] Li et al. doi 10.1/x. [4] Wu et al. ".repeat(6))).toBe(false);
    expect(isAskable("12.5 | 33.1 | 45.0 | 0.93 | 1.22 | ".repeat(30))).toBe(false);
  });

  it("spreads picks across documents, the same way for the same seed", () => {
    const all = [...Array.from({ length: 10 }, (_, i) => p("a.pdf", i)), p("b.pdf", 0), p("b.pdf", 1)];
    const picked = pickPassages(all, 4, 3);
    expect(picked.map((x) => x.documentName).sort()).toEqual(["a.pdf", "a.pdf", "b.pdf", "b.pdf"]);
    expect(pickPassages(all, 4, 3)).toEqual(picked);
    expect(pickPassages(all, 50).length).toBe(12);
  });

  it("keeps the phrase only when it's really in the passage", () => {
    const passage = p("a.pdf", 0);
    expect(parseQuestionReply('{"question": "At what rate is the PPG signal sampled?", "phrase": "signal at 500 Hz"}', passage)).toEqual({
      question: "At what rate is the PPG signal sampled?",
      document: "a.pdf",
      contains: "signal at 500 Hz",
    });
    expect(parseQuestionReply('{"question": "At what rate is it sampled?", "phrase": "invented words"}', passage)).toEqual({
      question: "At what rate is it sampled?",
      document: "a.pdf",
    });
    expect(parseQuestionReply("no json", passage)).toBeNull();
    expect(parseQuestionReply('{"question": "Not a question", "phrase": "x"}', passage)).toBeNull();
  });

  it("reads a list of unanswerable questions", () => {
    expect(parseUnanswerableReply('Here: ["What is the price of X in 2030?", "short", 3]')).toEqual(["What is the price of X in 2030?"]);
    expect(parseUnanswerableReply("none")).toEqual([]);
  });
});

describe("judging answers", async () => {
  const { parseJudge, summarizeAnswers, judgeRequest } = await import("@/lib/eval/judge");

  it("reads the judge's verdict, with or without clean JSON", () => {
    expect(parseJudge('{"verdict": "Correct", "reason": "matches"}')).toEqual({ verdict: "correct", reason: "matches" });
    expect(parseJudge("<think>hm</think> The answer is partial.")).toEqual({ verdict: "partial", reason: "" });
    expect(parseJudge("unclear")).toBeNull();
  });

  it("counts verdicts, and made-up answers to unanswerable questions", () => {
    const s = summarizeAnswers([
      { unanswerable: false, verdict: "correct", citationIssues: 0, seconds: 2 },
      { unanswerable: false, verdict: "wrong", citationIssues: 2, seconds: 4 },
      { unanswerable: true, verdict: "declined", citationIssues: 0, seconds: 1 },
      { unanswerable: true, verdict: "wrong", citationIssues: 0, seconds: 1 },
    ]);
    expect(s).toMatchObject({ answerable: 2, correct: 1, wrong: 1, unanswerable: 2, madeUp: 1, citationIssuesPerAnswer: 0.5, secondsPerAnswer: 2 });
  });

  it("includes the reference passage only when there is one", () => {
    expect(judgeRequest("q?", "a", "ref")).toContain("Reference passage:\nref");
    expect(judgeRequest("q?", "a", null)).not.toContain("Reference");
  });
});
