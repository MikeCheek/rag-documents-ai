// The RAG answer's prompt: shared by the chat route and the answer eval
// (scripts/eval-answers.ts), so the eval measures exactly what users get.

import { expandWithNeighbors } from "./context";
import { RICH_FORMATTING_GUIDE } from "@/lib/rich/prompt";
import { formatPages } from "@/lib/utils";
import type { Source } from "@/types";

export const SYSTEM_PROMPT_BASE = `You are a careful research assistant that answers questions using only the excerpts provided in <context>. Each excerpt is labeled with a source number like [1], [2], etc.

Rules:
1. Answer using only information found in the context. Do not use outside knowledge.
2. Cite every factual claim with the matching source number in square brackets, e.g. "The mitochondria produces ATP [2]." Cite inline, right after the claim.
3. If multiple sources support a claim, cite all of them, e.g. [1][3].
4. If the context does not contain enough information to answer, say so plainly and explain what's missing. Do not guess or invent facts.
5. Write in clear, well-organized prose (short paragraphs or a list when helpful). Do not repeat the question back.
6. For math, chemistry, or nuclear notation, write LaTeX delimited with single dollar signs for inline (e.g. $E=mc^2$) and double dollar signs for standalone equations (e.g. $$...$$). Do not use \\( \\) or \\[ \\] delimiters.

${RICH_FORMATTING_GUIDE}`;

/** The system prompt for an answer, with whatever applies to this question. */
export function ragSystemPrompt(parts: {
  overview?: string | null;
  verdictNote?: string | null;
  summary?: string | null;
}): string {
  return [
    SYSTEM_PROMPT_BASE,
    parts.overview
      ? `The question is about the documents as a whole. Answer it from this overview of every document (their summaries), and cite passages [n] only where you use them.\n\n${parts.overview}`
      : null,
    parts.verdictNote,
    parts.summary ? `Earlier conversation summary, for context:\n${parts.summary}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function ragUserMessage(context: string, query: string): string {
  return `<context>\n${context}\n</context>\n\nQuestion: ${query}`;
}

/** The same, without the neighbors: the fallback when they don't fit. */
export function citablePassagesWithoutNeighbors(sources: Source[]): string[] {
  return sources.map((s, i) => {
    const pages = formatPages(s.pageStart, s.pageEnd);
    return `[${i + 1}] (from "${s.documentName}"${pages ? `, ${pages}` : ""})\n${s.content}`;
  });
}

/**
 * Sources as the model sees them: a label (document, page) plus the
 * passage with its neighbors stitched on. Used both to build the RAG
 * prompt and to check the answer's citations against the same text.
 */
export async function citablePassages(sources: Source[]): Promise<string[]> {
  const expanded = await expandWithNeighbors(sources);
  return sources.map((s, i) => {
    const pages = formatPages(s.pageStart, s.pageEnd);
    return `[${i + 1}] (from "${s.documentName}"${pages ? `, ${pages}` : ""})\n${expanded.get(s.chunkId) ?? s.content}`;
  });
}

