import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: () => ({}), dailyExtractsTable: {}, reviewCardsTable: {}, documentsTable: {}, settingsTable: {} }));

import { addDays, INTERVALS, nextReview } from "@/lib/daily/review";
import { parseExtractReply } from "@/lib/daily/extract";

describe("addDays", () => {
  it("crosses months, years and leap days", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30"); // across the DST change in Europe
  });
});

describe("nextReview", () => {
  it("spaces a remembered card further each time, up to the last interval", () => {
    let step = 0;
    const gaps: number[] = [];
    for (let i = 0; i < 7; i++) {
      const next = nextReview(step, "got", "2026-01-01");
      gaps.push((Date.parse(next.dueDay) - Date.parse("2026-01-01")) / 86_400_000);
      step = next.step;
    }
    expect(gaps).toEqual([3, 7, 16, 35, 90, 90, 90]);
  });

  it("brings a forgotten card back the next day", () => {
    expect(nextReview(4, "missed", "2026-05-10")).toEqual({ step: 0, dueDay: "2026-05-11" });
    expect(INTERVALS[0]).toBe(1);
  });
});

describe("parseExtractReply with a recall question", () => {
  it("reads all five fields", () => {
    const r = parseExtractReply(
      "TITLE: SLA vs DLP\nEXPLANATION: Both cure resin with light.\nQUESTION: Which would you pick?\nRECALL: What light source does DLP use?\nANSWER: A projector that cures a whole layer at once."
    )!;
    expect(r.question).toBe("Which would you pick?");
    expect(r.recallQuestion).toBe("What light source does DLP use?");
    expect(r.recallAnswer).toBe("A projector that cures a whole layer at once.");
  });

  it("keeps neither when the answer is missing, and still works on older replies", () => {
    const r = parseExtractReply("TITLE: T\nEXPLANATION: E.\nQUESTION: Q?\nRECALL: R?")!;
    expect(r.recallQuestion).toBeNull();
    expect(r.recallAnswer).toBeNull();
    expect(parseExtractReply("TITLE: T\nEXPLANATION: E.\nQUESTION: Q?")!.question).toBe("Q?");
  });
});
