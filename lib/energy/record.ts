// Records measured work as energy (lib/energy/assumptions.ts explains the
// figures). Best-effort: a failed write is logged and never fails the work
// it measured.

import os from "node:os";
import { energySamplesTable, getDb } from "@/db";
import { getEnergyAssumptions, type EnergyAssumptions } from "./assumptions";
import { activityForPurpose, currentEnergyContext, type EnergyActivity, type EnergyTally } from "./context";

export type EnergySource = "local_model" | "cloud_model" | "app";

export type EnergyMeasurement =
  | { source: "local_model"; durationMs: number }
  | { source: "cloud_model"; tokens: number | null }
  | { source: "app"; cpuMs: number; cores?: number };

/** Tokens assumed for a cloud call that didn't report its usage. */
const UNREPORTED_CLOUD_TOKENS = 1_000;

/** Watt-hours for a measurement, under the given assumptions. */
export function energyWh(m: EnergyMeasurement, a: EnergyAssumptions): number {
  switch (m.source) {
    case "local_model":
      return (m.durationMs / 3_600_000) * a.localModelWatts;
    case "cloud_model":
      return ((m.tokens ?? UNREPORTED_CLOUD_TOKENS) / 1000) * a.cloudWhPer1kTokens;
    case "app": {
      const cores = Math.max(1, m.cores ?? os.cpus().length);
      return (m.cpuMs / 3_600_000) * (a.cpuWatts / cores);
    }
  }
}

/** Grams of CO2-equivalent for an amount of energy. */
export function co2Grams(wh: number, a: Pick<EnergyAssumptions, "gridGramsPerKwh">): number {
  return (wh / 1000) * a.gridGramsPerKwh;
}

/**
 * Records a measurement. `activity` and `tally` default to the ones in
 * force now (lib/energy/context.ts). The write is added to the tally's
 * pending list, so a turn that waits for it (settledWh) counts this energy.
 */
export function recordEnergy(m: EnergyMeasurement, activity?: EnergyActivity, tally?: EnergyTally): Promise<void> {
  if (process.env.ENERGY_PROFILE === "0") return Promise.resolve();
  const context = currentEnergyContext();
  const turn = tally ?? context?.tally;
  const done = write(m, activity ?? context?.activity ?? "other", turn);
  turn?.pending.push(done);
  return done;
}

async function write(m: EnergyMeasurement, activity: EnergyActivity, tally: EnergyTally | undefined): Promise<void> {
  try {
    const a = await getEnergyAssumptions();
    const wh = energyWh(m, a);
    if (!(wh > 0)) return;
    if (tally) tally.wh += wh;
    await getDb().insert(energySamplesTable).values({
      source: m.source,
      activity,
      durationMs: m.source === "local_model" ? Math.round(m.durationMs) : null,
      cpuMs: m.source === "app" ? Math.round(m.cpuMs) : null,
      tokens: m.source === "cloud_model" ? m.tokens : null,
      energyWh: wh,
    });
  } catch (err) {
    console.error("Energy profile: couldn't record a sample:", err instanceof Error ? err.message : err);
  }
}

/** A cloud model call from the usage log (lib/rag/usage.ts). */
export function recordCloudCall(purpose: string, tokens: number | null | undefined): void {
  void recordEnergy({ source: "cloud_model", tokens: tokens ?? null }, currentEnergyContext()?.activity ?? activityForPurpose(purpose));
}
