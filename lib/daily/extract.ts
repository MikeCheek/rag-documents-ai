// The daily extract: once a day, one passage from the Shelf, with a short
// explanation and a question written by the model, shown as a card on the
// new-chat screen. A reminder of what's in the library, one idea at a time.
//
// It's prepared ahead: by the background worker from 06:00 in the user's
// time zone (lib/jobs/worker.ts), or when the app is opened earlier. The
// model can take a while (a local one may have to start first), so the
// card never waits on it: until the extract is ready there's no card.

import { and, eq, gte, sql } from "drizzle-orm";
import { getDb, dailyExtractsTable, documentsTable, settingsTable } from "@/db";
import { getLlmClient, BACKGROUND_CALL } from "@/lib/rag/clients";
import { getSettings } from "@/lib/rag/settings";
import { openrouterLimiter } from "@/lib/rag/rate-limiter";
import { logApiCall } from "@/lib/rag/usage";
import { stripThink } from "@/lib/rag/think";
import { joinHyphenated } from "@/lib/rag/document-text";
import { guideDocumentIds } from "@/lib/docs/guide";
import { createReviewCard } from "./review";

/** Hour of the day, in the user's time zone, from which it's prepared. */
export const PREPARE_FROM_HOUR = 6;
/** A failed extract is tried again after this; at most MAX_ATTEMPTS a day. */
const RETRY_MINUTES = 30;
const MAX_ATTEMPTS = 5;
/** A "pending" row older than this was left by a restart. */
const STALE_PENDING_MINUTES = 10;
/** A document shown within this many days is passed over when others qualify. */
const RECENT_DOCUMENT_DAYS = 14;

export type DailyExtract = {
  day: string;
  title: string;
  explanation: string;
  question: string | null;
  passage: string;
  documentId: string | null;
  documentName: string;
  chunkIndex: number | null;
  section: string | null;
  /** Whether it comes back later as a review card. */
  reviewLater: boolean;
};

// ---------------------------------------------------------------- the clock

