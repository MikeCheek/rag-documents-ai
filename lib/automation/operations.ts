import type { NextRequest } from "next/server";

type Route = {
  path: string;
  handlers: Partial<Record<string, (req: NextRequest, params: Record<string, string>) => Promise<Response>>>;
};

// Explicitly expose app actions. Authentication and endpoint management stay outside this registry.
const routes: Route[] = [
  { path: "/agent-memory/{id}", handlers: {
    DELETE: (req, params) => import("@/app/api/agent-memory/[id]/route").then(route => route.DELETE(req, { params: { id: params.id } })),
  } },
  { path: "/agent-memory", handlers: {
    GET: () => import("@/app/api/agent-memory/route").then(route => route.GET()),
    POST: (req) => import("@/app/api/agent-memory/route").then(route => route.POST(req)),
  } },
  { path: "/agent-model-check", handlers: {
    GET: () => import("@/app/api/agent-model-check/route").then(route => route.GET()),
  } },
  { path: "/agent-routing", handlers: {
    GET: (req) => import("@/app/api/agent-routing/route").then(route => route.GET(req)),
  } },
  { path: "/agent-tools/{id}", handlers: {
    PATCH: (req, params) => import("@/app/api/agent-tools/[id]/route").then(route => route.PATCH(req, { params: { id: params.id } })),
    DELETE: (req, params) => import("@/app/api/agent-tools/[id]/route").then(route => route.DELETE(req, { params: { id: params.id } })),
  } },
  { path: "/agent-tools/{id}/test", handlers: {
    POST: (req, params) => import("@/app/api/agent-tools/[id]/test/route").then(route => route.POST(req, { params: { id: params.id } })),
  } },
  { path: "/agent-tools", handlers: {
    GET: () => import("@/app/api/agent-tools/route").then(route => route.GET()),
    POST: (req) => import("@/app/api/agent-tools/route").then(route => route.POST(req)),
  } },
  { path: "/api-connections/{id}", handlers: {
    PATCH: (req, params) => import("@/app/api/api-connections/[id]/route").then(route => route.PATCH(req, { params: { id: params.id } })),
    DELETE: (req, params) => import("@/app/api/api-connections/[id]/route").then(route => route.DELETE(req, { params: { id: params.id } })),
  } },
  { path: "/api-connections/openapi", handlers: {
    POST: (req) => import("@/app/api/api-connections/openapi/route").then(route => route.POST(req)),
  } },
  { path: "/api-connections", handlers: {
    GET: () => import("@/app/api/api-connections/route").then(route => route.GET()),
    POST: (req) => import("@/app/api/api-connections/route").then(route => route.POST(req)),
  } },
  { path: "/attachments", handlers: {
    POST: (req) => import("@/app/api/attachments/route").then(route => route.POST(req)),
  } },
  { path: "/chat", handlers: {
    POST: (req) => import("@/app/api/chat/route").then(route => route.POST(req)),
  } },
  { path: "/chats/{id}/compact", handlers: {
    POST: (req, params) => import("@/app/api/chats/[id]/compact/route").then(route => route.POST(req, { params: { id: params.id } })),
  } },
  { path: "/chats/{id}/follow-ups", handlers: {
    POST: (req, params) => import("@/app/api/chats/[id]/follow-ups/route").then(route => route.POST(req, { params: { id: params.id } })),
  } },
  { path: "/chats/{id}/messages/start-edit", handlers: {
    POST: (req, params) => import("@/app/api/chats/[id]/messages/start-edit/route").then(route => route.POST(req, { params: { id: params.id } })),
  } },
  { path: "/chats/{id}/messages/versions/{editGroupId}", handlers: {
    GET: (req, params) => import("@/app/api/chats/[id]/messages/versions/[editGroupId]/route").then(route => route.GET(req, { params: { id: params.id, editGroupId: params.editGroupId } })),
  } },
  { path: "/chats/{id}", handlers: {
    GET: (req, params) => import("@/app/api/chats/[id]/route").then(route => route.GET(req, { params: { id: params.id } })),
    PATCH: (req, params) => import("@/app/api/chats/[id]/route").then(route => route.PATCH(req, { params: { id: params.id } })),
    DELETE: (req, params) => import("@/app/api/chats/[id]/route").then(route => route.DELETE(req, { params: { id: params.id } })),
  } },
  { path: "/chats/{id}/trim-last-turn", handlers: {
    DELETE: (req, params) => import("@/app/api/chats/[id]/trim-last-turn/route").then(route => route.DELETE(req, { params: { id: params.id } })),
  } },
  { path: "/chats", handlers: {
    GET: () => import("@/app/api/chats/route").then(route => route.GET()),
  } },
  { path: "/daily-extract", handlers: {
    GET: (req) => import("@/app/api/daily-extract/route").then(route => route.GET(req)),
    POST: (req) => import("@/app/api/daily-extract/route").then(route => route.POST(req)),
  } },
  { path: "/danger-zone", handlers: {
    POST: (req) => import("@/app/api/danger-zone/route").then(route => route.POST(req)),
  } },
  { path: "/dashboard", handlers: {
    GET: () => import("@/app/api/dashboard/route").then(route => route.GET()),
  } },
  { path: "/document-clusters", handlers: {
    GET: () => import("@/app/api/document-clusters/route").then(route => route.GET()),
  } },
  { path: "/documents/{id}/content", handlers: {
    GET: (req, params) => import("@/app/api/documents/[id]/content/route").then(route => route.GET(req, { params: { id: params.id } })),
  } },
  { path: "/documents/{id}/file", handlers: {
    GET: (req, params) => import("@/app/api/documents/[id]/file/route").then(route => route.GET(req, { params: { id: params.id } })),
  } },
  { path: "/documents/{id}/images/{imageId}", handlers: {
    GET: (req, params) => import("@/app/api/documents/[id]/images/[imageId]/route").then(route => route.GET(req, { params: { id: params.id, imageId: params.imageId } })),
  } },
  { path: "/documents/{id}/retry", handlers: {
    POST: (req, params) => import("@/app/api/documents/[id]/retry/route").then(route => route.POST(req, { params: { id: params.id } })),
  } },
  { path: "/documents/{id}", handlers: {
    PATCH: (req, params) => import("@/app/api/documents/[id]/route").then(route => route.PATCH(req, { params: { id: params.id } })),
    DELETE: (req, params) => import("@/app/api/documents/[id]/route").then(route => route.DELETE(req, { params: { id: params.id } })),
  } },
  { path: "/documents/from-url", handlers: {
    POST: (req) => import("@/app/api/documents/from-url/route").then(route => route.POST(req)),
  } },
  { path: "/documents", handlers: {
    GET: () => import("@/app/api/documents/route").then(route => route.GET()),
  } },
  { path: "/embedding-space", handlers: {
    POST: (req) => import("@/app/api/embedding-space/route").then(route => route.POST(req)),
  } },
  { path: "/energy", handlers: {
    GET: (req) => import("@/app/api/energy/route").then(route => route.GET(req)),
    PATCH: (req) => import("@/app/api/energy/route").then(route => route.PATCH(req)),
  } },
  { path: "/export", handlers: {
    GET: (req) => import("@/app/api/export/route").then(route => route.GET(req)),
  } },
  { path: "/import", handlers: {
    POST: (req) => import("@/app/api/import/route").then(route => route.POST(req)),
  } },
  { path: "/jobs", handlers: {
    GET: () => import("@/app/api/jobs/route").then(route => route.GET()),
  } },
  { path: "/mcp-servers/{id}", handlers: {
    PATCH: (req, params) => import("@/app/api/mcp-servers/[id]/route").then(route => route.PATCH(req, { params: { id: params.id } })),
    DELETE: (req, params) => import("@/app/api/mcp-servers/[id]/route").then(route => route.DELETE(req, { params: { id: params.id } })),
  } },
  { path: "/mcp-servers/{id}/tools", handlers: {
    GET: (req, params) => import("@/app/api/mcp-servers/[id]/tools/route").then(route => route.GET(req, { params: { id: params.id } })),
  } },
  { path: "/mcp-servers", handlers: {
    GET: () => import("@/app/api/mcp-servers/route").then(route => route.GET()),
    POST: (req) => import("@/app/api/mcp-servers/route").then(route => route.POST(req)),
  } },
  { path: "/model-info", handlers: {
    GET: () => import("@/app/api/model-info/route").then(route => route.GET()),
  } },
  { path: "/notifications", handlers: {
    GET: () => import("@/app/api/notifications/route").then(route => route.GET()),
    POST: (req) => import("@/app/api/notifications/route").then(route => route.POST(req)),
  } },
  { path: "/openrouter-models", handlers: {
    GET: () => import("@/app/api/openrouter-models/route").then(route => route.GET()),
  } },
  { path: "/review", handlers: {
    GET: (req) => import("@/app/api/review/route").then(route => route.GET(req)),
    POST: (req) => import("@/app/api/review/route").then(route => route.POST(req)),
  } },
  { path: "/settings/local-llm/test", handlers: {
    POST: (req) => import("@/app/api/settings/local-llm/test/route").then(route => route.POST(req)),
  } },
  { path: "/settings", handlers: {
    GET: () => import("@/app/api/settings/route").then(route => route.GET()),
    PATCH: (req) => import("@/app/api/settings/route").then(route => route.PATCH(req)),
  } },
  { path: "/upload", handlers: {
    POST: (req) => import("@/app/api/upload/route").then(route => route.POST(req)),
  } },
  { path: "/usage", handlers: {
    GET: () => import("@/app/api/usage/route").then(route => route.GET()),
  } },
  { path: "/vision-status", handlers: {
    GET: (req) => import("@/app/api/vision-status/route").then(route => route.GET(req)),
  } },
  { path: "/web-search-check", handlers: {
    POST: (req) => import("@/app/api/web-search-check/route").then(route => route.POST(req)),
  } },
];

