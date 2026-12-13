import { generateText, streamText, tool, jsonSchema, stepCountIs, ToolChoiceViolationError, wrapLanguageModel, type ModelMessage } from "ai";
import { getDb, toolCallLogTable } from "@/db";
import { getAgentModel } from "@/lib/rag/clients";
import { answerReserveTokens, contextLimitsFor, estimateTokens } from "@/lib/rag/context-budget";
import { isOverviewQuestion, shelfLookup, type ShelfLookup } from "@/lib/rag/shelf-lookup";
import { passageContextMode } from "@/lib/rag/passage-context";
import { isLocalAiLab } from "@/lib/rag/local-context";
import type { HistoryMessage } from "@/lib/rag/chats";
import { chooseRoute, fallbackLookupInput, isSourceTool, ROUTER_POLICY_VERSION, routingText, routingUrl, sourceRoute, type SourceRoute } from "./route";
import { logApiCall } from "@/lib/rag/usage";
import type { TimingCollector } from "@/lib/rag/timing";
import type { RerankResultMethod } from "@/lib/rag/rerank";
import { openrouterLimiter } from "@/lib/rag/rate-limiter";
import type { AgentOptions, AgentStep, AppSettings, Source, WebSource } from "@/types";
import {
  getAvailableBuiltinTools,
  getBuiltinToolInfo,
  executeBuiltinTool,
} from "./tools";
import {
  loadConnections,
  loadEnabledCustomTools,
  customToolToFunctionSchema,
  executeCustomTool,
} from "./custom-tools";
import { openMcpTools, type McpAgentTool } from "./mcp";
import { RICH_FORMATTING_GUIDE } from "@/lib/rich/prompt";
import { listMemories, formatMemoriesForPrompt } from "./memory";

export { getBuiltinToolInfo };

// Orchestrates Agent mode's tool-calling loop using the Vercel AI SDK
// (`streamText` with `tools`), rather than a hand-rolled while-loop
// against the raw OpenRouter chat-completions endpoint. The SDK owns the
// "call model -> run tools -> feed results back -> call model again"
// mechanics; everything specific to this app (citation numbering across
// searches, the per-tool-call step budget, exact-repeat caching, live step
// events, tool-call logging, memory injection) lives in the tool
// `execute()` wrappers below, so none of that behavior changed by adopting
// the SDK — only who drives the round-trips did.

const AGENT_SYSTEM_PROMPT = `You are a helpful assistant with access to tools. The user has uploaded documents you can search — check them proactively whenever a question could plausibly relate to material they've uploaded, even if they don't explicitly ask you to check; use list_documents first if you're unsure what's available. Use search_documents for anything needing specific information from those documents rather than relying on general/training knowledge for document-specific claims.

Documents named "Reading Room guide: …" are this app's own documentation. When the user asks how this app works, how to use a feature, or about its settings, setup or benchmarks, answer from them rather than from general knowledge.

You also have persistent memory that carries across every future chat, not just this one — the current contents are listed below. Whenever the user asks you to remember something, or states a standing preference or instruction ("always...", "never...", a fact about themselves worth keeping), call the remember tool to actually save it — don't just say you'll remember it. Call forget if they ask you to forget something or a saved memory is now outdated.

Be economical with tool calls: prefer one well-chosen query per distinct concept over several overlapping variations of the same query, and stop searching once you have enough information rather than re-querying for marginal gains. Never issue two searches that differ only slightly in wording — if a search didn't return what you needed, either try one genuinely different angle or move on.

Once you have enough information, give a clear, well-organized final answer without calling any more tools. Cite passages you used with [1], [2], etc. matching the index shown next to each result — that numbering is consistent across every search you've made this turn, so the same source always has the same number. Web results have no number: cite a web page as a markdown link to its URL, e.g. [Page title](https://example.com), never as [n]. For math, chemistry, or nuclear notation, write LaTeX delimited with single dollar signs for inline (e.g. $E=mc^2$) and double dollar signs for standalone equations (e.g. $$...$$). Do not use \\( \\) or \\[ \\] delimiters.

${RICH_FORMATTING_GUIDE}`;

export type AgentLoopCallbacks = {
  onStage: (stage: string, detail?: string) => void;
  onStep: (step: AgentStep) => void;
  onToken: (content: string) => void;
  /** Discard the tokens streamed so far: they turned out to be preamble to
   *  a tool call, not the final answer. */
  onTokenReset: () => void;
  onSources: (sources: Source[], rerankMethod: RerankResultMethod | null) => void;
  /** Web pages found or read so far this turn (the whole list each time). */
  onWebSources?: (webSources: WebSource[]) => void;
  /** A piece of the model's reasoning, as it streams. */
  onReasoning?: (text: string) => void;
};

export type AgentLoopResult = {
  finalContent: string;
  steps: AgentStep[];
  sources: Source[];
  webSources: WebSource[];
  rerankMethod: RerankResultMethod | null;
  llmCallCount: number;
  /** Tokens sent in the turn's largest request, as reported by OpenRouter. */
  promptTokens: number | null;
  /**
   * How Deep thinking actually thought: "native" when the model reasoned
   * on its own, "review" when it didn't and the draft was reviewed
   * instead, null when Deep thinking was off.
   */
  thinking: "native" | "review" | null;
  route?: AgentOptions["route"];
  replay?: { firstSource: SourceRoute; finished: boolean };
};

type ToolOutcome = {
  success: boolean;
  result: unknown;
  sources?: Source[];
  webSources?: WebSource[];
  rerankMethod?: RerankResultMethod;
  figures?: string[];
};

// Accumulates sources across every search_documents call in a single turn
// and assigns each unique chunk one stable, turn-wide citation number —
// without this, a second search restarting its own numbering at 1 would
// make "[1]" in the model's final answer ambiguous (which call's result 1?).
class SourceRegistry {
  private byChunkId = new Map<number, number>();
  private list: Source[] = [];
  private webSources: WebSource[] = [];