/** The IANA zone name if the runtime knows it, else null. */
export function validTimeZone(tz: unknown): string | null {
  if (typeof tz !== "string" || !tz || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** Today's date (YYYY-MM-DD) and the hour, in the given zone (server's if null). */
export function localClock(tz: string | null, now = new Date()): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz ?? undefined,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

export async function getTimeZone(): Promise<string | null> {
  const [row] = await getDb().select({ tz: settingsTable.timezone }).from(settingsTable).where(eq(settingsTable.id, 1));
  return validTimeZone(row?.tz);
}

/** Remembers the browser's zone, so the worker prepares on the user's morning. */
export async function saveTimeZone(tz: string): Promise<void> {
  await getDb().update(settingsTable).set({ timezone: tz }).where(eq(settingsTable.id, 1));
}

// ------------------------------------------------------- choosing a passage

const SKIP_SECTION =
  /\b(references?|bibliograph\w*|works cited|acknowledge?ments?|contents|index|appendix|riferimenti|bibliografia|ringraziamenti|indice|sommario|appendice)\b/i;

/**
 * Whether a passage reads as prose worth a card: mostly letters, few
 * numbers, several real sentences, and not a reference list, table of
 * contents, table or page furniture.
 */
export function isGoodPassage(content: string, section: string | null): boolean {
  if (section && SKIP_SECTION.test(section)) return false;
  const text = content.trim();
  if (text.length < 500) return false;
  const chars = text.replace(/\s/g, "");
  const letters = (chars.match(/\p{L}/gu) ?? []).length;
  const digits = (chars.match(/\d/g) ?? []).length;
  if (letters / chars.length < 0.78 || digits / chars.length > 0.06) return false;

  const words = text.split(/\s+/);
  const avg = chars.length / words.length;
  if (avg < 3.5 || avg > 9) return false; // spaced-out letters, or words run together

  const sentences = text.match(/[\p{Ll})\]"”][.!?](?=\s|$)/gu) ?? [];
  if (sentences.length < 3) return false;

  const citations = text.match(/\[\d+(?:[,–-]\s*\d+)*\]|\bet al\.|\bdoi\b|https?:\/\/|\S+@\S+\.\w+/gi) ?? [];
  if (citations.length > 3) return false;

  // Formulas: equals signs, operators and equation numbers like (B.31)
  const math = text.match(/[=∑∏∫≤≥±×√∈∂∇≈≠]|\((?:[A-Z]\.)?\d+\.\d+\)|\([A-Z]\.\d+\)/g) ?? [];
  if (math.length > 6) return false;
  // A glossary with terms run into their definitions ("catalystA substance")
  if ((text.match(/\p{Ll}{3,}\p{Lu}(?=[\p{Ll}\s])/gu) ?? []).length > 2) return false;

  const lines = text.split("\n").filter((l) => l.trim());
  if (lines.filter((l) => l.trim().startsWith("|")).length > 1) return false; // a table
  if (lines.length > 4 && lines.filter((l) => l.trim().split(/\s+/).length <= 4).length / lines.length > 0.4) return false; // a list of headings
  return true;
}

/**
 * How well a passage that passed isGoodPassage reads on its own: plain
 * sentences of ordinary length score higher; numbers, words glued together
 * by the PDF ("bttn2is", "todoor1"), pointers to tables, figures and
 * appendices, and heavy parentheses score lower.
 */
export function readability(content: string): number {
  const text = content.replace(/\s+/g, " ").trim();
  const chars = text.replace(/\s/g, "").length || 1;
  const words = text.split(" ").length;
  const sentences = (text.match(/[\p{Ll})\]"”][.!?](?=\s|$)/gu) ?? []).length || 1;
  const perSentence = words / sentences;

  let score = perSentence >= 10 && perSentence <= 32 ? 1 : 0.5;
  score -= ((text.match(/\d/g) ?? []).length / chars) * 10;
  score -= (text.match(/\p{L}\d+\p{L}|\p{Ll}{2,}\p{Lu}\p{Ll}/gu) ?? []).length * 0.15;
  score -= (text.match(/\b(?:Table|Tab\.|Figure|Fig\.|Appendix|Section|Eq\.|Algorithm)\s*[A-Z]?\d/g) ?? []).length * 0.1;
  score -= Math.max(0, (text.match(/\(/g) ?? []).length - 5) * 0.05;
  return score;
}

/**
 * The passage cut to whole sentences: passages start and end wherever the
 * split fell, often mid-sentence. Cuts only when a sentence boundary is
 * reasonably close to the edge, so the passage keeps most of its text.
 */
export function trimToSentences(content: string): string {
  let text = joinHyphenated(content) // words hyphenated across a line: "sam- pling"
    .replace(/[ \t]+/g, " ").replace(/\s*\n\s*\n\s*/g, "\n\n").replace(/(?<!\n)\n(?!\n)/g, " ").trim();
  const boundary = /[.!?]["”')\]]?\s+(?=["“(\p{Lu}])/gu;

  if (!/^["“(\p{Lu}\d]/u.test(text)) {
    boundary.lastIndex = 0;
    const first = boundary.exec(text);
    if (first && first.index < text.length * 0.4) text = text.slice(first.index + first[0].length);
  }
  if (!/[.!?]["”')\]]?$/.test(text)) {
    let last = -1;
    for (const m of text.matchAll(/[.!?]["”')\]]?(?=\s)/g)) last = (m.index ?? 0) + m[0].length;
    if (last > text.length * 0.6) text = text.slice(0, last);
  }
  return text.trim();
}

type Candidate = {
  documentId: string;
  documentName: string;
  chunkIndex: number;
  section: string | null;
  content: string;
};

/**
 * A random good passage, never one shown before. The document is drawn
 * first, each equally likely, so a 2,000-passage textbook doesn't crowd
 * out the papers; documents shown in the last two weeks are passed over
 * while others remain.
 */
async function pickPassage(): Promise<Candidate | null> {
  const db = getDb();
  const since = new Date(Date.now() - RECENT_DOCUMENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  const recent = new Set(
    (
      await db
        .select({ id: dailyExtractsTable.documentId })
        .from(dailyExtractsTable)
        .where(gte(dailyExtractsTable.day, since))
    ).map((r) => r.id)
  );
  // The app's own guide isn't part of the user's reading.
  const guideIds = await guideDocumentIds();
  const docs = (
    await db
      .select({ id: documentsTable.id })
      .from(documentsTable)
      .where(eq(documentsTable.status, "ready"))
  ).filter((d) => !guideIds.has(d.id));
  const fresh = docs.filter((d) => !recent.has(d.id));
  const order = shuffle(fresh.length ? fresh : docs).concat(fresh.length ? shuffle(docs.filter((d) => recent.has(d.id))) : []);

  for (const doc of order.slice(0, 8)) {
    const rows = (await db.execute(sql`
      select c.document_id as "documentId", d.name as "documentName", c.chunk_index as "chunkIndex",
             c.section, c.content
      from chunks c join documents d on d.id = c.document_id
      where c.document_id = ${doc.id}
        and length(c.content) between 500 and 3000
        and md5(c.content) not in (select md5(passage) from daily_extracts)
      order by random()
      limit 100
    `)) as unknown as Candidate[];
    // The best few of a random sample, so it isn't always the same passage
    const good = rows
      .filter((r) => isGoodPassage(r.content, r.section))
      .map((r) => ({ r, score: readability(r.content) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    if (good.length) return good[Math.floor(Math.random() * good.length)].r;
  }
  return null;
}

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ------------------------------------------------------------- the model

const PROMPT = `You turn one passage from the user's own document library into a short daily read. Reply in the passage's own language, in exactly this format and nothing else:

TITLE: the passage's main idea as a short title, at most 8 words.
EXPLANATION: 2–4 sentences in plain words: what the passage says, and why it matters or where it applies. Stick to the passage and well-established knowledge; don't invent facts about the document.
QUESTION: one short question that makes the reader think about the idea or apply it.
RECALL: one question whose answer is stated in the passage, to check later whether the reader remembers it. It must make sense on its own, without the passage: name the subject instead of saying "the passage" or "the author".
ANSWER: that answer in one or two sentences, taken from the passage.`;

/** Splits the model's reply into its three parts, tolerating format drift. */
export function parseExtractReply(reply: string): {
  title: string;
  explanation: string;
  question: string | null;
  recallQuestion: string | null;
  recallAnswer: string | null;
} | null {
  const text = stripThink(reply).replace(/\*\*/g, "").replace(/^#+\s*/gm, "");
  const field = (name: string, next: string[]) => {
    const stop = next.length ? `(?=\\n\\s*(?:${next.join("|")}):|$)` : "$";
    return text.match(new RegExp(`${name}:\\s*([\\s\\S]*?)${stop}`, "i"))?.[1]?.replace(/\s+/g, " ").trim() || null;
  };
  const all = ["TITLE", "EXPLANATION", "QUESTION", "RECALL", "ANSWER"];
  const others = (name: string) => all.filter((n) => n !== name);
  const title = field("TITLE", others("TITLE"));
  const explanation = field("EXPLANATION", others("EXPLANATION"));
  const question = field("QUESTION", others("QUESTION"));
  const recallQuestion = field("RECALL", others("RECALL"));
  const recallAnswer = field("ANSWER", others("ANSWER"));
  if (!explanation) return null;
  return {
    title: (title ?? explanation.split(/(?<=[.!?])\s/)[0]).replace(/^["“]|["”.]$/g, "").slice(0, 90),
    explanation: explanation.slice(0, 1_000),
    question: question ? question.slice(0, 300) : null,
    // Both or neither: a question without its answer can't be reviewed.
    recallQuestion: recallQuestion && recallAnswer ? recallQuestion.slice(0, 300) : null,
    recallAnswer: recallQuestion && recallAnswer ? recallAnswer.slice(0, 600) : null,
  };
}

async function explain(candidate: Candidate, passage: string) {
  const settings = await getSettings();
  if (!settings.localLlm) await openrouterLimiter.waitForSlot(settings.openrouterPerMinuteCap);
  const response = await getLlmClient(settings).chat.completions.create({
    model: settings.localLlm?.model ?? settings.openrouterModel,
    temperature: 0.4,
    max_tokens: 2_000, // room for a reasoning model's thinking before the reply
    messages: [
      { role: "system", content: PROMPT },
      {
        role: "user",
        content: `Document: ${candidate.documentName}${candidate.section ? `\nSection: ${candidate.section}` : ""}\n\nPassage:\n${passage}`,
      },
    ],
  }, BACKGROUND_CALL);
  logApiCall(settings.localLlm ? "local" : "openrouter", "daily_extract", { tokensUsed: response.usage?.total_tokens });
  const parsed = parseExtractReply(response.choices[0]?.message?.content ?? "");
  if (!parsed) throw new Error("The model's reply had no explanation.");
  return parsed;
}

// ------------------------------------------------------------ preparation

declare global {
  // eslint-disable-next-line no-var
  var __dailyExtractRun: Promise<void> | undefined;
}

/**
 * Makes sure the day's extract exists, writing it if needed. One run at a
 * time per process; a failure is kept on the row and retried later.
 */
export function prepareDailyExtract(day: string): Promise<void> {
  if (globalThis.__dailyExtractRun) return globalThis.__dailyExtractRun;
  globalThis.__dailyExtractRun = (async () => {
    try {
      await prepare(day);
    } catch (err) {
      console.error("Daily extract:", err instanceof Error ? err.message : err);
    }
  })().finally(() => {
    globalThis.__dailyExtractRun = undefined;
  });
  return globalThis.__dailyExtractRun;
}

/** Whether a row still needs work now. */
export function needsWork(
  row: { status: string; attempts: number; attemptedAt: Date | null } | undefined,
  now = new Date()
): boolean {
  if (!row) return true;
  if (row.status === "ready" || row.attempts >= MAX_ATTEMPTS) return false;
  const minutes = row.attemptedAt ? (now.getTime() - row.attemptedAt.getTime()) / 60_000 : Infinity;
  return minutes >= (row.status === "pending" ? STALE_PENDING_MINUTES : RETRY_MINUTES);
}

async function prepare(day: string) {
  const db = getDb();
  const [row] = await db.select().from(dailyExtractsTable).where(eq(dailyExtractsTable.day, day));
  if (!needsWork(row)) return;

  // A retry keeps the passage already chosen for the day.
  const candidate: Candidate | null = row
    ? {
        documentId: row.documentId ?? "",
        documentName: row.documentName,
        chunkIndex: row.chunkIndex ?? 0,
        section: row.section,
        content: row.passage,
      }
    : await pickPassage();
  if (!candidate) return; // an empty Shelf, or nothing that reads as prose
  const passage = row ? row.passage : trimToSentences(candidate.content);

  const claim = {
    status: "pending",
    error: null,
    attempts: (row?.attempts ?? 0) + 1,
    attemptedAt: new Date(),
  };
  if (row) {
    await db.update(dailyExtractsTable).set(claim).where(eq(dailyExtractsTable.day, day));
  } else {
    const inserted = await db
      .insert(dailyExtractsTable)
      .values({
        day,
        documentId: candidate.documentId,
        documentName: candidate.documentName,
        chunkIndex: candidate.chunkIndex,
        section: candidate.section,
        passage,
        ...claim,
      })
      .onConflictDoNothing()
      .returning({ day: dailyExtractsTable.day });
    if (inserted.length === 0) return; // another process got there first
  }

  try {
    const { title, explanation, question, recallQuestion, recallAnswer } = await explain(candidate, passage);
    await db
      .update(dailyExtractsTable)
      .set({ status: "ready", title, explanation, question, recallQuestion, recallAnswer, error: null })
      .where(eq(dailyExtractsTable.day, day));
    await createReviewCard(day);
    console.log(`Daily extract for ${day}: "${title}" from ${candidate.documentName}.`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(dailyExtractsTable)
      .set({ status: "failed", error: message.slice(0, 500) })
      .where(eq(dailyExtractsTable.day, day));
    throw err;
  }
}

/** Called from the worker loop: prepares today's extract from the morning on. */
export async function prepareIfMorning(): Promise<void> {
  const { day, hour } = localClock(await getTimeZone());
  if (hour < PREPARE_FROM_HOUR) return;
  const [row] = await getDb()
    .select({ status: dailyExtractsTable.status, attempts: dailyExtractsTable.attempts, attemptedAt: dailyExtractsTable.attemptedAt })
    .from(dailyExtractsTable)
    .where(eq(dailyExtractsTable.day, day));
  if (!needsWork(row)) return;
  const [doc] = await getDb().select({ id: documentsTable.id }).from(documentsTable).where(eq(documentsTable.status, "ready")).limit(1);
  if (!doc) return;
  void prepareDailyExtract(day); // not awaited: the job queue keeps running
}

/** The day's extract for the card, if it's ready and wasn't dismissed. */
export async function readDailyExtract(day: string): Promise<{ extract: DailyExtract | null; status: string }> {
  const [row] = await getDb().select().from(dailyExtractsTable).where(eq(dailyExtractsTable.day, day));
  if (!row) return { extract: null, status: "none" };
  if (row.status !== "ready" || !row.explanation) return { extract: null, status: row.status };
  if (row.dismissedAt) return { extract: null, status: "dismissed" };
  return {
    status: "ready",
    extract: {
      day: row.day,
      title: row.title ?? "",
      explanation: row.explanation,
      question: row.question,
      passage: row.passage,
      documentId: row.documentId,
      documentName: row.documentName,
      chunkIndex: row.chunkIndex,
      section: row.section,
      reviewLater: !!row.recallQuestion,
    },
  };
}

export async function dismissDailyExtract(day: string): Promise<void> {
  await getDb()
    .update(dailyExtractsTable)
    .set({ dismissedAt: new Date() })
    .where(and(eq(dailyExtractsTable.day, day), sql`${dailyExtractsTable.dismissedAt} is null`));
}
