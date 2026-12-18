// Images inside documents: figures, charts, photos and diagrams in PDFs and
// Word files. They're pulled out of each document's original file, then
// described one at a time by the local vision model (Local AI Lab's
// /vision/v1, on the CPU: minutes per image) while the app is idle. The
// description is embedded, so the agent's find_images tool can find an
// image by what it shows and put it in an answer.
//
// Only the local model is used here, never the cloud one: this is
// unattended background work, and the cloud's free daily allowance is kept
// for questions.

import { withActivity } from "@/lib/energy/context";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { getDb, documentFilesTable, documentImagesTable, documentsTable, jobsTable } from "@/db";
import { generateEmbedding, generateEmbeddings } from "./embeddings";
import { getSettings } from "./settings";
import { describeImage, localVisionUrl } from "./vision";
import { msSinceActivity } from "@/lib/activity";

/** Quiet time before describing starts, and the most images kept per document. */
export const IDLE_BEFORE_MS = 10 * 60_000;
export const MAX_IMAGES_PER_DOCUMENT = 40;
const MAX_ATTEMPTS = 3;
const MAX_SIDE = 1600;

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * Whether an image is worth describing: big enough to be a figure, not a
 * line, rule or icon.
 */
export function worthKeeping(width: number, height: number): boolean {
  if (width < 120 || height < 120) return false;
  if (width * height < 40_000) return false;
  const ratio = Math.max(width, height) / Math.min(width, height);
  return ratio <= 8;
}

/** pdf.js pixel data (1, 3 or 4 channels) as RGBA. */
export function toRgba(data: Uint8ClampedArray, width: number, height: number, channels: 1 | 3 | 4): Uint8ClampedArray {
  if (channels === 4) return data;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const k = i * 4;
    if (channels === 1) {
      out[k] = out[k + 1] = out[k + 2] = data[j];
    } else {
      out[k] = data[j];
      out[k + 1] = data[j + 1];
      out[k + 2] = data[j + 2];
    }
    out[k + 3] = 255;
  }
  return out;
}

type Extracted = { page: number | null; png: Buffer; width: number; height: number };

/** Draws onto a canvas no larger than MAX_SIDE and encodes as PNG. */
async function encode(
  draw: (ctx: any, w: number, h: number) => void,
  width: number,
  height: number
): Promise<{ png: Buffer; width: number; height: number }> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = createCanvas(w, h);
  draw(canvas.getContext("2d"), w, h);
  return { png: canvas.toBuffer("image/png"), width: w, height: h };
}

async function pdfImages(data: Buffer): Promise<Extracted[]> {
  const { getDocumentProxy, extractImages } = await import("unpdf");
  const { createCanvas } = await import("@napi-rs/canvas");
  const pdf = await getDocumentProxy(new Uint8Array(data));
  const out: Extracted[] = [];
  try {
    for (let page = 1; page <= pdf.numPages && out.length < MAX_IMAGES_PER_DOCUMENT; page++) {
      let images: Awaited<ReturnType<typeof extractImages>> = [];
      try {
        images = await extractImages(pdf, page);
      } catch {
        continue; // One unreadable page doesn't stop the rest.
      }
      for (const img of images) {
        if (out.length >= MAX_IMAGES_PER_DOCUMENT) break;
        if (!worthKeeping(img.width, img.height)) continue;
        const rgba = toRgba(img.data, img.width, img.height, img.channels);
        const full = createCanvas(img.width, img.height);
        const fctx = full.getContext("2d");
        const imageData = fctx.createImageData(img.width, img.height);
        imageData.data.set(rgba);
        fctx.putImageData(imageData, 0, 0);
        const encoded = await encode((ctx, w, h) => ctx.drawImage(full, 0, 0, w, h), img.width, img.height);
        out.push({ page, ...encoded });
      }
    }
  } finally {
    await pdf.cleanup().catch(() => {});
  }
  return out;
}

