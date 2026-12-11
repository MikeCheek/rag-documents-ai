import { describeImage, imageDocumentText, localVisionUrl, ocrImage, visionAvailable } from "@/lib/rag/vision";
import { getSettings } from "@/lib/rag/settings";
import { asc, eq } from "drizzle-orm";
import { getDb, chunksTable, documentsTable } from "@/db";
import { chunkPages, chunkTextWithSections, DEFAULT_CHUNK_WORDS, type PagedChunk } from "@/lib/rag/chunk";
import { currentEmbeddingModel, generateEmbeddings } from "@/lib/rag/embeddings";
import { computeCentroid } from "@/lib/rag/clustering";
import { detectLanguage } from "@/lib/rag/language";
import { ocrPdfPages, pagesNeedingOcr } from "@/lib/rag/ocr";
import { enqueueJob, JobDeferred, saveJobProgress, touchJob, type Job } from "./queue";
import { summarizeDocument } from "@/lib/rag/document-summary";
import { contextHeader, passageContextMode, withContext } from "@/lib/rag/passage-context";
import { carryUsage, loadSourceText, prepareForIndexing, TEXT_VERSION } from "@/lib/rag/rechunk";

const EMBED_BATCH = 16;

type Stage = "queued" | "ocr" | "describing" | "embedding" | "reembedding";

async function setProgress(job: Job, stage: Stage, done: number, total: number) {
  const db = getDb();
  await db
    .update(documentsTable)
    .set({ status: "processing", stage, progressDone: done, progressTotal: total, error: null })
    .where(eq(documentsTable.id, job.documentId));
  await touchJob(job.id);
}

async function embedWithProgress(job: Job, stage: Stage, texts: string[]): Promise<number[][]> {
  const embeddings: number[][] = [];
  await setProgress(job, stage, 0, texts.length);
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    embeddings.push(...(await generateEmbeddings(texts.slice(i, i + EMBED_BATCH), "passage")));
    await setProgress(job, stage, embeddings.length, texts.length);
  }
  return embeddings;
}

/** Language from a sample spread across the document, not just its start. */
function sampleForLanguage(parts: string[]): string {
  const step = Math.max(1, Math.floor(parts.length / 20));
  return parts.filter((_, i) => i % step === 0).join(" ").slice(0, 20_000);
}

/**
 * Ingests an uploaded document: OCRs PDF pages without a text layer,
 * detects the language, chunks, embeds, and stores everything. Safe to
 * re-run after a failure: existing chunks are replaced, not duplicated.
 */
/** An image's searchable text: the vision model's description, and any text OCR finds in it. */
async function readImage(job: Job, mimeType: string, image: Buffer): Promise<string> {
  await setProgress(job, "describing", 0, 0);
  const [doc] = await getDb()
    .select({ name: documentsTable.name })
    .from(documentsTable)
    .where(eq(documentsTable.id, job.documentId));
  const fileName = doc?.name ?? "image";

  let description: string | null = null;
  let visionError: string | null = null;
  const settings = await getSettings();
  if (visionAvailable() || (await localVisionUrl(settings))) {
    try {
      // Cloud first; past its limit, the local model (minutes per image).
      description = (await describeImage(image, mimeType, { kind: "shelf", fileName }, settings)).text;
    } catch (err: any) {
      const status = Number(err?.status);
      // Neither is free right now: wait for one instead of using up the
      // job's attempts.
      if (status === 429 || status >= 500) {
        throw new JobDeferred(`Waiting for a vision model to be free: ${err?.message ?? err}`);
      }
      visionError = err?.message ?? String(err);
      console.error(`Couldn't describe ${fileName}:`, err);
    }
  }
  let ocrText = "";
  try {
    ocrText = await ocrImage(image);
  } catch (err) {
    console.error(`OCR failed on ${fileName}:`, err);
  }

  const text = imageDocumentText(description, ocrText);
  if (!text) {
    throw new Error(
      !visionAvailable()
        ? "No text found in this image, and describing images needs an OpenRouter key (OPENROUTER_API_KEY)."
        : `No text found in this image, and the vision model couldn't describe it${visionError ? `: ${visionError}` : "."}`
    );
  }
  // A failed description is worth retrying (rate limits, a busy free model)
  // rather than settling for a few words of OCR.
  if (!description && visionError) throw new Error(`The vision model couldn't describe this image: ${visionError}`);
  return text;
}

