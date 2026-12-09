import type { DocumentRecord } from "@/types";

/** A documents row as the browser sees it (no centroid embedding). */
export function serializeDocument(doc: any): DocumentRecord {
  return {
    id: doc.id,
    name: doc.name,
    fileType: doc.fileType,
    status: doc.status,
    error: doc.error,
    chunkCount: doc.chunkCount,
    charCount: doc.charCount,
    language: doc.language,
    stage: doc.stage,
    progressDone: doc.progressDone,
    progressTotal: doc.progressTotal,
    sourceUrl: doc.sourceUrl ?? null,
    summary: doc.summary ?? null,
    summaryTopics: doc.summaryTopics ?? null,
    createdAt: doc.createdAt,
  };
}
