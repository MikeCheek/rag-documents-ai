export type ChatRole = "user" | "assistant";

// "rag": retrieve-then-answer, no autonomy beyond the fixed pipeline.
// "agent": the model can call tools (possibly several times, in a loop)
// before producing a final answer. Tracked per-message, not per-chat, so a
// single conversation can freely mix both.
export type ChatMode = "rag" | "agent";

export type Source = {
  chunkId: number;
  documentId: string;
  documentName: string;
  content: string;
  similarity: number;
  relevanceScore: number;
  /** Source PDF page range; absent/null for unpaged formats and older chunks. */
  pageStart?: number | null;
  pageEnd?: number | null;
  /** Position within its document (absent on answers saved before it existed). */
  chunkIndex?: number;
};

export type WebSource = {
  kind: "web";
  title: string;
  url: string;
  siteName?: string | null;
  author?: string | null;
  retrievedAt: string;
  publishedAt?: string | null;
  snippet?: string;
  content?: string;
  relevanceScore?: number;
  /** The agent read the whole page (fetch_web_page), not just a search snippet. */
  read?: boolean;
  /**
   * The PDF behind this result (the URL itself, or one its page offers),
   * added to the Shelf instead of the page. null = checked, none found;
   * absent = not checked yet.
   */
  pdfUrl?: string | null;
};

export type RerankResultMethod = "cohere" | "bm25" | "vector";

/**
 * RAG mode's verdict on whether the retrieved passages answer the
 * question (lib/rag/sufficiency.ts). "yes" isn't shown; the others are.
 */
export type RetrievalCheck = {
  verdict: "yes" | "partly" | "no";
  /** How it was decided: from rerank/keyword scores alone, or by asking the model. */
  method: "scores" | "model";
  /** What the passages don't cover, when the model said "partly" or "no". */
  missing?: string | null;
  /** A second, reworded search was run because the first came up short. */
  retried?: boolean;
};

export type { CitationCheck, CitationIssue } from "@/lib/rag/citation-check";
import type { CitationCheck } from "@/lib/rag/citation-check";

export type AgentStep =
  /**
   * A note. With byModel, text the model wrote before calling tools: shown
   * as part of the answer, between the rounds of activity. Without it, a
   * note from the app (Shelf check, loaded tools, a failure diagnosis).
   */
  | { type: "message"; content: string; byModel?: boolean }
  /** The model's own reasoning for one round (Deep thinking / Deep research). */
  | { type: "reasoning"; content: string }
  | { type: "tool_call"; id: string; name: string; arguments: Record<string, unknown> }
  /**
   * A call to a tool that changes something, held until the user approves
   * it with the buttons under the answer. Approving makes exactly this call.
   */
  | {
      type: "approval";
      id: string;
      name: string;
      arguments: Record<string, unknown>;
      status: "pending" | "approved" | "declined";
    }
  | {
      type: "tool_result";
      id: string;
      name: string;
      result: string;
      success: boolean;
      durationMs: number;
      /** run_python's figures: PNG, base64. */
      figures?: string[];
    };

export type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  mode?: ChatMode;
  agentOptions?: AgentOptions;
  sources?: Source[];
  webSources?: WebSource[];
  retrievalCheck?: RetrievalCheck | null;
  /** Suggested next questions: undefined = not asked for, null/[] = none. */
  followUps?: string[] | null;
  /** True while the follow-ups are being written. */
  followUpsLoading?: boolean;
  /** An image attached to this question: its name, and on the client a preview. */
  attachment?: MessageAttachment | null;
  /** Other files attached to this question (their names; the text stays on the server). */
  files?: SentFile[] | null;
  rerankMethod?: RerankResultMethod | string;
  agentSteps?: AgentStep[];
  /** Electricity measured for this answer's turn and its CO₂ (lib/energy). */
  energy?: { wh: number; co2g: number } | null;
  /** Reasoning streaming in for the current round; cleared when the round ends. */
  liveReasoning?: string;
  apiCallCount?: number;
  durationMs?: number;
  createdAt?: string;
  editGroupId?: string | null;
  citationCheck?: CitationCheck | null;
  documentScope?: DocumentScopeEntry[] | null;
  stage?: string;
  stageDetail?: string;
  isStreaming?: boolean;
  error?: string;
};

export type DocumentStatus = "queued" | "processing" | "ready" | "failed";

export type DocumentRecord = {
  id: string;
  name: string;
  fileType: string;
  status: DocumentStatus;
  error?: string | null;
  chunkCount: number;
  charCount: number;
  /** Postgres text-search config of the detected language, e.g. "italian". */
  language?: string;
  /** While queued/processing: queued | ocr | embedding | reembedding. */
  stage?: string | null;
  progressDone?: number;
  progressTotal?: number;
  /** Set when the document was added from a web page. */
  sourceUrl?: string | null;
  /** 2–3 sentence catalogue entry, written after indexing; null until then. */
  summary?: string | null;
  /** Key topics, comma-separated. */
  summaryTopics?: string | null;
  createdAt: string;
  /** One of the app's own guides (lib/docs/guide.ts): can't be deleted or renamed. */
  isGuide?: boolean;
};

