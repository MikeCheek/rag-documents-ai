// What the agent knows about its tools without paying for their full
// definitions on every request.
//
//  - The catalog: every tool's name and a one-line summary, grouped by
//    where it comes from, always in the system prompt. A few hundred
//    tokens, where the full definitions of one travel MCP server are 16,000.
//  - Tool intent: which extension tools (MCP and custom) the request
//    plainly needs, so they're loaded before the first step instead of
//    costing a round of load_tools. A hint, not a gate: a miss costs one
//    load_tools call, a wrong match only a few hundred tokens.
//
// Why no model call: a separate classifier call was measured on the local
// model for choosing sources and did worse than no router at all
// (docs/design/agent-router.md, "Alternatives considered"). Picking a named
// tool from a catalog is the main model's job on its first step; this only
// saves it a round when the match is clear.

import { ALL_STOPWORDS, tokenizeWords } from "@/lib/rag/language";

export type CatalogTool = {
  name: string;
  description: string;
  /** "Built-in", "Custom tools", or an MCP server's name. */
  group: string;
};

/** A tool's description down to its first sentence, at most `max` characters. */
export function toolSummary(description: string, max = 100): string {
  const flat = description.replace(/^\[[^\]]+\]\s*/, "").replace(/\s+/g, " ").trim();
  const sentence = flat.match(/^.{12,}?[.!?](?=\s|$)/)?.[0] ?? flat;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6))}…`;
}

/**
 * The catalog for the system prompt, within `maxChars`. Built-in tools are
 * always loaded, so they're named only; extension tools get a summary,
 * shortened (and then dropped) as needed to fit.
 */
export function formatToolCatalog(tools: CatalogTool[], loaded: ReadonlySet<string>, maxChars: number): string | null {
  const extensions = tools.filter((t) => t.group !== "Built-in");
  if (extensions.length === 0) return null;
  const builtins = tools.filter((t) => t.group === "Built-in").map((t) => t.name);
  const groups = new Map<string, CatalogTool[]>();
  for (const t of extensions) groups.set(t.group, [...(groups.get(t.group) ?? []), t]);

  const render = (summaryChars: number) => {
    const lines = [
      "Tool catalog. Built-in tools are always available. Tools marked * are loaded now; to use any other tool listed here, first call load_tools with its exact name, then call it in your next step. Don't load tools the request doesn't need.",
    ];
    if (builtins.length) lines.push(`- Built-in: ${builtins.join(", ")}`);
    for (const [group, list] of groups) {
      const entries = list.map((t) => {
        const mark = loaded.has(t.name) ? "*" : "";
        return summaryChars > 0 ? `  - ${mark}${t.name}: ${toolSummary(t.description, summaryChars)}` : `${mark}${t.name}`;
      });
      lines.push(summaryChars > 0 ? `- ${group}:\n${entries.join("\n")}` : `- ${group}: ${entries.join(", ")}`);
    }
    return lines.join("\n");
  };
  for (const summaryChars of [100, 60, 0]) {
    const text = render(summaryChars);
    if (text.length <= maxChars || summaryChars === 0) return text;
  }
  return null;
}

// ── Tool intent ──────────────────────────────────────────────────────────

/** Verbs and filler that say nothing about what a tool is for. */
const GENERIC_NAME_WORDS = new Set([
  "get", "search", "create", "add", "find", "list", "select", "resolve", "explore", "change", "compare",
  "info", "information", "options", "full", "profile", "details", "only", "alternative", "fetch", "run",
  "query", "lookup", "read", "write", "update", "delete", "set", "check", "tool", "data", "api", "com",
  // The app's own things: "my documents" means the Shelf, not a server's documentation tool.
  "document", "documents", "doc", "docs", "file", "files", "page", "pages", "image", "images", "memory", "memories", "web",
]);

const stem = (word: string) => word.toLowerCase().replace(/(?:ies)$/u, "y").replace(/(?:es|s)$/u, "");

function nameWords(tool: CatalogTool): Set<string> {
  // The server's name counts separately (see scoreTools), so only the tool's own name here.
  const raw = (tool.name.split("__").at(-1) ?? "").split(/[^\p{L}\p{N}]+/u);
  return new Set(raw.filter((w) => w.length >= 3 && !GENERIC_NAME_WORDS.has(w.toLowerCase())).map(stem));
}

/**
 * Two long words with the same first seven letters: "compliant" and
 * "compliance", "inventory" and "inventories". The plain stemmer above only
 * strips plural endings.
 */
function sharesRoot(a: string, b: string): boolean {
  return a.length >= 7 && b.length >= 7 && a.slice(0, 7) === b.slice(0, 7);
}

function queryWords(query: string): Set<string> {
  return new Set(tokenizeWords(query.toLowerCase()).filter((w) => w.length >= 3 && !ALL_STOPWORDS.has(w)).map(stem));
}

/** Text the embedding model compares with the request: name and first sentence. */
export function toolIntentText(tool: CatalogTool): string {
  return `${tool.name.replace(/__/g, ": ").replace(/_/g, " ")}. ${toolSummary(tool.description, 220)}`;
}

/**
 * Unrelated requests every tool is compared with, so a tool's score is how
 * much closer the request is than usual. Without this, a tool with a long,
 * wide description (lastminute.com's hotel search, 6,000 characters) comes
 * first for "what's 17% of 2340".
 */
export const BACKGROUND_REQUESTS = [
  "hello, how are you?", "what is the capital of France?", "explain quantum entanglement simply",
  "write a short poem about autumn", "summarize this text for me", "what do my documents say about neural networks?",
  "ciao, come stai?", "spiegami la fotosintesi", "how do I cook risotto", "what's the difference between TCP and UDP",
  "give me ideas for a birthday gift", "correct the grammar of this sentence", "who wrote War and Peace?",
  "tell me a joke", "what are the main findings of the paper?", "convert 5 miles to km",
  "what happened in the news today", "how does photosynthesis work", "list my documents", "help me write an email to my boss",
];

export type ToolIntentScore = { name: string; score: number; lexical: boolean };

/**
 * Scores each tool for the request: how many standard deviations closer
 * the request's embedding is than the background requests' (a z-score),
 * plus 1.5 when the request names the tool's server and 1 when it uses a
 * meaningful word from the tool's name ("flights", "luggage", "inventory").
 * Vectors are normalized, so a dot product is the cosine similarity.
 */
export function scoreTools(
  query: string,
  tools: CatalogTool[],
  vectors: { query: number[]; tools: number[][]; background: number[][] }
): ToolIntentScore[] {
  const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const words = queryWords(query);
  const lowered = query.toLowerCase();
  return tools.map((tool, i) => {
    const background = vectors.background.map((b) => dot(vectors.tools[i], b));
    const mean = background.reduce((a, x) => a + x, 0) / background.length;
    const sd = Math.sqrt(background.reduce((a, x) => a + (x - mean) ** 2, 0) / background.length) || 1;
    const z = (dot(vectors.tools[i], vectors.query) - mean) / sd;
    const server = tool.group.toLowerCase().replace(/[-_]com$/u, "").replace(/[-_]/g, " ");
    const namesServer = tool.group !== "Built-in" && tool.group !== "Custom tools" && server.length >= 3 && lowered.includes(server);
    const lexical = [...nameWords(tool)].some((w) => words.has(w) || [...words].some((q) => sharesRoot(w, q)));
    return { name: tool.name, score: z + (namesServer ? 1.5 : 0) + (lexical ? 1 : 0), lexical: lexical || namesServer };
  });
}

/**
 * Strong on meaning alone, or a word match the meaning doesn't contradict.
 * Measured on lastminute.com's 23 tools and Microchip's 6: meaning alone
 * reaches 2.1 for unrelated requests ("list my documents" against
 * resolve_geography), so it needs 3.
 */
export const PRELOAD_SCORE = 3;
export const PRELOAD_LEXICAL_SCORE = 1.5;
/** Only tools nearly as good as the best match. */
export const PRELOAD_MARGIN = 1.5;
export const MAX_PRELOADED_TOOLS = 4;

/**
 * Close enough that the agent should weigh the tool before a web search,
 * though not close enough to preload it. Measured on the same 29 tools:
 * the closest tool scores -0.23 for "weather forecast for Catania this
 * weekend" and 0.96 for "latest stable version of Node.js", both web
 * questions; flight and hotel requests score above 1.5 or match a word.
 */
export const NEAR_MATCH_SCORE = 1.2;

/** Whether any catalog tool might fit the request (see NEAR_MATCH_SCORE). */
export function hasNearMatch(scores: readonly ToolIntentScore[]): boolean {
  return scores.some((s) => s.lexical || s.score >= NEAR_MATCH_SCORE);
}

/** The tools worth loading before the first step, best first. */
export function toolsToPreload(scores: ToolIntentScore[]): string[] {
  const passing = scores
    .filter((s) => s.score >= PRELOAD_SCORE || (s.lexical && s.score >= PRELOAD_LEXICAL_SCORE))
    .sort((a, b) => b.score - a.score);
  const best = passing[0]?.score ?? 0;
  return passing.filter((s) => s.score >= best - PRELOAD_MARGIN).slice(0, MAX_PRELOADED_TOOLS).map((s) => s.name);
}

const vectorCache = new Map<string, number[]>();
let backgroundVectors: Promise<number[][]> | null = null;

/**
 * Embeds the request and the tools (tool and background vectors are kept
 * between turns) and returns the tools to preload. Best-effort: an
 * embedding failure means nothing is preloaded, and load_tools still works.
 */
export async function detectToolIntent(query: string, tools: CatalogTool[]): Promise<{ preload: string[]; scores: ToolIntentScore[] }> {
  if (tools.length === 0 || !query.trim()) return { preload: [], scores: [] };
  try {
    const { generateEmbedding, generateEmbeddings } = await import("@/lib/rag/embeddings");
    backgroundVectors ??= generateEmbeddings(BACKGROUND_REQUESTS, "query").catch((err) => {
      backgroundVectors = null;
      throw err;
    });
    const texts = tools.map(toolIntentText);
    const missing = [...new Set(texts.filter((t) => !vectorCache.has(t)))];
    if (missing.length) {
      const fresh = await generateEmbeddings(missing, "passage");
      missing.forEach((t, i) => vectorCache.set(t, fresh[i]));
    }
    const [queryVector, background] = await Promise.all([generateEmbedding(query), backgroundVectors]);
    const scores = scoreTools(query, tools, { query: queryVector, tools: texts.map((t) => vectorCache.get(t)!), background });
    return { preload: toolsToPreload(scores), scores };
  } catch (err) {
    console.error("Tool intent check failed:", err);
    return { preload: [], scores: [] };
  }
}
