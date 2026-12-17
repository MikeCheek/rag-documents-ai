import { describe, expect, it } from "vitest";
import { codeParameters, diagnoseToolFailure, lookupToolForParams, reportsFailure, schemaProblems } from "@/lib/agent/tool-failure";

// The real errors lastminute.com's flight search returned on December 16, 2026.
const NOTHING = '{"success":false,"error":"HTTP 422","message":"Facilitated search failed or returned nothing.","timestamp":"2026-12-16T17:33:16"}';
const BAD_BAGGAGE = '{"success":false,"error":"Invalid baggage_included","message":"baggage_included must be one of [\'cabin\', \'cabin_and_checked\', \'checked\']"}';
const OLD_DATE = '{"success":false,"error":"Invalid start_date","message":"Value error, start_date year must be >= 2026"}';

const schema = {
  properties: {
    departure: { type: "string" }, arrival: { type: "string" }, start_date: { type: "string" },
    end_date: { type: "string" }, baggage_included: { type: "string" }, adults: { type: "integer" },
    sort: { type: "string", enum: ["price", "duration"] },
  },
  required: ["departure", "arrival", "start_date"],
};
const siblings = ["lm__search_flights", "lm__resolve_geography", "lm__resolve_destination_id", "lm__add_luggage", "lm__find_destinations"];

describe("reportsFailure", () => {
  it("spots failures reported in the body", () => {
    expect(reportsFailure(NOTHING)).toBe(true);
    expect(reportsFailure('{"ok":false}')).toBe(true);
    expect(reportsFailure('{"error":"boom","code":500}')).toBe(true);
  });

  it("leaves data alone, even with an error field next to it", () => {
    expect(reportsFailure('{"success":true,"flights":[]}')).toBe(false);
    expect(reportsFailure('{"error":null,"results":[1]}')).toBe(false);
    expect(reportsFailure('{"results":[],"error":"partial"}')).toBe(false);
    expect(reportsFailure("Sunny, 24°C")).toBe(false);
  });
});

describe("diagnoseToolFailure", () => {
  const diagnose = (args: Record<string, unknown>, error: string) =>
    diagnoseToolFailure({ name: "lm__search_flights", args, error, schema, siblings });

  it("blames a guessed code when the tool only says it found nothing, and points to the lookup tools", () => {
    const d = diagnose({ departure: "TUR", arrival: "CTA", start_date: "2026-12-17" }, NOTHING);
    expect(d.cause).toBe("unclear");
    expect(d.check).toEqual(['departure: is "TUR" the right code?', 'arrival: is "CTA" the right code?']);
    expect(d.lookupTools).toEqual(["lm__resolve_geography", "lm__resolve_destination_id", "lm__find_destinations"]);
    expect(d.advice).toContain("Only tell the user nothing exists once the arguments are confirmed right.");
  });

  it("blames the arguments the error names", () => {
    const d = diagnose({ departure: "TRN", arrival: "CTA", start_date: "2026-12-20", baggage_included: "none" }, BAD_BAGGAGE);
    expect(d).toMatchObject({ cause: "arguments", check: ["baggage_included: named in the error"] });
    expect(diagnose({ departure: "TRN", arrival: "CTA", start_date: "2023-10-26" }, OLD_DATE))
      .toMatchObject({ cause: "arguments", check: ["start_date: named in the error"] });
  });

  it("blames the arguments when they break the tool's schema, whatever the error says", () => {
    const d = diagnose({ departure: "TRN", start_date: "2026-12-20", sort: "cheapest", adults: "1" }, "Something went wrong");
    expect(d.cause).toBe("arguments");
    expect(d.check).toEqual([
      "arrival: required but missing",
      'sort: "cheapest" isn\'t one of "price", "duration"',
      "adults: expected integer, got string",
    ]);
  });

  it("blames the tool for timeouts, rate limits and server errors", () => {
    for (const error of ["MCP tool call timed out after 30s", "HTTP 503 Service Unavailable", "429 Too Many Requests", "fetch failed"]) {
      expect(diagnose({ departure: "TRN", arrival: "CTA", start_date: "2026-12-20" }, error).cause).toBe("tool");
    }
  });
});