  register(sources: Source[]): number[] {
    return sources.map((source) => {
      const existing = this.byChunkId.get(source.chunkId);
      if (existing) return existing;
      this.list.push(source);
      const index = this.list.length;
      this.byChunkId.set(source.chunkId, index);
      return index;
    });
  }

  registerWeb(sources: WebSource[]) {
    for (const source of sources) {
      const existing = this.webSources.findIndex((s) => s.url === source.url);
      if (existing < 0) {
        this.webSources.push(source);
        continue;
      }
      // A page that was read stays marked read when a later search lists
      // it again, and keeps its better metadata.
      const prev = this.webSources[existing];
      this.webSources[existing] = {
        ...prev,
        ...source,
        title: source.read ? source.title : prev.title || source.title,
        read: prev.read || source.read,
        pdfUrl: source.pdfUrl ?? prev.pdfUrl,
      };
    }
  }

  getAll(): Source[] {
    return this.list;
  }

  getWebSources(): WebSource[] {
    return this.webSources;
  }
}

function renumberSearchResult(result: unknown, globalIndices: number[]): unknown {
  if (result && typeof result === "object" && Array.isArray((result as any).results)) {
    return {
      ...(result as any),
      results: (result as any).results.map((r: any, i: number) => ({
        ...r,
        index: globalIndices[i] ?? r.index,
      })),
    };
  }
  return result;
}

function stripWebIndices(result: unknown): unknown {
  if (result && typeof result === "object" && Array.isArray((result as any).results)) {
    return {
      ...(result as any),
      results: (result as any).results.map(({ index: _index, ...r }: any) => r),
    };
  }
  return result;
}

/**
 * Keeps one tool result within `maxChars` of JSON, so a single page or
 * search can't fill a small context window: a long `content` (a web page)
 * is shortened, a `results` list keeps its best entries, anything else is
 * cut as text. Results already small enough are returned unchanged.
 */
export function capToolResult(result: unknown, maxChars: number): unknown {
  const json = JSON.stringify(result) ?? "";
  if (json.length <= maxChars) return result;
  const note = "Shortened to fit the model's context window.";
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const r = result as Record<string, unknown>;
    if (typeof r.content === "string") {
      const room = Math.max(200, maxChars - (json.length - r.content.length) - 80);
      return { ...r, content: r.content.slice(0, room), truncated: true, note };
    }
    if (Array.isArray(r.results)) {
      const kept: unknown[] = [];
      for (const item of r.results) {
        if (JSON.stringify({ ...r, results: [...kept, item] }).length > maxChars - 80) break;
        kept.push(item);
      }
      if (kept.length > 0) return { ...r, results: kept, note: `${note} ${r.results.length - kept.length} lower-ranked results left out.` };
    }
  }
  return { truncated: true, note, text: json.slice(0, Math.max(200, maxChars - 120)) };
}

/** The Shelf check, as the user sees it in the Thinking panel. */
function describeLookup(lookup: ShelfLookup): string {
  if (lookup.documentCount === 0) return "Checked the Shelf first: there are no searchable documents.";
  if (lookup.matches.length === 0) return "Checked the Shelf first: nothing in the documents resembles the question.";
  const names = lookup.matches
    .map((m) => `**${m.name}**${m.keywordMatch ? " (shares key terms)" : ""}`)
    .join(", ");
  const weak = lookup.matches.some((m) => m.keywordMatch) ? "" : " None shares key terms with the question, so they may not cover it.";
  return `Checked the Shelf first. Closest documents: ${names}.${weak}`;
}

const OMITTED_RESULT =
  "[This older tool result was removed to fit the model's context window. Call the tool again if you still need it.]";

/**
 * Replaces the oldest tool results with a short note until the request
 * fits in `limitTokens` (the fixed prompt and tools are `fixedTokens` of
 * it). Returns null when nothing needed removing.
 */
export function trimToolResults(messages: any[], fixedTokens: number, limitTokens: number): any[] | null {
  const size = (list: any[]) => fixedTokens + estimateTokens(JSON.stringify(list));
  if (size(messages) <= limitTokens) return null;
  const trimmed = messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? [...m.content] : m.content }));
  // Never the latest message: the model needs the result it just asked for.
  for (let i = 0; i < trimmed.length - 1 && size(trimmed) > limitTokens; i++) {
    const m = trimmed[i];
    if (m.role !== "tool" || !Array.isArray(m.content)) continue;
    m.content = m.content.map((part: any) =>
      part?.type === "tool-result" ? { ...part, output: { type: "text", value: OMITTED_RESULT } } : part
    );
  }
  return trimmed;
}

async function logToolCall(chatId: string, toolName: string, success: boolean, durationMs: number) {
  try {
    const db = getDb();
    await db.insert(toolCallLogTable).values({ chatId, toolName, success, durationMs });
  } catch (err) {
    console.error("Failed to log tool call:", err);
  }
}

type AgentLoopOptions = {
  documentIds?: string[];
  abortSignal?: AbortSignal;
  deepThinking?: boolean;
  deepResearch?: boolean;
  routingMode?: "off" | "observe" | "on";
  /** Evaluation captures model tool requests without executing them. */
  probeFirstStep?: boolean;
  replayEvaluation?: { webResults: ReadonlyMap<string, readonly string[]> };
  attachmentQuestion?: string;
};

export async function runAgentLoop(
  query: string,
  history: HistoryMessage[],
  summary: string | null,
  chatId: string,
  settings: AppSettings,
  callbacks: AgentLoopCallbacks,
  timing: TimingCollector,
  options: AgentLoopOptions = {}
): Promise<AgentLoopResult> {
  // MCP servers are connected for this turn only, and always closed after,
  // however the turn ends.
  const mcp = options.probeFirstStep || options.replayEvaluation
    ? { tools: [], failures: [], close: async () => {} }
    : await openMcpTools(options.abortSignal);
  try {
    return await runAgentTurn(query, history, summary, chatId, settings, callbacks, timing, options, mcp);
  } finally {
    await mcp.close();
  }
}

