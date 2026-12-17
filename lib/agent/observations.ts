import { and, count, eq, inArray, sql } from "drizzle-orm";
import { chatMessagesTable as messages, getDb } from "@/db";
import type { AgentOptions, AgentStep } from "@/types";
import { sourceRoute, type SourceRoute } from "./route";

export const MAX_ROUTING_OBSERVATIONS = 100;

export type RoutingObservation = {
  id: number;
  createdAt: string;
  durationMs: number;
  route: { mode: "observe" | "on"; policyVersion?: number; firstSource: SourceRoute; finished: boolean };
  turnSource: SourceRoute;
};

export async function listRoutingCohorts() {
  const mode = sql<string>`${messages.agentOptions}->'route'->>'mode'`;
  const policy = sql<string | null>`${messages.agentOptions}->'route'->>'policyVersion'`;
  return getDb().select({ mode, policy, turns: count() }).from(messages)
    .where(and(eq(messages.role, "assistant"), sql`${mode} in ('observe', 'on')`))
    .groupBy(mode, policy).orderBy(mode, policy);
}

export async function readRoutingObservations(ids: number[]): Promise<RoutingObservation[]> {
  const rows = await getDb().select({ id: messages.id, durationMs: messages.durationMs,
    createdAt: messages.createdAt, options: messages.agentOptions, steps: messages.agentSteps })
    .from(messages).where(and(eq(messages.role, "assistant"), inArray(messages.id, ids)));
  return rows.flatMap(row => {
    const route = (row.options as AgentOptions | null)?.route;
    if (!route?.firstSource || (route.mode !== "observe" && route.mode !== "on") ||
        row.durationMs == null || !Array.isArray(row.steps)) return [];
    const turnSource = sourceRoute((row.steps as AgentStep[]).flatMap(step => step.type === "tool_call" ? [step.name] : []));
    return [{ id: row.id, durationMs: row.durationMs, createdAt: row.createdAt.toISOString(),
      route: { mode: route.mode, policyVersion: route.policyVersion, firstSource: route.firstSource, finished: route.finished === true },
      turnSource }];
  });
}