describe("a tool's name passed as an argument", () => {
  it("says to call the tool, not pass its name", () => {
    // Qwen3 8B, asked whether the PIC18F47Q10 is RoHS compliant, December 17, 2026.
    const diagnosis = diagnoseToolFailure({
      name: "search_documents",
      args: { query: "PIC18F47Q10 RoHS compliance", documents: ["microchip__search_product_compliance_info"] },
      error: '{"error":"No ready document matches \\"microchip__search_product_compliance_info\\". Available: Green AI.pdf"}',
      catalog: ["microchip__search_product_compliance_info", "microchip__search_products"],
    });
    expect(diagnosis).toMatchObject({
      cause: "arguments",
      misusedTools: ["microchip__search_product_compliance_info"],
      advice: "Call microchip__search_product_compliance_info directly instead of passing its name to search_documents.",
    });
  });

  it("ignores ordinary values", () => {
    const diagnosis = diagnoseToolFailure({ name: "search_documents", args: { query: "products" }, error: "timeout", catalog: ["microchip__search_products"] });
    expect(diagnosis.misusedTools).toBeUndefined();
  });
});

describe("schemaProblems", () => {
  it("flags parameters the tool doesn't have", () => {
    expect(schemaProblems({ departure: "TRN", arrival: "CTA", start_date: "x", seat: "12A" }, schema)).toEqual(["seat: not a parameter of this tool"]);
  });

  it("has nothing to say without a schema", () => {
    expect(schemaProblems({ anything: 1 }, undefined)).toEqual([]);
  });
});

// Lines and summaries from lastminute.com's real tool descriptions, December 17, 2026.
const travel = {
  "lm__search_flights": "Search flights (flight only, no hotel) with filters and sorting.\n- departure / arrival: IATA city or airport code (e.g. MIL, LON, MXP)\n- start_date: YYYY-MM-DD",
  "lm__resolve_geography": "Turn a place name or airport code into apex destination ids and origin cities or airports (with airports and containing regions, areas and country).",
  "lm__resolve_destination_id": "Resolve a city name to its internal destination ID using the lastminute.com hints API. Useful before a hotel or package search.",
  "lm__search_only_hotel": "Search hotels.\n- destination: Numeric destination ID from resolve_destination_id (e.g. \"141660\"), or 3-letter IATA code as fallback.",
  "lm__add_luggage": "Add luggage.\n- cart_id: The cart ID returned by create_cart or create_flight_cart",
  "lm__create_cart": "Create a cart.",
  "lm__find_destinations": "Where to go: the best destinations from an origin city or airport for a party, window, nights and optional budget.",
};
const travelNames = Object.keys(travel);
const flightSchema = { properties: { departure: { type: "string" }, arrival: { type: "string" }, start_date: { type: "string" } }, required: ["departure", "arrival", "start_date"] };
const tool = (name: keyof typeof travel, required: string[]) => ({ name, description: travel[name], schema: { properties: Object.fromEntries(required.map((r) => [r, { type: "string" }])), required } });

describe("codes and the tools that look them up", () => {
  it("finds the parameters a tool describes as codes or IDs", () => {
    expect(codeParameters(travel["lm__search_flights"], flightSchema)).toEqual(["departure", "arrival"]);
    expect(codeParameters(travel["lm__add_luggage"], { required: ["cart_id"] })).toEqual(["cart_id"]);
  });

  it("picks the lookup whose description fits the code: airports for flights", () => {
    expect(lookupToolForParams({ name: "lm__search_flights", description: travel["lm__search_flights"], schema: flightSchema },
      ["departure", "arrival"], travelNames, travel)).toBe("lm__resolve_geography");
  });

  it("uses the lookup a parameter's description names", () => {
    expect(lookupToolForParams(tool("lm__search_only_hotel", ["destination"]), ["destination"], travelNames, travel)).toBe("lm__resolve_destination_id");
  });

  it("looks nothing up for an ID taken from an earlier result", () => {
    expect(lookupToolForParams(tool("lm__add_luggage", ["cart_id"]), ["cart_id"], travelNames, travel)).toBeNull();
  });

  it("names the lookup to confirm a guessed code with, first among the lookups", () => {
    const diagnosis = diagnoseToolFailure({
      name: "lm__search_flights",
      args: { departure: "TRN", arrival: "CAT", start_date: "2027-01-21" },
      error: NOTHING,
      schema: flightSchema,
      siblings: travelNames,
      descriptions: travel,
    });
    expect(diagnosis.confirmWith).toBe("lm__resolve_geography");
    expect(diagnosis.lookupTools?.[0]).toBe("lm__resolve_geography");
  });
});
