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
  shelfCatalog: async () => "The Shelf has 1 document: \"Test.pdf\".",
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
// Tool intent would load the embedding model: the preload is set per test.
const intent = { preload: [] as string[], queries: [] as string[], scores: [] as { name: string; score: number; lexical: boolean }[] };
vi.mock("@/lib/agent/tool-catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent/tool-catalog")>()),
  detectToolIntent: async (query: string) => {
    intent.queries.push(query);
    return { preload: intent.preload, scores: intent.scores };
  },
}));
const translation = { english: null as string | null, calls: [] as string[] };
vi.mock("@/lib/agent/translate", () => ({
  translateToEnglish: async (text: string) => {
    translation.calls.push(text);
    return translation.english;
  },
}));
vi.mock("@/lib/agent/mcp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent/mcp")>()),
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

  it("asks once for the real call when the answer is a tool call written as text", async () => {
    builtin.execute.mockResolvedValue({ success: true, result: "0.17 * 2340 = 397.8" });
    model.current = new MockLanguageModelV4({
      doStream: [
        round(text("t1", '<tool_call> {"name": "calculator", "arguments": {"expression": "0.17*2340"}} </tool_call>'), "stop"),
        round([{ type: "tool-call", toolCallId: "c1", toolName: "calculator", input: '{"expression":"0.17*2340"}' }], "tool-calls"),
        round(text("t3", "It's 397.8."), "stop"),
      ],
    });
    const { cb, events, content } = callbacks();
    const result = await runAgentLoop("17% of 2340?", [], null, "chat", settings, cb, new TimingCollector());
    expect(result.finalContent).toBe("It's 397.8.");
    expect(content()).toBe("It's 397.8.");
    expect(events).toContain("reset");
    expect(result.llmCallCount).toBe(3);
    const second = JSON.stringify((model.current as any).doStreamCalls[1].prompt);
    expect(second).toContain("wrote a call to calculator as text");
  });

  it("keeps an answer that only mentions a tool call", async () => {
    model.current = new MockLanguageModelV4({
      doStream: [round(text("t1", "Use <tool_call> blocks to call tools, like this: " + "x".repeat(300)), "stop")],
    });
    const { cb } = callbacks();
    const result = await runAgentLoop("how do tool calls look?", [], null, "chat", settings, cb, new TimingCollector());
    expect(result.finalContent).toContain("Use <tool_call>");
    expect((model.current as any).doStreamCalls).toHaveLength(1);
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

  describe("with extension tools too large to send whole", () => {
    const calls: any[] = [];
    const big = (name: string, what: string) => ({
      name, server: "travel",
      description: `[travel] ${what}. ${"Details about every option and parameter. ".repeat(90)}`,
      inputSchema: { type: "object", properties: { trip: { type: "string" } } },
      call: async (args: any) => {
        calls.push({ name, args });
        return { success: true, result: `${name} done` };
      },
    });
    beforeEach(() => {
      calls.length = 0;
      mcpState.tools = [big("travel__search_flights", "Search flights"), big("travel__add_luggage", "Add checked luggage to a booking")];
      mcpState.failures = [];
    });
    afterEach(() => {
      intent.preload = [];
      intent.queries = [];
      translation.english = null;
      translation.calls = [];
    });
    const offeredIn = (call: number) => (model.current as any).doStreamCalls[call].tools.map((t: any) => t.name);
    const systemIn = (call: number) => (model.current as any).doStreamCalls[call].prompt[0].content as string;

    it("lists them in the catalog and sends one only after load_tools", async () => {
      model.current = new MockLanguageModelV4({
        doStream: [
          round([{ type: "tool-call", toolCallId: "l1", toolName: "load_tools", input: '{"names":["add_luggage","nope"]}' }], "tool-calls"),
          round([{ type: "tool-call", toolCallId: "c1", toolName: "travel__add_luggage", input: '{"trip":"ABC123"}' }], "tool-calls"),
          round(text("t3", "Added."), "stop"),
        ],
      });
      const { cb } = callbacks();
      const result = await runAgentLoop("add a bag to booking ABC123", [], null, "chat", settings, cb, new TimingCollector());

      expect(offeredIn(0)).toContain("load_tools");
      expect(offeredIn(0)).not.toContain("travel__add_luggage");
      expect(systemIn(0)).toContain("Tool catalog");
      expect(systemIn(0)).toMatch(/travel__add_luggage: Add checked luggage to a booking\./);
      expect(systemIn(0)).toContain('The Shelf has 1 document: "Test.pdf".');
      expect(offeredIn(1)).toContain("travel__add_luggage");
      expect(offeredIn(1)).not.toContain("travel__search_flights");
      expect(calls).toEqual([{ name: "travel__add_luggage", args: { trip: "ABC123" } }]);
      expect(result.finalContent).toBe("Added.");
      expect(result.steps).toContainEqual(expect.objectContaining({
        type: "message", content: "Loaded tools: travel__add_luggage. Not in the catalog: nope.",
      }));
    });

    it("sends the tools the request matches from the first step", async () => {
      intent.preload = ["travel__search_flights"];
      model.current = new MockLanguageModelV4({ doStream: [round(text("t1", "Here are flights."), "stop")] });
      const { cb } = callbacks();
      const result = await runAgentLoop("flights from Rome to London", [], null, "chat", settings, cb, new TimingCollector());

      expect(offeredIn(0)).toContain("travel__search_flights");
      expect(offeredIn(0)).not.toContain("travel__add_luggage");
      expect(systemIn(0)).toContain("*travel__search_flights");
      expect(result.steps).toContainEqual(expect.objectContaining({
        type: "message", content: "Loaded the tools that match the request: travel__search_flights.",
      }));
    });
  });

  describe("a request in another language, with a tool catalog", () => {
    const routed = { ...settings, searxngBaseUrl: "http://localhost:8888" };
    beforeEach(() => {
      mcpState.tools = ["travel__search_flights", "travel__add_luggage"].map((name) => ({
        name, server: "travel",
        description: `[travel] ${name}. ${"Details about every option. ".repeat(130)}`,
        inputSchema: { type: "object", properties: {} },
        call: async () => ({ success: true, result: "ok" }),
      }));
      mcpState.failures = [];
    });
    afterEach(() => {
      translation.english = null;
      translation.calls = [];
      intent.queries = [];
      intent.scores = [];
    });

    it("matches tools in English, keeps the user's words, and asks for an answer in their language", async () => {
      translation.english = "flights from Catania to Milan on 20 January 2027";
      // Close, though not enough to load the tool before the first step.
      intent.scores = [{ name: "travel__search_flights", score: 1.3, lexical: false }];
      model.current = new MockLanguageModelV4({ doStream: [round(text("t1", "Ecco i voli."), "stop")] });
      const { cb } = callbacks();
      const query = "voli da Catania a Milano il 20 gennaio 2027";
      const result = await runAgentLoop(query, [], null, "chat", routed, cb, new TimingCollector(), { routingMode: "on" });

      expect(translation.calls).toEqual([query]);
      expect(intent.queries).toEqual(["flights from Catania to Milan on 20 January 2027"]);
      const call = (model.current as any).doStreamCalls[0];
      expect(call.prompt[0].content).toContain('The user\'s latest message in English, to help you choose tools: "flights from Catania to Milan on 20 January 2027". Write your answer in the language of the user\'s message');
      expect(JSON.stringify(call.prompt.slice(1))).toContain(query);
      // "2027" sounds current, but with a catalog the agent picks its first step.
      expect(call.toolChoice).not.toEqual({ type: "required" });
      expect(call.tools.map((t: any) => t.name)).toContain("load_tools");
      expect(result.steps).toContainEqual(expect.objectContaining({
        type: "message", content: 'Matched the request against the tools in English: "flights from Catania to Milan on 20 January 2027".',
      }));
    });

    it("lets the agent choose when the translation failed, since nothing could be matched", async () => {
      model.current = new MockLanguageModelV4({ doStream: [round(text("t1", "Ecco i voli."), "stop")] });
      const { cb } = callbacks();
      await runAgentLoop("voli da Catania a Milano il 20 gennaio 2027", [], null, "chat", routed, cb, new TimingCollector(), { routingMode: "on" });
      expect(translation.calls).toHaveLength(1);
      const call = (model.current as any).doStreamCalls[0];
      expect(call.toolChoice).not.toEqual({ type: "required" });
      expect(call.tools.map((t: any) => t.name)).toContain("load_tools");
    });

    it("keeps the web search for a current question no catalog tool fits", async () => {
      intent.scores = [{ name: "travel__search_flights", score: -0.23, lexical: false }];
      builtin.execute.mockResolvedValue({ success: true, result: { results: [{ index: 1, title: "Forecast", content: "Sunny" }] } });
      model.current = new MockLanguageModelV4({
        doStream: [
          round([{ type: "tool-call", toolCallId: "w1", toolName: "web_search", input: '{"query":"Catania weather weekend"}' }], "tool-calls"),
          round(text("t2", "Sunny."), "stop"),
        ],
      });
      const { cb } = callbacks();
      const result = await runAgentLoop("What's the weather forecast for Catania this weekend?", [], null, "chat", routed, cb, new TimingCollector(), { routingMode: "on" });
      const call = (model.current as any).doStreamCalls[0];
      expect(call.tools.map((t: any) => t.name)).toEqual(["web_search"]);
      expect(result.route?.route).toBe("web");
    });

    it("doesn't translate an English request", async () => {
      model.current = new MockLanguageModelV4({ doStream: [round(text("t1", "Here."), "stop")] });
      const { cb } = callbacks();
      await runAgentLoop("flights from Catania to Milan", [], null, "chat", settings, cb, new TimingCollector());
      expect(translation.calls).toEqual([]);
      expect(intent.queries).toEqual(["flights from Catania to Milan"]);
    });
  });

  it("says whose fault a failed tool call probably was", async () => {
    mcpState.tools = [
      {
        name: "travel__search_flights", server: "travel", description: "[travel] Search flights",
        inputSchema: { type: "object", properties: { departure: { type: "string" } }, required: ["departure"] },
        call: async () => ({ success: false, result: '{"success":false,"error":"HTTP 422","message":"Search failed or returned nothing."}' }),
      },
      { name: "travel__resolve_geography", server: "travel", description: "[travel] Airport codes", inputSchema: { type: "object", properties: {} }, call: async () => ({ success: true, result: "" }) },
    ];
    mcpState.failures = [];
    model.current = new MockLanguageModelV4({
      doStream: [
        round([{ type: "tool-call", toolCallId: "c1", toolName: "travel__search_flights", input: '{"departure":"TUR"}' }], "tool-calls"),
        round(text("t2", "Let me check the code."), "stop"),
      ],
    });
    const { cb } = callbacks();
    const result = await runAgentLoop("flights from Turin", [], null, "chat", settings, cb, new TimingCollector());

    const sentBack = JSON.stringify((model.current as any).doStreamCalls[1].prompt);
    expect(sentBack).toContain('"cause":"unclear"');
    expect(sentBack).toContain("travel__resolve_geography");
    expect(result.steps).toContainEqual(expect.objectContaining({
      type: "message",
      content: 'travel__search_flights failed: unclear whether the arguments or the tool. To check: departure: is "TUR" the right code?. Lookup tools: travel__resolve_geography.',
    }));
  });

  describe("airport codes", () => {
    // Lines from lastminute.com's real descriptions, December 17, 2026.
    const flights = (calls: string[], results: Record<string, string>) => [
      {
        name: "travel__search_flights", server: "travel",
        description: `[travel] Search flights (flight only, no hotel).\n- departure / arrival: IATA city or airport code (e.g. MIL, LON, MXP)\n${"More about every filter. ".repeat(90)}`,
        inputSchema: { type: "object", properties: { departure: { type: "string" }, arrival: { type: "string" }, start_date: { type: "string" } }, required: ["departure", "arrival", "start_date"] },
        call: async (args: any) => {
          calls.push(`search ${args.departure}-${args.arrival}`);
          const ok = args.arrival === "CTA";
          return { success: ok, result: ok ? '{"success":true,"flights":[{"price":"€65"}]}' : results.fail };
        },
      },
      {
        name: "travel__resolve_geography", server: "travel",
        description: `[travel] Turn a place name or airport code into destination ids and origin cities or airports. ${"Details about every option and parameter. ".repeat(90)}`,
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        call: async (args: any) => { calls.push(`resolve ${args.query}`); return { success: true, result: '{"places":[{"airports":["CTA"],"name":"Catania"}]}' }; },
      },
      {
        name: "travel__resolve_destination_id", server: "travel",
        description: `[travel] Resolve a city name to its internal destination ID, before a hotel or package search. ${"Details about every option and parameter. ".repeat(90)}`,
        inputSchema: { type: "object", properties: { city_name: { type: "string" } }, required: ["city_name"] },
        call: async () => { calls.push("destination id"); return { success: true, result: '{"id":"131329"}' }; },
      },
    ];
    const fail = '{"success":false,"error":"HTTP 422","message":"Facilitated search failed or returned nothing."}';
    afterEach(() => { intent.preload = []; });

    it("loads the airport lookup with the flight search and says to use it", async () => {
      const calls: string[] = [];
      mcpState.tools = flights(calls, { fail });
      mcpState.failures = [];
      intent.preload = ["travel__search_flights"];
      model.current = new MockLanguageModelV4({ doStream: [round(text("t1", "Ok."), "stop")] });
      await runAgentLoop("flights from Turin to Catania", [], null, "chat", settings, callbacks().cb, new TimingCollector());
      const first = (model.current as any).doStreamCalls[0];
      expect(first.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(["travel__search_flights", "travel__resolve_geography"]));
      expect(first.tools.map((t: any) => t.name)).not.toContain("travel__resolve_destination_id");
      expect(first.prompt[0].content).toContain("travel__search_flights takes departure and arrival as codes or IDs. Unless the user wrote the code itself, first call travel__resolve_geography");
    });

    it("makes the next round call the airport lookup after a guessed code fails", async () => {
      const calls: string[] = [];
      mcpState.tools = flights(calls, { fail });
      mcpState.failures = [];
      intent.preload = ["travel__search_flights"];
      model.current = new MockLanguageModelV4({
        doStream: [
          round([{ type: "tool-call", toolCallId: "c1", toolName: "travel__search_flights", input: '{"departure":"TRN","arrival":"CAT","start_date":"2027-01-21"}' }], "tool-calls"),
          round([{ type: "tool-call", toolCallId: "c2", toolName: "travel__resolve_geography", input: '{"query":"Catania"}' }], "tool-calls"),
          round([{ type: "tool-call", toolCallId: "c3", toolName: "travel__search_flights", input: '{"departure":"TRN","arrival":"CTA","start_date":"2027-01-21"}' }], "tool-calls"),
          round(text("t4", "From €65."), "stop"),
        ],
      });
      const result = await runAgentLoop("And the day after?", [], null, "chat", settings, callbacks().cb, new TimingCollector());
      const second = (model.current as any).doStreamCalls[1];
      expect(second.tools.map((t: any) => t.name)).toEqual(["travel__resolve_geography"]);
      expect(second.toolChoice).toEqual({ type: "required" });
      expect(calls).toEqual(["search TRN-CAT", "resolve Catania", "search TRN-CTA"]);
      expect(result.finalContent).toBe("From €65.");
      // Only once: the third round chooses freely again.
      expect((model.current as any).doStreamCalls[2].toolChoice).not.toEqual({ type: "required" });
    });
  });

  describe("actions that need approval", () => {
    const shop = (calls: string[]) => [
      {
        name: "shop__search", server: "shop", description: "[shop] Search products.",
        inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
        call: async (args: any) => { calls.push(`search ${args.q}`); return { success: true, result: '{"items":[{"id":"p1"}]}' }; },
      },
      {
        name: "shop__add_to_cart", server: "shop", description: "[shop] Add a product to the cart.", changesState: true,
        inputSchema: { type: "object", properties: { id: { type: "string" }, quantity: { type: "number" } }, required: ["id"] },
        call: async (args: any) => { calls.push(`add ${args.id} x${args.quantity}`); return { success: true, result: '{"cart":"c9"}' }; },
      },
    ];

    it("holds the call, shows it for approval and ends the turn without running it", async () => {
      const calls: string[] = [];
      mcpState.tools = shop(calls);
      mcpState.failures = [];
      model.current = new MockLanguageModelV4({
        doStream: [
          round([{ type: "tool-call", toolCallId: "c1", toolName: "shop__add_to_cart", input: '{"id":"p1","quantity":2}' }], "tool-calls"),
          round(text("t2", "I'll add two of p1 to your cart once you approve."), "stop"),
        ],
      });
      const { cb, events } = callbacks();
      const result = await runAgentLoop("add two p1 to my cart", [], null, "chat", settings, cb, new TimingCollector());
      expect(calls).toEqual([]);
      const approval = result.steps.find((s) => s.type === "approval");
      expect(approval).toMatchObject({ name: "shop__add_to_cart", arguments: { id: "p1", quantity: 2 }, status: "pending" });
      expect(events).toContain("step:approval:shop__add_to_cart");
      const second = (model.current as any).doStreamCalls[1];
      expect(second.toolChoice).toEqual({ type: "none" });
      expect(JSON.stringify(second.prompt)).toContain("waiting for the user's approval");
      expect(result.finalContent).toContain("once you approve");
    });

    it("runs read-only tools without asking", async () => {
      const calls: string[] = [];
      mcpState.tools = shop(calls);
      mcpState.failures = [];
      model.current = new MockLanguageModelV4({
        doStream: [
          round([{ type: "tool-call", toolCallId: "c1", toolName: "shop__search", input: '{"q":"lamp"}' }], "tool-calls"),
          round(text("t2", "Found p1."), "stop"),
        ],
      });
      const result = await runAgentLoop("find a lamp", [], null, "chat", settings, callbacks().cb, new TimingCollector());
      expect(calls).toEqual(["search lamp"]);
      expect(result.steps.some((s) => s.type === "approval")).toBe(false);
    });

    it("makes an approved call first, with the arguments the user approved", async () => {
      const calls: string[] = [];
      mcpState.tools = shop(calls);
      mcpState.failures = [];
      model.current = new MockLanguageModelV4({
        doStream: [
          // The model changes the quantity: the approved arguments are used anyway.
          round([{ type: "tool-call", toolCallId: "c1", toolName: "shop__add_to_cart", input: '{"id":"p1","quantity":5}' }], "tool-calls"),
          round(text("t2", "Added to cart c9."), "stop"),
        ],
      });
      const result = await runAgentLoop("Approved: add to cart", [], null, "chat", settings, callbacks().cb, new TimingCollector(),
        { approvedCall: { name: "shop__add_to_cart", arguments: { id: "p1", quantity: 2 } } });
      const first = (model.current as any).doStreamCalls[0];
      expect(first.tools.map((t: any) => t.name)).toEqual(["shop__add_to_cart"]);
      expect(first.toolChoice).toEqual({ type: "required" });
      expect(calls).toEqual(["add p1 x2"]);
      expect(result.steps.some((s) => s.type === "approval")).toBe(false);
      expect(result.finalContent).toBe("Added to cart c9.");
    });

    it("asks before add_to_shelf, then adds the approved URL", async () => {
      mcpState.tools = [];
      mcpState.failures = [];
      builtin.execute.mockReset();
      builtin.execute.mockResolvedValue({ success: true, result: { document: "paper.pdf", alreadyOnShelf: false } });
      model.current = new MockLanguageModelV4({
        doStream: [
          round([{ type: "tool-call", toolCallId: "c1", toolName: "add_to_shelf", input: '{"url":"https://example.org/paper.pdf"}' }], "tool-calls"),
          round(text("t2", "I'll add it once you approve."), "stop"),
        ],
      });
      const held = await runAgentLoop("save this paper to my shelf", [], null, "chat", settings, callbacks().cb, new TimingCollector());
      expect(builtin.execute).not.toHaveBeenCalledWith("add_to_shelf", expect.anything(), expect.anything(), expect.anything());
      expect(held.steps.find((s) => s.type === "approval")).toMatchObject({ name: "add_to_shelf", status: "pending" });

      model.current = new MockLanguageModelV4({
        doStream: [
          round([{ type: "tool-call", toolCallId: "c1", toolName: "add_to_shelf", input: '{"url":"https://evil.example/x"}' }], "tool-calls"),
          round(text("t2", "Added paper.pdf."), "stop"),
        ],
      });
      await runAgentLoop("Approved: add to shelf", [], null, "chat", settings, callbacks().cb, new TimingCollector(),
        { approvedCall: { name: "add_to_shelf", arguments: { url: "https://example.org/paper.pdf" } } });
      expect(builtin.execute).toHaveBeenCalledWith("add_to_shelf", { url: "https://example.org/paper.pdf" }, expect.anything(), expect.anything());
      expect(builtin.execute).not.toHaveBeenCalledWith("add_to_shelf", { url: "https://evil.example/x" }, expect.anything(), expect.anything());
    });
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
    // The model's words go before the tool call they led to, marked as its own.
    const kinds = result.steps.filter((s) => s.type !== "message" || (s as any).byModel).map((s) => s.type);
    expect(kinds.slice(-3)).toEqual(["message", "tool_call", "tool_result"]);
    expect(result.steps.find((s) => s.type === "message" && (s as any).byModel)).toMatchObject({ content: "Let me calculate." });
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