const patterns = routes.map(route => ({
  ...route,
  segments: route.path.slice(1).split("/"),
})).sort((a, b) => a.segments.filter(segment => segment.startsWith("{")).length -
  b.segments.filter(segment => segment.startsWith("{")).length);

export const automationOperations = routes.flatMap(route =>
  Object.keys(route.handlers).map(method => `${method} ${route.path}`));

/**
 * Stored instead of a list for a full-access endpoint: every operation in
 * the catalog, including ones added later. For development only, since one
 * token then reaches everything, the danger zone included.
 */
export const ALL_OPERATIONS = "*";

export function endpointAllows(granted: string[], operation: string) {
  return granted.includes(ALL_OPERATIONS) || granted.includes(operation);
}

export function matchAutomationOperation(method: string, segments: string[]) {
  if (segments.some(segment => !segment || segment === "." || segment === ".." || /[/\\\u0000-\u001f]/u.test(segment))) return null;
  for (const route of patterns) {
    if (route.segments.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matches = route.segments.every((segment, index) => {
      if (!segment.startsWith("{")) return segment === segments[index];
      params[segment.slice(1, -1)] = segments[index];
      return true;
    });
    if (matches) {
      const handler = route.handlers[method];
      return handler && { id: method + " " + route.path, params, handler };
    }
  }
  return null;
}
