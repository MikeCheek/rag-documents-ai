// The energy profile for the Ledger: energy by day and source, by
// activity, by hour of the week, and per answer, over the last N days.
// Energy is worked out here from the raw measurements (busy time, CPU time,
// tokens) with the current assumptions, and CO2 from the current grid
// figure, so changing either updates the whole history.

import os from "node:os";
import { and, eq, gte, sql } from "drizzle-orm";
import { chatMessagesTable, energySamplesTable, getDb, settingsTable } from "@/db";
import { getEnergyAssumptions } from "./assumptions";
import type { EnergyReport } from "@/types";

const SOURCES = ["local_model", "cloud_model", "app"] as const;

function validZone(zone: string | null | undefined): string {
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return "UTC";
  }
}

/** Every day from `since` to today (in `zone`) as YYYY-MM-DD, so days with no work still show. */
export function dayRange(days: number, zone: string, now = new Date()): string[] {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) out.push(fmt.format(new Date(now.getTime() - i * 86_400_000)));
  return [...new Set(out)];
}

export async function energyReport(days: number): Promise<EnergyReport> {
  const db = getDb();
  const assumptions = await getEnergyAssumptions();
  const [settingsRow] = await db.select({ timezone: settingsTable.timezone }).from(settingsTable).where(eq(settingsTable.id, 1));
  const zone = validZone(settingsRow?.timezone);
  const since = new Date(Date.now() - days * 86_400_000);
  // Stored as UTC without a zone; read in the user's zone.
  const local = sql`((${energySamplesTable.createdAt} at time zone 'UTC') at time zone ${zone})`;
  const inRange = gte(energySamplesTable.createdAt, since);
  const cores = Math.max(1, os.cpus().length);
  const e = energySamplesTable;
  const wh = sql<number>`sum(case ${e.source}
    when 'local_model' then coalesce(${e.durationMs}, 0) / 3600000.0 * ${assumptions.localModelWatts}
    when 'cloud_model' then coalesce(${e.tokens}, 1000) / 1000.0 * ${assumptions.cloudWhPer1kTokens}
    when 'app' then coalesce(${e.cpuMs}, 0) / 3600000.0 * ${assumptions.cpuWatts / cores}
    else ${e.energyWh} end)::float8`;

  // Answers are counted only from the first measurement: before it, none
  // of their energy was recorded.
  const [firstSample] = await db.select({ first: sql<string | null>`min(${energySamplesTable.createdAt})` }).from(energySamplesTable);
  const measuredFrom = firstSample?.first ? new Date(`${String(firstSample.first).replace(" ", "T")}${/Z|[+-]\d\d:?\d\d$/.test(String(firstSample.first)) ? "" : "Z"}`) : null;
  const answersSince = measuredFrom && measuredFrom > since ? measuredFrom : since;

  const [daily, activities, heat, answers] = await Promise.all([
    db.select({
      day: sql<string>`to_char(${local}, 'YYYY-MM-DD')`,
      source: energySamplesTable.source,
      wh,
    }).from(energySamplesTable).where(inRange).groupBy(sql`1`, energySamplesTable.source),
    db.select({
      activity: energySamplesTable.activity,
      source: energySamplesTable.source,
      wh,
      count: sql<number>`count(*)::int`,
    }).from(energySamplesTable).where(inRange).groupBy(energySamplesTable.activity, energySamplesTable.source),
    db.select({
      weekday: sql<number>`extract(isodow from ${local})::int`,
      hour: sql<number>`extract(hour from ${local})::int`,
      wh,
    }).from(energySamplesTable).where(inRange).groupBy(sql`1`, sql`2`),
    db.select({
      mode: chatMessagesTable.mode,
      count: sql<number>`count(*)::int`,
    }).from(chatMessagesTable)
      .where(and(eq(chatMessagesTable.role, "assistant"), gte(chatMessagesTable.createdAt, answersSince)))
      .groupBy(chatMessagesTable.mode),
  ]);

  const dayKeys = dayRange(days, zone);
  const byDay = new Map(dayKeys.map((d) => [d, { day: d, local_model: 0, cloud_model: 0, app: 0 }]));
  for (const row of daily) {
    const entry = byDay.get(row.day);
    if (entry && (SOURCES as readonly string[]).includes(row.source)) entry[row.source as (typeof SOURCES)[number]] += Number(row.wh);
  }

  const activityTotals = new Map<string, { activity: string; wh: number; bySource: Record<string, number> }>();
  for (const row of activities) {
    const entry = activityTotals.get(row.activity) ?? { activity: row.activity, wh: 0, bySource: {} };
    entry.wh += Number(row.wh);
    entry.bySource[row.source] = (entry.bySource[row.source] ?? 0) + Number(row.wh);
    activityTotals.set(row.activity, entry);
  }

  const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const row of heat) heatmap[(row.weekday - 1 + 7) % 7][row.hour] += Number(row.wh);

  const totalWh = [...byDay.values()].reduce((n, d) => n + d.local_model + d.cloud_model + d.app, 0);
  const bySource = Object.fromEntries(SOURCES.map((s) => [s, [...byDay.values()].reduce((n, d) => n + d[s], 0)])) as Record<(typeof SOURCES)[number], number>;
  const answerCount = (mode: string) => answers.find((a) => a.mode === mode)?.count ?? 0;
  const agentWh = activityTotals.get("agent")?.wh ?? 0;
  const chatWh = activityTotals.get("chat")?.wh ?? 0;

  return {
    days,
    timeZone: zone,
    assumptions,
    measuringSince: measuredFrom && !Number.isNaN(measuredFrom.getTime()) ? measuredFrom.toISOString() : null,
    totalWh,
    bySource,
    daily: [...byDay.values()],
    activities: [...activityTotals.values()].sort((a, b) => b.wh - a.wh),
    heatmap,
    perAnswer: {
      agent: { answers: answerCount("agent"), wh: answerCount("agent") ? agentWh / answerCount("agent") : null },
      chat: { answers: answerCount("rag"), wh: answerCount("rag") ? chatWh / answerCount("rag") : null },
    },
  };
}
