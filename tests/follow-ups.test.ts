import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rag/clients", () => ({ getLlmClient: vi.fn() }));
vi.mock("@/lib/rag/usage", () => ({ logApiCall: vi.fn() }));

import { parseFollowUps } from "@/lib/rag/follow-ups";

describe("parseFollowUps", () => {
  it("cleans list markers, quotes and bold, and adds a missing question mark", () => {
    const reply = '1. **How is SLA cured?**\n- "What resins does DLP use"\n3) Q3: Which is faster for small parts?';
    expect(parseFollowUps(reply, "SLA vs DLP")).toEqual([
      "How is SLA cured?",
      "What resins does DLP use?",
      "Which is faster for small parts?",
    ]);
  });

  it("drops introductions, duplicates, the original question, and keeps at most 3", () => {
    const reply = "Here are some questions:\nWhat is DLP?\nwhat is dlp\nHow does SLA work?\nWhy?\nIs FDM cheaper?\nWhat about resin safety?";
    expect(parseFollowUps(reply, "How does SLA work?")).toEqual(["What is DLP?", "Is FDM cheaper?", "What about resin safety?"]);
  });

  it("keeps other languages", () => {
    expect(parseFollowUps("Qual è la risoluzione tipica della SLA?", "x")).toEqual(["Qual è la risoluzione tipica della SLA?"]);
  });
});