export type ProviderUsage = {
  callsToday: number;
  callsMonth: number;
  callsAllTime: number;
  callsLastMinute: number;
  tokensMonth: number;
  tokensAllTime: number;
  byPurpose: Record<string, number>;
};

export type ChunkUsageRow = {
  chunkId: number;
  documentId: string;
  documentName: string;
  chunkIndex: number;
  content: string;
  usageCount: number;
};

export type AppLimits = {
  cohereMonthlyCap: number;
  coherePerMinuteCap: number;
  openrouterPerMinuteCap: number;
  openrouterDailyCap: number;
  agentMaxSteps: number;
};

// "off": send the question to the retriever as typed.
// "local": free, local NLP (stopword removal + lemmatization via wink-nlp).
// "llm": rewrite the query with an OpenRouter call for the best retrieval
//   quality (can resolve pronouns/context across the conversation).
export type QueryOptimizationMode = "off" | "local" | "llm";

// "cohere": Cohere's neural Rerank API (falls back to "bm25" automatically
//   if unconfigured or the call fails).
// "bm25": free, local, lexical-overlap ranking.
// "off": skip reranking, keep plain vector-similarity order.
export type RerankMode = "cohere" | "local" | "bm25" | "off";

export type AppSettings = AppLimits & {
  queryOptimization: QueryOptimizationMode;
  rerankMethod: RerankMode;
  openrouterModel: string;
  localLlm: { baseUrl: string; model: string } | null;
  /** The last local model set up, kept while OpenRouter is in use (the chat's model switch). */
  localLlmSaved?: { baseUrl: string; model: string } | null;
  searxngBaseUrl: string | null;
  whisperModel: string;
  /** Suggest follow-up questions under answers: one short extra call each. */
  followUps: boolean;
  /** OpenRouter model that describes images (Shelf uploads, chat attachments). */
  visionModel: string;
  /** Phone notifications (lib/notify): documents finished, and the morning extract from notifyHour. */
  notifyDocuments: boolean;
  notifyDaily: boolean;
  notifyHour: number;
};

/** A file attached to a question, as the chat shows it. */
export type SentFile = {
  name: string;
  mimeType?: string;
  chars: number;
  truncated: boolean;
  /** Set when the file was also added to the Shelf. */
  documentId?: string | null;
};

export type MessageAttachment = {
  name: string;
  /** What the vision model saw; absent while sending. */
  description?: string;
  /** data: URL preview, client side only (not stored). */
  previewUrl?: string;
};

// Per-conversation agent controls, sent by the client and persisted on the
// chat message when Agent mode is active. Deep Thinking asks the underlying
// provider for higher-order reasoning and adds an application-level check;
// Deep Research runs a broader source-checking research workflow.
export type AgentOptions = {
  deepThinking: boolean;
  deepResearch: boolean;
  /** This turn's trace in Langfuse, when tracing is on (lib/tracing.ts). */
  traceUrl?: string;
  route?: {
    route: import("@/lib/agent/route").Route;
    topSimilarity: number | null;
    /** False when a successful lookup used a source outside the chosen route. */
    followed: boolean;
    mode?: "observe" | "on";
    policyVersion?: number;
    firstSource?: import("@/lib/agent/route").SourceRoute;
    finished?: boolean;
  };
  /**
   * How Deep thinking actually thought: the model's own reasoning
   * ("native"), or a review pass over the draft ("review") for a model
   * that doesn't reason. Absent on older answers.
   */
  thinking?: "native" | "review" | null;
};

export type AgentThinkingMode = "standard" | "deep";
export type DeepResearchMode = "off" | "deep";

export type AgentResearchRunOptions = {
  deepThinking: boolean;
  deepResearch: boolean;
};

export type ProviderConfigured = {
  openrouter: boolean;
  cohere: boolean;
};

export type UsageSnapshot = {
  usage: {
    openrouter: ProviderUsage;
    cohere: ProviderUsage;
    local: ProviderUsage;
  };
  limits: AppSettings;
  configured: ProviderConfigured;
};

export type StageTimingRow = {
  stage: string;
  avgDurationMs: number;
  count: number;
  minDurationMs: number;
  maxDurationMs: number;
};

export type TimingDailyPoint = {
  date: string;
  avgDurationMs: number;
};

export type DashboardData = UsageSnapshot & {
  embeddingModel?: string;
  documents: {
    total: number;
    ready: number;
    processing: number;
    failed: number;
    totalChunks: number;
    totalChars: number;
  };
  chunks: ChunkUsageRow[];
  toolUsage: ToolUsageRow[];
  timingByStage: StageTimingRow[];
  timingDailyTrend: TimingDailyPoint[];
};

export type ChatSummary = {
  id: string;
  title: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
};

