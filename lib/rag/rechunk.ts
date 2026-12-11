// Re-splitting a document into passages of the current size
// (DEFAULT_CHUNK_WORDS), for documents indexed with another size.
//
// The text comes from the original file when it was kept and reads back
// fully (that also brings section headings, tables and line structure),
// otherwise from the stored passages with their repeated overlaps removed
// (lib/rag/document-text.ts), which every document has.

import { imageMimeType } from "./vision";
import { asc, eq } from "drizzle-orm";
import { getDb, chunksTable, documentFilesTable } from "@/db";
import { hyphenVocabulary, joinHyphenated, rebuildSegments, type TextSegment } from "./document-text";
import { extractText } from "./extract-text";
import { pagesNeedingOcr } from "./ocr";

/**
 * How a document's text is prepared before splitting. Raise it when that
 * changes, so existing documents are re-split in the background.
 * 1: words the PDF hyphenated across lines are rejoined ("sam- pling"),
 * so keyword search and embeddings see the whole word.
 */
export const TEXT_VERSION = 1;

/**
 * The text as it's split into passages: page by page or whole, with
 * line-break hyphens rejoined using the whole document's vocabulary
 * (lib/rag/document-text.ts), so a word split on one page is judged by
 * how the rest of the document writes it.
 */
export function prepareForIndexing(source: { pages: string[] | null; text: string }): {
  pages: string[] | null;
  text: string;
} {
  const vocabulary = hyphenVocabulary(source.text);
  if (source.pages) {
    const pages = source.pages.map((p) => joinHyphenated(p, vocabulary));
    return { pages, text: pages.join("\n\n") };
  }
  return { pages: null, text: joinHyphenated(source.text, vocabulary) };
}

export type SourceText = {
  pages: string[] | null;
  text: string;
  from: "file" | "passages";
};

/**
 * A document's text from its rebuilt segments: page by page when every
 * segment has a page (a passage spanning two pages counts for the first),
 * else one text.
 */
export function textFromSegments(segments: Pick<TextSegment, "text" | "pageStart">[]): Omit<SourceText, "from"> {
  if (segments.length && segments.every((s) => s.pageStart !== null)) {
    const byPage = new Map<number, string[]>();
    for (const s of segments) byPage.set(s.pageStart!, [...(byPage.get(s.pageStart!) ?? []), s.text]);
    const last = Math.max(...byPage.keys());
    const pages = Array.from({ length: last }, (_, i) => (byPage.get(i + 1) ?? []).join(" "));
    return { pages, text: pages.join("\n\n") };
  }
  return { pages: null, text: segments.map((s) => s.text).join(" ") };
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Whether text read again from the original file can replace the indexed
 * text: not if pages needed OCR at upload (reading the file again gives
 * them empty), nor if it's clearly shorter than what was indexed.
 */
export function fileTextUsable(extracted: { pages: string[] | null; text: string }, indexedWords: number): boolean {
  if (extracted.pages && pagesNeedingOcr(extracted.pages).length > 0) return false;
  return words(extracted.text) >= indexedWords * 0.9;
}

export async function loadSourceText(documentId: string): Promise<SourceText & { oldChunks: OldChunk[] }> {
  const db = getDb();
  const oldChunks = await db
    .select({
      chunkIndex: chunksTable.chunkIndex,
      content: chunksTable.content,
      pageStart: chunksTable.pageStart,
      pageEnd: chunksTable.pageEnd,
      usageCount: chunksTable.usageCount,
    })
    .from(chunksTable)
    .where(eq(chunksTable.documentId, documentId))
    .orderBy(asc(chunksTable.chunkIndex));
  const fromPassages = textFromSegments(rebuildSegments(oldChunks));

  const [file] = await db
    .select({ fileName: documentFilesTable.fileName, mimeType: documentFilesTable.mimeType, data: documentFilesTable.data })
    .from(documentFilesTable)
    .where(eq(documentFilesTable.documentId, documentId));
  // Images are indexed from their description, which only the vision model
  // can redo: re-split their stored text instead.
  if (file && !imageMimeType(file.fileName)) {
    try {
      const extracted = await extractText(Buffer.from(file.data), file.fileName, file.mimeType);
      if (fileTextUsable(extracted, words(fromPassages.text))) return { ...extracted, from: "file", oldChunks };
    } catch (err) {
      console.error(`Couldn't read the original file of ${documentId} again; using its passages:`, err);
    }
  }
  return { ...fromPassages, from: "passages", oldChunks };
}

export type OldChunk = { content: string; usageCount: number };

// Hyphen-insensitive, so a passage still matches once its line-break
// hyphens are rejoined ("sam- pling" vs "sampling").
const norm = (s: string) =>
  s.replace(/(\p{L})-\s+(?=\p{L})/gu, "$1").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Carries the dashboard's "times used" over to the new passages: each new
 * passage gets the highest count among the old passages it contains the
 * start of. Approximate, but it keeps the most used text near the top.
 */
export function carryUsage(oldChunks: OldChunk[], newContents: string[]): number[] {
  const used = oldChunks
    .filter((c) => c.usageCount > 0)
    .map((c) => ({ probe: norm(c.content).slice(0, 80), count: c.usageCount }))
    .filter((c) => c.probe.length >= 20);
  return newContents.map((content) => {
    const text = norm(content);
    return used.reduce((best, c) => (c.count > best && text.includes(c.probe) ? c.count : best), 0);
  });
}
