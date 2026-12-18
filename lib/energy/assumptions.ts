// The power figures the energy profile turns measurements into energy with.
// Nothing in a Docker container can read the computer's power meters, so
// the app measures what it can (how long the local model server is busy,
// the app's own CPU time, the tokens a cloud model processes) and multiplies
// by these. They're estimates: set them to your hardware (a wall power
// meter gives the best numbers) in the Ledger.

import { eq } from "drizzle-orm";
import { getDb, settingsTable } from "@/db";

export type EnergyAssumptions = {
  /** Extra power the computer draws while the local model server is answering, in watts. */
  localModelWatts: number;
  /** The CPU's power at full load, in watts; the app's share is its CPU time over all cores. */
  cpuWatts: number;
  /** Energy a cloud model uses per 1,000 tokens it processes (prompt and reply), in watt-hours. */
  cloudWhPer1kTokens: number;
  /** Grams of CO2-equivalent per kWh of the electricity used. */
  gridGramsPerKwh: number;
};

/**
 * Defaults:
 * - 65 W: a desktop CPU running a quantized 8B model on all cores.
 * - 0.1 Wh per 1,000 tokens: in the range of published per-prompt figures
 *   for hosted models (Google reported 0.24 Wh for a median Gemini text
 *   prompt in 2025; Epoch AI estimated about 0.3 Wh for a typical ChatGPT
 *   query), scaled to the long prompts an agent sends.
 * - 250 g CO2e/kWh: roughly Italy's grid average in recent years.
 */
export const DEFAULT_ENERGY_ASSUMPTIONS: EnergyAssumptions = {
  localModelWatts: 65,
  cpuWatts: 65,
  cloudWhPer1kTokens: 0.1,
  gridGramsPerKwh: 250,
};

const LIMITS: Record<keyof EnergyAssumptions, [number, number]> = {
  localModelWatts: [0, 2000],
  cpuWatts: [0, 1000],
  cloudWhPer1kTokens: [0, 100],
  gridGramsPerKwh: [0, 2000],
};

/** The valid fields of a patch; throws on a value out of range. */
export function parseAssumptions(value: unknown): Partial<EnergyAssumptions> {
  if (!value || typeof value !== "object") throw new Error("Expected an object of energy assumptions.");
  const out: Partial<EnergyAssumptions> = {};
  for (const key of Object.keys(LIMITS) as (keyof EnergyAssumptions)[]) {
    const raw = (value as Record<string, unknown>)[key];
    if (raw === undefined) continue;
    const n = Number(raw);
    const [min, max] = LIMITS[key];
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${key} must be a number from ${min} to ${max}.`);
    out[key] = n;
  }
  return out;
}

const CACHE_MS = 30_000;
let cached: { at: number; value: EnergyAssumptions } | null = null;

export async function getEnergyAssumptions(): Promise<EnergyAssumptions> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const [row] = await getDb().select({ energy: settingsTable.energy }).from(settingsTable).where(eq(settingsTable.id, 1));
  const value = { ...DEFAULT_ENERGY_ASSUMPTIONS, ...(row?.energy ?? {}) };
  cached = { at: Date.now(), value };
  return value;
}

export async function saveEnergyAssumptions(patch: Partial<EnergyAssumptions>): Promise<EnergyAssumptions> {
  const value = { ...(await getEnergyAssumptions()), ...patch };
  await getDb().update(settingsTable).set({ energy: value, updatedAt: new Date() }).where(eq(settingsTable.id, 1));
  cached = { at: Date.now(), value };
  return value;
}