const DEEP_THINKING_PROMPT = `Deep thinking is on: the user wants a careful, well-reasoned answer more than a fast one.

Before answering, work through the problem privately: restate what is actually being asked and what a sufficient answer looks like, break it into parts, and note the assumptions and edge cases that could change the answer. Use tools to check facts rather than assuming them. Recheck every calculation, date, name and figure, and confirm each citation really supports the sentence it is attached to. If something doesn't hold up, fix it before you answer.

The final answer stays focused on the question: lead with the conclusion, then the reasoning that supports it. Say plainly where the evidence is thin or where you are inferring rather than reading it in a source.`;

function deepResearchPrompt(webAvailable: boolean, maxToolCalls: number): string {
  const gather = webAvailable
    ? `Gather evidence from both the user's documents (search_documents) and the web (web_search). Search results are only leads: open the 2–4 most promising pages with fetch_web_page and read them before relying on them. Open them together, with several fetch_web_page calls in the same step: they run at the same time. Prefer primary, official and academic sources, and note when a page is undated or may be out of date. When the question asks for papers, studies or research, search with web_search category "science": it returns the papers themselves (arXiv, Semantic Scholar, PubMed) with authors, dates and often a PDF, not websites about them; read a paper's PDF with fetch_web_page when its abstract isn't enough.`
    : `Web search isn't set up in this app, so research the user's documents only (list_documents, search_documents), and say in the report that no web sources were consulted.`;
  return `Deep research is on: the user wants a thorough, well-sourced report, not a quick answer.

You can make up to ${maxToolCalls} tool calls this turn; plan to use most of them, and save none for the end (when the budget runs out you'll be asked for the report).

1. Plan: before your first tool call, write the plan as a short numbered list of 3–6 sub-questions that together answer the question (the user sees it as your plan). Search for independent sub-questions in the same step, with several tool calls at once.
2. ${gather}
3. Use genuinely different queries for different sub-questions; never repeat a near-identical search.
4. Cross-check: where sources disagree, say so and say which is more credible and why.
5. Write the report:
   - Start with a short **Summary** (2–4 sentences) that answers the question directly.
   - Then **Findings**, one section per sub-question, each claim cited: documents as [n], web pages as markdown links.
   - End with **Gaps and caveats**: what you couldn't verify, conflicting evidence, and what to check next.
Don't pad the report: if the evidence is thin, a short report that says so is better than a long one.`;
}

const BUDGET_EXHAUSTED_NOTE = `The tool-call budget for this turn is used up. Don't call any more tools: write your final answer now from what you've already found, and mention anything you couldn't check.`;