export async function processIngestJob(job: Job) {
  if (!job.payload) throw new Error("This upload's extracted text is no longer available; upload it again.");
  let pages = job.payload.pages ? [...job.payload.pages] : null;
  let text = job.payload.text ?? "";

  if (job.payload.image && job.file && !text) {
    text = await readImage(job, job.payload.image.mimeType, job.file);
    // Kept, so a retry after a failed embedding doesn't call the vision model again.
    await saveJobProgress(job.id, { pages: null, text });
  }

  if (pages && job.file) {
    const toOcr = pagesNeedingOcr(pages);
    if (toOcr.length > 0) {
      await setProgress(job, "ocr", 0, toOcr.length);
      const recognized = await ocrPdfPages(new Uint8Array(job.file), toOcr, (done, total) =>
        setProgress(job, "ocr", done, total)
      );
      pages = pages.map((p, i) => recognized.get(i + 1) ?? p);
      // Keep the OCR result: if embedding fails and the job is retried,
      // it starts from the recognized text instead of OCRing again.
      await saveJobProgress(job.id, { pages, text: null });
    }
  }
  if (pages) text = pages.join("\n\n");
  ({ pages, text } = prepareForIndexing({ pages, text }));

  if (!text.trim()) {
    throw new Error(
      pages ? "No text found in this PDF, even with OCR." : "No extractable text was found in this file."
    );
  }

  const chunks: PagedChunk[] = pages
    ? chunkPages(pages)
    : chunkTextWithSections(text);
  if (chunks.length === 0) throw new Error("Text extraction produced no chunks.");

  const language = detectLanguage(sampleForLanguage(chunks.map((c) => c.content)));
  const db = getDb();
  const [doc] = await db
    .select({ name: documentsTable.name, summary: documentsTable.summary })
    .from(documentsTable)
    .where(eq(documentsTable.id, job.documentId));
  const context = contextHeader(doc ?? { name: "" });
  const embeddings = await embedWithProgress(job, "embedding", withContext(context.header, chunks));

  await db.transaction(async (tx) => {
    await tx.delete(chunksTable).where(eq(chunksTable.documentId, job.documentId));
    for (let i = 0; i < chunks.length; i += 200) {
      await tx.insert(chunksTable).values(
        chunks.slice(i, i + 200).map((chunk, j) => ({
          documentId: job.documentId,
          chunkIndex: i + j,
          content: chunk.content,
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
          section: chunk.section ?? null,
          tsConfig: language,
          embedding: embeddings[i + j],
        }))
      );
    }
    await tx
      .update(documentsTable)
      .set({
        status: "ready",
        stage: null,
        progressDone: 0,
        progressTotal: 0,
        error: null,
        chunkCount: chunks.length,
        charCount: text.trim().length,
        centroidEmbedding: computeCentroid(embeddings),
        language,
        embeddingModel: currentEmbeddingModel(),
        embeddingContext: context.kind,
        chunkWords: DEFAULT_CHUNK_WORDS,
        textVersion: TEXT_VERSION,
      })
      .where(eq(documentsTable.id, job.documentId));
  });

  // The catalogue entry is written next, as its own job: the document is
  // already usable, and a summary failure mustn't undo that.
  await enqueueJob({ type: "summarize", documentId: job.documentId });
}

/**
 * Writes a document's summary (lib/rag/document-summary.ts). Never
 * throws: the document is ready either way, and a failed job would mark
 * it failed. A failure is recorded as an attempt, retried a day later.
 */
