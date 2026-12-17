// What the Shelf holds, in two forms:
//
//  - shelfLookup: a quick local search run before the agent's first step,
//    so it decides between the documents and the web from evidence rather
//    than from document names alone (or by spending a tool call to find
//    out). No LLM call and no reranking: the same local embedding and
//    full-text search retrieval uses, so it costs milliseconds.
//  - shelfOverview: every document's summary, for questions about the
//    documents as a whole ("what do my documents cover?"), which passage
//    retrieval answers badly: it returns whatever ranks highest, not the
//    whole picture.

import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, documentsTable } from "@/db";
import { retrieveChunksDetailed } from "./retrieve";
import { searchableDocument } from "./searchable";
import { formatPages } from "@/lib/utils";

type ShelfDocument = { id: string; name: string; summary: string | null; summaryTopics: string | null };

async function shelfDocuments(documentIds?: string[]): Promise<ShelfDocument[]> {
  return getDb()
    .select({
      id: documentsTable.id,
      name: documentsTable.name,
      summary: documentsTable.summary,
      summaryTopics: documentsTable.summaryTopics,
    })
    .from(documentsTable)
    .where(and(searchableDocument(), documentIds?.length ? inArray(documentsTable.id, documentIds) : undefined))
    .orderBy(desc(documentsTable.createdAt));
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6))}…`;
}

/** First sentence (or so) of a summary: enough to say what a document is. */
function firstSentence(summary: string, max: number): string {
  const m = summary.match(/^.*?[.!?](\s|$)/);
  return clip(m ? m[0] : summary, max);
}

export type ShelfMatch = {
  documentId: string;
  name: string;
  pages: string | null;
  snippet: string;
  /** Shares actual terms with the question (keyword search found it). */
  keywordMatch: boolean;
  summary: string | null;
};

export type ShelfLookup = {
  documentCount: number;
  topSimilarity: number | null;
  matches: ShelfMatch[];
  /** Ready to put in the agent's system prompt. */
  text: string;
};

export async function shelfLookup(
  query: string,
  options: { documentIds?: string[]; maxDocuments?: number; compact?: boolean; includeSnippets?: boolean } = {}
): Promise<ShelfLookup> {
  const maxDocuments = options.maxDocuments ?? 4;
  const docs = await shelfDocuments(options.documentIds);
  const scoped = options.documentIds?.length ? " in this question's scope" : "";
  const header =
    "Shelf check: a quick local search of the user's documents, run before your first step. It's a hint for deciding where to look, not evidence: use search_documents to read and cite passages.";

  if (docs.length === 0) {
    return {
      documentCount: 0,
      topSimilarity: null,
      matches: [],
      text: `${header}\nThere are no searchable documents${scoped}, so don't search them: answer from the web or your own knowledge, and say so.`,
    };
  }

  const { chunks, keywordChunkIds } = await retrieveChunksDetailed(query, {
    limit: 12,
    documentIds: options.documentIds,
  });

  // Best chunk per document, in ranked order.
  const byDoc = new Map<string, ShelfMatch>();
  for (const c of chunks) {
    const existing = byDoc.get(c.documentId);
    const keywordMatch = keywordChunkIds.has(c.chunkId);
    if (existing) {
      existing.keywordMatch ||= keywordMatch;
      continue;
    }
    if (byDoc.size >= maxDocuments) continue;
    byDoc.set(c.documentId, {
      documentId: c.documentId,
      name: c.documentName,
      pages: formatPages(c.pageStart, c.pageEnd),
      snippet: clip(c.content, options.compact ? 120 : 180),
      keywordMatch,
      summary: docs.find((d) => d.id === c.documentId)?.summary ?? null,
    });
  }
  const matches = Array.from(byDoc.values());

  const lines = [header, `The Shelf has ${docs.length} document${docs.length === 1 ? "" : "s"}${scoped}.`];
  if (matches.length === 0) {
    lines.push("Nothing in them resembles the question: they very likely don't cover it.");
  } else {
    lines.push("Closest matches:");
    matches.forEach((m, i) => {
      lines.push(
        `${i + 1}. "${m.name}"${m.pages ? ` (${m.pages})` : ""}${m.keywordMatch ? ", shares key terms with the question" : ""}`
      );
      if (m.summary && (!options.compact || !options.includeSnippets)) {
        lines.push(`   About: ${firstSentence(m.summary, options.compact ? 120 : 200)}`);
      }
      if (options.includeSnippets) lines.push(`   Passage: "${m.snippet}"`);
    });
    if (!matches.some((m) => m.keywordMatch)) {
      lines.push(
        "None of them shares key terms with the question, only loose similarity: the documents may well not cover it. Check with one search, then consider the web."
      );
    }
  }
  lines.push("For questions about the documents as a whole, list_documents gives each one's summary.");
  const similarities = chunks.map((c) => c.similarity).filter(Number.isFinite);
  return {
    documentCount: docs.length,
    topSimilarity: similarities.length ? Math.max(...similarities) : null,
    matches,
    text: lines.join("\n"),
  };
}