async function docxImages(data: Buffer): Promise<Extracted[]> {
  const JSZip = (await import("jszip")).default;
  const { loadImage } = await import("@napi-rs/canvas");
  const zip = await JSZip.loadAsync(data);
  const media = Object.keys(zip.files)
    .filter((n) => /^word\/media\/.+\.(png|jpe?g|webp|gif|bmp)$/i.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const out: Extracted[] = [];
  for (const name of media) {
    if (out.length >= MAX_IMAGES_PER_DOCUMENT) break;
    try {
      const img = await loadImage(await zip.files[name].async("nodebuffer"));
      if (!worthKeeping(img.width, img.height)) continue;
      const encoded = await encode((ctx, w, h) => ctx.drawImage(img, 0, 0, w, h), img.width, img.height);
      out.push({ page: null, ...encoded });
    } catch {
      // Formats the canvas can't read (EMF, WMF) are skipped.
    }
  }
  return out;
}

/** Pulls the images out of one document's original file and queues them. Returns how many were added. */
export async function extractDocumentImages(documentId: string): Promise<number> {
  const db = getDb();
  const [file] = await db
    .select({ data: documentFilesTable.data, mimeType: documentFilesTable.mimeType })
    .from(documentFilesTable)
    .where(eq(documentFilesTable.documentId, documentId));
  let images: Extracted[] = [];
  if (file?.mimeType === "application/pdf") images = await pdfImages(file.data);
  else if (file?.mimeType === DOCX_MIME) images = await docxImages(file.data);

  let added = 0;
  const seen = new Set<string>();
  for (const [idx, img] of images.entries()) {
    const sha256 = createHash("sha256").update(img.png).digest("hex");
    // The same logo on every page is stored once.
    if (seen.has(sha256)) continue;
    seen.add(sha256);
    const rows = await db
      .insert(documentImagesTable)
      .values({
        documentId,
        page: img.page,
        idx,
        mimeType: "image/png",
        width: img.width,
        height: img.height,
        data: img.png,
        sha256,
      })
      .onConflictDoNothing()
      .returning({ id: documentImagesTable.id });
    added += rows.length;
  }
  await db.update(documentsTable).set({ imagesCheckedAt: new Date() }).where(eq(documentsTable.id, documentId));
  return added;
}

/** Images still waiting for a description, for the background-work panel. */
export async function pendingImageCount(): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(documentImagesTable)
    .where(eq(documentImagesTable.status, "pending"));
  return row?.n ?? 0;
}

async function queueIsEmpty(): Promise<boolean> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(jobsTable)
    .where(inArray(jobsTable.status, ["queued", "running"]));
  return (row?.n ?? 0) === 0;
}

export type FoundImage = {
  document: string;
  page: number | null;
  description: string;
  similarity: number;
  /** Shows the image in an answer. */
  markdown: string;
};

/** Described images closest in meaning to the query. */
export async function searchDocumentImages(
  query: string,
  { limit = 3, documentIds }: { limit?: number; documentIds?: string[] } = {}
): Promise<FoundImage[]> {
  const vector = await generateEmbedding(query);
  const literal = `[${vector.join(",")}]`;
  const distance = sql<number>`${documentImagesTable.embedding} <=> ${literal}::vector`;
  const rows = await getDb()
    .select({
      id: documentImagesTable.id,
      documentId: documentImagesTable.documentId,
      page: documentImagesTable.page,
      description: documentImagesTable.description,
      name: documentsTable.name,
      distance: distance.mapWith(Number),
    })
    .from(documentImagesTable)
    .innerJoin(documentsTable, eq(documentsTable.id, documentImagesTable.documentId))
    .where(
      and(
        eq(documentImagesTable.status, "done"),
        documentIds?.length ? inArray(documentImagesTable.documentId, documentIds) : undefined
      )
    )
    .orderBy(distance)
    .limit(limit);
  return rows
    .map((r) => ({
      document: r.name,
      page: r.page,
      description: r.description ?? "",
      similarity: Math.round((1 - r.distance) * 1000) / 1000,
      markdown: imageMarkdown(r.documentId, r.id, r.name, r.page),
    }))
    // e5 similarities sit high: unrelated queries scored 0.78-0.79 against a
    // described photo, related ones 0.85-0.88.
    .filter((r) => r.similarity >= 0.82);
}

/** Markdown that shows a document image in an answer. */
export function imageMarkdown(documentId: string, imageId: string, documentName: string, page: number | null): string {
  const caption = `${documentName}${page ? `, page ${page}` : ""}`.replace(/[\[\]]/g, "");
  return `![${caption}](/api/documents/${documentId}/images/${imageId})`;
}

/** The text an image is found by: where it's from, then what it shows. */
export function imageSearchText(documentName: string, page: number | null, description: string): string {
  return `Image from "${documentName}"${page ? `, page ${page}` : ""}. ${description}`;
}

