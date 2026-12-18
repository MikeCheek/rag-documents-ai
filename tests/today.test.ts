import { describe, expect, it } from "vitest";
import { todayLine, validTimeZone } from "@/lib/agent/today";

describe("todayLine", () => {
  const now = new Date("2026-12-16T23:30:00Z");

  it("gives the date in the user's time zone, with its ISO form", () => {
    expect(todayLine("Europe/Rome", now)).toMatch(/^Today is Thursday, 17 December 2026(?: at)?,? 00:30 \(Europe\/Rome\), 2026-12-17 in YYYY-MM-DD\./);
    expect(todayLine("America/New_York", now)).toContain("2026-12-16 in YYYY-MM-DD");
  });

  it("falls back to the server's zone for an unknown one", () => {
    expect(todayLine("Not/AZone", now)).toContain(`(${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  });
});

describe("validTimeZone", () => {
  it("accepts real zones only", () => {
    expect(validTimeZone("Europe/Rome")).toBe("Europe/Rome");
    expect(validTimeZone("Mars/Base")).toBeUndefined();
    expect(validTimeZone(42)).toBeUndefined();
    expect(validTimeZone("")).toBeUndefined();
  });
});
