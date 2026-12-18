import { withActivity } from "@/lib/energy/context";
import { startImageLoop } from "@/lib/rag/document-images";
import { notifyDocumentFinished, notifyMorningIfDue } from "@/lib/notify/events";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, documentsTable } from "@/db";
import { describeError } from "@/lib/db-errors";
import { currentEmbeddingModel, LEGACY_EMBEDDING_MODEL } from "@/lib/rag/embeddings";
import {
  claimNextJob,
  completeJob,
  deferJob,
  documentsWithActiveJobs,
  JobDeferred,
  enqueueJob,
  failJob,
  type Job,
} from "./queue";
import {
  processContextualizeJob,
  processIngestJob,
  processRechunkJob,
  processReembedJob,
  processSummarizeJob,
} from "./processors";
import { DEFAULT_CHUNK_WORDS } from "@/lib/rag/chunk";
import { TEXT_VERSION } from "@/lib/rag/rechunk";
import { tidySummary } from "@/lib/rag/document-summary";
import { prepareIfMorning } from "@/lib/daily/extract";
import { syncGuideDocuments } from "@/lib/docs/guide";
import { passageContextMode } from "@/lib/rag/passage-context";

// The background worker: one loop per server process, started from
// instrumentation.ts when the Next.js server boots (or standalone with
// `npm run worker`). It processes one job at a time, polling the jobs
// table when idle. Needs a long-running server (`npm run dev` /
// `npm start`); on serverless hosts, run `npm run worker` somewhere
// instead.

const IDLE_POLL_MS = 1500;
const ERROR_BACKOFF_MS = 10_000;

export async function processJob(job: Job) {
  if (job.type === "ingest") return processIngestJob(job);
  if (job.type === "reembed") return processReembedJob(job);
  if (job.type === "summarize") return processSummarizeJob(job);
  if (job.type === "contextualize") return processContextualizeJob(job);
  if (job.type === "rechunk") return processRechunkJob(job);
  throw new Error(`Unknown job type: ${job.type}`);
}

/** Runs one job if there is one. Returns whether a job was found. */
export async function runNextJob(): Promise<boolean> {
  const job = await claimNextJob();
  if (!job) return false;

  try {
    await withActivity("documents", () => processJob(job));
    await completeJob(job.id);
    if (job.type === "ingest") void notifyDocumentFinished(job.documentId, null);
  } catch (err) {
    if (err instanceof JobDeferred) {
      await deferJob(job, err.message);
      return true;
    }
    const message = describeError(err, "Processing failed");
    console.error(`Job ${job.id} (${job.type}) failed, attempt ${job.attempts}:`, err);
    const willRetry = await failJob(job, message);
    const db = getDb();
    await db
      .update(documentsTable)
      .set(
        willRetry
          ? { status: "queued", stage: "queued", error: `Retrying after an error: ${message}` }
          : { status: "failed", stage: null, error: message }
      )
      .where(eq(documentsTable.id, job.documentId));
    if (!willRetry && job.type === "ingest") void notifyDocumentFinished(job.documentId, message);
  }
  return true;
}

/**
 * Brings documents in line with the current setup, once per start:
 *  - documents embedded with a different model (including every document
 *    from before the multilingual model) are queued for re-embedding;
 *  - documents left "processing" by the old in-request upload flow, with
 *    no job to finish them, are marked failed instead of spinning forever.
 */
