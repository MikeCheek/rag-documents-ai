import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { chatsTable, chatMessagesTable } from "@/db/schema";
import { authConfig, createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { ALL_OPERATIONS, automationOperations, endpointAllows, matchAutomationOperation } from "@/lib/automation/operations";
import * as admin from "@/app/api/automation-endpoints/route";
import * as gateway from "@/app/api/endpoints/[slug]/[[...action]]/route";

const database = process.env.TEST_DATABASE_URL;

function request(path: string, method: string, headers: HeadersInit = {}, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, { method, headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

afterEach(() => vi.unstubAllEnvs());

it("keeps the operation catalog in sync with the app actions", () => {
  const root = join(process.cwd(), "app", "api");
  const browserOnly = new Set(["auth", "automation-endpoints", "endpoints"]);
  const expected = readdirSync(root, { recursive: true, withFileTypes: true }).flatMap(file => {
    if (!file.isFile() || file.name !== "route.ts") return [];
    const sourcePath = join(file.parentPath, file.name);
    const segments = relative(root, dirname(sourcePath)).split(sep);
    if (browserOnly.has(segments[0])) return [];
    const path = "/" + segments.map(segment => segment.replace(/^\[(\w+)\]$/, "{$1}")).join("/");
    const source = readFileSync(sourcePath, "utf8");
    return [...source.matchAll(/^export\s+(?:async\s+)?function\s+(GET|POST|PATCH|DELETE|PUT)\s*\(/gm)]
      .map(match => `${match[1]} ${path}`);
  });
  expect([...automationOperations].sort()).toEqual(expected.sort());
});

it("keeps protected routes and static route precedence out of dynamic fallbacks", () => {
  expect(matchAutomationOperation("POST", ["auth", "login"])).toBeNull();
  expect(matchAutomationOperation("GET", ["automation-endpoints"])).toBeNull();
  expect(matchAutomationOperation("PATCH", ["documents", "from-url"])).toBeUndefined();
  expect(matchAutomationOperation("PATCH", ["documents", "../settings"])).toBeNull();
  expect(matchAutomationOperation("GET", ["documents", "a", "images", "b"])?.params).toEqual({ id: "a", imageId: "b" });
});

it("lets a full-access grant reach every operation, and a scoped one only its own", () => {
  expect(endpointAllows(["*"], "POST /danger-zone")).toBe(true);
  expect(endpointAllows(["GET /documents"], "GET /documents")).toBe(true);
  expect(endpointAllows(["GET /documents"], "POST /danger-zone")).toBe(false);
  expect(automationOperations).not.toContain(ALL_OPERATIONS);
});

describe.skipIf(!database)("automation endpoint access on PostgreSQL", () => {
  it("creates a scoped credential, applies it to existing operations, and revokes it", async () => {
    vi.stubEnv("APP_PASSWORD", "automation-test-password");
    vi.stubEnv("DATABASE_URL", database);
    const cookie = `${SESSION_COOKIE}=${await createSessionToken(authConfig()!, 120)}`;
    const slug = `scope-${crypto.randomUUID()}`;
    const adminPath = "/api/automation-endpoints";
    const base = `/api/endpoints/${slug}`;
    const grant = { slug, operations: ["GET /documents", "GET /chats/{id}"] };
    expect((await admin.POST(request(adminPath, "POST", {}, grant))).status).toBe(401);
    const created = await admin.POST(request(adminPath, "POST", { cookie }, grant));
    expect(created.status).toBe(201);
    const { token } = await created.json();
    const headers = { authorization: `Bearer ${token}` };
    try {
      expect((await admin.GET(request(adminPath, "GET", headers))).status).toBe(401);
      const listing = await admin.GET(request(adminPath, "GET", { cookie }));
      expect(await listing.text()).not.toContain(token);
      expect((await gateway.GET(request(base, "GET", { cookie }), { params: { slug } })).status).toBe(401);
      const info = await gateway.GET(request(base, "GET", headers), { params: { slug } });
      expect(await info.json()).toEqual(grant);
      const documents = await gateway.GET(request(`${base}/documents`, "GET", headers), { params: { slug, action: ["documents"] } });
      expect(documents.status).toBe(200);
      expect((await documents.json()).documents).toBeInstanceOf(Array);
      const chat = await gateway.GET(request(`${base}/chats/invalid`, "GET", headers), { params: { slug, action: ["chats", "invalid"] } });
      expect(chat.status).toBe(404);
      expect((await gateway.DELETE(request(`${base}/documents/id`, "DELETE", headers), { params: { slug, action: ["documents", "id"] } })).status).toBe(403);
      expect((await gateway.POST(request(`${base}/danger-zone`, "POST", headers, { action: "clear_chats" }), { params: { slug, action: ["danger-zone"] } })).status).toBe(403);
    } finally {
      expect((await admin.DELETE(request(`${adminPath}?slug=${slug}`, "DELETE", { cookie }))).status).toBe(200);
    }
    expect((await gateway.GET(request(base, "GET", headers), { params: { slug } })).status).toBe(401);
  });

  it("serves only routing metrics through an explicit automation grant", async () => {
    vi.stubEnv("APP_PASSWORD", "automation-test-password");
    vi.stubEnv("DATABASE_URL", database);
    const cookie = `${SESSION_COOKIE}=${await createSessionToken(authConfig()!, 120)}`;
    const slug = `route-${crypto.randomUUID()}`;
    const db = getDb();
    const [chat] = await db.insert(chatsTable).values({ title: "Routing metrics fixture" }).returning({ id: chatsTable.id });
    try {
      const [answer] = await db.insert(chatMessagesTable).values({ chatId: chat.id, role: "assistant",
        content: "unpublished fixture answer", mode: "agent", durationMs: 1200,
        agentSteps: [{ type: "tool_call", id: "local", name: "search_documents", arguments: { query: "unpublished fixture query" } }],
        agentOptions: { deepResearch: false, deepThinking: false, route: {
          route: "none", mode: "on", policyVersion: 6, firstSource: "none", topSimilarity: null, followed: false, finished: true,
        } },
      }).returning({ id: chatMessagesTable.id });
      const created = await admin.POST(request("/api/automation-endpoints", "POST", { cookie }, { slug, operations: ["GET /agent-routing"] }));
      expect(created.status).toBe(201);
      const { token } = await created.json();
      try {
        const headers = { authorization: `Bearer ${token}` };
        const path = `/api/endpoints/${slug}/agent-routing`;
        const ctx = { params: { slug, action: ["agent-routing"] } };
        const counts = await gateway.GET(request(path, "GET", headers), ctx);
        expect((await counts.json()).cohorts).toContainEqual({ mode: "on", policy: "6", turns: 1 });
        const response = await gateway.GET(request(`${path}?ids=${answer.id}`, "GET", headers), ctx);
        const body = await response.text();
        expect(body).not.toContain("unpublished fixture");
        expect(JSON.parse(body).observations).toMatchObject([{ id: answer.id, durationMs: 1200,
          route: { mode: "on", policyVersion: 6, firstSource: "none", finished: true }, turnSource: "docs" }]);
        expect((await gateway.GET(request(`${path}?ids=1,1`, "GET", headers), ctx)).status).toBe(400);
      } finally {
        await admin.DELETE(request(`/api/automation-endpoints?slug=${slug}`, "DELETE", { cookie }));
      }
    } finally {
      await db.delete(chatsTable).where(eq(chatsTable.id, chat.id));
    }
  });
});
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
