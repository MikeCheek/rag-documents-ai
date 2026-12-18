import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  changesState,
  cleanDescription,
  connectMcpServer,
  fitMcpTools,
  listServerTools,
  mcpResultToText,
  mcpToolName,
  type McpAgentTool,
  type McpServerConfig,
} from "@/lib/agent/mcp";
import { startTestMcpServer } from "./helpers/mcp-server";

const config = (over: Partial<McpServerConfig>): McpServerConfig => ({
  id: "x",
  name: "calc",
  transport: "http",
  url: null,
  headers: null,
  command: null,
  args: [],
  env: null,
  enabled: true,
  disabledTools: [],
  createdAt: new Date(),
  ...over,
});

describe("MCP client against a real Streamable HTTP server", () => {
  let server: Awaited<ReturnType<typeof startTestMcpServer>>;
  beforeAll(async () => {
    server = await startTestMcpServer("s3cret");
  });
  afterAll(() => server.close());

  it("lists tools, marking switched-off ones", async () => {
    const tools = await listServerTools(
      config({ url: server.url, headers: { Authorization: "Bearer s3cret" }, disabledTools: ["fail"] })
    );
    expect(tools).toEqual([
      { name: "add", description: "Adds two numbers", enabled: true, changesState: false },
      { name: "fail", description: "Always fails", enabled: false, changesState: false },
    ]);
  });

  it("calls a tool and reports tool errors", async () => {
    const client = await connectMcpServer(config({ url: server.url, headers: { Authorization: "Bearer s3cret" } }));
    try {
      const ok = await client.callTool({ name: "add", arguments: { a: 2, b: 40 } });
      expect(mcpResultToText(ok)).toBe("42");
      const bad = await client.callTool({ name: "fail", arguments: {} });
      expect((bad as any).isError).toBe(true);
      expect(mcpResultToText(bad)).toBe("something went wrong");
    } finally {
      await client.close();
    }
  });

  it("fails clearly without the right credentials", async () => {
    await expect(listServerTools(config({ url: server.url }))).rejects.toThrow();
  });

  it("refuses stdio servers unless explicitly allowed", async () => {
    delete process.env.ALLOW_MCP_STDIO;
    await expect(connectMcpServer(config({ transport: "stdio", command: "echo" }))).rejects.toThrow(/ALLOW_MCP_STDIO/);
  });
});

describe("helpers", () => {
  it("builds function-safe, prefixed tool names", () => {
    expect(mcpToolName("github", "create_issue")).toBe("github__create_issue");
    expect(mcpToolName("fs", "read.file")).toBe("fs__read_file");
  });

  it("flattens mixed MCP content to text", () => {
    expect(
      mcpResultToText({
        content: [
          { type: "text", text: "Hello" },
          { type: "image", mimeType: "image/png", data: "..." },
          { type: "resource", resource: { uri: "file:///a", text: "file body" } },
        ],
      })
    ).toBe("Hello\n\n[image: image/png]\n\nfile body");
    expect(mcpResultToText({ content: [], structuredContent: { a: 1 } })).toBe('{"a":1}');
  });
});

