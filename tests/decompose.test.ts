import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rag/retrieve", () => ({ retrieveChunks: vi.fn() }));
vi.mock("@/lib/rag/rerank", () => ({ rankDocuments: vi.fn() }));
vi.mock("@/lib/rag/optimize-query", () => ({ getOptimizedQuery: vi.fn() }));
vi.mock("@/lib/rag/local-nlp", () => ({ localOptimizeQuery: vi.fn() }));
vi.mock("@/lib/rag/rate-limiter", () => ({ openrouterLimiter: {} }));

import { parseQueryLines, splitQuestion } from "@/lib/rag/decompose";
import { coverEveryPart } from "@/lib/rag/pipeline";

describe("splitQuestion", () => {
  it.each([
    ["What's the difference between GANs and VAEs?", ["GANs", "VAEs"]],
    ["Compare SLA with DLP printing", ["SLA", "DLP printing"]],
    ["transformers vs. RNNs", ["transformers", "RNNs"]],
    ["differences between the ESP32, the Arduino Uno and the Raspberry Pi", ["ESP32", "Arduino Uno", "Raspberry Pi"]],
    ["Qual è la differenza tra SLA e DLP?", ["SLA", "DLP"]],
    ["confronta la stampa FDM con la SLA", ["stampa FDM", "SLA"]],
    ["How does curiosity-driven RL differ from deployment-efficient RL?", ["curiosity-driven RL", "deployment-efficient RL"]],
    ["SLA compared to FDM", ["SLA", "FDM"]],
  ])("%s", (question, parts) => {
    expect(splitQuestion(question)).toEqual(parts);
  });

  it.each([
    "How does the retrieval check work?",
    "How do they compare?",
    "What are the main results and limitations of the study?",
  ])("leaves %s whole", (question) => {
    expect(splitQuestion(question)).toEqual([]);
  });
});

describe("parseQueryLines", () => {
  it("takes one query per line, without list markers, at most 3", () => {
    expect(parseQueryLines('1. GAN training\n- "VAE latent space"\n\n3) a\nd')).toEqual(["GAN training", "VAE latent space", "a"]);
  });
});

const chunk = (id: number, score = 0.5) => ({
  chunkId: id, documentId: `d${id}`, documentName: `D${id}`, content: "", similarity: score,
  pageStart: null, pageEnd: null, chunkIndex: 0, relevanceScore: score,
});

describe("coverEveryPart", () => {
  it("keeps the ranking when every part is already covered", () => {
    const ranked = [1, 2, 3, 4, 5].map((i) => chunk(i, 1 - i / 10));
    expect(coverEveryPart(ranked, [[chunk(1)], [chunk(4)]]).map((c) => c.chunkId)).toEqual([1, 2, 3, 4, 5]);
  });

  it("swaps the lowest passage for a missing part's best one", () => {
    const ranked = [1, 2, 3, 4, 5].map((i) => chunk(i, 1 - i / 10));
    const out = coverEveryPart(ranked, [[chunk(1)], [chunk(9), chunk(8)]]);
    expect(out.map((c) => c.chunkId)).toEqual([1, 2, 3, 4, 9]);
    expect(out[4].relevanceScore).toBeLessThanOrEqual(0.5);
  });

  it("doesn't remove the only passage of another part", () => {
    const ranked = [1, 2].map((i) => chunk(i));
    const out = coverEveryPart(ranked, [[chunk(1)], [chunk(2)], [chunk(7)]]);
    expect(out.map((c) => c.chunkId).sort()).toEqual([1, 2]);
  });
});
