import { describe, expect, it } from "vitest";
import {
  formatToolCatalog,
  scoreTools,
  toolsToPreload,
  hasNearMatch,
  toolSummary,
  type CatalogTool,
} from "@/lib/agent/tool-catalog";
import { applyToolIntent, chooseRoute, type RouteDecision } from "@/lib/agent/route";

const tools: CatalogTool[] = [
  { name: "search_documents", description: "Search the user's documents.", group: "Built-in" },
  { name: "lastminute-com__search_flights", description: "[lastminute-com] Search flights between two airports. Long details follow…", group: "lastminute-com" },
  { name: "lastminute-com__add_luggage", description: "[lastminute-com] Add checked luggage to a flight booking.", group: "lastminute-com" },
  { name: "microchip__search_microchip_product_documents", description: "[microchip] Search Microchip's technical documentation.", group: "microchip" },
];

describe("toolSummary", () => {
  it("keeps the first sentence without the server tag", () => {
    expect(toolSummary(tools[1].description)).toBe("Search flights between two airports.");
  });

  it("shortens a long sentence at a word boundary", () => {
    const summary = toolSummary(`Finds ${"very ".repeat(40)}long things.`, 40);
    expect(summary.length).toBeLessThanOrEqual(40);
    expect(summary.endsWith("…")).toBe(true);
  });
});

describe("formatToolCatalog", () => {
  it("names built-ins and summarizes extensions, marking the loaded ones", () => {
    const text = formatToolCatalog(tools, new Set(["lastminute-com__add_luggage"]), 5_000)!;
    expect(text).toContain("- Built-in: search_documents");
    expect(text).toContain("  - lastminute-com__search_flights: Search flights between two airports.");
    expect(text).toContain("  - *lastminute-com__add_luggage: Add checked luggage to a flight booking.");
  });

  it("falls back to names only when summaries don't fit", () => {
    const text = formatToolCatalog(tools, new Set(), 450)!;
    expect(text).toContain("- lastminute-com: lastminute-com__search_flights, lastminute-com__add_luggage");
    expect(text).not.toContain("airports");
  });

  it("has nothing to say without extension tools", () => {
    expect(formatToolCatalog(tools.slice(0, 1), new Set(), 5_000)).toBeNull();
  });
});

describe("scoreTools", () => {
  // Two-dimensional stand-ins for embeddings: background requests vary a
  // little around [1, 0]; the request points where the vectors say.
  const background = [[1, 0], [0.99, 0.14], [0.99, -0.14], [0.97, 0.24]];
  const extensions = tools.slice(1);
  const vectors = (query: number[]) => ({ query, tools: [[0.8, 0.6], [0.8, 0.6], [0.8, 0.6]], background });

  it("counts meaningful words from a tool's name, not verbs or the app's own nouns", () => {
    const scores = scoreTools("how much luggage on my flight? check my documents", extensions, vectors([1, 0]));
    const lexical = Object.fromEntries(scores.map((s) => [s.name.split("__")[1], s.lexical]));
    expect(lexical).toEqual({ search_flights: true, add_luggage: true, search_microchip_product_documents: false });
  });

  it("matches words with the same long root, not short look-alikes", () => {
    const compliance: CatalogTool[] = [{ name: "microchip__search_product_compliance_info", description: "[microchip] RoHS and REACH.", group: "microchip" }];
    const vector = { query: [1, 0], tools: [[0.8, 0.6]], background };
    expect(scoreTools("Is the PIC18F47Q10 RoHS compliant?", compliance, vector)[0].lexical).toBe(true);
    expect(scoreTools("Is it complete?", compliance, vector)[0].lexical).toBe(false);
  });

  it("adds weight when the request names the server", () => {
    const [named, unnamed] = [
      scoreTools("ask lastminute", extensions, vectors([1, 0])),
      scoreTools("ask someone", extensions, vectors([1, 0])),
    ].map((list) => list.find((s) => s.name === "lastminute-com__add_luggage")!.score);
    expect(named - unnamed).toBeCloseTo(1.5);
  });

  it("rewards being closer than the background requests usually are", () => {
    const close = scoreTools("x", extensions, vectors([0.8, 0.6]))[0].score;
    const usual = scoreTools("x", extensions, vectors([1, 0]))[0].score;
    expect(close - usual).toBeGreaterThan(2);
  });
});

