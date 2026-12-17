import type { NextRequest } from "next/server";
import { automationJson } from "@/lib/automation/auth";
import { listRoutingCohorts, MAX_ROUTING_OBSERVATIONS, readRoutingObservations } from "@/lib/agent/observations";
import { ROUTER_POLICY_VERSION } from "@/lib/agent/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const rawIds = req.nextUrl.searchParams.get("ids");
  if (rawIds !== null) {
    const parts = rawIds.split(",");
    const ids = parts.map(Number);
    if (parts.length > MAX_ROUTING_OBSERVATIONS || parts.some(id => !/^[1-9]\d{0,9}$/.test(id)) ||
        ids.some(id => id > 2_147_483_647) || new Set(ids).size !== ids.length) {
      return automationJson({ error: `Pass up to ${MAX_ROUTING_OBSERVATIONS} distinct assistant message IDs.` }, 400);
    }
    return automationJson({ policyVersion: ROUTER_POLICY_VERSION, observations: await readRoutingObservations(ids) });
  }
  return automationJson({ policyVersion: ROUTER_POLICY_VERSION, cohorts: await listRoutingCohorts() });
}
