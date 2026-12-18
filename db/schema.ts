import {
  date,
  customType,
  doublePrecision,
  index,
  pgTable,
  primaryKey,
  serial,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  vector,
  uuid,
} from "drizzle-orm/pg-core";

export const automationEndpointsTable = pgTable("automation_endpoints", {
  slug: text("slug").primaryKey(),
  tokenDigest: text("token_digest").notNull(),
  operations: text("operations").array().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// One row per uploaded source document (the original file).
export const documentsTable = pgTable("documents", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  fileType: text("file_type").notNull(),
  status: text("status").notNull().default("processing"), // processing | ready | failed
  error: text("error"),
  chunkCount: integer("chunk_count").notNull().default(0),
  charCount: integer("char_count").notNull().default(0),
  // Elementwise mean of all this document's chunk embeddings, computed once
  // when processing finishes — the basis for similarity-based grouping on
  // the Shelf, without re-scanning every chunk on every request.
  centroidEmbedding: vector("centroid_embedding", { dimensions: 384 }),
  imagesCheckedAt: timestamp("images_checked_at"),
  // Postgres text-search config name for the document's detected language
  // (english, italian, ..., simple) — see lib/rag/language.ts.
  language: text("language").notNull().default("english"),
  // Model the chunks were embedded with; null = legacy all-MiniLM-L6-v2.
  // Only documents embedded with the current model are searched, and the
  // background worker re-embeds the rest (lib/jobs/worker.ts).
  embeddingModel: text("embedding_model"),
  // What the vectors were embedded with besides the passage: null or
  // 'none', 'title' or 'summary' (lib/rag/passage-context.ts).
  embeddingContext: text("embedding_context"),
  // Passage size the document was split with; null = before this was
  // recorded. Re-split in the background when it differs (lib/rag/rechunk.ts).
  chunkWords: integer("chunk_words"),
  // How the text was prepared before splitting (TEXT_VERSION in
  // lib/rag/rechunk.ts); re-split in the background when it's older.
  textVersion: integer("text_version").notNull().default(0),
  // Set when the document was added from a web page ("Add to shelf").
  sourceUrl: text("source_url"),
  // Catalogue entry written after indexing (lib/rag/document-summary.ts).
  summary: text("summary"),
  summaryTopics: text("summary_topics"), // comma-separated
  summaryAttemptedAt: timestamp("summary_attempted_at"),
  // While not ready: what the background worker is doing, and how far.
  stage: text("stage"), // queued | ocr | embedding | reembedding
  progressDone: integer("progress_done").notNull().default(0),
  progressTotal: integer("progress_total").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

// The original file of an upload (0017_document_files.sql), kept so the
// Shelf can display and download it. Absent for documents uploaded
// before it existed and for web pages (their text is the document).
/** Images inside documents, described while the app is idle (0029_document_images.sql). */
export const documentImagesTable = pgTable("document_images", {
  id: uuid("id").primaryKey().defaultRandom(),
  documentId: uuid("document_id")
    .notNull()
    .references(() => documentsTable.id, { onDelete: "cascade" }),
  page: integer("page"),
  idx: integer("idx").notNull(),
  mimeType: text("mime_type").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  data: bytea("data").notNull(),
  sha256: text("sha256").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  description: text("description"),
  embedding: vector("embedding", { dimensions: 384 }),
  model: text("model"),
  describedAt: timestamp("described_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const documentFilesTable = pgTable("document_files", {
  documentId: uuid("document_id")
    .primaryKey()
    .references(() => documentsTable.id, { onDelete: "cascade" }),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Background job queue — see lib/jobs/queue.ts.
export const jobsTable = pgTable(
  "jobs",
  {
    id: serial("id").primaryKey(),
    type: text("type").notNull(), // ingest | reembed
    documentId: uuid("document_id").references(() => documentsTable.id, { onDelete: "cascade" }),
    payload: jsonb("payload"),
    file: bytea("file"),
    status: text("status").notNull().default("queued"), // queued | running | done | failed
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    statusIdIndex: index("jobs_status_id_index").on(table.status, table.id),
    documentIdIndex: index("jobs_document_id_index").on(table.documentId),
  })
);

// One row per chunk of a document, with its embedding vector.
// Xenova/all-MiniLM-L6-v2 outputs 384 dimensions.
export const chunksTable = pgTable(
  "chunks",
  {
    id: serial("id").primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documentsTable.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: 384 }),
    usageCount: integer("usage_count").notNull().default(0),
    // Source PDF page range this chunk came from (0007_chunk_pages.sql);
    // null for formats without pages.
    pageStart: integer("page_start"),
    pageEnd: integer("page_end"),
    // Section heading the passage falls under, when the text had
    // recognizable headings (lib/rag/chunk.ts); null for older documents.
    section: text("section"),
    // Text-search config (regconfig) for the chunk's language; drives the
    // generated content_tsv column, which isn't mapped here.
    tsConfig: text("ts_config").notNull().default("english"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    embeddingIndex: index("chunks_embedding_index").using(
      "hnsw",
      table.embedding.op("vector_cosine_ops")
    ),
    documentIdIndex: index("chunks_document_id_index").on(table.documentId),
  })
);

// One row per call made to an external (or local) AI service, so the
// dashboard can show usage against each provider's free-tier limits.
// Energy profiling (lib/energy): one row per measured piece of work.
/**
 * Files attached to chat questions (lib/rag/attachments.ts): the original
 * bytes, for the Python sandbox, and the whole text. `chatId` is set when
 * the question is sent; files never sent are deleted after a day.
 */
export const chatAttachmentsTable = pgTable("chat_attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").references(() => chatsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  data: bytea("data").notNull(),
  text: text("text").notNull(),
  chars: integer("chars").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** Passages of a long attached file, embedded the first time it's searched. */
export const chatAttachmentChunksTable = pgTable(
  "chat_attachment_chunks",
  {
    attachmentId: uuid("attachment_id").notNull().references(() => chatAttachmentsTable.id, { onDelete: "cascade" }),
    chunkIndex: integer("chunk_index").notNull(),
    start: integer("start").notNull(),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: 384 }).notNull(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.attachmentId, t.chunkIndex] }) })
);

