import type { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { automationEndpointsTable as endpoints } from "@/db/schema";
import { automationJson, endpointAdminError, endpointSlug, endpointTokenDigest, newEndpointToken } from "@/lib/automation/auth";
import { ALL_OPERATIONS, automationOperations } from "@/lib/automation/operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const publicFields = { slug: endpoints.slug, operations: endpoints.operations, createdAt: endpoints.createdAt };

export async function GET(req: NextRequest) {
  const denied = await endpointAdminError(req);
  if (denied) return denied;
  const entries = await getDb().select(publicFields).from(endpoints).orderBy(desc(endpoints.createdAt));
  return automationJson({ endpoints: entries, operations: automationOperations });
}

export async function POST(req: NextRequest) {
  const denied = await endpointAdminError(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  const slug = typeof body?.slug === "string" ? body.slug.trim() : "";
  if (!endpointSlug.test(slug)) return automationJson({ error: "Use a lowercase endpoint name with letters, digits or hyphens." }, 400);
  const fullAccess = body?.fullAccess === true;
  const selected: unknown = fullAccess ? [ALL_OPERATIONS] : body?.operations;
  if (!fullAccess && (!Array.isArray(selected) || selected.length > automationOperations.length || !selected.length ||
      !selected.every(operation => typeof operation === "string" && automationOperations.includes(operation)))) {
    return automationJson({ error: "Select one or more listed operations." }, 400);
  }
  const token = newEndpointToken();
  const [entry] = await getDb().insert(endpoints).values({ slug, tokenDigest: endpointTokenDigest(token),
    operations: [...new Set(selected as string[])] }).onConflictDoNothing().returning(publicFields);
  if (!entry) return automationJson({ error: "An endpoint with that name already exists." }, 409);
  return automationJson({ endpoint: entry, token }, 201);
}

export async function DELETE(req: NextRequest) {
  const denied = await endpointAdminError(req);
  if (denied) return denied;
  const slug = req.nextUrl.searchParams.get("slug");
  if (!slug || !endpointSlug.test(slug)) return automationJson({ error: "Invalid endpoint name." }, 400);
  const [deleted] = await getDb().delete(endpoints).where(eq(endpoints.slug, slug)).returning({ slug: endpoints.slug });
  return deleted ? automationJson({ ok: true }) : automationJson({ error: "Endpoint not found." }, 404);
}
