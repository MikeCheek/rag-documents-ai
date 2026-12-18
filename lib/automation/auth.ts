import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authConfig, SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";

export const endpointSlug = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export function newEndpointToken() {
  return `rr_${randomBytes(32).toString("base64url")}`;
}

export function endpointTokenDigest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function readEndpointToken(req: NextRequest) {
  return req.headers.get("authorization")?.match(/^Bearer (rr_[A-Za-z0-9_-]{43})$/i)?.[1];
}

export function automationJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function endpointAdminError(req: NextRequest) {
  const config = authConfig();
  if (!config) return automationJson({ error: "Set APP_PASSWORD and sign in to manage automation endpoints." }, 403);
  const session = await verifySessionToken(config, req.cookies.get(SESSION_COOKIE)?.value);
  return session ? null : automationJson({ error: "Sign in to manage automation endpoints." }, 401);
}