/**
 * Whether a question is about the documents as a whole ("what do my
 * documents cover?", "riassumi i miei documenti") rather than about
 * something in them. English and Italian.
 */
export function isOverviewQuestion(query: string): boolean {
  const q = query.toLowerCase();
  const collective =
    /\b(documents|docs|files|papers|uploads|shelf|library|everything i (have|uploaded)|documenti|file|libreria|archivio|scaffale)\b/.test(q);
  const global =
    /\b(summar\w*|overview|cover\w*|about|contain\w*|topics?|subjects?|list|which|what kind|riassum\w*|sintesi|panoramica|tratt\w*|parl\w*|conten\w*|argoment\w*|elenc\w*|quali|cosa c'è)\b/.test(q);
  return collective && global;
}

/**
 * What's on the Shelf, for the agent's system prompt on every turn: the
 * document count and names, newest first, within `maxChars`. Names only,
 * never content, so the model can't mistake it for evidence (the
 * failure described in docs/design/agent-router.md); list_documents and
 * search_documents give it more.
 */
export async function shelfCatalog(documentIds: string[] | undefined, maxChars: number): Promise<string> {
  const docs = await shelfDocuments(documentIds);
  if (docs.length === 0) return "The Shelf has no searchable documents yet.";
  const head = `The Shelf has ${docs.length} document${docs.length === 1 ? "" : "s"}${documentIds?.length ? " in this question's scope" : ""}`;
  const names: string[] = [];
  let used = head.length + 40;
  for (const d of docs) {
    const name = `"${clip(d.name, 70)}"`;
    if (used + name.length + 2 > maxChars) break;
    names.push(name);
    used += name.length + 2;
  }
  const rest = docs.length - names.length;
  if (names.length === 0) return `${head}. Call list_documents to see them.`;
  return `${head}: ${names.join(", ")}${rest > 0 ? `, and ${rest} more (list_documents shows all)` : ""}.`;
}

/**
 * Every document (in scope) with its summary, within `maxChars`. Documents
 * without a summary yet are listed by name. Null when the Shelf is empty.
 */
export async function shelfOverview(documentIds: string[] | undefined, maxChars: number): Promise<string | null> {
  const docs = await shelfDocuments(documentIds);
  if (docs.length === 0) return null;
  const lines: string[] = [];
  let used = 0;
  for (const d of docs) {
    const entry = d.summary
      ? `- "${d.name}": ${d.summary}${d.summaryTopics ? ` (Topics: ${d.summaryTopics})` : ""}`
      : `- "${d.name}" (no summary yet)`;
    if (used + entry.length > maxChars) {
      lines.push(`- …and ${docs.length - lines.length} more document(s), not listed here to save space.`);
      break;
    }
    lines.push(entry);
    used += entry.length + 1;
  }
  return `The user's documents (${docs.length}):\n${lines.join("\n")}`;
}
