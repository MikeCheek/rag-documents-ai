import { describe, expect, it, vi } from "vitest";

// These modules import database and model clients; only their pure parts are tested here.
vi.mock("@/db", () => ({ getDb: () => ({}), documentsTable: {}, chunksTable: {} }));
vi.mock("@/lib/rag/retrieve", () => ({ retrieveChunks: vi.fn(), retrieveChunksDetailed: vi.fn() }));
vi.mock("@/lib/rag/clients", () => ({ getLlmClient: vi.fn(), getAgentModel: vi.fn() }));
vi.mock("@/lib/rag/usage", () => ({ logApiCall: vi.fn() }));

const { stripThink, createThinkFilter, withReasoningContentAsReasoning } = await import("@/lib/rag/think");
const { termCoverage, scoreVerdict, parseGrade, verdictInstruction } = await import("@/lib/rag/sufficiency");
const { isOverviewQuestion } = await import("@/lib/rag/shelf-lookup");
const { sampleForSummary, parseSummaryReply, tidySummary } = await import("@/lib/rag/document-summary");
const { parseReview, gatherEvidence } = await import("@/lib/agent/loop");

describe("think tags", () => {
  it("strips closed, unclosed and template-opened blocks", () => {
    expect(stripThink("<think>plan</think>\n\nAnswer")).toBe("Answer");
    expect(stripThink("Answer<think>still going")).toBe("Answer");
    expect(stripThink("plan only</think>Answer")).toBe("Answer");
    expect(stripThink("No tags")).toBe("No tags");
  });

  it("filters tags split across chunks and keeps the reasoning", () => {
    const f = createThinkFilter();
    const chunks = ["<thi", "nk>step one", " step two</th", "ink>\n\nThe ", "answer <", "b>is</b> 42"];
    const out = chunks.map((c) => f.push(c)).join("") + f.flush();
    expect(out).toBe("The answer <b>is</b> 42");
    expect(f.reasoning()).toBe("step one step two");
  });

  it("handles a block opened by the chat template", () => {
    const f = createThinkFilter();
    const out = ["reasoning here</think>", "Hello"].map((c) => f.push(c)).join("") + f.flush();
    expect(out).toBe("Hello");
    expect(f.reasoning()).toBe("reasoning here");
  });

  it("renames llama.cpp's reasoning_content in a streamed response", async () => {
    const sse = 'data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}\n\ndata: {"choices":[{"delta":{"content":"hi"}}]}\n\n';
    const base = (async () =>
      new Response(sse, { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    const res = await withReasoningContentAsReasoning(base)("http://x");
    const body = await res.text();
    expect(body).toContain('"reasoning":"hmm"');
    expect(body).not.toContain("reasoning_content");
    expect(body).toContain('"content":"hi"');
  });
});

describe("retrieval check", () => {
  it("measures how much of the question the passages mention", () => {
    expect(termCoverage("revenue growth Europe", ["European revenues grew"]).coverage).toBeCloseTo(2 / 3);
    expect(termCoverage("the of", ["x"])).toEqual({ coverage: 1, terms: 0 });
  });

  it("decides from Cohere scores when they are clear", () => {
    const s = (relevanceScore: number) => [{ content: "x", relevanceScore }];
    expect(scoreVerdict("q", s(0.9), "cohere")).toBe("yes");
    expect(scoreVerdict("q", s(0.01), "cohere")).toBe("no");
    expect(scoreVerdict("q", s(0.2), "cohere")).toBe("unsure");
    expect(scoreVerdict("q", [], "cohere")).toBe("no");
  });

  it("falls back to term coverage without Cohere", () => {
    const passages = [{ content: "Quarterly revenue rose in the European market.", relevanceScore: 3 }];
    expect(scoreVerdict("european quarterly revenue", passages, "bm25")).toBe("yes");
    expect(scoreVerdict("penguin migration patterns", passages, "bm25")).toBe("no");
  });

  it("reads the grader's reply, with or without clean JSON", () => {
    expect(parseGrade('{"verdict":"partly","missing":"2024 figures"}')).toEqual({ verdict: "partly", missing: "2024 figures" });
    expect(parseGrade('<think>hm</think>Sure: {"verdict": "YES", "missing": ""}')).toEqual({ verdict: "yes", missing: null });
    expect(parseGrade("No.")).toEqual({ verdict: "no", missing: null });
    expect(parseGrade("can't tell")).toBeNull();
  });

  it("tells the answer what's missing only when something is", () => {
    expect(verdictInstruction({ verdict: "yes", method: "scores" })).toBeNull();
    expect(verdictInstruction({ verdict: "partly", method: "model", missing: "the dates" })).toContain("the dates");
  });
});

describe("overview questions", () => {
  it("recognizes questions about the documents as a whole", () => {
    expect(isOverviewQuestion("Summarize what my documents cover")).toBe(true);
    expect(isOverviewQuestion("Di cosa parlano i miei documenti?")).toBe(true);
    expect(isOverviewQuestion("What was Q3 revenue?")).toBe(false);
  });
});

describe("document summaries", () => {
  it("uses the whole text when it fits, otherwise the opening plus samples", () => {
    expect(sampleForSummary(["a", "b"], 100)).toBe("a\n\nb");
    const segments = Array.from({ length: 50 }, (_, i) => `segment ${i} `.repeat(10));
    const sample = sampleForSummary(segments, 2_000);
    expect(sample.length).toBeLessThanOrEqual(2_000);
    expect(sample.startsWith(segments[0])).toBe(true);
    expect(sample).toContain("[…]");
    expect(sample).toContain("segment 4");
  });

  it("parses the reply, tolerating bold labels and line breaks", () => {
    expect(parseSummaryReply("**SUMMARY:** A report.\n**TOPICS:** revenue,\ncosts.")).toEqual({
      summary: "A report.",
      topics: "revenue, costs",
    });
    expect(parseSummaryReply("Just a sentence.")).toEqual({ summary: "Just a sentence.", topics: null });
  });

  it("keeps 3 sentences and 8 distinct topics, whatever the model sent", () => {
    const summary =
      "A research article from 2025. It uses e.g. the ESP32 at 3.3 V. Fig. 2 shows the board. It also has a GUI. It was validated.";
    const topics = "PPG, HRV, ESP32, ppg, GUI, RMSSD, SDNN, ECG, SCG, BCG, wearables,\n- pulse oximetry.";
    const tidy = tidySummary(summary, topics);
    expect(tidy.summary).toBe("A research article from 2025. It uses e.g. the ESP32 at 3.3 V. Fig. 2 shows the board.");
    expect(tidy.topics).toBe("PPG, HRV, ESP32, GUI, RMSSD, SDNN, ECG, SCG");
    expect(tidySummary(tidy.summary, tidy.topics)).toEqual(tidy);
    expect(tidySummary("Short.", " , ")).toEqual({ summary: "Short.", topics: null });
    // List markers go, leading digits that are part of a topic stay.
    expect(tidySummary("S.", "1. 3D printing\n2) 5G networks\n- 2025 report").topics).toBe("3D printing, 5G networks, 2025 report");
  });
});

describe("draft review", () => {
  it("returns no answer when the draft stands", () => {
    expect(parseReview("<review>Fine.</review><answer>NO_CHANGES</answer>")).toEqual({ review: "Fine.", answer: null });
    expect(parseReview("<review>Fix.</review><answer>New text")).toEqual({ review: "Fix.", answer: "New text" });
  });

  it("gathers numbered passages and other tool results within the limit", () => {
    const sources = [{ documentName: "Doc", content: "Passage one." }] as any;
    const steps = [
      { type: "tool_result", name: "web_search", success: true, result: "Web result." },
      { type: "tool_result", name: "search_documents", success: true, result: "dup" },
    ] as any;
    const evidence = gatherEvidence(sources, steps, 10_000);
    expect(evidence).toContain('[1] (from "Doc")');
    expect(evidence).toContain("Result of web_search");
    expect(evidence).not.toContain("dup");
    expect(gatherEvidence(sources, [{ type: "tool_result", name: "x", success: true, result: "y".repeat(5_000) }] as any, 1_000).length).toBeLessThanOrEqual(1_000);
  });
});

describe("summary jobs while the model is unavailable", async () => {
  vi.doMock("@/lib/rag/embeddings", () => ({ currentEmbeddingModel: () => "m", generateEmbeddings: vi.fn() }));
  vi.doMock("@/lib/rag/ocr", () => ({ ocrPdfPages: vi.fn(), pagesNeedingOcr: vi.fn() }));
  const { isModelUnavailable } = await import("@/lib/jobs/processors");

  it("tells a stopped or overloaded server apart from a bad request", () => {
    expect(isModelUnavailable({ status: 409, message: "Start the language model first" })).toBe(true);
    expect(isModelUnavailable({ status: 503 })).toBe(true);
    expect(isModelUnavailable({ status: 429 })).toBe(true);
    expect(isModelUnavailable(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }))).toBe(true);
    expect(isModelUnavailable({ name: "APIConnectionError", message: "Connection error." })).toBe(true);
    expect(isModelUnavailable({ status: 400, message: "context too long" })).toBe(false);
    expect(isModelUnavailable(new Error("Document has no text"))).toBe(false);
  });
});

describe("passage context", async () => {
  const { contextHeader, gist, titleFromName, withContext } = await import("@/lib/rag/passage-context");

  it("makes a short header from the name and the summary's first sentence", () => {
    expect(titleFromName("3D_Printing_Tips.pdf")).toBe("3D Printing Tips");
    expect(gist("A study of PPG sensors. It uses an ESP32.")).toBe("A study of PPG sensors.");
    expect(gist("x".repeat(400)).length).toBeLessThanOrEqual(301);
    expect(contextHeader({ name: "report.pdf" })).toEqual({ header: "", kind: "none" }); // off by default
    expect(contextHeader({ name: "report.pdf" }, "summary")).toEqual({ header: "Document: report\n\n", kind: "title" });
    expect(contextHeader({ name: "report.pdf", summary: "Q3 results. More." }, "title")).toEqual({
      header: "Document: report\n\n",
      kind: "title",
    });
    expect(withContext("", [{ content: "a", section: "S" }])).toEqual(["a"]);
    expect(contextHeader({ name: "report.pdf", summary: "Q3 results. More." }, "summary")).toEqual({
      header: "Document: report\nAbout: Q3 results.\n\n",
      kind: "summary",
    });
    expect(withContext("H\n\n", [{ content: "a" }, { content: "b", section: "2 Results" }])).toEqual([
      "H\n\na",
      "H\nSection: 2 Results\n\nb",
    ]);
  });
});
