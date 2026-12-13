import { ALL_STOPWORDS, tokenizeWords } from "@/lib/rag/language";

export type Route = "docs" | "web" | "both" | "none" | "unsure";
export type SourceRoute = Exclude<Route, "unsure">;
export const ROUTER_POLICY_VERSION = 4;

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
  recentQuestions?: readonly { query: string; scoped?: boolean }[];
  embeddingModel?: string;
  passageContext?: "off" | "title" | "summary";
};

export type RouteDecision = {
  route: Route;
  reason: string;
  signals: { task: boolean; docRef: boolean; online: boolean; similar: boolean };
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
const OWN_DOCUMENT = words(String.raw`(?:my|these|this|our|mio|mia|miei|mie|questo|questi)(?![\p{L}\p{N}_])[^.?!,]{0,45}(?<![\p{L}\p{N}_])(?:${DOCUMENT})|(?:papers?|documents?|books?) i have`);
const DEFINITE_DOCUMENT = words(String.raw`the(?![\p{L}\p{N}_])[^.?!,]{0,45}(?<![\p{L}\p{N}_])(?:${DOCUMENT})`);
const APP = words("your (?:agent|deep|rag|search|research)|(?:this|questa) app|reading room");
const EXPLICIT_WEB = words("online|on the web|the web|internet|google|github|web ?site|tutorial site|official documentation|documentation page|in rete|sul web");
const CURRENT = words(String.raw`latest|newest|newer|current (?:version|lts|price)|currently|right now|at the moment|today|tomorrow|tonight|this (?:week|weekend|month|year)|recent|recently|news|the last (?:race|oscars|election|match)|next (?:race|match|eclipse|solar|election)|last (?:formula|oscars)|prices?|costs?|hiring|weather|forecast|still (?:sold|available|accurate|valid)|outdated|out of date|since then|published since|restaurants?|opening hours|20(?:2[6-9]|[3-9]\d)|ultim[ieao] (?:notizie|novità|versione)|notizie|oggi|domani|adesso|attualmente|pi[uù] recent[ei]|recenti|quanto costa|prezz[oi]|aggiornament[oi]|meteo`);
const FOLLOWUP_START = /^\s*(?:and|what about|how about|e|e per|invece|che dire di)(?![\p{L}\p{N}_])/iu;
const BACK_REFERENCE = words("it|that|those|them|one|ones|quello|quella|quelli|quelle|loro");
const SHORT_CONTINUATION = /^(?:retry|continue|again|more|why|how so|look for more|try again|another example|riprova|continua|ancora|perché|cerca altro|un altro esempio)[\s.!?]*$/iu;
const DIRECT_REQUEST = /^\s*(?:(?:can|could|would) you (?:write|run|rewrite|draft|translate)\b|(?:give me|write|draft|generate|create) (?:a|an) prompt\b|(?:do you like|what do you think of) (?:it|this|that)[\s?.!]*$)/iu;
const TOOL_NOTICE = /^\s*(?:you (?:have|can use)|there is)\b[^?\n]*\b(?:api|tool)\b[^?\n]*$/iu;
const DIRECT_EXPLANATION = /^\s*(?:how (?:to|do i|can i)\b[\s\S]*\bstep by step\b|(?:can you |could you |please )?(?:provide|give|show)(?: me)? (?:some )?examples of\b)/iu;
const DIRECT_INSTRUCTION = /^\s*how (?:to|do i|can i|should i)\s+(?:teach|learn|train|build|create|improve)\b/iu;
const TOOL_CAPABILITY = /\bmcp\b/iu;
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
  const followup = FOLLOWUP_START.test(query) || BACK_REFERENCE.test(query) || SHORT_CONTINUATION.test(query) ||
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
  const docRef = refersToDocuments(text);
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
  return { route, reason, signals: { task, docRef, online, similar }, topSimilarity };
}
