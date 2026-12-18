import { describe, expect, it } from "vitest";
import { textToolCall } from "@/lib/agent/text-tool-call";
import { diagnoseToolFailure, idsUsedForCodes } from "@/lib/agent/tool-failure";

describe("textToolCall", () => {
  const tools = ["lastminute-com__search_flights", "calculator"];

  it("finds a known tool in a text tool-call block", () => {
    expect(textToolCall('<tool_call> {"name": "lastminute-com__search_flights", "arguments": {"arrival": "CTA"}} </tool_call>', tools))
      .toBe("lastminute-com__search_flights");
    expect(textToolCall('Let me search.\n<tool_call>\n{"name": "calculator", "arguments": {"expression": "1+"', tools)).toBe("calculator");
  });

  it("ignores unknown tools, plain answers and long prose around a block", () => {
    expect(textToolCall('<tool_call>{"name": "book_hotel"}</tool_call>', tools)).toBeNull();
    expect(textToolCall("Here are the flights.", tools)).toBeNull();
    expect(textToolCall(`${"An answer. ".repeat(30)}<tool_call>{"name": "calculator"}</tool_call>`, tools)).toBeNull();
  });
});

describe("an ID passed where its codes belong", () => {
  const geography = JSON.stringify({
    result: JSON.stringify({
      places: [
        { airports: ["CIY", "CTA"], id: "REG-9681", name: "Catania", type: "destination" },
        { airports: ["CTA"], id: "CTY-300118", name: "Catania" },
      ],
      status: "ok",
    }),
  });
  const earlier = [{ tool: "lastminute-com__resolve_geography", result: geography }];

  it("finds the codes next to the ID in the earlier result", () => {
    expect(idsUsedForCodes({ departure: "TRN", arrival: "REG-9681" }, earlier)).toEqual([
      { param: "arrival", value: "REG-9681", tool: "lastminute-com__resolve_geography", field: "airports", codes: ["CIY", "CTA"], name: "Catania" },
    ]);
    expect(idsUsedForCodes({ arrival: "CTA" }, earlier)).toEqual([]);
    expect(idsUsedForCodes({ arrival: "REG-1" }, earlier)).toEqual([]);
  });

  it("tells the model to use those codes", () => {
    const d = diagnoseToolFailure({
      name: "lastminute-com__search_flights",
      args: { departure: "TRN", arrival: "REG-9681", start_date: "2027-01-20" },
      error: '{"success":false,"error":"HTTP 422","message":"Facilitated search failed or returned nothing."}',
      earlierResults: earlier,
    });
    expect(d.cause).toBe("arguments");
    expect(d.check?.[0]).toContain('"REG-9681" is the ID of "Catania"');
    expect(d.check?.[0]).toContain("CIY, CTA");
  });
});
