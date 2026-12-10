import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: () => ({}) }));

import { paperDetails } from "@/lib/agent/tools";

describe("paperDetails", () => {
  it("keeps the first three authors, the date and the venue", () => {
    expect(
      paperDetails({
        authors: ["Patrick Esser", "Sumith Kulal", "Andreas Blattmann", "Rahim Entezari"],
        publishedDate: "2024-03-05T00:00:00",
        journal: "ICML",
      })
    ).toEqual({ authors: "Patrick Esser, Sumith Kulal, Andreas Blattmann et al.", published: "2024-03-05", venue: "ICML" });
  });

  it("returns only what the result has", () => {
    expect(paperDetails({ title: "x" })).toEqual({});
    expect(paperDetails({ authors: "A. Author", publishedDate: "not a date", publisher: "  " })).toEqual({
      authors: "A. Author",
    });
  });
});
