import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getLocalContextWindow,
  isLocalAiLab,
  learnContextWindowFromError,
  resetLocalContextCache,
} from "@/lib/rag/local-context";
import { contextLimitsFor, fitPassages } from "@/lib/rag/context-budget";
import { capToolResult, trimToolResults } from "@/lib/agent/loop";

const llm = { baseUrl: "http://lab.test:3500/v1", model: "qwen" };

/** Answers fetches by URL; anything else is a 404. */
function serve(routes: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: string) => {
    const body = routes[url];
    return body === undefined
      ? new Response("not found", { status: 404 })
      : new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("local context window", () => {
  beforeEach(() => resetLocalContextCache());
  afterEach(() => vi.unstubAllGlobals());

  it("reads Local AI Lab's running --ctx-size", async () => {
    serve({ "http://lab.test:3500/api/status": { llm: { state: "running", config: { ctxSize: 8192 } } } });
    expect(await getLocalContextWindow(llm)).toBe(8192);
    expect(isLocalAiLab(llm)).toBe(true);
  });

  it("falls back to llama.cpp /props, then /v1/models (not n_ctx_train)", async () => {
    serve({ "http://lab.test:3500/props": { default_generation_settings: { n_ctx: 12288 } } });
    expect(await getLocalContextWindow(llm)).toBe(12288);
    expect(isLocalAiLab(llm)).toBe(false);

    resetLocalContextCache();
    serve({
      "http://lab.test:3500/v1/models": { data: [{ id: "qwen", max_model_len: 16384, meta: { n_ctx_train: 131072 } }] },
    });
    expect(await getLocalContextWindow(llm)).toBe(16384);

    resetLocalContextCache();
    serve({ "http://lab.test:3500/v1/models": { data: [{ id: "qwen", meta: { n_ctx_train: 131072 } }] } });
    expect(await getLocalContextWindow(llm)).toBeNull();
  });

  it("assumes 8K for a local server that doesn't say", async () => {
    serve({});
    const limits = await contextLimitsFor({ localLlm: llm, openrouterModel: "x" });
    expect(limits).toMatchObject({ windowTokens: 8192, windowKnown: false });
    expect(limits.budgetTokens).toBeLessThan(8192 - 6000 + 1);
  });

  it("learns the window from a refusal, until the server reports a new one", async () => {
    serve({ "http://lab.test:3500/api/status": { llm: { state: "running", config: { ctxSize: 16384 } } } });
    expect(await getLocalContextWindow(llm)).toBe(16384);

    const err = new Error("request (8600 tokens) exceeds the available context size (8192 tokens), try increasing it");
    expect(learnContextWindowFromError(llm, err)).toBe(8192);
    expect(await getLocalContextWindow(llm)).toBe(8192);
    expect(learnContextWindowFromError(llm, new Error("something else"))).toBeNull();
    expect(learnContextWindowFromError(null, err)).toBeNull();

    // The model is restarted with a bigger context: the old refusal is dropped.
    resetLocalContextCache();
    expect(learnContextWindowFromError(llm, err)).toBe(8192);
    serve({ "http://lab.test:3500/api/status": { llm: { state: "running", config: { ctxSize: 32768 } } } });
    expect(await getLocalContextWindow(llm)).toBe(32768);
  });
});

describe("fitting a request into the window", () => {
  const passage = (n: number, words: number) => `[${n}] (from "doc")\n${"word ".repeat(words)}`;

  it("drops neighbors, then the lowest-ranked passages, keeping numbering", () => {
    const withNeighbors = [1, 2, 3].map((n) => passage(n, 600));
    const plain = [1, 2, 3].map((n) => passage(n, 200));
    expect(fitPassages(withNeighbors, plain, 100_000)).toBe(withNeighbors);
    const fitted = fitPassages(withNeighbors, plain, 700);
    expect(fitted).toEqual(plain.slice(0, 2));
    // Even the best passage alone too big: it's shortened, never dropped.
    const one = fitPassages(withNeighbors, plain, 50);
    expect(one).toHaveLength(1);
    expect(one[0].startsWith("[1]")).toBe(true);
  });

  it("caps a tool result by shortening its page text or its result list", () => {
    const page = { url: "u", title: "t", content: "x".repeat(10_000) };
    const capped = capToolResult(page, 2_000) as any;
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(2_000);
    expect(capped).toMatchObject({ url: "u", truncated: true });

    const search = { results: Array.from({ length: 10 }, (_, i) => ({ index: i + 1, content: "y".repeat(500) })) };
    const fewer = capToolResult(search, 2_000) as any;
    expect(fewer.results.length).toBeGreaterThan(0);
    expect(fewer.results.length).toBeLessThan(10);
    expect(fewer.results[0].index).toBe(1);

    const small = { ok: true };
    expect(capToolResult(small, 2_000)).toBe(small);
  });

  it("replaces the oldest tool results until the request fits", () => {
    const toolMsg = (id: string) => ({
      role: "tool",
      content: [{ type: "tool-result", toolCallId: id, toolName: "fetch_web_page", output: { type: "json", value: "z".repeat(7_000) } }],
    });
    const messages = [{ role: "user", content: "q" }, toolMsg("a"), toolMsg("b"), toolMsg("c")];
    expect(trimToolResults(messages, 1_000, 100_000)).toBeNull();

    const trimmed = trimToolResults(messages, 1_000, 4_000)!;
    const kept = trimmed.map((m: any) => (m.role === "tool" ? m.content[0].output.type : m.role));
    // Oldest removed first; the latest result is never touched.
    expect(kept).toEqual(["user", "text", "text", "json"]);
    expect((messages[1] as any).content[0].output.type).toBe("json"); // input not mutated
  });
});

describe("model server address outside Docker", () => {
  it("swaps host.docker.internal for 127.0.0.1, and nothing else", async () => {
    const { reachableUrl } = await import("@/lib/rag/local-url");
    expect(reachableUrl("http://host.docker.internal:3500/v1")).toBe("http://127.0.0.1:3500/v1");
    expect(reachableUrl("http://lab.test:3500/v1")).toBe("http://lab.test:3500/v1");
    expect(reachableUrl("http://host.docker.internal.example.com/v1")).toBe("http://host.docker.internal.example.com/v1");
  });
});