export const energySamplesTable = pgTable("energy_samples", {
  id: serial("id").primaryKey(),
  source: text("source").notNull(), // "local_model" | "cloud_model" | "app"
  activity: text("activity").notNull(), // "agent" | "chat" | "documents" | … (lib/energy/context.ts)
  durationMs: integer("duration_ms"), // local model: how long the server was busy
  cpuMs: integer("cpu_ms"), // app: CPU time used
  tokens: integer("tokens"), // cloud model: tokens processed
  energyWh: doublePrecision("energy_wh").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const apiCallsTable = pgTable("api_calls", {
  id: serial("id").primaryKey(),
  provider: text("provider").notNull(), // "openrouter" | "cohere" | "local"
  purpose: text("purpose").notNull(), // "optimize_query" | "chat_completion" | "rerank" | "embedding" | "compaction"
  count: integer("count").notNull().default(1), // lets one row represent a batch (e.g. N embeddings)
  tokensUsed: integer("tokens_used"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// One row per conversation. `summary` + `summarizedThroughId` implement
// compaction: once a chat gets long, older messages get folded into
// `summary` and excluded from the context sent to the LLM, while staying
// in `chat_messages` so the full transcript still displays in the UI.
export const chatsTable = pgTable("chats", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull().default("New chat"),
  pinned: boolean("pinned").notNull().default(false),
  summary: text("summary"),
  summarizedThroughId: integer("summarized_through_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// One row per message in a chat.
export const chatMessagesTable = pgTable(
  "chat_messages",
  {
    id: serial("id").primaryKey(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chatsTable.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // "user" | "assistant"
    content: text("content").notNull(),
    mode: text("mode").notNull().default("rag"), // "rag" | "agent" — which pipeline produced/received this message
    sources: jsonb("sources"), // Source[] | null — RAG mode only
    rerankMethod: text("rerank_method"), // "cohere" | "bm25" | "vector" | null — RAG mode only
    agentSteps: jsonb("agent_steps"), // AgentStep[] | null — agent mode only
    apiCallCount: integer("api_call_count"), // # of LLM (OpenRouter) calls made to produce this message
    durationMs: integer("duration_ms"), // total time taken to produce this message
    promptTokens: integer("prompt_tokens"), // assistant: tokens sent in its (largest) request, as reported by OpenRouter
    // Editing the last user message never deletes anything — it deactivates
    // the old user+assistant pair (isActiveVersion: false) and inserts a
    // new one sharing the same editGroupId, so every past version stays in
    // the database and is reachable via the version-navigation UI. A
    // message that's never been part of an edit has editGroupId: null.
    editGroupId: uuid("edit_group_id"),
    isActiveVersion: boolean("is_active_version").notNull().default(true),
    citationCheck: jsonb("citation_check"), // CitationCheck | null — see lib/rag/citation-check.ts
    documentScope: jsonb("document_scope"), // [{ id, name }] | null — "Search in" on user messages
    agentOptions: jsonb("agent_options"), // { deepThinking: boolean; deepResearch: boolean } — agent mode
    webSources: jsonb("web_sources"), // WebSource[] | null — web pages found/read in agent mode
    retrievalCheck: jsonb("retrieval_check"), // RetrievalCheck | null — RAG mode, lib/rag/sufficiency.ts
    followUps: jsonb("follow_ups").$type<string[]>(), // suggested next questions, lib/rag/follow-ups.ts
    attachment: jsonb("attachment").$type<{ name: string; description: string }>(), // an image attached to a question
    files: jsonb("files").$type<import("@/lib/rag/attachments").ChatFile[]>(), // other files attached to a question, with their text (lib/rag/attachments.ts)
    energy: jsonb("energy").$type<{ wh: number; co2g: number }>(), // assistant: energy measured for this turn (lib/energy)
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    chatIdIndex: index("chat_messages_chat_id_index").on(table.chatId),
    editGroupIdIndex: index("chat_messages_edit_group_id_index").on(table.editGroupId),
  })
);

// User-defined tools available in Agent mode. Deliberately HTTP-calling
// rather than arbitrary code, so "create more tools" doesn't mean running
// untrusted code server-side — the server just makes a bounded, guarded
// HTTP request (see lib/agent/ssrf-guard.ts) and returns the response.
// Reusable base URL + auth that custom tools can share (0003_agent.sql).
export const apiConnectionsTable = pgTable("api_connections", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(),
  baseUrl: text("base_url").notNull(),
  authType: text("auth_type").notNull().default("none"), // none | bearer | header | query
  authName: text("auth_name"), // header or query parameter name
  authValue: text("auth_value"), // secret — never returned to the browser
  headers: jsonb("headers"), // Record<string,string> | null
  allowPrivateNetwork: boolean("allow_private_network").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Model Context Protocol servers whose tools Agent mode can call (lib/agent/mcp.ts).
export const mcpServersTable = pgTable("mcp_servers", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(),
  transport: text("transport").notNull().default("http"), // http | sse | stdio
  url: text("url"),
  headers: jsonb("headers"), // Record<string,string> | null — secret
  command: text("command"),
  args: jsonb("args"), // string[] | null
  env: jsonb("env"), // Record<string,string> | null — secret
  enabled: boolean("enabled").notNull().default(true),
  disabledTools: jsonb("disabled_tools").notNull().default([]), // string[]
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const agentToolsTable = pgTable("agent_tools", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(), // shown to the LLM as the function name; identifier-safe
  description: text("description").notNull(),
  method: text("method").notNull().default("GET"), // GET | POST | PUT | PATCH | DELETE
  urlTemplate: text("url_template").notNull(), // e.g. https://api.example.com/search?q={query}
  parameters: jsonb("parameters").notNull(), // ToolParameter[]
  headers: jsonb("headers"), // Record<string,string> | null — static headers, e.g. an API key
  // When set, urlTemplate is a path relative to the connection's base URL
  // and the connection's auth applies.
  connectionId: uuid("connection_id").references(() => apiConnectionsTable.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// One row per tool invocation (built-in or custom), so tool usage is
// tracked the same way API usage already is.
export const toolCallLogTable = pgTable("tool_call_log", {
  id: serial("id").primaryKey(),
  chatId: uuid("chat_id").references(() => chatsTable.id, { onDelete: "set null" }),
  toolName: text("tool_name").notNull(),
  success: boolean("success").notNull().default(true),
  durationMs: integer("duration_ms"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Persistent facts/instructions the agent has been asked to remember.
// Global (not scoped to one chat) and injected into the Agent-mode system
// prompt on every turn, so memory carries across chats, not just within
// one — separate from (and in addition to) each chat's own history.
export const agentMemoriesTable = pgTable("agent_memories", {
  id: uuid("id").defaultRandom().primaryKey(),
  content: text("content").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Granular timing for every stage/call within a turn (RAG pipeline steps
// or Agent tool calls/LLM round-trips), plus one "total" row per turn — the
// source data for the Ledger's timing charts. messageId is nullable
// because timings are collected *during* processing, before the assistant
// message row exists to reference; it's backfilled right after that insert.
export const stageTimingsTable = pgTable(
  "stage_timings",
  {
    id: serial("id").primaryKey(),
    chatId: uuid("chat_id").references(() => chatsTable.id, { onDelete: "cascade" }),
    messageId: integer("message_id").references(() => chatMessagesTable.id, {
      onDelete: "cascade",
    }),
    mode: text("mode").notNull(), // "rag" | "agent"
    stage: text("stage").notNull(), // "optimize_query" | "retrieve" | "rerank" | "generate" | "llm_call" | "tool:<name>" | "total" | ...
    durationMs: integer("duration_ms").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    stageIndex: index("stage_timings_stage_index").on(table.stage),
    createdIndex: index("stage_timings_created_index").on(table.createdAt),
  })
);

// Singleton row (id = 1) holding the user-adjustable free-tier limits shown
// and checked against on the dashboard.
export const settingsTable = pgTable("settings", {
  id: integer("id").primaryKey(),
  cohereMonthlyCap: integer("cohere_monthly_cap").notNull().default(1000),
  coherePerMinuteCap: integer("cohere_per_minute_cap").notNull().default(10),
  openrouterPerMinuteCap: integer("openrouter_per_minute_cap").notNull().default(20),
  openrouterDailyCap: integer("openrouter_daily_cap").notNull().default(50),
  queryOptimization: text("query_optimization").notNull().default("local"), // "off" | "local" | "llm"
  rerankMethod: text("rerank_method").notNull().default("cohere"), // "cohere" | "bm25" | "off"
  agentMaxSteps: integer("agent_max_steps").notNull().default(6),
  openrouterModel: text("openrouter_model").notNull().default("openrouter/free"),
  localLlm: jsonb("local_llm").$type<{ baseUrl: string; model: string }>(),
  // The last local model set up, kept while OpenRouter is in use, so the
  // switch in the chat can go back to it (localLlm null = OpenRouter).
  localLlmSaved: jsonb("local_llm_saved").$type<{ baseUrl: string; model: string }>(),
  // Power assumptions for the energy profile (lib/energy/assumptions.ts).
  energy: jsonb("energy").$type<Partial<import("@/lib/energy/assumptions").EnergyAssumptions>>(),
  searxngBaseUrl: text("searxng_base_url"), // null = web search not configured/offered
  // Which Whisper variant the mic button loads for local speech-to-text —
  // a server-side setting like openrouterModel, not a browser preference,
  // since it determines which model gets downloaded/run, the same
  // reasoning as the LLM model choice. The TTS voice/rate the speaker
  // button uses is the opposite: stored client-side (localStorage), since
  // available system voices are inherently per-device, not something a
  // server-side setting could meaningfully apply across browsers.
  whisperModel: text("whisper_model").notNull().default("Xenova/whisper-tiny.en"),
  // The browser's IANA time zone (0022_daily_extracts.sql), for "today".
  timezone: text("timezone"),
  // Suggested follow-up questions under answers (lib/rag/follow-ups.ts).
  followUps: boolean("follow_ups").notNull().default(true),
  visionModel: text("vision_model").notNull().default("meta/muse-ember-1.1:free"),
  // Phone notifications (lib/notify/push.ts)
  notifyDocuments: boolean("notify_documents").notNull().default(true),
  notifyDaily: boolean("notify_daily").notNull().default(true),
  notifyHour: integer("notify_hour").notNull().default(8),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// One passage from the Shelf per day, explained by the model
// (lib/daily/extract.ts). The passage text is a copy.
export const dailyExtractsTable = pgTable("daily_extracts", {
  day: date("day", { mode: "string" }).primaryKey(), // YYYY-MM-DD
  documentId: uuid("document_id").references(() => documentsTable.id, { onDelete: "set null" }),
  documentName: text("document_name").notNull(),
  chunkIndex: integer("chunk_index"),
  section: text("section"),
  passage: text("passage").notNull(),
  title: text("title"),
  explanation: text("explanation"),
  question: text("question"),
  // For later review (lib/daily/review.ts): a question the passage answers.
  recallQuestion: text("recall_question"),
  recallAnswer: text("recall_answer"),
  status: text("status").notNull().default("pending"), // pending | ready | failed
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  attemptedAt: timestamp("attempted_at"),
  dismissedAt: timestamp("dismissed_at"),
  notifiedAt: timestamp("notified_at"), // the morning notification went out
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Web Push (lib/notify/push.ts): this server's keys, kept apart from
// settings so the private key never reaches a browser.
export const pushKeysTable = pgTable("push_keys", {
  id: integer("id").primaryKey().default(1),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const pushSubscriptionsTable = pgTable("push_subscriptions", {
  endpoint: text("endpoint").primaryKey(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  device: text("device"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Spaced review of the daily extracts (lib/daily/review.ts).
export const reviewCardsTable = pgTable("review_cards", {
  id: serial("id").primaryKey(),
  extractDay: date("extract_day", { mode: "string" })
    .notNull()
    .unique()
    .references(() => dailyExtractsTable.day, { onDelete: "cascade" }),
  documentId: uuid("document_id").references(() => documentsTable.id, { onDelete: "set null" }),
  documentName: text("document_name").notNull(),
  chunkIndex: integer("chunk_index"),
  passage: text("passage").notNull(),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  step: integer("step").notNull().default(0),
  dueDay: date("due_day", { mode: "string" }).notNull(),
  reviews: integer("reviews").notNull().default(0),
  lapses: integer("lapses").notNull().default(0),
  lastResult: text("last_result"), // got | missed
  lastReviewedAt: timestamp("last_reviewed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type InsertDocument = typeof documentsTable.$inferInsert;
export type SelectDocument = typeof documentsTable.$inferSelect;
export type InsertChunk = typeof chunksTable.$inferInsert;
export type SelectChunk = typeof chunksTable.$inferSelect;
export type InsertApiCall = typeof apiCallsTable.$inferInsert;
export type SelectApiCall = typeof apiCallsTable.$inferSelect;
export type InsertChat = typeof chatsTable.$inferInsert;
export type SelectChat = typeof chatsTable.$inferSelect;
export type InsertChatMessage = typeof chatMessagesTable.$inferInsert;
export type SelectChatMessage = typeof chatMessagesTable.$inferSelect;
export type SelectSettings = typeof settingsTable.$inferSelect;
export type InsertAgentTool = typeof agentToolsTable.$inferInsert;
export type SelectAgentTool = typeof agentToolsTable.$inferSelect;
export type InsertToolCallLog = typeof toolCallLogTable.$inferInsert;
export type SelectToolCallLog = typeof toolCallLogTable.$inferSelect;
export type InsertAgentMemory = typeof agentMemoriesTable.$inferInsert;
export type SelectAgentMemory = typeof agentMemoriesTable.$inferSelect;
export type InsertStageTiming = typeof stageTimingsTable.$inferInsert;
export type SelectStageTiming = typeof stageTimingsTable.$inferSelect;

// Failed sign-in attempts, for the login rate limit (lib/auth/login-limiter.ts).
export const loginFailuresTable = pgTable(
  "login_failures",
  {
    id: serial("id").primaryKey(),
    clientKey: text("client_key").notNull(),
    failedAt: timestamp("failed_at").notNull().defaultNow(),
  },
  (table) => ({
    clientKeyIdx: index("login_failures_client_key_idx").on(table.clientKey, table.failedAt),
  })
);

// The app's own guide on the Shelf (0024_guide_documents.sql,
// lib/docs/guide.ts): which file became which document, and the content
// it was indexed with. document_id null = the user deleted it.
export const guideDocumentsTable = pgTable("guide_documents", {
  key: text("key").primaryKey(),
  contentHash: text("content_hash").notNull(),
  documentId: uuid("document_id").references(() => documentsTable.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
