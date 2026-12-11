// Spaced review of the daily extracts. Each extract comes with a recall
// question whose answer is in its passage; the passage then comes back as
// a review card: the next day, then after 3, 7, 16, 35 and 90 days as long
// as it's remembered, and back to the next day when it isn't. Reading one
// idea is easy to forget; being asked about it a few times, at growing
// intervals, is what makes it stick.

import { and, asc, eq, lte, sql } from "drizzle-orm";
import { getDb, dailyExtractsTable, reviewCardsTable } from "@/db";

/** Days until the next review, by step. Step 0 is a new or missed card. */
export const INTERVALS = [1, 3, 7, 16, 35, 90];

export type ReviewResult = "got" | "missed";

export type ReviewCard = {
  id: number;
  question: string;
  answer: string;
  passage: string;
  documentId: string | null;
  documentName: string;
  chunkIndex: number | null;
  step: number;
  reviews: number;
};

/** YYYY-MM-DD plus n days (calendar arithmetic, no time zone involved). */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The card's step and next due day after a review on `today`. */
export function nextReview(step: number, result: ReviewResult, today: string): { step: number; dueDay: string } {
  const next = result === "got" ? Math.min(step + 1, INTERVALS.length - 1) : 0;
  return { step: next, dueDay: addDays(today, INTERVALS[next]) };
}

/** Adds the card for a day's extract, due the day after. Does nothing without a recall question. */
export async function createReviewCard(day: string): Promise<void> {
  const db = getDb();
  const [e] = await db.select().from(dailyExtractsTable).where(eq(dailyExtractsTable.day, day));
  if (!e?.recallQuestion || !e.recallAnswer) return;
  await db
    .insert(reviewCardsTable)
    .values({
      extractDay: day,
      documentId: e.documentId,
      documentName: e.documentName,
      chunkIndex: e.chunkIndex,
      passage: e.passage,
      question: e.recallQuestion,
      answer: e.recallAnswer,
      dueDay: addDays(day, INTERVALS[0]),
    })
    .onConflictDoNothing();
}

/** Cards due on or before `today`, oldest due first, and how many there are. */
export async function dueReviewCards(today: string, limit = 20): Promise<{ cards: ReviewCard[]; due: number }> {
  const db = getDb();
  const rows = await db
    .select()
    .from(reviewCardsTable)
    .where(lte(reviewCardsTable.dueDay, today))
    .orderBy(asc(reviewCardsTable.dueDay), asc(reviewCardsTable.id))
    .limit(limit);
  const [{ due }] = await db
    .select({ due: sql<number>`count(*)::int` })
    .from(reviewCardsTable)
    .where(lte(reviewCardsTable.dueDay, today));
  return {
    due,
    cards: rows.map((r) => ({
      id: r.id,
      question: r.question,
      answer: r.answer,
      passage: r.passage,
      documentId: r.documentId,
      documentName: r.documentName,
      chunkIndex: r.chunkIndex,
      step: r.step,
      reviews: r.reviews,
    })),
  };
}

/** Records a review and schedules the next one. Returns the new due day, or null if the card is gone. */
export async function recordReview(id: number, result: ReviewResult, today: string): Promise<string | null> {
  const db = getDb();
  const [card] = await db.select().from(reviewCardsTable).where(eq(reviewCardsTable.id, id));
  if (!card) return null;
  const next = nextReview(card.step, result, today);
  await db
    .update(reviewCardsTable)
    .set({
      step: next.step,
      dueDay: next.dueDay,
      reviews: card.reviews + 1,
      lapses: card.lapses + (result === "missed" ? 1 : 0),
      lastResult: result,
      lastReviewedAt: new Date(),
    })
    .where(and(eq(reviewCardsTable.id, id)));
  return next.dueDay;
}