/**
 * One step of the idle work: pull images out of one more document, or
 * describe one more image. Returns false when there was nothing to do or
 * the app isn't idle. Aborted when the user comes back.
 */
export async function runImageStep(signal: AbortSignal): Promise<boolean> {
  if (msSinceActivity() < IDLE_BEFORE_MS || !(await queueIsEmpty())) return false;
  const db = getDb();

  // Documents never checked: extract first (seconds), so the queue fills.
  const [doc] = await db
    .select({ id: documentsTable.id, name: documentsTable.name })
    .from(documentsTable)
    .where(and(eq(documentsTable.status, "ready"), isNull(documentsTable.imagesCheckedAt)))
    .orderBy(asc(documentsTable.createdAt))
    .limit(1);
  if (doc) {
    // Text-only formats (and the app's guide, Markdown) have no file to read: nothing found.
    try {
      const added = await extractDocumentImages(doc.id);
      if (added) console.log(`Found ${added} image${added === 1 ? "" : "s"} in ${doc.name}.`);
    } catch (err) {
      console.error(`Couldn't read the images in ${doc.name}:`, err);
      await db.update(documentsTable).set({ imagesCheckedAt: new Date() }).where(eq(documentsTable.id, doc.id));
    }
    return true;
  }

  const settings = await getSettings();
  if (!(await localVisionUrl(settings))) return false;
  const [image] = await db
    .select({
      id: documentImagesTable.id,
      data: documentImagesTable.data,
      mimeType: documentImagesTable.mimeType,
      page: documentImagesTable.page,
      attempts: documentImagesTable.attempts,
      documentName: documentsTable.name,
    })
    .from(documentImagesTable)
    .innerJoin(documentsTable, eq(documentsTable.id, documentImagesTable.documentId))
    .where(and(eq(documentImagesTable.status, "pending"), lt(documentImagesTable.attempts, MAX_ATTEMPTS)))
    .orderBy(asc(documentImagesTable.createdAt), asc(documentImagesTable.idx))
    .limit(1);
  if (!image) return false;

  try {
    const described = await describeImage(
      image.data,
      image.mimeType,
      { kind: "figure", documentName: image.documentName, page: image.page },
      settings,
      signal,
      { localOnly: true }
    );
    const text = described.text.trim();
    if (/^\W*DECORATIVE\W*$/i.test(text)) {
      await db
        .update(documentImagesTable)
        .set({ status: "skipped", model: described.model, describedAt: new Date() })
        .where(eq(documentImagesTable.id, image.id));
      return true;
    }
    const [embedding] = await generateEmbeddings([imageSearchText(image.documentName, image.page, text)], "passage");
    await db
      .update(documentImagesTable)
      .set({ status: "done", description: text, embedding, model: described.model, describedAt: new Date() })
      .where(eq(documentImagesTable.id, image.id));
  } catch (err: any) {
    // Interrupted because the user came back: not the image's fault.
    if (signal.aborted) return false;
    const attempts = image.attempts + 1;
    await db
      .update(documentImagesTable)
      .set({ attempts, status: attempts >= MAX_ATTEMPTS ? "failed" : "pending" })
      .where(eq(documentImagesTable.id, image.id));
    console.error(`Couldn't describe an image in ${image.documentName}:`, err?.message ?? err);
  }
  return true;
}

const CHECK_MS = 30_000;

declare global {
  // eslint-disable-next-line no-var
  var __readingRoomImageLoop: boolean | undefined;
}

/**
 * Runs image steps while the app is idle; when the user comes back, the
 * description in progress is stopped and redone later.
 */
export function startImageLoop(): void {
  if (globalThis.__readingRoomImageLoop) return;
  globalThis.__readingRoomImageLoop = true;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  void (async () => {
    for (;;) {
      const controller = new AbortController();
      const watch = setInterval(() => {
        if (msSinceActivity() < IDLE_BEFORE_MS) controller.abort();
      }, 5_000);
      let worked = false;
      try {
        worked = await withActivity("images", () => runImageStep(controller.signal));
      } catch (err: any) {
        console.error("Document images: step failed:", err?.message ?? err);
      } finally {
        clearInterval(watch);
      }
      if (!worked) await sleep(CHECK_MS);
    }
  })();
}
