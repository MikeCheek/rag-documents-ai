import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
vi.mock("@xenova/transformers", () => ({
  env: {},
  pipeline: async () => async (texts: string[]) => {
    calls.push(...texts);
    if (texts.some((t) => t.includes("boom"))) throw new Error("model failed");
    return { data: new Float32Array(texts.length * 384).fill(0.5) };
  },
}));
vi.mock("@/lib/rag/usage", () => ({ logApiCall: vi.fn() }));

import { clearQueryEmbeddingCache, generateEmbedding } from "@/lib/rag/embeddings";

describe("query embedding cache", () => {
  beforeEach(() => {
    calls.length = 0;
    clearQueryEmbeddingCache();
  });

  it("embeds a repeated query once, also when the calls overlap", async () => {
    const [a, b] = await Promise.all([generateEmbedding("what is RoHS"), generateEmbedding("what is RoHS")]);
    const c = await generateEmbedding("what is RoHS");
    expect(calls).toHaveLength(1);
    expect(a).toHaveLength(384);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("doesn't keep a failure", async () => {
    await expect(generateEmbedding("boom")).rejects.toThrow("model failed");
    await expect(generateEmbedding("boom")).rejects.toThrow("model failed");
    expect(calls).toHaveLength(2);
  });

  it("drops the least recently used query past 200", async () => {
    await generateEmbedding("q0");
    for (let i = 1; i <= 199; i++) await generateEmbedding(`q${i}`);
    await generateEmbedding("q0"); // used again: now the newest
    await generateEmbedding("q200"); // pushes out q1, not q0
    calls.length = 0;
    await generateEmbedding("q0");
    expect(calls).toHaveLength(0);
    await generateEmbedding("q1");
    expect(calls).toHaveLength(1);
  });
});