describe("fitMcpTools", () => {
  const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): McpAgentTool => ({
    name, description, inputSchema: { type: "object", properties, required },
    call: async () => ({ success: true, result: null }),
  });
  const flights = tool(
    "search_flights",
    [
      "Search flights with filters.",
      "═".repeat(40),
      ...Array.from({ length: 40 }, (_, i) => `Background note ${i}: ${"general advice ".repeat(6)}`),
      "- start_date: YYYY-MM-DD. end_date: YYYY-MM-DD for a return trip, empty for one way.",
      "- sort: price | duration",
    ].join("\n"),
    {
      start_date: { type: "string", title: "Start", description: "x".repeat(400) },
      end_date: { type: "string", examples: ["2027-01-01"] },
      sort: { type: "string" },
      title: { type: "string" },
    },
    ["start_date"],
  );
  const small = (name: string) => tool(name, `${name} does one small thing.`);
  const tokens = (t: McpAgentTool) => Math.ceil(JSON.stringify([t.description, t.inputSchema]).length / 3.5);

  it("leaves tools that fit untouched", () => {
    const tools = [flights, small("a")];
    expect(fitMcpTools(tools, 100_000)).toEqual({ tools, dropped: [] });
  });

  it("keeps the best match whole and lets the others give way", () => {
    const { tools, dropped } = fitMcpTools([flights, small("a"), small("b")], tokens(flights) + tokens(small("a")) + 2);
    expect(tools[0]).toBe(flights);
    expect(tools.map((t) => t.name)).toEqual(["search_flights", "a"]);
    expect(dropped).toEqual(["b"]);
  });

  it("shortens a tool that doesn't fit whole, keeping its parameter lines and property names", () => {
    const { tools, dropped } = fitMcpTools([flights], tokens(flights) - 50);
    expect(dropped).toEqual([]);
    const short = tools[0];
    expect(short.description).toContain("Search flights with filters.");
    expect(short.description).toContain("end_date: YYYY-MM-DD for a return trip, empty for one way.");
    expect(short.description).toContain("- sort: price | duration");
    expect(short.description).not.toContain("═");
    expect(short.description.length).toBeLessThanOrEqual(1_220);
    const schema = short.inputSchema as any;
    expect(Object.keys(schema.properties)).toEqual(["start_date", "end_date", "sort", "title"]);
    expect(schema.properties.start_date.description.length).toBeLessThanOrEqual(120);
    expect(schema.properties.start_date.title).toBeUndefined();
    expect(schema.properties.end_date.examples).toBeUndefined();
    expect(schema.required).toEqual(["start_date"]);
  });

  it("leaves out what doesn't fit even shortened", () => {
    const fitted = fitMcpTools([flights, small("a")], tokens(small("a")) + 1);
    expect(fitted.tools.map((t) => t.name)).toEqual(["a"]);
    expect(fitted.dropped).toEqual(["search_flights"]);
    expect(fitMcpTools([flights], 0)).toMatchObject({ tools: [], dropped: ["search_flights"] });
  });
});

describe("tools that change something", () => {
  it("follows the server's annotations", () => {
    expect(changesState({ name: "search_flights", annotations: { readOnlyHint: true } })).toBe(false);
    expect(changesState({ name: "create_cart", annotations: { readOnlyHint: false } })).toBe(true);
    expect(changesState({ name: "get_report", annotations: { destructiveHint: true } })).toBe(true);
    // Annotations win over the name.
    expect(changesState({ name: "send_preview", annotations: { readOnlyHint: true } })).toBe(false);
  });

  it("reads the verb in the name when there are no annotations", () => {
    expect(changesState({ name: "create_issue" })).toBe(true);
    expect(changesState({ name: "sendMessage" })).toBe(true);
    expect(changesState({ name: "add-luggage" })).toBe(true);
    expect(changesState({ name: "search_issues" })).toBe(false);
    expect(changesState({ name: "get_cart" })).toBe(false);
    expect(changesState({ name: "resolve_geography" })).toBe(false);
    // A verb alone: a calculator's "add".
    expect(changesState({ name: "add" })).toBe(false);
  });

  it("gives way first when tools must be left out, except the best match", () => {
    const big = (name: string, changes = false) => ({
      name, changesState: changes, description: "x".repeat(700), inputSchema: { type: "object", properties: {} },
    });
    const tools = [big("add_luggage", true), big("create_cart", true), big("search_flights"), big("resolve_geography")];
    const { tools: kept, dropped } = fitMcpTools(tools, 650);
    expect(kept.map((t) => t.name)).toEqual(["add_luggage", "search_flights", "resolve_geography"]);
    expect(dropped).toEqual(["create_cart"]);
  });
});

describe("cleanDescription", () => {
  it("drops rule lines and box-drawing around headings", () => {
    const raw = "Search flights.\n═══════════════\n═══ FILTERS ═══\n- departure: IATA code\n\n\n\n───────\nsort: price";
    expect(cleanDescription(raw)).toBe("Search flights.\nFILTERS\n- departure: IATA code\n\nsort: price");
  });

  it("leaves ordinary text alone", () => {
    expect(cleanDescription("Get a hotel - with rooms.\n- id: the hotel")).toBe("Get a hotel - with rooms.\n- id: the hotel");
  });
});
