import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { automationEndpointsTable as endpoints } from "@/db/schema";
import { authConfig, safeEqual } from "@/lib/auth/session";
import { automationJson, endpointSlug, endpointTokenDigest, readEndpointToken } from "@/lib/automation/auth";
import { ALL_OPERATIONS, automationOperations, endpointAllows, matchAutomationOperation } from "@/lib/automation/operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function dispatch(req: NextRequest, { params }: { params: { slug: string; action?: string[] } }) {
  const token = readEndpointToken(req);
  if (!authConfig() || !token || !endpointSlug.test(params.slug)) {
    return automationJson({ error: "A valid endpoint token is required." }, 401);
  }
  const [entry] = await getDb().select().from(endpoints).where(eq(endpoints.slug, params.slug));
  if (!entry || !safeEqual(entry.tokenDigest, endpointTokenDigest(token))) {
    return automationJson({ error: "A valid endpoint token is required." }, 401);
  }
  if (!params.action?.length && req.method === "GET") {
    const fullAccess = entry.operations.includes(ALL_OPERATIONS);
    return automationJson({ slug: entry.slug, ...(fullAccess && { fullAccess: true }),
      operations: fullAccess ? automationOperations : entry.operations.filter(operation => automationOperations.includes(operation)) });
  }
  const operation = matchAutomationOperation(req.method, params.action ?? []);
  if (!operation || !endpointAllows(entry.operations, operation.id)) {
    return automationJson({ error: "Operation is unavailable for this endpoint." }, 403);
  }
  const response = await operation.handler(req, operation.params);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export { dispatch as GET, dispatch as POST, dispatch as PATCH, dispatch as DELETE, dispatch as PUT };
