// Adding one uploaded file to the Shelf: used by the upload area
// (app/api/upload) and by sharing to the app from a phone (app/share).
//
// Only reading the text happens here (seconds, even for big files). OCR,
// describing images, chunking and embedding run in the background worker
// (lib/jobs/worker.ts), so they're not bound by a request's time limit and
// carry on if the browser goes away. The Shelf shows their progress.

import { eq } from "drizzle-orm";
import { getDb, documentsTable } from "@/db";
import { extractText, isSupportedFile } from "./extract-text";
import { pagesNeedingOcr } from "./ocr";
import { enqueueJob } from "@/lib/jobs/queue";
import { describeError } from "@/lib/db-errors";
import { saveOriginalFile } from "./document-files";
import { imageMimeType } from "./vision";

// Each file is read fully into memory, so an unbounded upload could exhaust
// the server's memory. Override with MAX_UPLOAD_MB in .env.local.
export const MAX_UPLOAD_BYTES = (Number(process.env.MAX_UPLOAD_MB) || 25) * 1024 * 1024;

type DocumentRow = typeof documentsTable.$inferSelect;

export type AddUploadResult =
  | { ok: true; document: DocumentRow }
  /** Refused before a document was created. */
  | { ok: false; error: string }
  /** A document was created, then reading the file failed: it's on the Shelf as failed. */
  | { ok: false; error: string; document: DocumentRow };

export async function addUploadedFile(file: File, onDocument?: (doc: DocumentRow) => void): Promise<AddUploadResult> {
  const imageType = imageMimeType(file.name, file.type);
  if (!imageType && !isSupportedFile(file.name, file.type)) {
    return { ok: false, error: `${file.name}: unsupported file type. Use PDF, DOCX, TXT, MD, CSV, or an image (PNG, JPG, WebP).` };
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      error: `${file.name}: ${(file.size / 1024 / 1024).toFixed(1)}MB is over the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB upload limit (MAX_UPLOAD_MB).`,
    };
  }

  const db = getDb();
  const [doc] = await db
    .insert(documentsTable)
    .values({
      name: file.name,
      fileType: file.name.split(".").pop()?.toLowerCase() || "txt",
      status: "queued",
      stage: "queued",
    })
    .returning();
  onDocument?.(doc);

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    if (imageType) {
      // Described and OCR'd in the background worker: both take a while.
      await saveOriginalFile(doc.id, file.name, buffer);
      await enqueueJob({
        type: "ingest",
        documentId: doc.id,
        payload: { pages: null, text: null, image: { mimeType: imageType } },
        file: buffer,
      });
      return { ok: true, document: doc };
    }
    const extracted = await extractText(buffer, file.name, file.type);
    const needsOcr = extracted.pages ? pagesNeedingOcr(extracted.pages).length > 0 : false;
    if (!extracted.text.trim() && !needsOcr) {
      throw new Error("No extractable text was found in this file.");
    }
    await saveOriginalFile(doc.id, file.name, buffer);
    await enqueueJob({
      type: "ingest",
      documentId: doc.id,
      payload: extracted.pages ? { pages: extracted.pages, text: null } : { pages: null, text: extracted.text },
      // The original PDF is only kept when pages must be rendered for OCR.
      file: needsOcr ? buffer : undefined,
    });
    return { ok: true, document: doc };
  } catch (err: any) {
    console.error(`Failed to read ${file.name}:`, err);
    const error = describeError(err, "Processing failed");
    const [failed] = await db
      .update(documentsTable)
      .set({ status: "failed", stage: null, error })
      .where(eq(documentsTable.id, doc.id))
      .returning();
    return { ok: false, error, document: failed };
  }
}