export type StoredChatMessage = {
  id: number;
  chatId: string;
  role: ChatRole;
  content: string;
  mode: ChatMode;
  sources: Source[] | null;
  rerankMethod: RerankResultMethod | string | null;
  agentSteps: AgentStep[] | null;
  apiCallCount: number | null;
  durationMs: number | null;
  editGroupId: string | null;
  citationCheck?: CitationCheck | null;
  documentScope?: DocumentScopeEntry[] | null;
  agentOptions?: AgentOptions | null;
  webSources?: WebSource[] | null;
  retrievalCheck?: RetrievalCheck | null;
  followUps?: string[] | null;
  attachment?: { name: string; description: string } | null;
  files?: SentFile[] | null;
  energy?: { wh: number; co2g: number } | null;
  createdAt: string;
};

export type MessageVersion = {
  index: number; // 0-based position among this group's versions, oldest first
  userMessage: StoredChatMessage;
  assistantMessage: StoredChatMessage | null;
};

export type ToolParameterType = "string" | "number" | "integer" | "boolean" | "array" | "object";

export type ToolParameter = {
  name: string;
  type: ToolParameterType;
  description: string;
  required: boolean;
  /** Allowed values, e.g. from an OpenAPI enum. */
  enum?: string[];
};

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type AgentToolRecord = {
  id: string;
  name: string;
  description: string;
  method: HttpMethod;
  /** Absolute URL, or a path relative to the connection's base URL. */
  urlTemplate: string;
  parameters: ToolParameter[];
  headers: Record<string, string> | null;
  connectionId: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ApiAuthType = "none" | "bearer" | "header" | "query";

/** An API connection as the browser sees it: the secret is never included. */
export type ApiConnectionRecord = {
  id: string;
  name: string;
  baseUrl: string;
  authType: ApiAuthType;
  authName: string | null;
  hasSecret: boolean;
  headerNames: string[];
  allowPrivateNetwork: boolean;
  toolCount: number;
  createdAt: string;
};

export type McpTransportType = "http" | "sse" | "stdio";

/** An MCP server as the browser sees it: header and env values are never included. */
export type McpServerRecord = {
  id: string;
  name: string;
  transport: McpTransportType;
  url: string | null;
  headerNames: string[];
  command: string | null;
  args: string[];
  envNames: string[];
  enabled: boolean;
  disabledTools: string[];
  createdAt: string;
};

export type McpToolInfo = { name: string; description: string; enabled: boolean; /** Runs only after the user approves. */ changesState?: boolean };

export type DocumentScopeEntry = { id: string; name: string };

export type AgentMemory = {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
};

export type BuiltinToolInfo = {
  name: string;
  description: string;
  configured: boolean;
};

export type ToolUsageRow = {
  toolName: string;
  calls: number;
  successRate: number;
  lastUsed: string | null;
};

export type ModelToolCheck = {
  local?: boolean;
  modelId: string;
  isAutoRouter: boolean;
  supportsTools: boolean | null;
  /**
   * The model reasons natively (OpenRouter's "reasoning" parameter), so
   * Deep thinking uses that; otherwise the agent reviews its own draft.
   * null = unknown (local models, the auto-router).
   */
  supportsReasoning?: boolean | null;
  suggestions: string[];
};

export type FreeModelInfo = {
  id: string;
  name: string;
  supportsTools: boolean;
  /** Context window in tokens, when OpenRouter says. */
  contextTokens?: number | null;
};

export type EmbeddingSpacePoint = {
  chunkId: number;
  documentId: string;
  documentName: string;
  content: string;
  similarity: number;
  isNeighbor: boolean;
  x: number;
  y: number;
  z: number;
};

export type EmbeddingSpaceResult = {
  query: { x: number; y: number; z: number };
  points: EmbeddingSpacePoint[];
};

export type DocumentCluster = {
  id: string;
  label: string;
  documentIds: string[];
};

export type ClusterResult = {
  clusters: DocumentCluster[];
  singletonIds: string[];
};

/** How full a chat's context is (lib/rag/chats.ts getContextUsage). */
export type ContextUsage = {
  model: string;
  windowTokens: number;
  windowKnown: boolean;
  /** The conversation's share of the window; compaction keeps it under this. */
  budgetTokens: number;
  /** Estimated tokens of the summary plus messages since it. */
  usedTokens: number;
  messageCount: number;
  summarized: boolean;
  /** Real prompt size of the last answer's request, from OpenRouter. */
  lastPromptTokens: number | null;
};

/** The energy profile in the Ledger (lib/energy/report.ts). Energy in watt-hours. */
export type EnergyReport = {
  days: number;
  timeZone: string;
  assumptions: {
    localModelWatts: number;
    cpuWatts: number;
    cloudWhPer1kTokens: number;
    gridGramsPerKwh: number;
  };
  /** The first measurement ever recorded, ISO; null before any. */
  measuringSince: string | null;
  totalWh: number;
  bySource: { local_model: number; cloud_model: number; app: number };
  /** One entry per day of the range, in the user's time zone, oldest first. */
  daily: { day: string; local_model: number; cloud_model: number; app: number }[];
  /** Largest first. */
  activities: { activity: string; wh: number; bySource: Record<string, number> }[];
  /** [weekday 0 = Monday][hour 0-23]. */
  heatmap: number[][];
  perAnswer: {
    agent: { answers: number; wh: number | null };
    chat: { answers: number; wh: number | null };
  };
};
