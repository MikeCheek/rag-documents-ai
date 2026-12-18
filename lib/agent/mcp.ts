import { eq } from "drizzle-orm";
import { getDb, mcpServersTable } from "@/db";
import type { McpServerRecord, McpToolInfo, McpTransportType } from "@/types";
import { reportsFailure } from "./tool-failure";

// Model Context Protocol servers as a source of Agent-mode tools. Each
// enabled server is connected at the start of an Agent turn, its tools are
// offered to the model as `<server>__<tool>`, and the connection is closed
// when the turn ends. A server that can't be reached is skipped (and the
// turn says so) rather than failing the whole answer.
//
// Transports: "http" (Streamable HTTP, the current MCP standard) and "sse"
// (the older HTTP+SSE transport) connect to a URL. "stdio" launches a
// local command, which means running a program on this server, so it's
// refused unless ALLOW_MCP_STDIO=1 is set.

const CONNECT_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 30_000;
const MAX_RESULT_CHARS = 8_000;

export const MCP_SERVER_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;

/** A server with its secrets (header and env values) — server-side only. */
export type McpServerConfig = {
  id: string;
  name: string;
  transport: McpTransportType;
  url: string | null;
  headers: Record<string, string> | null;
  command: string | null;
  args: string[];
  env: Record<string, string> | null;
  enabled: boolean;
  disabledTools: string[];
  createdAt: Date;
};

function rowToConfig(row: typeof mcpServersTable.$inferSelect): McpServerConfig {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport as McpTransportType,
    url: row.url,
    headers: (row.headers as Record<string, string> | null) ?? null,
    command: row.command,
    args: (row.args as string[] | null) ?? [],
    env: (row.env as Record<string, string> | null) ?? null,
    enabled: row.enabled,
    disabledTools: (row.disabledTools as string[] | null) ?? [],
    createdAt: row.createdAt,
  };
}

/** What the browser may see: names of headers/env vars, never their values. */
export function toPublicRecord(server: McpServerConfig): McpServerRecord {
  return {
    id: server.id,
    name: server.name,
    transport: server.transport,
    url: server.url,
    headerNames: Object.keys(server.headers ?? {}),
    command: server.command,
    args: server.args,
    envNames: Object.keys(server.env ?? {}),
    enabled: server.enabled,
    disabledTools: server.disabledTools,
    createdAt: server.createdAt.toISOString(),
  };
}

export async function loadMcpServers(onlyEnabled = false): Promise<McpServerConfig[]> {
  const db = getDb();
  const rows = onlyEnabled
    ? await db.select().from(mcpServersTable).where(eq(mcpServersTable.enabled, true))
    : await db.select().from(mcpServersTable);
  return rows.map(rowToConfig);
}

export async function loadMcpServer(id: string): Promise<McpServerConfig | null> {
  const db = getDb();
  const [row] = await db.select().from(mcpServersTable).where(eq(mcpServersTable.id, id));
  return row ? rowToConfig(row) : null;
}

export function stdioAllowed(): boolean {
  return process.env.ALLOW_MCP_STDIO === "1";
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
    promise.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e))
    );
  });
}

type McpClient = Awaited<ReturnType<typeof import("@ai-sdk/mcp").createMCPClient>>;

export async function connectMcpServer(server: McpServerConfig): Promise<McpClient> {
  const { createMCPClient } = await import("@ai-sdk/mcp");
  let transport: any;
  if (server.transport === "stdio") {
    if (!stdioAllowed()) {
      throw new Error("stdio MCP servers are disabled. Set ALLOW_MCP_STDIO=1 to allow launching local commands.");
    }
    if (!server.command) throw new Error("No command configured.");
    const { Experimental_StdioMCPTransport } = await import("@ai-sdk/mcp/mcp-stdio");
    transport = new Experimental_StdioMCPTransport({
      command: server.command,
      args: server.args,
      env: { ...(process.env as Record<string, string>), ...(server.env ?? {}) },
      stderr: "ignore",
    });
  } else {
    if (!server.url) throw new Error("No URL configured.");
    transport = { type: server.transport, url: server.url, headers: server.headers ?? undefined };
  }
  return withTimeout(
    createMCPClient({ transport, clientName: "reading-room" }),
    CONNECT_TIMEOUT_MS,
    `Connecting to ${server.name}`
  );
}

/** Tool names as the model sees them: `<server>__<tool>`, function-name safe. */
export function mcpToolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

/** Flattens an MCP tool result (text, images, resources) into text for the model. */
export function mcpResultToText(result: any): string {
  const parts: string[] = [];
  for (const item of result?.content ?? []) {
    if (item.type === "text") parts.push(item.text);
    else if (item.type === "image") parts.push(`[image: ${item.mimeType ?? "unknown type"}]`);
    else if (item.type === "audio") parts.push(`[audio: ${item.mimeType ?? "unknown type"}]`);
    else if (item.type === "resource") parts.push(item.resource?.text ?? `[resource: ${item.resource?.uri}]`);
    else if (item.type === "resource_link") parts.push(`[resource: ${item.uri}]`);
  }
  if (parts.length === 0 && result?.structuredContent) parts.push(JSON.stringify(result.structuredContent));
  if (parts.length === 0 && result?.toolResult !== undefined) parts.push(JSON.stringify(result.toolResult));
  const text = parts.join("\n\n");
  return text.length > MAX_RESULT_CHARS ? text.slice(0, MAX_RESULT_CHARS) + "\n…(truncated)" : text;
}

