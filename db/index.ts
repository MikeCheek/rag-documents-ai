import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  documentsTable,
  documentFilesTable,
  documentImagesTable,
  chunksTable,
  apiCallsTable,
  energySamplesTable,
  chatsTable,
  chatMessagesTable,
  chatAttachmentsTable,
  chatAttachmentChunksTable,
  settingsTable,
  agentToolsTable,
  toolCallLogTable,
  agentMemoriesTable,
  stageTimingsTable,
  jobsTable,
  loginFailuresTable,
  apiConnectionsTable,
  mcpServersTable,
  dailyExtractsTable,
  reviewCardsTable,
  guideDocumentsTable,
  pushKeysTable,
  pushSubscriptionsTable,
} from "./schema";

const schema = {
  documents: documentsTable,
  documentFiles: documentFilesTable,
  documentImages: documentImagesTable,
  chunks: chunksTable,
  apiCalls: apiCallsTable,
  energySamples: energySamplesTable,
  chats: chatsTable,
  chatMessages: chatMessagesTable,
  chatAttachments: chatAttachmentsTable,
  chatAttachmentChunks: chatAttachmentChunksTable,
  settings: settingsTable,
  agentTools: agentToolsTable,
  toolCallLog: toolCallLogTable,
  agentMemories: agentMemoriesTable,
  stageTimings: stageTimingsTable,
  jobs: jobsTable,
  loginFailures: loginFailuresTable,
  apiConnections: apiConnectionsTable,
  mcpServers: mcpServersTable,
  dailyExtracts: dailyExtractsTable,
  reviewCards: reviewCardsTable,
  guideDocuments: guideDocumentsTable,
  pushKeys: pushKeysTable,
  pushSubscriptions: pushSubscriptionsTable,
};

let _db: ReturnType<typeof drizzle<typeof schema>> | null = null;

// Lazily created so the module can be imported (e.g. during `next build`)
// even when DATABASE_URL isn't set yet. The clear error only surfaces
// when a route actually tries to talk to the database.
export function getDb() {
  if (_db) return _db;

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is not set. Add it to .env.local (see .env.example)."
    );
  }

  const client = postgres(databaseUrl, { prepare: false });
  _db = drizzle(client, { schema });
  return _db;
}

export {
  documentsTable,
  documentFilesTable,
  documentImagesTable,
  chunksTable,
  apiCallsTable,
  energySamplesTable,
  chatsTable,
  chatMessagesTable,
  chatAttachmentsTable,
  chatAttachmentChunksTable,
  settingsTable,
  agentToolsTable,
  toolCallLogTable,
  agentMemoriesTable,
  stageTimingsTable,
  jobsTable,
  loginFailuresTable,
  apiConnectionsTable,
  mcpServersTable,
  dailyExtractsTable,
  reviewCardsTable,
  guideDocumentsTable,
  pushKeysTable,
  pushSubscriptionsTable,
};
