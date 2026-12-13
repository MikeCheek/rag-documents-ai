import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { TimingCollector } from "@/lib/rag/timing";
import type { AppSettings } from "@/types";

// Everything that would touch the database or the network is stubbed; the
// model is the AI SDK's own mock, so this exercises the real streamText loop.
const model = { current: null as any };
vi.mock("@/db", () => ({ getDb: () => ({ insert: () => ({ values: async () => {} }) }), toolCallLogTable: {} }));
vi.mock("@/lib/rag/clients", () => ({ getAgentModel: () => model.current }));
// The model's window comes from OpenRouter's catalogue: unknown here, so the default.
vi.mock("@/lib/agent/model-check", () => ({ getContextWindow: async () => null }));
// The Shelf check would load the embedding model and query the database.
const shelf = { text: null as string | null };
vi.mock("@/lib/rag/shelf-lookup", () => ({
  shelfLookup: async () => (shelf.text ? { documentCount: 1, topSimilarity: null, matches: [], text: shelf.text } : null),
  isOverviewQuestion: (query: string) => query === "What do my documents cover?",
}));
const builtin = { execute: vi.fn() };
vi.mock("@/lib/agent/tools", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agent/tools")>();
  return {
    ...actual,
    executeBuiltinTool: (name: string, ...args: unknown[]) => name === "calculator"
      ? actual.executeBuiltinTool(name, args[0] as never, args[1] as AppSettings)
      : builtin.execute(name, ...args),
  };
});
vi.mock("@/lib/rag/usage", () => ({ logApiCall: vi.fn(), incrementChunkUsage: vi.fn() }));
vi.mock("@/lib/agent/memory", () => ({
  listMemories: async () => [],
  formatMemoriesForPrompt: () => "(none)",
  saveMemory: vi.fn(),
  deleteMemory: vi.fn(),
}));
vi.mock("@/lib/agent/custom-tools", () => ({
  loadEnabledCustomTools: async () => [],
  loadConnections: async () => new Map(),
  customToolToFunctionSchema: vi.fn(),
  executeCustomTool: vi.fn(),
}));

const mcpState = {
  tools: [] as any[],
  failures: [] as { server: string; error: string }[],
  closed: 0,
};
vi.mock("@/lib/agent/mcp", () => ({
  openMcpTools: async () => ({
    tools: mcpState.tools,
    failures: mcpState.failures,
    close: async () => {
      mcpState.closed++;
    },
  }),
}));

const { runAgentLoop } = await import("@/lib/agent/loop");

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function round(parts: any[], finish: "stop" | "tool-calls") {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: "stream-start", warnings: [] },
        ...parts,
        { type: "finish", finishReason: { unified: finish, raw: finish }, usage },
      ],
    }),
  };
}

const text = (id: string, ...deltas: string[]) => [
  { type: "text-start", id },
  ...deltas.map((delta) => ({ type: "text-delta", id, delta })),
  { type: "text-end", id },
];

const settings = {
  openrouterModel: "mock",
  agentMaxSteps: 3,
  openrouterPerMinuteCap: 0,
  searxngBaseUrl: null,
  rerankMethod: "bm25",
} as unknown as AppSettings;

function callbacks() {
  const events: string[] = [];
  let content = "";
  return {
    events,
    content: () => content,
    cb: {
      onStage: () => {},
      onStep: (s: any) => events.push(`step:${s.type}:${s.name ?? ""}`),
      onToken: (t: string) => {
        content += t;
        events.push("token");
      },
      onTokenReset: () => {
        content = "";
        events.push("reset");
      },
      onSources: () => events.push("sources"),
    },
  };
}