async function runAgentTurn(
  query: string,
  history: HistoryMessage[],
  summary: string | null,
  chatId: string,
  settings: AppSettings,
  callbacks: AgentLoopCallbacks,
  timing: TimingCollector,
  options: AgentLoopOptions,
  mcp: { tools: McpAgentTool[]; failures: { server: string; error: string }[] }
): Promise<AgentLoopResult> {
  // The two are mutually exclusive in the UI; if a client sends both,
  // research (the superset) wins.
  const deepResearch = options.deepResearch ?? false;
  const deepThinking = (options.deepThinking ?? false) && !deepResearch;
  const model = getAgentModel(settings, deepThinking || deepResearch ? { reasoning: { effort: "high" } } : {});
  const [customTools, connections] = options.replayEvaluation
    ? [[], new Map()] as const
    : await Promise.all([loadEnabledCustomTools(), loadConnections()]);
  const builtinDefs = getAvailableBuiltinTools(settings).filter(({ function: { name } }) =>
    !options.replayEvaluation || ["search_documents", "list_documents", "calculator", "find_images",
      "current_datetime", "web_search", "fetch_web_page", "list_memories"].includes(name));

  const memories = await listMemories();
  const memorySection = `Current memory:\n${formatMemoriesForPrompt(memories)}`;
  const scopeSection = options.documentIds?.length
    ? `\n\nThe user limited this question to ${options.documentIds.length} specific document(s); search_documents only searches those.`
    : "";
  const maxSteps = deepResearch ? Math.max(settings.agentMaxSteps, 16) : settings.agentMaxSteps;
  // Sized to the model's window (small for local models): how big one tool
  // result may be, and how big a whole request may grow.
  const limits = await contextLimitsFor(settings);
  const toolResultMaxChars = Math.min(Math.max(Math.floor(limits.windowTokens * 3.5 * 0.2), 1_500), 60_000);
  const requestLimitTokens = limits.windowTokens - answerReserveTokens(limits.windowTokens);
  const webAvailable = builtinDefs.some((d) => d.function.name === "web_search");
  const deepInstructions = deepResearch
    ? deepResearchPrompt(webAvailable, maxSteps)
    : deepThinking
      ? DEEP_THINKING_PROMPT
      : "";
  // A quick local search of the Shelf before the first step, so the agent
  // knows whether the documents are worth searching (lib/rag/shelf-lookup).
  // Best-effort: without it the agent just decides as it did before.
  const small = limits.windowTokens < 12_000;
  const routerMode = deepResearch ? "off" : options.routingMode ?? process.env.AGENT_ROUTER;
  const routingEnabled = routerMode !== "off";
  const recentQuestions = history.filter(message => message.role === "user").slice(-2).reverse()
    .map(message => ({ query: message.question ?? message.content, scoped: message.scoped }));
  const previousQuestion = recentQuestions[0]?.query ?? null;
  const routingQuery = options.attachmentQuestion ?? query;
  const searchText = routingEnabled && options.attachmentQuestion === undefined
    ? routingText(query, previousQuestion, recentQuestions[0]?.scoped) : query;
  const checkShelf = (text: string, includeSnippets: boolean): Promise<ShelfLookup | null> =>
    shelfLookup(text, {
      documentIds: options.documentIds,
      maxDocuments: small ? 3 : 4,
      compact: small,
      includeSnippets,
    }).catch((err) => {
      console.error("Shelf check failed:", err);
      return null;
    });
  const lookup = await checkShelf(searchText, !routingEnabled && !deepResearch);
  // Observation keeps using the original question for the model's hint.
  const promptLookup = routerMode === "observe" && searchText !== query
    ? await checkShelf(query, false)
    : lookup;
  const decision = routingEnabled ? chooseRoute({
    query: routingQuery, previousQuestion, topSimilarity: lookup?.topSimilarity ?? null,
    recentQuestions,
    hasAttachment: options.attachmentQuestion !== undefined,
    hasDocuments: lookup ? lookup.documentCount > 0 : true,
    scoped: !!options.documentIds?.length, webAvailable,
    embeddingModel: process.env.EMBEDDING_MODEL?.trim() || undefined,
    passageContext: passageContextMode(),
  }) : undefined;
  const activeRoute = routerMode === "observe" ? undefined : decision?.route;
  const systemPrompt = [
    `${AGENT_SYSTEM_PROMPT}${scopeSection}`,
    promptLookup?.text,
    activeRoute === "docs" || activeRoute === "both"
      ? "The app searches the Shelf before your first step. Use the resulting passages when relevant. If they do not answer the question, look elsewhere or say what could not be verified."
      : null,
    memorySection,
    summary ? `Earlier conversation summary, for context:\n${summary}` : null,
    deepInstructions || null,
    options.replayEvaluation ? "Web tools replay recorded evidence from this question. If they return no evidence or the evidence is irrelevant, explain that limitation." : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const steps: AgentStep[] = [];
  // Shown in the Thinking panel and saved with the message.
  for (const failure of mcp.failures) {
    const step: AgentStep = {
      type: "message",
      content: `Couldn't connect to MCP server "${failure.server}", so its tools aren't available this turn: ${failure.error}`,
    };
    steps.push(step);
    callbacks.onStep(step);
  }
  if (lookup) {
    const step: AgentStep = { type: "message", content: describeLookup(lookup) };
    steps.push(step);
    callbacks.onStep(step);
  }
  if (decision) {
    const step: AgentStep = { type: "message", content: routerMode === "observe" ? `Router observation: ${decision.reason}` : decision.reason };
    steps.push(step);
    callbacks.onStep(step);
  }
  let followed = true;
  const firstTools: string[] = [];
  function routeRecord(finished: boolean): AgentOptions["route"] {
    return decision && {
      route: decision.route, topSimilarity: decision.topSimilarity, followed,
      mode: routerMode === "observe" ? "observe" : "on",
      policyVersion: ROUTER_POLICY_VERSION,
      firstSource: sourceRoute(firstTools),
      finished,
    };
  }
  const sourceRegistry = new SourceRegistry();
  let rerankMethod: RerankResultMethod | null = null;
  // For Deep research's progress line.
  let searchCount = 0;
  let pagesRead = 0;
  function progressStage() {
    if (deepResearch) {
      const parts = [
        `${searchCount} search${searchCount === 1 ? "" : "es"}`,
        `${pagesRead} page${pagesRead === 1 ? "" : "s"} read`,
        `${toolCallsUsed} of ${maxSteps} steps`,
      ];
      callbacks.onStage("deep_research", parts.join(" · "));
    } else {
      callbacks.onStage("thinking", `${toolCallsUsed} of ${maxSteps} tool calls used`);
    }
  }

  // The model's reasoning streams in per round; it's kept as a step (shown
  // in the Thinking panel, saved with the message) once the round moves
  // on to a tool call or the answer.
  let reasoningBuffer = "";
  function flushReasoning() {
    const content = reasoningBuffer.trim();
    reasoningBuffer = "";
    if (!content) return;
    const step: AgentStep = { type: "reasoning", content };
    steps.push(step);
    callbacks.onStep(step);
  }

  // The cap is enforced per *tool call*, not per LLM round-trip, inside
  // each tool's own execute() below — a single round can legally request
  // several tool calls at once, and capping only rounds (as our first,
  // buggy hand-rolled version did) would let a single over-eager response
  // blow straight through the intended limit.
  let toolCallsUsed = 0;
  const resultCache = new Map<string, ToolOutcome>();

  // Built-in search queries are case-insensitive, so "Foo" and "foo" are
  // the same call. Custom tools' APIs may well be case-sensitive, so their
  // arguments are only trimmed.
  const builtinNames = new Set(builtinDefs.map((d) => d.function.name));
  function dedupeKey(name: string, args: Record<string, unknown>): string {
    const caseInsensitive = builtinNames.has(name);
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(args).sort()) {
      const v = args[key];
      normalized[key] =
        typeof v === "string" ? (caseInsensitive ? v.trim().toLowerCase() : v.trim()) : v;
    }
    return `${name}:${JSON.stringify(normalized)}`;
  }

  function makeExecutor(name: string, rawExecute: (args: Record<string, unknown>) => Promise<ToolOutcome>) {
    return async (rawInput: unknown, kind: "model" | "prefetch" | "fallback" = "model") => {
      const args = (rawInput && typeof rawInput === "object" ? rawInput : {}) as Record<string, unknown>;

      flushReasoning();
      const callStep: AgentStep = {
        type: "tool_call",
        id: `${name}-${steps.length}-${Date.now()}`,
        name,
        arguments: args,
      };
      steps.push(callStep);
      callbacks.onStep(callStep);
      if (options.probeFirstStep && kind !== "prefetch") return { note: "Evaluation captured the tool request." };

      // Budget exhausted — return an error result instead of running the
      // real tool. The SDK feeds this back to the model as the tool's
      // result automatically, so the model sees exactly why it stopped.
      if (toolCallsUsed >= maxSteps) {
        const skipped = { error: "Step limit reached — this call was skipped." };
        const resultStep: AgentStep = {
          type: "tool_result",
          id: callStep.id,
          name,
          result: JSON.stringify(skipped),
          success: false,
          durationMs: 0,
        };
        steps.push(resultStep);
        callbacks.onStep(resultStep);
        return skipped;
      }

      // Counted before running, not after: calls made together in one step
      // run at the same time, and each must see the others' share of the
      // budget.
      toolCallsUsed++;
      const key = dedupeKey(name, args);
      const cached = resultCache.get(key);

      callbacks.onStage("calling_tool", name);
      const startedAt = Date.now();

      const outcome: ToolOutcome = cached ?? await rawExecute(args).catch((err) => ({
        success: false,
        result: { error: err instanceof Error ? err.message : "Tool execution failed." },
      }));
      const durationMs = Date.now() - startedAt;

      if (!cached) {
        resultCache.set(key, outcome);
        if (!options.probeFirstStep && !options.replayEvaluation) logToolCall(chatId, name, outcome.success, durationMs);
        timing.record(`tool:${name}`, durationMs);
      }

      // Register any sources this call surfaced (idempotent per chunk, so
      // re-registering on a cache hit is safe) and rewrite the "index"
      // fields the model sees to the turn-wide global numbering.
      let displayResult = outcome.result;
      if (outcome.sources && outcome.sources.length > 0) {
        const globalIndices = sourceRegistry.register(outcome.sources);
        displayResult = renumberSearchResult(outcome.result, globalIndices);
        if (outcome.rerankMethod) rerankMethod = outcome.rerankMethod;
        // Sent as they're found, so citation badges in the answer are
        // clickable as soon as it starts streaming.
        callbacks.onSources(sourceRegistry.getAll(), rerankMethod);
      }
      if (outcome.webSources && outcome.webSources.length > 0) {
        // Web results are collected, but kept out of the [n] numbering:
        // [n] opens a *document* source in the UI, so a web result
        // numbered [1] would open document source 1. The model cites web
        // pages as markdown links instead (see AGENT_SYSTEM_PROMPT).
        sourceRegistry.registerWeb(outcome.webSources);
        displayResult = stripWebIndices(outcome.result);
        callbacks.onWebSources?.(sourceRegistry.getWebSources());
      }
      if (!cached && outcome.success) {
        const source = sourceRoute([name]);
        if (source !== "none" && decision && decision.route !== "unsure" &&
            decision.route !== "both" && decision.route !== source) followed = false;
        if (name === "search_documents" || name === "web_search") searchCount++;
        if (name === "fetch_web_page") pagesRead++;
      }

      displayResult = capToolResult(displayResult, toolResultMaxChars);
      const resultForModel = cached
        ? { note: "Identical call already made this turn — reusing that result.", result: displayResult }
        : displayResult;

      const resultStep: AgentStep = {
        type: "tool_result",
        id: callStep.id,
        name,
        result: JSON.stringify(resultForModel).slice(0, 4000),
        success: outcome.success,
        durationMs,
        ...(outcome.figures?.length && !cached ? { figures: outcome.figures } : {}),
      };
      steps.push(resultStep);
      callbacks.onStep(resultStep);
      progressStage();

      return resultForModel;
    };
  }

  const toolMap: Record<string, any> = {};
  const prefetchExecutors = new Map<string, ReturnType<typeof makeExecutor>>();

  for (const def of builtinDefs) {
    const name = def.function.name;
    const recordedWebTool = options.replayEvaluation && (name === "web_search" || name === "fetch_web_page");
    const execute = makeExecutor(name, (args) =>
      recordedWebTool
        ? Promise.resolve({
          success: (options.replayEvaluation?.webResults.get(name)?.length ?? 0) > 0,
          result: { recorded: options.replayEvaluation?.webResults.get(name) ?? [],
            note: "Recorded evidence for the original question. No live lookup was sent." },
        })
        : executeBuiltinTool(name, args, settings, { documentIds: options.documentIds })
    );
    prefetchExecutors.set(name, execute);
    toolMap[name] = tool({
      description: def.function.description,
      inputSchema: jsonSchema(def.function.parameters as any),
      execute: (input) => execute(input),
    });
  }

  for (const customToolRecord of customTools) {
    const schema = customToolToFunctionSchema(customToolRecord);
    const execute = makeExecutor(customToolRecord.name, (args) =>
      executeCustomTool(
        customToolRecord,
        args,
        customToolRecord.connectionId ? connections.get(customToolRecord.connectionId) : null
      )
    );
    toolMap[customToolRecord.name] = tool({
      description: schema.function.description,
      inputSchema: jsonSchema(schema.function.parameters as any),
      execute: (input) => execute(input),
    });
  }

  for (const mcpTool of mcp.tools) {
    if (toolMap[mcpTool.name]) continue; // a built-in or custom tool already has this name
    const execute = makeExecutor(mcpTool.name, (args) => mcpTool.call(args));
    toolMap[mcpTool.name] = tool({
      description: mcpTool.description,
      inputSchema: jsonSchema(mcpTool.inputSchema as any),
      execute: (input) => execute(input),
    });
  }

  const prefetched: ModelMessage[] = [];
  function addLookup(toolName: string, input: unknown, output: unknown) {
    const toolCallId = `router-${prefetched.length / 2 + 1}`;
    firstTools.push(toolName);
    prefetched.push(
      { role: "assistant", content: [{ type: "tool-call", toolCallId, toolName, input }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId, toolName, output: { type: "json", value: JSON.parse(JSON.stringify(output ?? null)) } }] }
    );
  }
  if ((activeRoute === "docs" || activeRoute === "both") && !options.abortSignal?.aborted) {
    const toolName = isOverviewQuestion(query) ? "list_documents" : "search_documents";
    const execute = prefetchExecutors.get(toolName);
    if (execute) {
      const input = toolName === "list_documents" ? {} : { query: searchText };
      addLookup(toolName, input, await execute(input, "prefetch"));
    }
  }
  const firstWebTool = activeRoute === "web" || activeRoute === "both"
    ? routingUrl(routingQuery) && toolMap.fetch_web_page ? "fetch_web_page" : "web_search"
    : undefined;
  const lookupModel = firstWebTool && settings.localLlm && isLocalAiLab(settings.localLlm)
    ? getAgentModel(settings, { skipLocalThinking: true })
    : model;

  progressStage();

  // The part of every request that isn't messages: instructions plus the
  // tool definitions, which are re-sent each round.
  const toolDefinitionsTokens = estimateTokens(
    JSON.stringify(Object.values(toolMap).map((t: any) => [t.description, t.inputSchema?.jsonSchema]))
  );
  const fixedTokens = estimateTokens(systemPrompt) + toolDefinitionsTokens;

  // Timed per LLM round-trip via onStepEnd, since streamText drives all
  // of them internally in one call — this is the only point we get a hook
  // between rounds to measure each one individually. Also used as a
  // fallback call count if the loop is aborted mid-round, since
  // result.steps (the normal source of that count) only exists on a
  // successful return.
  let lastRoundEndedAt = Date.now();
  let completedRounds = 0;
  let rejectedRounds = 0;

  let forceFirstWebTool = !!firstWebTool;
  let firstRoundRestricted = false;
  let lookupMessageCount = 0;
  const conversation: ModelMessage[] = [
    ...history.map(({ role, content }) => ({ role, content })), { role: "user", content: query },
  ];
  const startStream = () => streamText({
    model,
    system: systemPrompt,
    messages: [...conversation, ...prefetched],
    tools: toolMap,
    temperature: 0.3,
    maxOutputTokens: options.probeFirstStep ? 1500 : undefined,
    // Generous round-based backstop only — the real, correctness-critical
    // limit is the per-tool-call cap enforced inside each execute() above.
    stopWhen: stepCountIs(options.probeFirstStep ? 1 : maxSteps + 4),
    abortSignal: options.abortSignal,
    // Awaited before every round's model call (including the first) — the
    // only hook available for gating individual round-trips now that the
    // SDK drives the multi-step loop internally rather than this file.
    // Wait time is measured and excluded from the next onStepEnd's
    // "llm_call" duration (by fast-forwarding lastRoundEndedAt past it),
    // recorded as its own "rate_limit_wait" entry instead — otherwise a
    // long queue wait would masquerade as slow model latency on the chart.
    prepareStep: async ({ messages, stepNumber }) => {
      const waitStartedAt = Date.now();
      if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap, (waitMs) =>
        callbacks.onStage("rate_limited", `waiting ${Math.ceil(waitMs / 1000)}s for OpenRouter's rate limit`)
      );
      const actuallyWaitedMs = Date.now() - waitStartedAt;
      if (actuallyWaitedMs > 50) {
        timing.record("rate_limit_wait", actuallyWaitedMs);
        lastRoundEndedAt += actuallyWaitedMs;
      }
      // Budget used up: this round must be the answer. Without this the
      // model can keep asking for tools (each "skipped") until the round
      // backstop ends the turn with no answer at all. The tools stay
      // declared (some providers reject tool history without them); the
      // model is just not allowed to call one.
      // Too big for the window (a small local model, or many large tool
      // results): drop the oldest results first. If it still doesn't fit,
      // this round must answer from what's already there.
      // Some local models answer immediately when passages are visible.
      // Hold the passages until the forced web round has returned, then
      // restore them before the tool exchange that came from that round.
      const restorePrefetch = stepNumber === 1 && firstRoundRestricted;
      const inputMessages = restorePrefetch
        ? [...conversation, ...prefetched, ...messages.slice(lookupMessageCount)]
        : messages;
      if (stepNumber === 0 && forceFirstWebTool && firstWebTool && toolCallsUsed < maxSteps) {
        const lookupMessages: ModelMessage[] = [{ role: "user", content: routingQuery }];
        // The small lookup prompt won't be held back by older turns or
        // by the full set of tools that is needed later for synthesis.
        if (previousQuestion && searchText !== query && options.attachmentQuestion === undefined) {
          lookupMessages.unshift({ role: "user", content: previousQuestion });
        }
        lookupMessageCount = lookupMessages.length;
        firstRoundRestricted = true;
        const lookupInstruction = firstWebTool === "fetch_web_page"
          ? "Call fetch_web_page with the URL in the user's latest question."
          : "Call web_search now using a short public query. Leave out private names, file names, and quoted document text.";
        return {
          ...(settings.localLlm && { model: wrapLanguageModel({
            model: lookupModel,
            middleware: {
              specificationVersion: "v4",
              transformParams: async ({ params }) => ({
                ...params, maxOutputTokens: Math.min(params.maxOutputTokens ?? 320, 320),
              }),
            },
          }) }),
          activeTools: [firstWebTool],
          toolChoice: "required" as const,
          instructions: `${lookupInstruction} Wait for the tool result before answering the user.`,
          messages: lookupMessages,
        };
      }
      const trimmed = trimToolResults(inputMessages, fixedTokens, requestLimitTokens);
      const stillTooBig = trimmed !== null && trimToolResults(trimmed, fixedTokens, requestLimitTokens) !== null;
      if (toolCallsUsed >= maxSteps || stillTooBig) {
        if (stepNumber === 0) forceFirstWebTool = false;
        return {
          toolChoice: "none" as const,
          instructions: `${systemPrompt}\n\n${BUDGET_EXHAUSTED_NOTE}`,
          ...((trimmed || restorePrefetch) && { messages: trimmed ?? inputMessages }),
        };
      }
      if (stepNumber === 0 && activeRoute === "none") {
        return {
          activeTools: Object.keys(toolMap).filter(name => !isSourceTool(name)),
          instructions: `${systemPrompt}\n\nStart this direct task without a Shelf or web lookup. Use an available tool if the task needs it.`,
          ...(trimmed && { messages: trimmed }),
        };
      }
      if (stepNumber === 1 && activeRoute === "none") return { instructions: systemPrompt, ...(trimmed && { messages: trimmed }) };
      if (restorePrefetch) return { instructions: systemPrompt, messages: trimmed ?? inputMessages };
      return trimmed ? { messages: trimmed } : undefined;
    },
    // Errors arrive as "error" parts in fullStream below, which rethrows
    // them; the SDK's default handler would only log them a second time.
    onError: () => {},
    onStepEnd: (step: any) => {
      const now = Date.now();
      timing.record("llm_call", now - lastRoundEndedAt);
      lastRoundEndedAt = now;
      if (completedRounds === 0 && step.toolCalls) {
        firstTools.push(...step.toolCalls.map((call: { toolName: string }) => call.toolName));
      }
      completedRounds++;

      // Text from a round that went on to call tools is the model thinking
      // out loud, not the answer — keep it in the Thinking panel.
      const calledTools = step?.toolCalls && step.toolCalls.length > 0;
      if (calledTools && step?.text && step.text.trim()) {
        const messageStep: AgentStep = { type: "message", content: step.text };
        steps.push(messageStep);
        callbacks.onStep(messageStep);
      }
    },
  });

  // Text is streamed to the client as it's generated. Any round can emit
  // text, and whether it was the final answer is only known once that
  // round ends: if it ends by calling tools, what was streamed was
  // preamble, so the client is told to discard it.
  //
  // Stopping (the client aborting the request) ends the stream early. The
  // answer streamed so far in the current round is kept as the partial
  // answer, and tool calls already completed stay in `steps`, the same as
  // a stopped RAG answer keeps the tokens it already streamed.
  let result = startStream();
  let streamedThisRound = false;
  let streamedOutput = false;
  // Whether the model produced any reasoning this turn: Deep thinking with
  // a model that doesn't reason on its own gets a review pass instead.
  let sawReasoning = false;
  let roundText = "";
  for (;;) try {
    for await (const part of result.fullStream) {
      if (part.type !== "reasoning-delta" && reasoningBuffer && part.type !== "reasoning-start") flushReasoning();
      if (part.type === "start-step") {
        streamedThisRound = false;
        roundText = "";
      } else if (part.type === "text-delta") {
        if (firstRoundRestricted && completedRounds === 0) continue;
        streamedOutput = true;
        if (!streamedThisRound) callbacks.onStage("generating");
        streamedThisRound = true;
        roundText += part.text;
        callbacks.onToken(part.text);
      } else if (part.type === "reasoning-delta") {
        if (firstRoundRestricted && completedRounds === 0) continue;
        streamedOutput = true;
        // Shown live under "Thinking", kept as a step, never part of the answer.
        if (!reasoningBuffer) callbacks.onStage("reasoning");
        reasoningBuffer += part.text;
        if (part.text.trim()) sawReasoning = true;
        callbacks.onReasoning?.(part.text);
      } else if (part.type === "finish-step") {
        if (part.finishReason === "tool-calls" && streamedThisRound) {
          callbacks.onTokenReset();
          roundText = "";
        }
      } else if (part.type === "error") {
        throw part.error instanceof Error ? part.error : new Error(String(part.error));
      }
    }
    break;
  } catch (err) {
    // Only *our* abort is handled gracefully; a real failure still
    // surfaces to the route's normal error handling.
    if (options.abortSignal?.aborted) break;
    if (
      forceFirstWebTool && !streamedOutput && completedRounds === 0 &&
      toolCallsUsed === (prefetched.length ? 1 : 0) &&
      (ToolChoiceViolationError.isInstance(err) ||
        /tool[_ -]?choice|tool[_ -]?calling|function[_ -]?calling|tools? (?:are |is )?(?:unsupported|not supported)|(?:does not support|unsupported) tools?/i.test(String(err)))
    ) {
      forceFirstWebTool = false;
      firstRoundRestricted = false;
      if (firstWebTool && ToolChoiceViolationError.isInstance(err)) {
        rejectedRounds++;
        timing.record("llm_call", Date.now() - lastRoundEndedAt);
        logApiCall(settings.localLlm ? "local" : "openrouter", "agent_step");
        const input = fallbackLookupInput(firstWebTool, routingQuery, searchText);
        const execute = prefetchExecutors.get(firstWebTool);
        if (input && execute) {
          addLookup(firstWebTool, input, await execute(input, "fallback"));
          if (options.probeFirstStep) {
            return {
              finalContent: "", steps, sources: sourceRegistry.getAll(), webSources: sourceRegistry.getWebSources(),
              rerankMethod, llmCallCount: 1, promptTokens: null, thinking: null, route: routeRecord(false),
            };
          }
        }
      }
      lastRoundEndedAt = Date.now();
      result = startStream();
      continue;
    }
    throw err;
  }

  flushReasoning();

  if (options.abortSignal?.aborted) {
    // result.steps/result.text never settle normally after an abort, so
    // the round counter from onStepEnd stands in for the call count.
    for (let i = 0; i < completedRounds; i++) logApiCall(settings.localLlm ? "local" : "openrouter", "agent_step");
    return {
      finalContent: roundText,
      steps,
      sources: sourceRegistry.getAll(),
      webSources: sourceRegistry.getWebSources(),
      rerankMethod,
      llmCallCount: completedRounds + rejectedRounds,
      promptTokens: null,
      thinking: deepThinking ? (sawReasoning ? "native" : null) : null,
      route: routeRecord(false),
      ...(options.replayEvaluation && { replay: { firstSource: sourceRoute(firstTools), finished: false } }),
    };
  }

  const resultSteps = await result.steps;
  const text = await result.text;

  // One logApiCall per LLM round-trip actually made, purposed by whether
  // that round produced tool calls (still deciding) or not (the final
  // answer) — keeps the Ledger's "Answers generated" stat accurate.
  for (const step of resultSteps) {
    const isFinalStep = !step.toolCalls || step.toolCalls.length === 0;
    logApiCall(settings.localLlm ? "local" : "openrouter", isFinalStep ? "chat_completion" : "agent_step", {
      tokensUsed: step.usage?.totalTokens,
    });
  }

  const lastStep = resultSteps[resultSteps.length - 1];
  const finishedWithAnswer = !!text.trim() && !(lastStep?.toolCalls?.length > 0);
  let finalContent = finishedWithAnswer ? text : "I wasn't able to finish within the step limit.";
  if (!finishedWithAnswer) {
    callbacks.onTokenReset();
    callbacks.onToken(finalContent);
  }

  // Deep thinking with a model that doesn't reason on its own: instead of
  // pretending, review the draft against the evidence gathered and revise
  // it (one extra call). A reasoning model already did this in its head.
  let thinking: AgentLoopResult["thinking"] = deepThinking ? (sawReasoning ? "native" : null) : null;
  let reviewCalls = 0;
  if (deepThinking && !sawReasoning && finishedWithAnswer && !options.abortSignal?.aborted) {
    callbacks.onStage("reviewing", "checking the draft against the sources");
    try {
      if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
      const evidenceChars = Math.max(
        2_000,
        Math.floor((requestLimitTokens - estimateTokens(finalContent) * 2 - 900) * 3.5)
      );
      const review = await generateText({
        model: getAgentModel(settings),
        system: REVIEW_PROMPT,
        prompt: reviewRequest(query, finalContent, gatherEvidence(sourceRegistry.getAll(), steps, evidenceChars)),
        temperature: 0.2,
        abortSignal: options.abortSignal,
      });
      reviewCalls = 1;
      logApiCall(settings.localLlm ? "local" : "openrouter", "review", { tokensUsed: review.usage?.totalTokens });
      const parsed = parseReview(review.text);
      thinking = "review";
      const reviewStep: AgentStep = {
        type: "reasoning",
        content: `Reviewed the draft against the sources (this model doesn't reason on its own).\n\n${parsed.review || "No problems found."}`,
      };
      steps.push(reviewStep);
      callbacks.onStep(reviewStep);
      if (parsed.answer) {
        finalContent = parsed.answer;
        callbacks.onTokenReset();
        callbacks.onToken(finalContent);
      }
    } catch (err) {
      if (options.abortSignal?.aborted) throw err;
      console.error("Draft review failed; keeping the draft:", err);
    }
  }

  // The turn's "total" timing row is recorded by the caller, which times
  // the whole request — recording it here too would count agent turns twice.
  // The largest request of the turn: each round re-sends everything so
  // far plus the tool results, so it's usually the last one.
  const promptTokens = Math.max(0, ...resultSteps.map((step) => step.usage?.inputTokens ?? 0)) || null;

  return {
    finalContent,
    steps,
    sources: sourceRegistry.getAll(),
    webSources: sourceRegistry.getWebSources(),
    rerankMethod,
    llmCallCount: resultSteps.length + rejectedRounds + reviewCalls,
    promptTokens,
    thinking,
    route: routeRecord(finishedWithAnswer),
    ...(options.replayEvaluation && { replay: { firstSource: sourceRoute(firstTools), finished: finishedWithAnswer } }),
  };
}