export async function reconcileDocuments() {
  const db = getDb();
  const active = await documentsWithActiveJobs();
  const model = currentEmbeddingModel();

  const stale = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.status, "ready"),
        sql`coalesce(${documentsTable.embeddingModel}, ${LEGACY_EMBEDDING_MODEL}) <> ${model}`
      )
    );
  for (const { id } of stale) {
    if (active.has(id)) continue;
    await enqueueJob({ type: "reembed", documentId: id });
    await db
      .update(documentsTable)
      .set({ status: "queued", stage: "reembedding", progressDone: 0, progressTotal: 0 })
      .where(eq(documentsTable.id, id));
  }

  const orphaned = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(inArray(documentsTable.status, ["processing", "queued"]));
  const orphanIds = orphaned.map((d) => d.id).filter((id) => !active.has(id) && !stale.some((s) => s.id === id));
  if (orphanIds.length) {
    await db
      .update(documentsTable)
      .set({ status: "failed", stage: null, error: "Processing was interrupted. Delete this document and upload it again." })
      .where(inArray(documentsTable.id, orphanIds));
  }

  if (stale.length) console.log(`Queued ${stale.length} document(s) for re-embedding with ${model}.`);

  // Documents from before summaries existed, or whose summary failed more
  // than a day ago (no API key then, model down): queued one job each.
  // The queue runs one job at a time, so this never floods the model.
  const unsummarized = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.status, "ready"),
        isNull(documentsTable.summary),
        sql`(${documentsTable.summaryAttemptedAt} is null or ${documentsTable.summaryAttemptedAt} < now() - interval '1 day')`
      )
    );
  let queuedSummaries = 0;
  const summarizing = new Set<string>();
  for (const { id } of unsummarized) {
    if (active.has(id) || stale.some((s) => s.id === id)) continue;
    await enqueueJob({ type: "summarize", documentId: id });
    summarizing.add(id);
    queuedSummaries++;
  }
  if (queuedSummaries) console.log(`Queued ${queuedSummaries} document(s) for a summary.`);

  // Contextual embeddings (lib/rag/passage-context.ts): documents whose
  // vectors were made with another PASSAGE_CONTEXT setting are embedded
  // again to match it. Quietly: they stay searchable meanwhile.
  const mode = passageContextMode();
  const wanted =
    mode === "off"
      ? sql`coalesce(${documentsTable.embeddingContext}, 'none') <> 'none'`
      : mode === "title"
        ? sql`coalesce(${documentsTable.embeddingContext}, 'none') <> 'title'`
        : sql`(coalesce(${documentsTable.embeddingContext}, 'none') = 'none'
               or (${documentsTable.embeddingContext} = 'title' and ${documentsTable.summary} is not null))`;
  const mismatched = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(and(eq(documentsTable.status, "ready"), eq(documentsTable.embeddingModel, currentEmbeddingModel()), wanted));
  let queuedContext = 0;
  for (const { id } of mismatched) {
    // A document being summarized gets its context embedding after that.
    if (active.has(id) || (mode === "summary" && summarizing.has(id)) || stale.some((s) => s.id === id)) continue;
    await enqueueJob({ type: "contextualize", documentId: id });
    queuedContext++;
  }
  if (queuedContext) console.log(`Queued ${queuedContext} document(s) to embed again (PASSAGE_CONTEXT=${mode}).`);

  // Documents split with another passage size than the current one
  // (lib/rag/rechunk.ts), including all from before it was recorded:
  // re-split quietly, one job each. Not those waiting for a new model's
  // re-embedding or still being processed.
  const resplit = await db
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.status, "ready"),
        eq(documentsTable.embeddingModel, currentEmbeddingModel()),
        or(
          sql`${documentsTable.chunkWords} is distinct from ${DEFAULT_CHUNK_WORDS}`,
          lt(documentsTable.textVersion, TEXT_VERSION)
        )
      )
    );
  let queuedResplit = 0;
  for (const { id } of resplit) {
    if (active.has(id) || stale.some((s) => s.id === id)) continue;
    await enqueueJob({ type: "rechunk", documentId: id });
    queuedResplit++;
  }
  if (queuedResplit) console.log(`Queued ${queuedResplit} document(s) to split again (${DEFAULT_CHUNK_WORDS}-word passages, text version ${TEXT_VERSION}).`);

  // Summaries saved before tidySummary held them to 3 sentences and 8
  // topics: tidied in place, once (a tidy entry is left unchanged).
  const summarized = await db
    .select({ id: documentsTable.id, summary: documentsTable.summary, topics: documentsTable.summaryTopics })
    .from(documentsTable)
    .where(sql`${documentsTable.summary} is not null`);
  let tidied = 0;
  for (const doc of summarized) {
    const next = tidySummary(doc.summary!, doc.topics);
    if (next.summary === doc.summary && next.topics === doc.topics) continue;
    await db
      .update(documentsTable)
      .set({ summary: next.summary, summaryTopics: next.topics })
      .where(eq(documentsTable.id, doc.id));
    tidied++;
  }
  if (tidied) console.log(`Tidied ${tidied} document summar${tidied === 1 ? "y" : "ies"}.`);
}

const DAILY_CHECK_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

declare global {
  // eslint-disable-next-line no-var
  var __readingRoomWorker: Promise<void> | undefined;
}

/** Starts the worker loop once per process (dev hot reloads included). */
export function startWorker() {
  if (globalThis.__readingRoomWorker) return;
  // Document images are described while the app is idle (lib/rag/document-images.ts).
  startImageLoop();
  globalThis.__readingRoomWorker = (async () => {
    let reconciled = false;
    let dailyCheckedAt = 0;
    for (;;) {
      try {
        if (!reconciled) {
          await reconcileDocuments();
          reconciled = true;
          // The app's own guide (docs/guide) on the Shelf. A failure here
          // only means the guide isn't refreshed this start.
          await syncGuideDocuments().catch((err) =>
            console.error("App guide on the Shelf: sync failed:", describeError(err))
          );
        }
        // The daily extract (lib/daily/extract.ts), from the morning on;
        // it runs alongside the queue, not as a job.
        if (Date.now() - dailyCheckedAt > DAILY_CHECK_MS) {
          dailyCheckedAt = Date.now();
          await withActivity("daily", () => prepareIfMorning());
          await notifyMorningIfDue().catch((err) => console.error("Morning notification failed:", describeError(err)));
        }
        const didWork = await runNextJob();
        if (!didWork) await sleep(IDLE_POLL_MS);
      } catch (err) {
        // Usually the database being unreachable or not migrated yet.
        console.error("Background worker error (retrying shortly):", describeError(err));
        await sleep(ERROR_BACKOFF_MS);
      }
    }
  })();
}
