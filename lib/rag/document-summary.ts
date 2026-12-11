// A short catalogue entry per document: what it is and what it covers,
// written once by the LLM after the document is indexed. Retrieval finds
// passages similar to a question, which is the wrong tool for questions
// about the Shelf as a whole ("what do my documents cover?") and gives the
// agent nothing to decide with before it searches. These summaries fill
// both gaps (lib/rag/shelf-lookup.ts).
//
// Runs as its own background job ("summarize"), after indexing: a failure
// here (no API key, model down) never fails the document itself, it just
// stays without a summary and is retried on a later start.

import { asc, eq } from "drizzle-orm";
import { getDb, chunksTable, documentsTable } from "@/db";
import { getLlmClient, BACKGROUND_CALL } from "./clients";
import { getSettings } from "./settings";
import { contextLimitsFor } from "./context-budget";
import { rebuildSegments } from "./document-text";
import { openrouterLimiter } from "./rate-limiter";
import { logApiCall } from "./usage";
import { stripThink } from "./think";

const MAX_SAMPLE_CHARS = 24_000;

/**
 * The text the summary is written from: the whole document when it fits,
 * otherwise its opening (where titles, abstracts and introductions are)
 * plus evenly spaced passages from the rest.
 */
export function sampleForSummary(segments: string[], maxChars: number): string {
  const full = segments.join("\n\n");
  if (full.length <= maxChars) return full;

  const opening: string[] = [];
  let used = 0;
  let i = 0;
  for (; i < segments.length && used + segments[i].length <= maxChars * 0.5; i++) {
    opening.push(segments[i]);
    used += segments[i].length + 2;
  }
  if (opening.length === 0) {
    opening.push(segments[0].slice(0, Math.floor(maxChars * 0.5)));
    used = opening[0].length;
    i = 1;
  }

  const rest = segments.slice(i);
  const picked: string[] = [];
  const avg = rest.reduce((n, s) => n + s.length, 0) / Math.max(1, rest.length);
  const count = Math.max(1, Math.floor((maxChars - used) / (avg + 8)));
  const step = rest.length / count;
  for (let k = 0; k < count && rest.length; k++) {
    const segment = rest[Math.min(rest.length - 1, Math.floor(k * step))];
    if (used + segment.length + 8 > maxChars) break;
    picked.push(segment);
    used += segment.length + 8;
  }
  return [...opening, ...picked].join("\n\n[…]\n\n");
}

const PROMPT = `You write catalogue entries for a personal document library. Reply in the document's own language, in exactly this format and nothing else:

SUMMARY: 2–3 sentences. Say what the document is (its type, and its author, organization and date when it states them) and what it covers. Be specific: name its actual subjects, not "various topics".
TOPICS: 4–8 key topics, names or terms from it, comma-separated.`;

/** Splits the model's reply into its two parts, tolerating format drift. */
export function parseSummaryReply(reply: string): { summary: string; topics: string | null } {
  const text = stripThink(reply).replace(/\*\*/g, "");
  const summary = text.match(/SUMMARY:\s*([\s\S]*?)(?:\n\s*TOPICS:|$)/i)?.[1]?.trim();
  const topics = text.match(/TOPICS:\s*([\s\S]*)$/i)?.[1] ?? null;
  return tidySummary(summary || text, topics);
}

const MAX_SENTENCES = 3;
const MAX_TOPICS = 8;

/**
 * Holds the entry to the format the prompt asks for, whatever the model
 * sent: small local models write five sentences and twenty-odd topics.
 * Keeps the first 3 sentences and the first 8 distinct topics.
 */
export function tidySummary(summary: string, topics: string | null): { summary: string; topics: string | null } {
  // A sentence ends at . ! ? followed by a space and a capital letter or
  // quote, so "e.g. the", "Fig. 3" and decimals don't split, nor do common
  // abbreviations before a name ("Dr. Rossi", "et al. Smith").
  const sentences = summary
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<!\b(?:Fig|Figs|Dr|Mr|Mrs|Ms|Prof|al|vs|No|Vol|Eq|Sec|Ch|St|Inc|Ltd|Co|Jr|Sr)\.)(?<=[.!?])\s+(?=["“'(\p{Lu}])/u);
  const kept = sentences.slice(0, MAX_SENTENCES).join(" ").slice(0, 1_200).trim();

  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of (topics ?? "").split(/[,;\n]/)) {
    const topic = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/[\s.]+$/, "").trim();
    if (!topic || seen.has(topic.toLowerCase())) continue;
    seen.add(topic.toLowerCase());
    list.push(topic.slice(0, 60));
    if (list.length === MAX_TOPICS) break;
  }
  return { summary: kept, topics: list.length ? list.join(", ") : null };
}

/** Writes and saves one document's summary. Throws on failure. */
export async function summarizeDocument(documentId: string): Promise<void> {
  const db = getDb();
  const [doc] = await db
    .select({ name: documentsTable.name, status: documentsTable.status })
    .from(documentsTable)
    .where(eq(documentsTable.id, documentId));
  if (!doc || doc.status !== "ready") return;

  const chunks = await db
    .select({
      chunkIndex: chunksTable.chunkIndex,
      content: chunksTable.content,
      pageStart: chunksTable.pageStart,
      pageEnd: chunksTable.pageEnd,
    })
    .from(chunksTable)
    .where(eq(chunksTable.documentId, documentId))
    .orderBy(asc(chunksTable.chunkIndex));
  if (chunks.length === 0) return;

  const settings = await getSettings();
  const limits = await contextLimitsFor(settings);
  // Leaves room for the prompt and the reply, even on an 8K local model.
  const maxChars = Math.min(MAX_SAMPLE_CHARS, Math.floor((limits.windowTokens - 1_500) * 3.5 * 0.6));
  const sample = sampleForSummary(rebuildSegments(chunks).map((s) => s.text), maxChars);

  if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
  const response = await getLlmClient(settings).chat.completions.create({
    model: settings.localLlm?.model ?? settings.openrouterModel,
    temperature: 0.2,
    max_tokens: 1_200, // room for a reasoning model's thinking before the reply
    messages: [
      { role: "system", content: PROMPT },
      { role: "user", content: `Document file name: ${doc.name}\n\n${sample}` },
    ],
  }, BACKGROUND_CALL);
  logApiCall(settings.localLlm ? "local" : "openrouter", "summary", { tokensUsed: response.usage?.total_tokens });

  const reply = response.choices[0]?.message?.content ?? "";
  const { summary, topics } = parseSummaryReply(reply);
  if (!summary) throw new Error("The model returned an empty summary.");

  await db
    .update(documentsTable)
    .set({ summary, summaryTopics: topics, summaryAttemptedAt: new Date() })
    .where(eq(documentsTable.id, documentId));
}