/** Lists a server's tools (for Settings), marking which are switched off. */
export async function listServerTools(server: McpServerConfig): Promise<McpToolInfo[]> {
  const client = await connectMcpServer(server);
  try {
    const { tools } = await withTimeout(client.listTools(), CONNECT_TIMEOUT_MS, `Listing ${server.name}'s tools`);
    return tools.map((t: any) => ({
      name: t.name,
      description: t.description ?? "",
      enabled: !server.disabledTools.includes(t.name),
      changesState: changesState(t),
    }));
  } finally {
    await client.close().catch(() => {});
  }
}

export type McpAgentTool = {
  name: string;
  /** The server it comes from, for the tool catalog. */
  server?: string;
  description: string;
  /** Changes something (a cart, a booking, a message): runs only after the user approves. */
  changesState?: boolean;
  inputSchema: Record<string, unknown>;
  call: (args: Record<string, unknown>) => Promise<{ success: boolean; result: unknown }>;
};

// Verbs that start the name of a tool that changes something, for servers
// that don't say (MCP's readOnlyHint / destructiveHint annotations).
const ACTION_VERBS = new Set([
  "add", "append", "apply", "approve", "archive", "assign", "book", "buy", "cancel", "change", "charge",
  "checkout", "close", "commit", "confirm", "create", "delete", "deploy", "disable", "edit", "enable",
  "execute", "insert", "invite", "merge", "modify", "move", "order", "pay", "post", "publish", "purchase",
  "push", "put", "remove", "rename", "reply", "reserve", "reset", "run", "save", "schedule", "send", "set",
  "share", "submit", "transfer", "trigger", "unsubscribe", "update", "upload", "upsert", "write",
]);

/**
 * Whether a tool changes something outside the conversation. The server's
 * own annotations decide when it gives them (lastminute.com marks
 * create_cart and add_luggage readOnlyHint: false, search_flights true);
 * otherwise the first word of the name does ("create_issue", "sendMessage").
 * A verb alone says too little: a calculator's "add" changes nothing.
 */
export function changesState(tool: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null }): boolean {
  const hints = tool.annotations ?? {};
  if (hints.destructiveHint === true) return true;
  if (typeof hints.readOnlyHint === "boolean") return !hints.readOnlyHint;
  const words = tool.name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 1 && ACTION_VERBS.has(words[0]);
}

/**
 * A description without decoration: rule lines (═══, ───, ====) and runs of
 * box-drawing characters around headings. They cost tokens on every round
 * (about 250 on lastminute.com's search_flights) and tell the model nothing.
 */
export function cleanDescription(description: string): string {
  return description
    .split("\n")
    .filter((line) => !/^\s*[═─━=\-*_~#•·]{4,}\s*$/u.test(line))
    .map((line) => (/[═─━]{2,}/u.test(line) ? line.replace(/[═─━]{2,}/gu, "").trim() : line.replace(/[ \t]+$/u, "")))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const definitionTokens = (t: Pick<McpAgentTool, "description" | "inputSchema">) =>
  Math.ceil(JSON.stringify([t.description, t.inputSchema]).length / 3.5);

/** A schema with long nested descriptions shortened and examples/defaults dropped. */
function compactSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactSchema);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    // A property *named* "title" or "examples" has an object schema as its
    // value, so only the keyword forms (strings, arrays) are touched.
    if (key === "examples" && Array.isArray(v)) continue;
    if ((key === "title" || key === "$comment") && typeof v === "string") continue;
    if (key === "example" && (typeof v !== "object" || v === null || Array.isArray(v))) continue;
    out[key] = key === "description" && typeof v === "string" && v.length > 120 ? v.slice(0, 117) + "…" : compactSchema(v);
  }
  return out;
}

/**
 * A description shortened to `maxChars`, keeping what's needed to call the
 * tool: its opening, then the lines that mention a parameter (required ones
 * first), in their original order. A plain cut loses those: lastminute.com's
 * search_flights says "end_date: … for a return trip, empty for one way"
 * 2,000 characters in, and without it a model read end_date as the end of a
 * date range.
 */