describe("toolsToPreload", () => {
  it("keeps strong matches near the best one, at most four", () => {
    const scores = [
      { name: "a", score: 6, lexical: false }, { name: "b", score: 5, lexical: true }, { name: "c", score: 4, lexical: false },
      { name: "d", score: 1.6, lexical: true }, { name: "e", score: 2.5, lexical: false },
    ];
    expect(toolsToPreload(scores)).toEqual(["a", "b"]);
  });

  it("accepts a word match with weaker meaning, but not meaning alone at that level", () => {
    expect(toolsToPreload([{ name: "word", score: 1.6, lexical: true }, { name: "meaning", score: 2.5, lexical: false }])).toEqual(["word"]);
    expect(toolsToPreload([{ name: "meaning", score: 2.5, lexical: false }])).toEqual([]);
  });
});

describe("hasNearMatch", () => {
  it("counts a tool that scores well or shares a word, not a distant one", () => {
    expect(hasNearMatch([{ name: "flights", score: 1.67, lexical: true }])).toBe(true);
    expect(hasNearMatch([{ name: "compliance", score: 2.41, lexical: false }])).toBe(true);
    expect(hasNearMatch([{ name: "hotel", score: 0.4, lexical: true }])).toBe(true);
    // "What's the weather forecast for Catania this weekend?" against lastminute.com's tools.
    expect(hasNearMatch([{ name: "search_flights", score: -0.23, lexical: false }])).toBe(false);
    // "What's the latest stable version of Node.js?"
    expect(hasNearMatch([{ name: "select_hotel_options", score: 0.96, lexical: false }])).toBe(false);
    expect(hasNearMatch([])).toBe(false);
  });
});

describe("applyToolIntent", () => {
  const route = (query: string): RouteDecision => chooseRoute({
    query, previousQuestion: null, topSimilarity: null, hasDocuments: true, scoped: false, webAvailable: true,
  });

  it("starts with matching tools instead of a web search the request only seemed to need", () => {
    const decision = route("flight prices from Rome to Paris in May");
    expect(decision.route).toBe("web");
    expect(applyToolIntent(decision, ["lastminute-com__search_flights"])).toMatchObject({
      route: "none", reason: "Starting with the matching tools (search_flights) instead of a lookup.",
    });
  });

  it("lets the agent choose instead of forcing a web search when a catalog tool may fit", () => {
    const decision = route("flight prices from Rome to Paris in May");
    expect(applyToolIntent(decision, [], true)).toMatchObject({
      route: "unsure", reason: "Leaving the first step to the agent: a tool from the catalog may fit better than a web search.",
    });
    const explicit = route("search online for flight prices to Paris");
    expect(applyToolIntent(explicit, [], true)).toBe(explicit);
  });

  it("keeps an explicit web request, a document question, and any route without matches", () => {
    for (const query of ["search online for flight prices to Paris", "what do my documents say about flights?"]) {
      const decision = route(query);
      expect(applyToolIntent(decision, ["lastminute-com__search_flights"])).toBe(decision);
    }
    const decision = route("flight prices from Rome to Paris in May");
    expect(applyToolIntent(decision, [])).toBe(decision);
  });

  it("starts with matching tools over a Shelf passage that only looked close", () => {
    const close = chooseRoute({ query: "Cerca voli da Torino a Catania il 20 gennaio 2027", previousQuestion: null, topSimilarity: 0.95, hasDocuments: true, scoped: false, webAvailable: true });
    expect(["docs", "both"]).toContain(close.route);
    expect(applyToolIntent(close, ["lastminute-com__search_flights"]).route).toBe("none");
    const asked = chooseRoute({ query: "What do my documents say about flights to Catania?", previousQuestion: null, topSimilarity: 0.95, hasDocuments: true, scoped: false, webAvailable: true });
    expect(applyToolIntent(asked, ["lastminute-com__search_flights"])).toBe(asked);
    const selected = chooseRoute({ query: "flights to Catania", previousQuestion: null, topSimilarity: 0.95, hasDocuments: true, scoped: true, webAvailable: true });
    expect(applyToolIntent(selected, ["lastminute-com__search_flights"])).toBe(selected);
  });

  it("keeps the web search when no catalog tool may fit", () => {
    const decision = route("What's the weather forecast for Catania this weekend?");
    expect(decision.route).toBe("web");
    expect(applyToolIntent(decision, [], false)).toBe(decision);
  });
});