const REVIEW_PROMPT = `You review a draft answer before the user sees it, the way a careful expert checks their own work.

Check the draft against the question and the evidence:
- Does it answer what was actually asked, completely?
- Is every factual claim supported by the evidence? Pay special attention to numbers, dates and names.
- Does each [n] citation point to a passage that really says what the sentence claims?
- Are there errors in reasoning or calculation, or contradictions?

Reply in exactly this format:
<review>
A short list of the problems you found, or "No problems found."
</review>
<answer>
The corrected answer in full, in the draft's language and format, keeping its [n] citations and markdown links. If the draft needs no changes, write only: NO_CHANGES
</answer>`;

function reviewRequest(question: string, draft: string, evidence: string): string {
  return `Question:\n${question}\n\nEvidence gathered while answering:\n${evidence || "(none: the draft was written without using any tools)"}\n\nDraft answer:\n${draft}`;
}

/**
 * The evidence the draft was written from: the numbered document passages
 * (so citations can be checked) and other tool results, within maxChars.
 */
export function gatherEvidence(sources: Source[], steps: AgentStep[], maxChars: number): string {
  const parts: string[] = sources.map((s, i) => `[${i + 1}] (from "${s.documentName}")\n${s.content}`);
  for (const step of steps) {
    if (step.type !== "tool_result" || !step.success || step.name === "search_documents") continue;
    parts.push(`Result of ${step.name}:\n${step.result}`);
  }
  let out = "";
  for (const part of parts) {
    if (out.length + part.length + 2 > maxChars) {
      const room = maxChars - out.length - 2;
      if (room > 200) out += `${part.slice(0, room)}…\n\n`;
      break;
    }
    out += `${part}\n\n`;
  }
  return out.trim();
}

/** Splits the review reply. `answer` is null when the draft stands as is. */
export function parseReview(text: string): { review: string; answer: string | null } {
  const review = text.match(/<review>([\s\S]*?)<\/review>/i)?.[1]?.trim() ?? "";
  const rawAnswer = text.match(/<answer>([\s\S]*?)(?:<\/answer>|$)/i)?.[1]?.trim() ?? "";
  const answer = !rawAnswer || /^NO_CHANGES\.?$/i.test(rawAnswer) ? null : rawAnswer;
  return { review, answer };
}