export function compactDescription(description: string, schema: Record<string, unknown>, maxChars = 1_200): string {
  if (description.length <= maxChars) return description;
  const properties = Object.keys((schema?.properties as Record<string, unknown>) ?? {});
  const required = new Set(Array.isArray(schema?.required) ? (schema.required as string[]) : []);
  const lines = description.split("\n");
  const mentions = (line: string, names: string[]) =>
    names.some((name) => new RegExp(`(?<![\\w])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(line));
  const chosen = new Set<number>();
  let used = 0;
  const take = (i: number) => {
    const line = lines[i].trim();
    if (chosen.has(i) || !line || /^[═─=\-*_]{6,}$/u.test(line) || used + line.length + 1 > maxChars) return;
    chosen.add(i);
    used += line.length + 1;
  };
  // The opening: what the tool is for.
  for (let i = 0; i < lines.length && used < Math.min(300, maxChars / 3); i++) take(i);
  const requiredNames = properties.filter((p) => required.has(p));
  const optionalNames = properties.filter((p) => !required.has(p));
  lines.forEach((line, i) => mentions(line, requiredNames) && take(i));
  lines.forEach((line, i) => mentions(line, optionalNames) && take(i));
  const kept = [...chosen].sort((a, b) => a - b).map((i) => lines[i].trim());
  return kept.length ? `${kept.join("\n")}\n…(shortened)` : description.slice(0, maxChars - 1) + "…";
}

/** A definition shortened to fit: see compactDescription and compactSchema. */
function compactTool<T extends Pick<McpAgentTool, "name" | "description" | "inputSchema">>(tool: T): T {
  return {
    ...tool,
    description: compactDescription(tool.description, tool.inputSchema),
    inputSchema: compactSchema(tool.inputSchema) as Record<string, unknown>,
  };
}

/**
 * Keeps MCP tool definitions within `budgetTokens`. They are re-sent on
 * every round, so a server with many large schemas (travel search, CRMs)
 * can fill a model's window before the conversation starts and leave no
 * room to call anything. Tools are taken in the order given (best match
 * first): each whole if it fits, else shortened if that fits, else left
 * out. So the tool the request most needs stays whole, and the others give
 * way first. Tools that change something (carts, bookings) give way before
 * read-only ones, except the first: lastminute.com lists its cart and
 * luggage tools before search_flights, which was left out on a small
 * window. Returns the tools kept and the names left out.
 */
export function fitMcpTools<T extends Pick<McpAgentTool, "name" | "description" | "inputSchema" | "changesState">>(
  tools: T[],
  budgetTokens: number
): { tools: T[]; dropped: string[] } {
  const total = (list: T[]) => list.reduce((n, t) => n + definitionTokens(t), 0);
  if (total(tools) <= budgetTokens) return { tools, dropped: [] };
  const kept: T[] = [];
  const dropped: string[] = [];
  let used = 0;
  const ordered = [
    ...tools.filter((t, i) => i === 0 || !t.changesState),
    ...tools.filter((t, i) => i > 0 && t.changesState),
  ];
  for (const tool of ordered) {
    const whole = definitionTokens(tool);
    if (used + whole <= budgetTokens) {
      kept.push(tool);
      used += whole;
      continue;
    }
    const short = compactTool(tool);
    const cost = definitionTokens(short);
    if (used + cost <= budgetTokens) {
      kept.push(short);
      used += cost;
    } else {
      dropped.push(tool.name);
    }
  }
  return { tools: kept, dropped };
}

/**
 * Connects to every enabled server for one Agent turn. Returns the tools
 * to offer, the servers that failed to connect (with why), and a close()
 * the caller must run when the turn ends.
 */
export async function openMcpTools(abortSignal?: AbortSignal): Promise<{
  tools: McpAgentTool[];
  failures: { server: string; error: string }[];
  close: () => Promise<void>;
}> {
  const servers = await loadMcpServers(true);
  const clients: McpClient[] = [];
  const tools: McpAgentTool[] = [];
  const failures: { server: string; error: string }[] = [];

  await Promise.all(
    servers.map(async (server) => {
      try {
        const client = await connectMcpServer(server);
        clients.push(client);
        const { tools: listed } = await withTimeout(client.listTools(), CONNECT_TIMEOUT_MS, `Listing ${server.name}'s tools`);
        for (const t of listed as any[]) {
          if (server.disabledTools.includes(t.name)) continue;
          tools.push({
            name: mcpToolName(server.name, t.name),
            server: server.name,
            description: `[${server.name}] ${cleanDescription(t.description ?? t.title ?? t.name)}`,
            changesState: changesState(t),
            inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object", properties: {} },
            call: async (args) => {
              try {
                const result = await client.callTool({
                  name: t.name,
                  arguments: args,
                  options: { signal: abortSignal, timeout: CALL_TIMEOUT_MS },
                });
                const text = mcpResultToText(result);
                // Some servers report a failure in the body ({"success": false, …}), not as an error.
                return { success: !(result as any).isError && !reportsFailure(text), result: text };
              } catch (err: any) {
                return { success: false, result: { error: err?.message ?? "MCP tool call failed" } };
              }
            },
          });
        }
      } catch (err: any) {
        failures.push({ server: server.name, error: err?.message ?? String(err) });
      }
    })
  );

  return {
    tools,
    failures,
    close: async () => {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
    },
  };
}