describe("runAgentLoop", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_ROUTER", "off");
    builtin.execute.mockReset();
    model.current = null;
    mcpState.tools = [];
    mcpState.failures = [];
    mcpState.closed = 0;
    shelf.text = null;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("keeps calls made together in one step within the budget", async () => {
    const call = (id: string) => ({ type: "tool-call", toolCallId: id, toolName: "calculator", input: `{"expression":"${id.length}+1"}` });
    model.current = new MockLanguageModelV4({
      doStream: [
        // Four calls at once with a budget of 3 (settings.agentMaxSteps).
        round([call("a"), call("bb"), call("ccc"), call("dddd")], "tool-calls"),
        round(text("t2", "Done."), "stop"),
      ],
    });
    const { cb } = callbacks();
    const result = await runAgentLoop("sums", [], null, "chat", settings, cb, new TimingCollector());
    const results = result.steps.filter((s) => s.type === "tool_result") as any[];
    expect(results).toHaveLength(4);
    expect(results.filter((r) => r.success)).toHaveLength(3);
    expect(results.filter((r) => !r.success)[0].result).toContain("Step limit reached");
  });

  it("puts the Shelf check in the system prompt", async () => {
    shelf.text = "Shelf check: \"Q3 Report\" looks relevant.";
    model.current = new MockLanguageModelV4({ doStream: [round(text("t1", "Hi."), "stop")] });
    const { cb } = callbacks();
    await runAgentLoop("q3 revenue?", [], null, "chat", settings, cb, new TimingCollector());
    const system = JSON.stringify((model.current as any).doStreamCalls[0].prompt[0]);
    expect(system).toContain("Q3 Report");
  });

  it("reviews the draft in deep thinking when the model doesn't reason, and uses the revision", async () => {
    model.current = new MockLanguageModelV4({
      doStream: [round(text("t1", "Draft: 41."), "stop")],
      doGenerate: async () => ({
        content: [{ type: "text", text: "<review>The sum is wrong.</review>\n<answer>It is 42.</answer>" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage,
        warnings: [],
      }),
    });
    const { cb, content, events } = callbacks();
    const result = await runAgentLoop("6*7?", [], null, "chat", settings, cb, new TimingCollector(), { deepThinking: true });
    expect(result.thinking).toBe("review");
    expect(content()).toBe("It is 42.");
    expect(result.finalContent).toBe("It is 42.");
    expect(events).toContain("reset");
    expect(result.steps.at(-1)).toMatchObject({ type: "reasoning" });
    expect((result.steps.at(-1) as any).content).toContain("The sum is wrong.");
  });

  it("keeps the draft when the review finds nothing to change", async () => {
    model.current = new MockLanguageModelV4({
      doStream: [round(text("t1", "42."), "stop")],
      doGenerate: async () => ({
        content: [{ type: "text", text: "<review>Correct.</review><answer>NO_CHANGES</answer>" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage,
        warnings: [],
      }),
    });
    const { cb, content } = callbacks();
    const result = await runAgentLoop("6*7?", [], null, "chat", settings, cb, new TimingCollector(), { deepThinking: true });
    expect(content()).toBe("42.");
    expect(result.thinking).toBe("review");
  });

  it("offers MCP tools to the model, runs them, and closes the connection", async () => {
    const calls: any[] = [];
    mcpState.tools = [
      {
        name: "weather__forecast",
        description: "[weather] Forecast for a city",
        inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
        call: async (args: any) => {
          calls.push(args);
          return { success: true, result: "Sunny, 24°C" };
        },
      },
    ];
    mcpState.failures = [{ server: "broken", error: "connection refused" }];
    model.current = new MockLanguageModelV4({
      doStream: [
        round([{ type: "tool-call", toolCallId: "c1", toolName: "weather__forecast", input: '{"city":"Rome"}' }], "tool-calls"),
        round(text("t2", "It's sunny in Rome."), "stop"),
      ],
    });

    const { cb } = callbacks();
    const result = await runAgentLoop("weather in Rome?", [], null, "chat", settings, cb, new TimingCollector());

    expect(calls).toEqual([{ city: "Rome" }]);
    expect(result.finalContent).toBe("It's sunny in Rome.");
    const toolResult = result.steps.find((s) => s.type === "tool_result") as any;
    expect(toolResult).toMatchObject({ name: "weather__forecast", success: true });
    expect(result.steps[0]).toMatchObject({ type: "message", content: expect.stringMatching(/broken.*connection refused/) });
    // The model was actually offered the tool.
    const offered = (model.current as any).doStreamCalls[0].tools.map((t: any) => t.name);
    expect(offered).toContain("weather__forecast");
    expect(mcpState.closed).toBe(1);
  });

  it("closes MCP connections even when the turn fails", async () => {
    model.current = new MockLanguageModelV4({
      doStream: [{ stream: simulateReadableStream({ chunks: [{ type: "error", error: new Error("boom") }] }) }],
    });
    const { cb } = callbacks();
    await expect(runAgentLoop("x", [], null, "chat", settings, cb, new TimingCollector())).rejects.toThrow("boom");
    expect(mcpState.closed).toBe(1);
  });

  it("streams the final answer, discarding preamble before a tool call", async () => {
    model.current = new MockLanguageModelV4({
      doStream: [
        round(
          [
            ...text("t1", "Let me ", "calculate."),
            { type: "tool-call", toolCallId: "c1", toolName: "calculator", input: '{"expression":"6*7"}' },
          ],
          "tool-calls"
        ),
        round(text("t2", "The answer ", "is 42."), "stop"),
      ],
    });

    const timing = new TimingCollector();
    const { cb, events, content } = callbacks();
    const result = await runAgentLoop("what is 6*7", [], null, "chat", settings, cb, timing);

    expect(result.finalContent).toBe("The answer is 42.");
    expect(content()).toBe("The answer is 42.");
    expect(result.llmCallCount).toBe(2);
    // Preamble was streamed, then reset once the round turned out to call a tool.
    expect(events.indexOf("reset")).toBeGreaterThan(events.indexOf("token"));
    expect(events).toContain("step:tool_call:calculator");
    expect(events).toContain("step:message:");
    const toolResult = result.steps.find((s) => s.type === "tool_result") as any;
    expect(toolResult.success).toBe(true);
    expect(toolResult.result).toContain("42");
    // The caller records "total"; the loop must not record it a second time.
    expect(timing.getAll().filter((t: any) => t.stage === "total")).toHaveLength(0);
    expect(timing.getAll().filter((t: any) => t.stage === "llm_call")).toHaveLength(2);
  });

  it("reports running out of steps instead of returning preamble", async () => {
    const call = (id: string) =>
      round(
        [...text(`t${id}`, "Still working"), { type: "tool-call", toolCallId: id, toolName: "calculator", input: '{"expression":"1+1"}' }],
        "tool-calls"
      );
    model.current = new MockLanguageModelV4({
      doStream: Array.from({ length: 10 }, (_, i) => call(String(i))),
    });

    const { cb, content } = callbacks();
    const result = await runAgentLoop("loop", [], null, "chat", settings, cb, new TimingCollector());
    expect(result.finalContent).toBe("I wasn't able to finish within the step limit.");
    expect(content()).toBe(result.finalContent);
  });

  it("forces a final answer once the tool budget is used up", async () => {
    const call = (id: string) =>
      round([{ type: "tool-call", toolCallId: id, toolName: "calculator", input: `{"expression":"${id}+1"}` }], "tool-calls");
    model.current = new MockLanguageModelV4({
      doStream: [call("1"), call("2"), call("3"), round(text("t4", "Best answer from what I found."), "stop")],
    });

    const { cb } = callbacks();
    const result = await runAgentLoop("loop", [], null, "chat", settings, cb, new TimingCollector());
    expect(result.finalContent).toBe("Best answer from what I found.");
    const calls = (model.current as any).doStreamCalls;
    // Rounds with budget left may call tools; the one after the third call may not.
    expect(calls[2].toolChoice?.type).not.toBe("none");
    expect(calls[3].toolChoice).toEqual({ type: "none" });
  });

  it("keeps the model's reasoning as a step, streamed live, out of the answer", async () => {
    const reasoning = (id: string, ...deltas: string[]) => [
      { type: "reasoning-start", id },
      ...deltas.map((delta) => ({ type: "reasoning-delta", id, delta })),
      { type: "reasoning-end", id },
    ];
    model.current = new MockLanguageModelV4({
      doStream: [
        round(
          [
            ...reasoning("r1", "Need to ", "compute 6*7."),
            { type: "tool-call", toolCallId: "c1", toolName: "calculator", input: '{"expression":"6*7"}' },
          ],
          "tool-calls"
        ),
        round([...reasoning("r2", "It is 42."), ...text("t2", "42.")], "stop"),
      ],
    });

    const { cb, content } = callbacks();
    const live: string[] = [];
    const result = await runAgentLoop("6*7?", [], null, "chat", settings, { ...cb, onReasoning: (t) => live.push(t) }, new TimingCollector(), {
      deepThinking: true,
    });

    expect(content()).toBe("42.");
    expect(live.join("")).toBe("Need to compute 6*7.It is 42.");
    const kinds = result.steps.map((s) => s.type);
    // Each round's reasoning lands before what that round did.
    expect(kinds).toEqual(["reasoning", "tool_call", "tool_result", "reasoning"]);
    expect(result.steps[0]).toEqual({ type: "reasoning", content: "Need to compute 6*7." });
    // The model reasoned: no extra review pass.
    expect(result.thinking).toBe("native");
  });

  it("reports deep research progress and tells the model its budget", async () => {
    model.current = new MockLanguageModelV4({
      doStream: [
        round([{ type: "tool-call", toolCallId: "c1", toolName: "calculator", input: '{"expression":"1+1"}' }], "tool-calls"),
        round(text("t2", "Report."), "stop"),
      ],
    });
    const stages: [string, string | undefined][] = [];
    const { cb } = callbacks();
    await runAgentLoop("research x", [], null, "chat", settings, { ...cb, onStage: (s, d) => stages.push([s, d]) }, new TimingCollector(), {
      deepResearch: true,
    });
    expect(stages).toContainEqual(["deep_research", "0 searches · 0 pages read · 1 of 16 steps"]);
    const system = JSON.stringify((model.current as any).doStreamCalls[0].prompt[0]);
    expect(system).toContain("up to 16 tool calls");
    // No SearXNG configured: research is told it's documents-only.
    expect(system).toContain("Web search isn't set up");
  });

  it("keeps the partial answer when stopped mid-stream", async () => {
    const controller = new AbortController();
    model.current = new MockLanguageModelV4({
      doStream: [
        {
          stream: simulateReadableStream({
            chunks: [
              { type: "stream-start", warnings: [] },
              ...text("t1", "The answer ", "is ", "forty-two", " and more"),
              { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
            ] as any[],
            chunkDelayInMs: 20,
          }),
        },
      ],
    });

    const { cb, content } = callbacks();
    const onToken = cb.onToken;
    let tokens = 0;
    cb.onToken = (t: string) => {
      onToken(t);
      // Stop right after the third token arrives, as the Stop button would.
      if (++tokens === 3) controller.abort();
    };

    const result = await runAgentLoop("q", [], null, "chat", settings, cb, new TimingCollector(), {
      abortSignal: controller.signal,
    });
    expect(result.finalContent).toBe("The answer is forty-two");
    expect(content()).toBe("The answer is forty-two");
    expect(result.llmCallCount).toBe(0);
  });

  it("surfaces model errors instead of returning an empty answer", async () => {
    model.current = new MockLanguageModelV4({
      doStream: [{ stream: simulateReadableStream({ chunks: [{ type: "error", error: new Error("upstream 503") }] }) }],
    });
    const { cb } = callbacks();
    await expect(runAgentLoop("x", [], null, "chat", settings, cb, new TimingCollector())).rejects.toThrow(
      "upstream 503"
    );
  });
});

describe("agent router execution", () => {
  const webSettings = { ...settings, searxngBaseUrl: "http://localhost:8888" };
  const passage = {
    chunkId: 7, documentId: "doc", documentName: "Report", content: "The answer is 42.",
    similarity: 0.9, relevanceScore: 0.9,
  };

  beforeEach(() => {
    shelf.text = null;
    builtin.execute.mockReset().mockResolvedValue({
      success: true, sources: [passage], result: { results: [{ index: 8, content: passage.content }] },
    });
  });

  async function turn(query: string, config = settings, routingMode: "on" | "off" | "observe" = "on") {
    return runAgentLoop(query, [], null, "chat", config, callbacks().cb, new TimingCollector(), { routingMode });
  }

  it("injects prefetched passages with numbered citations and spends the first tool budget on them", async () => {
    model.current = new MockLanguageModelV4({ doStream: [round(text("t", "42 [1]."), "stop")] });
    const result = await turn("What does my paper say?", { ...settings, agentMaxSteps: 1 });
    const first = model.current.doStreamCalls[0];
    expect(first.toolChoice.type).toBe("none");
    expect(JSON.stringify(first.prompt)).toContain(passage.content);
    expect(JSON.stringify(first.prompt)).toMatch(/"index":1/);
    expect(result.sources).toEqual([passage]);
    expect(result.steps.filter(step => step.type === "tool_call")).toHaveLength(1);
    expect(result.route).toMatchObject({ route: "docs", followed: true });
  });

  it.each([
    ["Search the web for Rust", "web_search", '{"query":"Rust"}'],
    ["Read https://example.com/", "fetch_web_page", '{"url":"https://example.com/"}'],
  ])("restricts the first round for %s and restores all tools", async (query, name, input) => {
    model.current = new MockLanguageModelV4({ doStream: [
      round([{ type: "tool-call", toolCallId: "c1", toolName: name, input }], "tool-calls"),
      round(text("t", "Here is the answer."), "stop"),
    ] });
    await turn(query, webSettings);
    const [first, second] = model.current.doStreamCalls;
    expect(first.toolChoice.type).toBe("required");
    expect(first.tools.map((entry: { name: string }) => entry.name)).toEqual([name]);
    expect(second.tools.some((entry: { name: string }) => entry.name === "calculator")).toBe(true);
    expect(second.toolChoice.type).toBe("auto");
  });

  it("prefetches only documents when both is routed with a single tool step", async () => {
    model.current = new MockLanguageModelV4({ doStream: [round(text("t", "42 [1]."), "stop")] });
    const result = await turn("Find newer techniques than those in my survey", { ...webSettings, agentMaxSteps: 1 });
    expect(result.route?.route).toBe("both");
    expect(result.finalContent).toBe("42 [1].");
    expect(model.current.doStreamCalls[0].toolChoice.type).toBe("none");
    expect(builtin.execute.mock.calls.map(call => call[0])).toEqual(["search_documents"]);
  });

  it("requires the web lookup before showing Shelf evidence when both sources fit the budget", async () => {
    model.current = new MockLanguageModelV4({ doStream: [
      round([{ type: "tool-call", toolCallId: "c1", toolName: "web_search", input: '{"query":"new techniques"}' }], "tool-calls"),
      round(text("t", "Combined answer."), "stop"),
    ] });
    const result = await turn("Find newer techniques than those in my survey", { ...webSettings, agentMaxSteps: 2 });
    const [first, second] = model.current.doStreamCalls;
    expect(first.toolChoice.type).toBe("required");
    expect(first.tools.map((entry: { name: string }) => entry.name)).toEqual(["web_search"]);
    expect(JSON.stringify(first.prompt)).not.toContain(passage.content);
    expect(JSON.stringify(second.prompt)).toContain(passage.content);
    expect(second.toolChoice.type).toBe("none");
    expect(result.route).toMatchObject({ route: "both", firstSource: "both", finished: true });
  });

  it("records the recommendation without prefetching or forcing tools in observe mode", async () => {
    model.current = new MockLanguageModelV4({ doStream: [round(text("t", "Answer."), "stop")] });
    const result = await turn("Find newer techniques than those in my survey", webSettings, "observe");
    expect(builtin.execute).not.toHaveBeenCalled();
    expect(model.current.doStreamCalls[0].toolChoice.type).toBe("auto");
    expect(result.route).toMatchObject({ route: "both", firstSource: "none", mode: "observe" });
  });

  it("replays saved web evidence without executing the network tool and reports the finished answer", async () => {
    model.current = new MockLanguageModelV4({ doStream: [
      round([{ type: "tool-call", toolCallId: "c1", toolName: "web_search", input: '{"query":"Rust"}' }], "tool-calls"),
      round(text("answer", "Finished answer."), "stop"),
    ] });
    const result = await runAgentLoop("Search the web for Rust", [], null, "", webSettings, callbacks().cb,
      new TimingCollector(), { routingMode: "on", replayEvaluation: { webResults: new Map([["web_search", ["Recorded evidence"]]]) } });
    expect(builtin.execute).not.toHaveBeenCalled();
    expect(JSON.stringify(model.current.doStreamCalls[1].prompt)).toContain("Recorded evidence");
    expect(result.replay).toEqual({ firstSource: "web", finished: true });
  });

  it("routes an overview through list_documents", async () => {
    model.current = new MockLanguageModelV4({ doStream: [round(text("t", "Overview."), "stop")] });
    await turn("What do my documents cover?");
    expect(builtin.execute.mock.calls[0][0]).toBe("list_documents");
  });

  it("keeps the first request unchanged for unsure and off", async () => {
    const run = async (mode: "on" | "off") => {
      model.current = new MockLanguageModelV4({ doStream: [round(text("t", "Answer."), "stop")] });
      await turn("Explain recursion", settings, mode);
      return model.current.doStreamCalls[0];
    };
    expect(await run("on")).toEqual(await run("off"));
    expect(builtin.execute).not.toHaveBeenCalled();
  });

  it("starts a direct task with non-lookup tools and restores source tools in the next round", async () => {
    model.current = new MockLanguageModelV4({ doStream: [
      round([{ type: "tool-call", toolCallId: "c1", toolName: "calculator", input: '{"expression":"1+1"}' }], "tool-calls"),
      round(text("answer", "Here is an example."), "stop"),
    ] });
    const result = await turn("Can you provide examples of addition?", webSettings);
    const [first, second] = model.current.doStreamCalls;
    expect(result.route).toMatchObject({ route: "none", firstSource: "none" });
    expect(first.tools.map((entry: { name: string }) => entry.name)).toContain("calculator");
    expect(first.tools.map((entry: { name: string }) => entry.name)).not.toContain("search_documents");
    expect(second.tools.map((entry: { name: string }) => entry.name)).toContain("search_documents");
  });

  it("builds the forced lookup from the latest relevant question even with oversized older history", async () => {
    model.current = new MockLanguageModelV4({ doStream: [
      round([{ type: "tool-call", toolCallId: "c1", toolName: "web_search", input: '{"query":"Rust release"}' }], "tool-calls"),
      round(text("answer", "Found it."), "stop"),
    ] });
    await runAgentLoop("Search the web for Rust releases",
      [{ role: "user", content: "OLD TEXT ".repeat(20_000) }], null, "", webSettings, callbacks().cb,
      new TimingCollector(), { routingMode: "on" });
    const first = model.current.doStreamCalls[0];
    expect(first.toolChoice.type).toBe("required");
    expect(JSON.stringify(first.prompt)).not.toContain("OLD TEXT");
  });

  it("keeps going if prefetch fails", async () => {
    builtin.execute.mockRejectedValueOnce(new Error("Search unavailable"));
    model.current = new MockLanguageModelV4({ doStream: [round(text("t", "Answer."), "stop")] });
    const result = await turn("What does my paper say?");
    expect(result.finalContent).toBe("Answer.");
    expect(result.steps.find(step => step.type === "tool_result")).toMatchObject({ success: false });
  });

  it("falls back once if the provider rejects required tool choice before streaming", async () => {
    model.current = new MockLanguageModelV4({ doStream: [
      { stream: simulateReadableStream({ chunks: [{ type: "error", error: new Error("Unsupported tool_choice: required") }] }) },
      round(text("t", "Fallback answer."), "stop"),
    ] });
    const result = await turn("Search the web for Rust", webSettings);
    expect(result.finalContent).toBe("Fallback answer.");
    expect(model.current.doStreamCalls.map((call: any) => call.toolChoice.type)).toEqual(["required", "auto"]);
  });

  it("discards an invalid first answer, runs the fallback search, and retries with the web result", async () => {
    model.current = new MockLanguageModelV4({ doStream: [
      round(text("draft", "Premature answer."), "stop"),
      round(text("answer", "Fallback answer."), "stop"),
    ] });
    const result = await turn("Search the web for Rust", webSettings);
    expect(result.finalContent).toBe("Fallback answer.");
    expect(builtin.execute.mock.calls.map(call => call[0])).toEqual(["web_search"]);
    expect(result.route).toMatchObject({ firstSource: "web" });
    expect(model.current.doStreamCalls.map((call: any) => call.toolChoice.type)).toEqual(["required", "auto"]);
  });
});
