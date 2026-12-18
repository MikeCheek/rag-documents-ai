import { describe, expect, it } from "vitest";
import { routingGates } from "../scripts/routing-gates";

const directAnswer = {
  label: "none", firstSource: "none", turnSource: "none", finished: true, durationMs: 1000,
} as const;
const baseline = Array.from({ length: 30 }, () => directAnswer);

describe("live routing gates", () => {
  it("keeps unmeasurable gates pending", () => {
    expect(Object.values(routingGates(baseline, []))).toEqual([
      "pass", "pending", "pending", "pending", "pending",
    ]);
  });

  it("counts a mixed turn that never used the Shelf as a missed document lookup", () => {
    const mixed = { ...directAnswer, label: "both", firstSource: "web" } as const;
    const gates = routingGates(baseline, [directAnswer, { ...mixed, turnSource: "web" }]);
    expect(gates["At least 90% reach a right source first"]).toBe("pass (2/2)");
    expect(gates["Fewer than 10% missed document lookups"]).toBe("fail (1/1)");
    expect(routingGates(baseline, [directAnswer, { ...mixed, turnSource: "both" }])
      ["Fewer than 10% missed document lookups"]).toBe("pass (0/1)");
  });

  it("uses finished answers for the latency gate and all tool calls for needless lookups", () => {
    const unfinished = { ...directAnswer, turnSource: "web", finished: false, durationMs: 2000 } as const;
    const gates = routingGates(baseline, [directAnswer, unfinished]);
    expect(gates["At most 5% needless lookups"]).toBe("fail (1/2)");
    expect(gates["Median finished-answer time does not increase"]).toBe("pass");
  });
});
