import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ getDb: () => { throw new Error("no database in unit tests"); }, settingsTable: {}, energySamplesTable: {}, chatMessagesTable: {} }));

import { DEFAULT_ENERGY_ASSUMPTIONS, parseAssumptions } from "@/lib/energy/assumptions";
import { activityForPurpose, currentActivity, withActivity } from "@/lib/energy/context";
import { co2Grams, energyWh } from "@/lib/energy/record";
import { dayRange } from "@/lib/energy/report";
import { serializedLocalFetch } from "@/lib/rag/local-queue";

const a = { localModelWatts: 60, cpuWatts: 80, cloudWhPer1kTokens: 0.2, gridGramsPerKwh: 300 };

describe("energy from measurements", () => {
  it("local model: busy time times its power", () => {
    // One minute at 60 W is 1 Wh.
    expect(energyWh({ source: "local_model", durationMs: 60_000 }, a)).toBeCloseTo(1);
  });

  it("app: CPU time spread over the cores", () => {
    // One CPU-hour on an 8-core 80 W CPU is a tenth of the CPU's hour: 10 Wh.
    expect(energyWh({ source: "app", cpuMs: 3_600_000, cores: 8 }, a)).toBeCloseTo(10);
  });

  it("cloud: tokens, with an assumed 1,000 when a call didn't report them", () => {
    expect(energyWh({ source: "cloud_model", tokens: 5_000 }, a)).toBeCloseTo(1);
    expect(energyWh({ source: "cloud_model", tokens: null }, a)).toBeCloseTo(0.2);
  });

  it("CO2 from the grid's intensity", () => {
    expect(co2Grams(1000, a)).toBe(300);
    expect(co2Grams(1, DEFAULT_ENERGY_ASSUMPTIONS)).toBeCloseTo(0.25);
  });
});

describe("assumptions", () => {
  it("accepts numbers in range and ignores unknown fields", () => {
    expect(parseAssumptions({ localModelWatts: "45", gridGramsPerKwh: 120, other: 1 })).toEqual({ localModelWatts: 45, gridGramsPerKwh: 120 });
  });

  it("rejects values out of range", () => {
    expect(() => parseAssumptions({ cpuWatts: -1 })).toThrow(/cpuWatts/);
    expect(() => parseAssumptions({ cloudWhPer1kTokens: "lots" })).toThrow(/cloudWhPer1kTokens/);
    expect(() => parseAssumptions(null)).toThrow();
  });
});

describe("activities", () => {
  it("follows the work through awaits", async () => {
    expect(currentActivity()).toBeUndefined();
    await withActivity("agent", async () => {
      await new Promise((r) => setTimeout(r, 1));
      expect(currentActivity()).toBe("agent");
      await withActivity("follow_ups", async () => expect(currentActivity()).toBe("follow_ups"));
      expect(currentActivity()).toBe("agent");
    });
    expect(currentActivity()).toBeUndefined();
  });

  it("falls back to the usage log's purpose", () => {
    expect(activityForPurpose("agent_step")).toBe("agent");
    expect(activityForPurpose("summary")).toBe("documents");
    expect(activityForPurpose("chat_completion")).toBe("chat");
    expect(activityForPurpose("something new")).toBe("other");
  });
});

describe("dayRange", () => {
  it("lists every day of the range, oldest first, in the zone", () => {
    const now = new Date("2026-12-18T23:30:00Z");
    expect(dayRange(3, "UTC", now)).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
    // Already the 19th in Rome.
    expect(dayRange(1, "Europe/Rome", now)).toEqual(["2026-12-19"]);
  });
});

describe("local model busy time", () => {
  it("reports how long each request held the server, with its activity", async () => {
    const busy: { ms: number; context: unknown }[] = [];
    const base = (async () => {
      await new Promise((r) => setTimeout(r, 20));
      return new Response("{}");
    }) as typeof fetch;
    const f = serializedLocalFetch(base, {
      captureContext: () => currentActivity(),
      onBusy: (ms, context) => busy.push({ ms, context }),
    });
    await withActivity("documents", async () => { await (await f("http://x/v1/chat/completions", { body: "{}" })).text(); });
    expect(busy).toHaveLength(1);
    expect(busy[0].context).toBe("documents");
    expect(busy[0].ms).toBeGreaterThanOrEqual(15);
  });
});

describe("energy under an answer", () => {
  it("adds up what the turn measured, nested work included", async () => {
    vi.doMock("@/lib/energy/assumptions", async (orig) => ({
      ...(await orig<typeof import("@/lib/energy/assumptions")>()),
      getEnergyAssumptions: async () => DEFAULT_ENERGY_ASSUMPTIONS,
    }));
    vi.resetModules();
    const { newTally, settledWh, withActivity: within } = await import("@/lib/energy/context");
    const { recordEnergy } = await import("@/lib/energy/record");
    const tally = newTally();
    await within("agent", async () => {
      // 36 s on the local model at 65 W = 0.65 Wh.
      void recordEnergy({ source: "local_model", durationMs: 36_000 });
      // Follow-up questions run as their own activity but count for this turn.
      await within("follow_ups", async () => {
        void recordEnergy({ source: "cloud_model", tokens: 2_000 });
      });
    }, tally);
    // Outside the turn: not counted.
    void recordEnergy({ source: "local_model", durationMs: 36_000 });
    expect(await settledWh(tally)).toBeCloseTo(0.65 + 0.2, 6);
    vi.doUnmock("@/lib/energy/assumptions");
  });
});