export async function processSummarizeJob(job: Job) {
  try {
    await summarizeDocument(job.documentId);
    // With PASSAGE_CONTEXT=summary, the passages are embedded again with the
    // new summary (quietly: the document stays searchable meanwhile).
    if (passageContextMode() === "summary") {
      await enqueueJob({ type: "contextualize", documentId: job.documentId });
    }
  } catch (err) {
    // The model being stopped, restarting or overloaded says nothing about
    // the document: try again shortly instead of giving up for a day.
    if (isModelUnavailable(err)) {
      throw new JobDeferred(`Model unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
    console.error(`Couldn't summarize document ${job.documentId}:`, err);
    await getDb()
      .update(documentsTable)
      .set({ summaryAttemptedAt: new Date() })
      .where(eq(documentsTable.id, job.documentId));
  }
}

/**
 * Whether an LLM call failed because the server can't take requests right
 * now, rather than because of the request: connection refused or reset,
 * a timeout, Local AI Lab's 409 "Start the language model first", rate
 * limits and gateway errors.
 */
export function isModelUnavailable(err: unknown): boolean {
  const e = err as { status?: number; code?: string; cause?: { code?: string }; name?: string; message?: string };
  if (typeof e?.status === "number") return [408, 409, 425, 429, 500, 502, 503, 504].includes(e.status);
  const code = e?.code ?? e?.cause?.code;
  if (code && ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(code)) {
    return true;
  }
  return /APIConnection(Timeout)?Error/.test(e?.name ?? "") || /fetch failed|socket hang up/i.test(e?.message ?? "");
}

/**
 * Re-embeds an existing document's chunks with the current model (after
 * EMBEDDING_MODEL changes, or for documents from before the multilingual
 * model), and re-detects its language so keyword search stems it
 * correctly. The text and chunk boundaries are kept as they are.
 */
export async function processReembedJob(job: Job) {
  const db = getDb();
  const chunks = await db
    .select({ id: chunksTable.id, content: chunksTable.content, section: chunksTable.section })
    .from(chunksTable)
    .where(eq(chunksTable.documentId, job.documentId))
    .orderBy(asc(chunksTable.chunkIndex));

  const language = detectLanguage(sampleForLanguage(chunks.map((c) => c.content)));
  const [doc] = await db
    .select({ name: documentsTable.name, summary: documentsTable.summary })
    .from(documentsTable)
    .where(eq(documentsTable.id, job.documentId));
  const context = contextHeader(doc ?? { name: "" });
  const embeddings = await embedWithProgress(job, "reembedding", withContext(context.header, chunks));

  await db.transaction(async (tx) => {
    for (let i = 0; i < chunks.length; i++) {
      await tx
        .update(chunksTable)
        .set({ embedding: embeddings[i], tsConfig: language })
        .where(eq(chunksTable.id, chunks[i].id));
    }
    await tx
      .update(documentsTable)
      .set({
        status: "ready",
        stage: null,
        progressDone: 0,
        progressTotal: 0,
        error: null,
        centroidEmbedding: embeddings.length ? computeCentroid(embeddings) : null,
        language,
        embeddingModel: currentEmbeddingModel(),
        embeddingContext: context.kind,
      })
      .where(eq(documentsTable.id, job.documentId));
  });
}

/**
 * Embeds a ready document's passages again with its context header
 * (lib/rag/passage-context.ts), after its summary is written or for
 * documents from before contextual embeddings. Unlike re-embedding for a
 * new model, the old vectors are still valid meanwhile, so the document
 * stays "ready" and searchable throughout; the new vectors replace the old
 * in one transaction.
 */
export async function processContextualizeJob(job: Job) {
  const db = getDb();
  const [doc] = await db
    .select({
      name: documentsTable.name,
      summary: documentsTable.summary,
      status: documentsTable.status,
      embeddingModel: documentsTable.embeddingModel,
    })
    .from(documentsTable)
    .where(eq(documentsTable.id, job.documentId));
  // Deleted, failed, or about to be re-embedded for a new model anyway.
  // (Also runs with PASSAGE_CONTEXT=off, to put plain vectors back.)
  if (!doc || doc.status !== "ready" || doc.embeddingModel !== currentEmbeddingModel()) return;

  const chunks = await db
    .select({ id: chunksTable.id, content: chunksTable.content, section: chunksTable.section })
    .from(chunksTable)
    .where(eq(chunksTable.documentId, job.documentId))
    .orderBy(asc(chunksTable.chunkIndex));
  const context = contextHeader(doc);
  const texts = withContext(context.header, chunks);
  const embeddings: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    embeddings.push(...(await generateEmbeddings(texts.slice(i, i + EMBED_BATCH), "passage")));
    await touchJob(job.id);
  }

  await db.transaction(async (tx) => {
    for (let i = 0; i < chunks.length; i++) {
      await tx.update(chunksTable).set({ embedding: embeddings[i] }).where(eq(chunksTable.id, chunks[i].id));
    }
    await tx
      .update(documentsTable)
      .set({
        centroidEmbedding: embeddings.length ? computeCentroid(embeddings) : null,
        embeddingContext: context.kind,
      })
      .where(eq(documentsTable.id, job.documentId));
  });
}

/**
 * Splits a ready document again into passages of the current size
 * (lib/rag/rechunk.ts) and embeds them. The old passages stay searchable
 * until the new ones replace them in one transaction, so the document is
 * never unavailable; its summary is kept.
 */
export async function processRechunkJob(job: Job) {
  const db = getDb();
  const [doc] = await db
    .select({
      name: documentsTable.name,
      summary: documentsTable.summary,
      status: documentsTable.status,
      embeddingModel: documentsTable.embeddingModel,
    })
    .from(documentsTable)
    .where(eq(documentsTable.id, job.documentId));
  // Deleted, failed, or waiting to be re-embedded for a new model (that
  // job keeps the old split; this one is queued again on the next start).
  if (!doc || doc.status !== "ready" || doc.embeddingModel !== currentEmbeddingModel()) return;

  const loaded = await loadSourceText(job.documentId);
  const source = { ...loaded, ...prepareForIndexing(loaded) };
  const chunks: PagedChunk[] = source.pages ? chunkPages(source.pages) : chunkTextWithSections(source.text);
  if (chunks.length === 0) return; // nothing to split: keep what's there

  const language = detectLanguage(sampleForLanguage(chunks.map((c) => c.content)));
  const context = contextHeader(doc);
  // Quietly, as for contextual embeddings: the document stays "ready".
  const texts = withContext(context.header, chunks);
  const embeddings: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    embeddings.push(...(await generateEmbeddings(texts.slice(i, i + EMBED_BATCH), "passage")));
    await touchJob(job.id);
  }
  const usage = carryUsage(source.oldChunks, chunks.map((c) => c.content));

  await db.transaction(async (tx) => {
    await tx.delete(chunksTable).where(eq(chunksTable.documentId, job.documentId));
    for (let i = 0; i < chunks.length; i += 200) {
      await tx.insert(chunksTable).values(
        chunks.slice(i, i + 200).map((chunk, j) => ({
          documentId: job.documentId,
          chunkIndex: i + j,
          content: chunk.content,
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
          section: chunk.section ?? null,
          tsConfig: language,
          embedding: embeddings[i + j],
          usageCount: usage[i + j],
        }))
      );
    }
    await tx
      .update(documentsTable)
      .set({
        chunkCount: chunks.length,
        charCount: source.text.trim().length,
        centroidEmbedding: computeCentroid(embeddings),
        language,
        embeddingContext: context.kind,
        chunkWords: DEFAULT_CHUNK_WORDS,
        textVersion: TEXT_VERSION,
      })
      .where(eq(documentsTable.id, job.documentId));
  });
  console.log(`Re-split ${doc.name} into ${chunks.length} passages (from its ${source.from === "file" ? "original file" : "stored passages"}).`);
}
