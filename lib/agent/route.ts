import { ALL_STOPWORDS, tokenizeWords } from "@/lib/rag/language";

export type Route = "docs" | "web" | "both" | "none" | "unsure";
export type SourceRoute = Exclude<Route, "unsure">;
// 7: a request that matches loaded extension tools (MCP, custom) starts
// with them instead of a web search it only seemed to need.
// 8: with a tool catalog, a web search the request only seemed to need is
// no longer forced: the agent chooses its first step.
// 9: only when a catalog tool nearly matches, or the request couldn't be
// matched (a translation failed); otherwise the web search stays forced.
// 10: matching tools also come before the Shelf when only a close passage
// match pointed there (not a mention of documents, a selection, or a
// document discussion going on).
export const ROUTER_POLICY_VERSION = 11;

export function sourceRoute(tools: readonly string[]): SourceRoute {
  const docs = tools.some(name => name === "search_documents" || name === "list_documents" || name === "find_images");
  const web = tools.some(name => name === "web_search" || name === "fetch_web_page");
  if (docs && web) return "both";
  if (docs) return "docs";
  return web ? "web" : "none";
}

export function isSourceTool(name: string): boolean {
  return sourceRoute([name]) !== "none";
}

export type RouteInput = {
  query: string;
  previousQuestion: string | null;
  topSimilarity: number | null;
  hasDocuments: boolean;
  scoped: boolean;
  webAvailable: boolean;
  hasAttachment?: boolean;
  previousDocumentEvidence?: boolean;
  recentQuestions?: readonly { query: string; scoped?: boolean }[];
  embeddingModel?: string;
  passageContext?: "off" | "title" | "summary";
};

export type RouteDecision = {
  route: Route;
  reason: string;
  signals: { task: boolean; docRef: boolean; online: boolean; similar: boolean; explicitWeb?: boolean; scoped?: boolean; continuation?: boolean };
  topSimilarity: number | null;
};

const DEFAULT_MODEL = "Xenova/multilingual-e5-small";
export const SIMILARITY_THRESHOLD: Readonly<Record<string, number>> = {
  [DEFAULT_MODEL]: 0.879,
};

function words(pattern: string) {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, "iu");
}

