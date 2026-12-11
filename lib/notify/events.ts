// What the app notifies about (lib/notify/push.ts sends it).

import { and, eq, isNull } from "drizzle-orm";
import { getDb, dailyExtractsTable, documentsTable } from "@/db";
import { getSettings } from "@/lib/rag/settings";
import { getTimeZone, localClock } from "@/lib/daily/extract";
import { dueReviewCards } from "@/lib/daily/review";
import { guideDocumentIds } from "@/lib/docs/guide";
import { notifyAll, subscriptionCount } from "./push";

/** A document added to the Shelf finished indexing, or gave up. Not for the app's own guides. */
export async function notifyDocumentFinished(documentId: string, error: string | null): Promise<void> {
  try {
    if (!(await getSettings()).notifyDocuments) return;
    if ((await guideDocumentIds()).has(documentId)) return;
    if ((await subscriptionCount()) === 0) return;
    const [doc] = await getDb()
      .select({ name: documentsTable.name, chunkCount: documentsTable.chunkCount })
      .from(documentsTable)
      .where(eq(documentsTable.id, documentId));
    if (!doc) return;
    await notifyAll(
      error
        ? { title: "Couldn't add to your Shelf", body: `${doc.name}: ${error}`, url: "/shelf", tag: `doc-${documentId}` }
        : { title: "Added to your Shelf", body: doc.name, url: `/shelf/${documentId}`, tag: `doc-${documentId}` }
    );
  } catch (err) {
    console.error("Document notification failed:", err);
  }
}

/** The morning notification: today's extract and the review cards due, once a day from the chosen hour. */
export async function notifyMorningIfDue(now = new Date()): Promise<void> {
  const settings = await getSettings();
  if (!settings.notifyDaily) return;
  const { day, hour } = localClock(await getTimeZone(), now);
  if (hour < settings.notifyHour) return;
  const db = getDb();
  const [extract] = await db
    .select({ title: dailyExtractsTable.title, status: dailyExtractsTable.status, dismissedAt: dailyExtractsTable.dismissedAt })
    .from(dailyExtractsTable)
    .where(and(eq(dailyExtractsTable.day, day), isNull(dailyExtractsTable.notifiedAt)));
  if (!extract || extract.status !== "ready" || extract.dismissedAt) return;
  if ((await subscriptionCount()) === 0) return;

  // Marked first, so a slow push service can't cause a second notification.
  await db.update(dailyExtractsTable).set({ notifiedAt: new Date() }).where(eq(dailyExtractsTable.day, day));
  const { due } = await dueReviewCards(day, 1);
  await notifyAll({
    title: "Today's extract",
    body: morningBody(extract.title, due),
    url: "/",
    tag: "daily",
  });
}

export function morningBody(title: string | null, dueCards: number): string {
  const cards = dueCards > 0 ? ` · ${dueCards} review card${dueCards === 1 ? "" : "s"} due` : "";
  return `${title?.trim() || "A passage from your Shelf"}${cards}`;
}
