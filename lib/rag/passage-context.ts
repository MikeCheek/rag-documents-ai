// Contextual retrieval: a passage is embedded with a short header saying
// which document it's from and what that document is about. Passages
// often don't name their subject ("the results show a 12% drop", "this
// method"), so on their own they sit far from questions that do; the
// header pulls them back. Only the embedding input changes: the stored
// passage text, keyword search and what the model reads are as before.

export type PassageContext = "title" | "summary";

/** A readable title from a file name: no extension, no underscores. */
export function titleFromName(name: string): string {
  return name
    .replace(/\.(pdf|docx?|txt|md|markdown|html?|csv|rtf|odt|epub)$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first sentence of a summary, at most ~300 characters. */
export function gist(summary: string): string {
  const first = summary.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=["“'(\p{Lu}])/u)[0] ?? "";
  return first.length > 300 ? `${first.slice(0, 297).replace(/\s+\S*$/, "")}…` : first;
}

/**
 * The header for a document's passages, and which kind it is. Kept short:
 * the embedding model reads 512 tokens at most, and the passage itself
 * must still fit.
 */
export function contextHeader(doc: { name: string; summary?: string | null }): {
  header: string;
  kind: PassageContext;
} {
  const title = titleFromName(doc.name);
  if (doc.summary?.trim()) {
    return { header: `Document: ${title}\nAbout: ${gist(doc.summary)}\n\n`, kind: "summary" };
  }
  return { header: `Document: ${title}\n\n`, kind: "title" };
}

/**
 * The texts to embed for a document's passages: the document header, then
 * the passage's section heading when known, then the passage.
 */
export function withContext(header: string, passages: { content: string; section?: string | null }[]): string[] {
  const base = header.replace(/\n+$/, "");
  return passages.map((p) => `${base}${p.section ? `\nSection: ${p.section}` : ""}\n\n${p.content}`);
}