const TASK = /^\s*(?:(?:hi|hello|hey|good (?:morning|evening|afternoon)|thanks|thank you|ciao|grazie|write|rewrite|draft|translate|fix|correct|convert|sort|suggest|give me .*names|remember|make it|generate|summari[sz]e this text|how do you say|raccontami|scrivi|traduci|correggi)(?![\p{L}\p{N}_])|(?:what is|what's)\s+[\d(])/iu;
const DOCUMENT = String.raw`documents?|docs|papers?|files?|cv|resume|articles?|survey|shelf|library|books?|pdfs?|guide|notes|documenti|scaffale|articol[oi]|libr[oi]|curriculum`;
const OWN_DOCUMENT = words(String.raw`(?:my|these|this|our|mio|mia|miei|mie|questo|questi)(?![\p{L}\p{N}_])[^.?!,]{0,45}(?<![\p{L}\p{N}_])(?:${DOCUMENT}|(?:field|operations|reference|training|user) manuals?|handbooks?)|(?:papers?|documents?|books?) i have`);
const DEFINITE_DOCUMENT = words(String.raw`the(?![\p{L}\p{N}_])[^.?!,]{0,45}(?<![\p{L}\p{N}_])(?:${DOCUMENT})`);
const APP = words("your (?:agent|deep|rag|search|research)|(?:this|questa) app|reading room");
const EXPLICIT_WEB = words("online|on the web|the web|internet|google|github|web ?site|tutorial site|official documentation|documentation page|in rete|sul web");
const CURRENT = words(String.raw`latest|newest|newer|current(?: [\p{L}\p{N}_.+-]+){0,4} (?:version|lts|price)|currently|right now|at the moment|today|tomorrow|tonight|this (?:week|weekend|month|year)|recent|recently|news|the last (?:race|oscars|election|match)|next (?:race|match|eclipse|solar|election)|last (?:formula|oscars)|prices?|costs?|hiring|weather|forecast|still (?:sold|available|accurate|valid|supports?|supported)|outdated|out of date|since then|published since|restaurants?|opening hours|20(?:2[6-9]|[3-9]\d)|ultim[ieao] (?:notizie|novità|versione)|notizie|oggi|domani|adesso|attualmente|pi[uù] recent[ei]|recenti|quanto costa|prezz[oi]|aggiornament[oi]|meteo`);
const FOLLOWUP_START = /^\s*(?:and|what about|how about|e|e per|invece|che dire di)(?![\p{L}\p{N}_])/iu;
const BACK_REFERENCE = words("it|that|those|them|one|ones|quello|quella|quelli|quelle|loro");
const POSSESSIVE_FOLLOWUP = /^\s*(?:what|which|how|where|why|when|who)\s+(?:was|were|is|are)\s+(?:its|their)\b/iu;
const SHORT_CONTINUATION = /^(?:retry|continue|again|more|why|how so|look for more|try again|another example|riprova|continua|ancora|perché|cerca altro|un altro esempio)[\s.!?]*$/iu;
const DIRECT_REQUEST = /^\s*(?:(?:can|could|would) you (?:write|run|rewrite|draft|translate)\b|(?:give me|write|draft|generate|create) (?:a|an) prompt\b|(?:do you like|what do you think of) (?:it|this|that)[\s?.!]*$)/iu;
const TOOL_NOTICE = /^\s*(?:you (?:have|can use)|there is)\b[^?\n]*\b(?:api|tool)\b[^?\n]*$/iu;
const DIRECT_EXPLANATION = /^\s*(?:how (?:to|do i|can i)\b[\s\S]*\bstep by step\b|(?:can you |could you |please )?(?:provide|give|show)(?: me)? (?:some )?examples of\b)/iu;
const DIRECT_INSTRUCTION = /^\s*how (?:to|do i|can i|should i)\s+(?:teach|learn|train|build|create|improve)\b/iu;
const TOOL_CAPABILITY = /\bmcp\b/iu;
// A request that names a built-in tool to use: "Use the calculator on `2 +* 3`"
// went to the Shelf on a close-looking chemistry passage, and Qwen3 8B, taking
// that lookup for its own mistake, answered without the calculator (agent
// suite, December 18, 2026).
const NAMED_BUILTIN = /\b(?:use|using|with|run|call|try)\s+(?:the\s+|your\s+|a\s+)?(?:calculator|python(?:\s+sandbox)?|sandbox|run_python)\b|\b(?:usa|con)\s+(?:la\s+)?calcolatrice\b/iu;
const CAPABILITY_QUESTION = words("capable|supports?|available|access|tools?|use");
const SOURCE_FOLLOWUP = words("mentioned|listed|reported|citati|riportati");

function sharesTopic(query: string, previousQuestion: string, minimum = 2): boolean {
  const keywords = (text: string) => new Set(tokenizeWords(text.toLowerCase())
    .filter(word => word.length > 3 && !ALL_STOPWORDS.has(word))
    .map(word => word.replace(/s$/u, "")));
  const previous = keywords(previousQuestion);
  return [...keywords(query)].filter(word => previous.has(word)).length >= minimum;
}

export function routingText(query: string, previousQuestion: string | null, previousScoped = false): string {
  if (!previousQuestion || TASK.test(query) || DIRECT_REQUEST.test(query) || TOOL_NOTICE.test(query)) return query;
  const followup = FOLLOWUP_START.test(query) || BACK_REFERENCE.test(query) || POSSESSIVE_FOLLOWUP.test(query) || SHORT_CONTINUATION.test(query) ||
    (previousScoped || SOURCE_FOLLOWUP.test(query)) && sharesTopic(query, previousQuestion);
  return followup ? `${previousQuestion}\n${query}` : query;
}

export function routingUrl(query: string): string | null {
  return query.match(/https?:\/\/[^\s<>"`]+/iu)?.[0] ?? null;
}

/** When a provider ignores its required lookup, only send a standalone, short query. */
export function fallbackLookupInput(name: string, query: string, searchText: string): Record<string, string> | null {
  if (name === "fetch_web_page") {
    const url = routingUrl(query);
    return url ? { url } : null;
  }
  const text = query.trim();
  if (query !== searchText || !text || text.length > 240 ||
      /[\n\r:@"“”`\x2f\x5c]|(?:^|\s)'[^']+'|\d{7,}|\b(?:confidential|private|internal|riservat[oa]|privat[oa])\b/iu.test(text)) return null;
  return { query: text };
}

function refersToDocuments(text: string): boolean {
  return APP.test(text) || OWN_DOCUMENT.test(text) ||
    (text.match(new RegExp(DEFINITE_DOCUMENT.source, "giu")) ?? []).some((phrase) => !CURRENT.test(phrase));
}

export function chooseRoute(input: RouteInput, thresholdOverride?: number): RouteDecision {
  const { query } = input;
  const previous = input.hasAttachment ? null : input.previousQuestion;
  const previousScoped = !!input.recentQuestions?.[0]?.scoped;
  const text = routingText(query, previous, previousScoped);
  const task = TASK.test(query) || DIRECT_REQUEST.test(query) || TOOL_NOTICE.test(query);
  const explicitNow = EXPLICIT_WEB.test(query) || routingUrl(query) !== null;
  const docRef = refersToDocuments(explicitNow ? query : text);
  // Acknowledge the previous topic without carrying forward a web lookup
  // into a new request unless the user explicitly continues the lookup.
  const webText = FOLLOWUP_START.test(query) || SHORT_CONTINUATION.test(query) || SOURCE_FOLLOWUP.test(query) ? text : query;
  const explicit = EXPLICIT_WEB.test(webText) || routingUrl(webText) !== null;
  const current = !TOOL_NOTICE.test(query) && CURRENT.test(webText);
  const online = explicit || current;
  const model = input.embeddingModel ?? DEFAULT_MODEL;
  const calibrated = !input.passageContext || input.passageContext === "off";
  const threshold = thresholdOverride ??
    (calibrated && Object.hasOwn(SIMILARITY_THRESHOLD, model) ? SIMILARITY_THRESHOLD[model] : undefined);
  const { topSimilarity } = input;
  const similar = !input.hasAttachment && threshold !== undefined && topSimilarity !== null && topSimilarity >= threshold;
  const strong = !input.hasAttachment && threshold !== undefined && topSimilarity !== null && topSimilarity >= threshold + 0.03;
  const documentContinuation = !task && !input.hasAttachment && !online && (
    (input.previousDocumentEvidence && text !== query) ||
    (previousScoped && previous !== null && sharesTopic(query, previous)) ||
    (threshold !== undefined && topSimilarity !== null && topSimilarity >= threshold - 0.02 &&
      input.recentQuestions?.some(entry => (entry.scoped || refersToDocuments(entry.query)) && (
        sharesTopic(query, entry.query, 1) ||
        (previous !== null && (sharesTopic(query, previous, 1) || text !== query))
      )))
  );
  const independentTask = !input.scoped && !docRef && (
    (TOOL_CAPABILITY.test(query) && CAPABILITY_QUESTION.test(query)) ||
    (DIRECT_INSTRUCTION.test(query) && !documentContinuation && text === query)
  );

  const colon = input.query.search(/:\s+\S/u);
  const instruction = input.query.slice(0, colon);
  const ownTextTask = task && colon !== -1 &&
    !EXPLICIT_WEB.test(instruction) && !CURRENT.test(instruction);
  let route: Route = "unsure";
  if (task && (ownTextTask || (!docRef && !online))) route = "none";
  // "…on the totals in my invoice" still needs the Shelf.
  else if (NAMED_BUILTIN.test(query) && !docRef && !online && !/\b(?:my|mine|mio|mia|miei|mie)\b/iu.test(query)) route = "none";
  else if (docRef && online) route = "both";
  else if (explicit) route = "web";
  else if (current) route = strong ? "both" : "web";
  else if (independentTask) route = "none";
  else if (docRef || similar || documentContinuation) route = "docs";
  else if (!input.scoped && DIRECT_EXPLANATION.test(query)) route = "none";

  if (input.scoped && !task) route = route === "web" ? "both" : route === "unsure" ? "docs" : route;
  if (!input.hasDocuments) route = route === "both" ? "web" : route === "docs" ? "unsure" : route;
  if (!input.webAvailable) route = route === "both" ? "docs" : route === "web" ? "unsure" : route;

  const reason = {
    docs: input.scoped ? "Starting with the selected documents."
      : docRef ? "Starting with the Shelf because the question refers to documents."
        : documentContinuation ? "Starting with the Shelf to continue the document discussion."
        : "Starting with the Shelf because it has a close passage match.",
    web: explicit ? "Starting with the requested web lookup." : "Starting with the web to check current information.",
    both: "Checking the Shelf for local evidence and the web for online or current information.",
    none: "Starting with a direct response or a non-lookup tool.",
    unsure: "Leaving the first step to the agent because available sources are unclear.",
  }[route];
  return { route, reason, signals: { task, docRef, online, similar, explicitWeb: explicit, scoped: input.scoped, continuation: documentContinuation }, topSimilarity };
}

/**
 * Adjusts a route for extension tools (lib/agent/tool-catalog.ts).
 * "Flight prices from Rome in May" reads as current information, so on its
 * own it would start with a web search, and a Shelf passage about flights
 * would send it to the Shelf. With a flight search tool loaded because it
 * matches, that tool is the better first step. When a catalog
 * tool may fit without matching well enough to load (`catalogMayFit`: a
 * near match, or a request in another language that couldn't be
 * translated), the agent chooses. With no such tool ("weather in Catania
 * this weekend" against flight and part tools) the web search stays: a
 * small model left to choose there answers that it can't look things up.
 * An explicit web request ("search online…"), a URL, or a question about
 * the user's documents keeps its route.
 */
export function applyToolIntent(decision: RouteDecision, preloaded: readonly string[], catalogMayFit = preloaded.length > 0): RouteDecision {
  const impliedWeb = decision.route === "web" && !decision.signals.explicitWeb;
  // The Shelf only because a passage looked close: "Cerca voli da Torino a
  // Catania" went to a guide page describing flight tests, and the agent
  // answered from it instead of searching flights.
  const s = decision.signals;
  const impliedShelf = (decision.route === "docs" || decision.route === "both") &&
    !s.docRef && !s.scoped && !s.continuation && !s.explicitWeb;
  if (preloaded.length > 0 && (impliedWeb || impliedShelf || decision.route === "unsure")) {
    const names = preloaded.map((name) => name.split("__").at(-1)).join(", ");
    return { ...decision, route: "none", reason: `Starting with the matching tools (${names}) instead of a lookup.` };
  }
  if (catalogMayFit && impliedWeb) {
    return { ...decision, route: "unsure", reason: "Leaving the first step to the agent: a tool from the catalog may fit better than a web search." };
  }
  return decision;
}
