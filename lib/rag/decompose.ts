// Questions about two or three distinct things ("difference between GANs
// and VAEs", "X vs Y", "compare A, B and C") search badly as one query:
// its embedding sits between the concepts, and the top passages tend to
// cover one of them well and the other not at all. Splitting them gives
// each part its own search, merged before reranking (lib/rag/pipeline.ts).
//
// Done locally with patterns, at no cost, in English and Italian. With
// query optimization by the LLM, the model splits instead (one query per
// line), which also catches phrasings these patterns don't.

const MAX_PARTS = 3;

// "difference(s) between A and B", "compare A with B", "A vs B"...
const PATTERNS: RegExp[] = [
  /\b(?:differences?|distinction|contrast|comparison|similarit(?:y|ies))\s+(?:between|of)\s+(.+)$/i,
  /\b(?:compare|comparing|contrast|contrasting|distinguish(?:ing)?)\s+(.+)$/i,
  /\b(?:differenz[ae]|confronto|somiglianz[ae])\s+(?:tra|fra)\s+(.+)$/i,
  /\b(?:confronta(?:re)?|paragona(?:re)?|distinguere)\s+(.+)$/i,
  /^(?:what(?:'s| is| are)?\s+)?(.+?\s+(?:vs\.?|versus)\s+.+)$/i,
  // "how does A differ from B", "A compared to B", "in che cosa A differisce da B"
  /^(?:how|in what ways?|in che (?:cosa|modo))\s+(?:does|do|is|are)?\s*(.+?\s+(?:differ|differs|differisce|differiscono)\s+(?:from|da)\s+.+)$/i,
  /^(.+?\s+compared\s+(?:to|with)\s+.+)$/i,
];

// What joins the parts inside the matched text.
const JOINERS =
  /\s*(?:,\s*(?:and|e|ed)\s+|,\s*|\s+(?:differs?|differisce|differiscono)\s+(?:from|da)\s+|\s+compared\s+(?:to|with)\s+|\s+(?:and|with|to|from|vs\.?|versus|e|ed|con|da|rispetto a)\s+)/i;

const LEADING = /^(?:the|a|an|il|lo|la|i|gli|le|un|una|uno|l')\s+/i;
const TRAILING_PUNCT = /[\s?!.;:]+$/;

/** The question's parts, or [] when it isn't about several distinct things. */
export function splitQuestion(question: string): string[] {
  const q = question.trim().replace(TRAILING_PUNCT, "");
  for (const pattern of PATTERNS) {
    const match = pattern.exec(q);
    if (!match) continue;
    const parts = match[1]
      .split(JOINERS)
      .map((p) => p.replace(LEADING, "").replace(TRAILING_PUNCT, "").trim())
      .filter((p) => p.length >= 2 && p.split(/\s+/).length <= 10);
    const unique = [...new Set(parts.map((p) => p.toLowerCase()))].map(
      (lower) => parts.find((p) => p.toLowerCase() === lower)!
    );
    if (unique.length >= 2) return unique.slice(0, MAX_PARTS);
  }
  return [];
}

/** The LLM optimizer's reply as queries: one per line, list markers removed. */
export function parseQueryLines(reply: string): string[] {
  return reply
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/^["']|["']$/g, "").trim())
    .filter(Boolean)
    .slice(0, MAX_PARTS);
}
